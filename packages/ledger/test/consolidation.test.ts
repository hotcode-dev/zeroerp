import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type JournalEntryPlan, newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runInOrgTx, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import Decimal from "decimal.js";
import { AccountService } from "../src/accounts.service.ts";
import { ConsolidationService } from "../src/consolidation.service.ts";
import { FiscalPeriodService } from "../src/periods.service.ts";
import { LedgerDomainError, LedgerPostingService } from "../src/posting.service.ts";
import { LedgerQueryService } from "../src/query.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

const FROM = "2026-12-01";
const TO = "2026-12-31";

/** Canonical rows-only digest formula (mirrors computeTrialBalanceDigest). */
function canonicalDigest(rows: Array<Record<string, string>>): string {
  const canonical = rows
    .map(
      (r) =>
        `${r.code}|${r.openingDebit}|${r.openingCredit}|${r.periodDebit}|${r.periodCredit}|${r.closingDebit}|${r.closingCredit}`,
    )
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}

describe("@zeroerp/ledger multi-entity consolidation (Increment 1: same-currency/same-pack)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const posting = new LedgerPostingService();
  const accounts = new AccountService();
  const periods = new FiscalPeriodService();

  const orgId = newUuidV7();
  const otherOrgId = newUuidV7();
  const entityA = newUuidV7();
  const entityB = newUuidV7();
  const entityC = newUuidV7(); // other org (NOT_IN_ORG)
  const entityD = newUuidV7(); // org1, USD (CURRENCY_MISMATCH)
  const entityE = newUuidV7(); // org1, pack-global (PACK_MISMATCH)
  const userId = newUuidV7();

  const accountIdsA: Record<string, string> = {};
  const accountIdsB: Record<string, string> = {};

  const coaPlan = {
    accounts: [
      {
        code: "1110",
        nameEn: "Cash",
        accountType: "asset" as const,
        normalBalance: "debit" as const,
      },
      {
        code: "2100",
        nameEn: "Accounts Payable",
        accountType: "liability" as const,
        normalBalance: "credit" as const,
      },
      {
        code: "3100",
        nameEn: "Owner Equity",
        accountType: "equity" as const,
        normalBalance: "credit" as const,
      },
      {
        code: "4100",
        nameEn: "Revenue",
        accountType: "revenue" as const,
        normalBalance: "credit" as const,
      },
      {
        code: "5110",
        nameEn: "Expense",
        accountType: "expense" as const,
        normalBalance: "debit" as const,
      },
    ],
  };

  function thbLine(accountId: string, debit: string, credit: string, date: string) {
    return {
      accountId,
      txCurrency: "THB" as const,
      txDebit: debit,
      txCredit: credit,
      fxRate: "1",
      fxRateType: "identity" as const,
      fxRateSource: "manual",
      fxRateDate: date,
      baseDebit: debit,
      baseCredit: credit,
      isFunctionalAdjustment: false,
    };
  }

  function entry(
    entityId: string,
    entryDate: string,
    lines: ReturnType<typeof thbLine>[],
  ): JournalEntryPlan {
    return {
      entryId: newUuidV7(),
      orgId,
      entityId,
      entryDate,
      entryType: "standard",
      sourceModule: "core.ledger",
      sourceType: "ManualJournalPosted",
      sourceEventId: newUuidV7(),
      postedByActorType: "human",
      postedByUserId: userId,
      traceId: "t-consolidation",
      orchestratorAuthorized: false,
      lines,
    };
  }

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`consol-${orgId.slice(-12)}`}, 'Consol Org')`.execute(
      migratorDb.db,
    );
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${otherOrgId}, ${`consol2-${otherOrgId.slice(-12)}`}, 'Consol Other Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES
        (${entityA}, ${orgId}, 'Consol Entity A', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
        (${entityB}, ${orgId}, 'Consol Entity B', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
        (${entityD}, ${orgId}, 'Consol Entity D USD', 'thai_co_ltd', 'Asia/Bangkok', 'USD', 2, 'pack.th'),
        (${entityE}, ${orgId}, 'Consol Entity E Global', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack-global'),
        (${entityC}, ${otherOrgId}, 'Consol Entity C Foreign', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const seededA = await accounts.seedCoa(tx, {
        orgId,
        entityId: entityA,
        isVatRegistered: false,
        plan: coaPlan,
      });
      Object.assign(accountIdsA, seededA);
      const seededB = await accounts.seedCoa(tx, {
        orgId,
        entityId: entityB,
        isVatRegistered: false,
        plan: coaPlan,
      });
      Object.assign(accountIdsB, seededB);

      await periods.createPeriod(tx, {
        orgId,
        entityId: entityA,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityB,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });

      // Entity A: cash 1000 revenue; cash 500 = AP 300 + equity 200
      await posting.postEntry(
        tx,
        entry(entityA, "2026-12-05", [
          thbLine(accountIdsA["1110"]!, "1000.00", "0", "2026-12-05"),
          thbLine(accountIdsA["4100"]!, "0", "1000.00", "2026-12-05"),
        ]),
      );
      await posting.postEntry(
        tx,
        entry(entityA, "2026-12-06", [
          thbLine(accountIdsA["1110"]!, "500.00", "0", "2026-12-06"),
          thbLine(accountIdsA["2100"]!, "0", "300.00", "2026-12-06"),
          thbLine(accountIdsA["3100"]!, "0", "200.00", "2026-12-06"),
        ]),
      );
      // Entity B: cash 2500.50 revenue; expense 120.25 paid from cash
      await posting.postEntry(
        tx,
        entry(entityB, "2026-12-07", [
          thbLine(accountIdsB["1110"]!, "2500.50", "0", "2026-12-07"),
          thbLine(accountIdsB["4100"]!, "0", "2500.50", "2026-12-07"),
        ]),
      );
      await posting.postEntry(
        tx,
        entry(entityB, "2026-12-08", [
          thbLine(accountIdsB["5110"]!, "120.25", "0", "2026-12-08"),
          thbLine(accountIdsB["1110"]!, "0", "120.25", "2026-12-08"),
        ]),
      );
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("consolidated TB per-account totals equal the sum of each entity's own trial balance (AC1)", async () => {
    const res = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityB], FROM, TO),
    );

    const tbA = await runInOrgTx(zdb.db, orgId, (tx) =>
      new LedgerQueryService(tx).getTrialBalance(entityA, FROM, TO),
    );
    const tbB = await runInOrgTx(zdb.db, orgId, (tx) =>
      new LedgerQueryService(tx).getTrialBalance(entityB, FROM, TO),
    );

    expect(res.functionalCurrency).toBe("THB");
    expect(res.activePackId).toBe("pack.th");
    expect(res.entities.map((e) => e.entityId)).toEqual([entityA, entityB]);

    // Same code set across all three views (both entities share the seeded COA)
    const codesA = tbA.rows.map((r) => r.code).sort();
    const codesB = tbB.rows.map((r) => r.code).sort();
    const codesCons = res.rows.map((r) => r.code).sort();
    expect(codesCons).toEqual(codesA);
    expect(codesA).toEqual(codesB);

    for (const consRow of res.rows) {
      const rowA = tbA.rows.find((r) => r.code === consRow.code)!;
      const rowB = tbB.rows.find((r) => r.code === consRow.code)!;
      for (const field of [
        "openingDebit",
        "openingCredit",
        "periodDebit",
        "periodCredit",
        "closingDebit",
        "closingCredit",
      ] as const) {
        const expected = new Decimal(rowA[field]).plus(rowB[field]);
        expect(new Decimal(consRow[field]).equals(expected), `${consRow.code}.${field}`).toBe(true);
      }
      // Per-entity contributions mirror each entity's own TB row
      expect(consRow.contributions).toHaveLength(2);
      const contribA = consRow.contributions.find((x) => x.entityId === entityA)!;
      const contribB = consRow.contributions.find((x) => x.entityId === entityB)!;
      expect(contribA.periodDebit).toBe(rowA.periodDebit);
      expect(contribA.periodCredit).toBe(rowA.periodCredit);
      expect(contribB.periodDebit).toBe(rowB.periodDebit);
      expect(contribB.periodCredit).toBe(rowB.periodCredit);
    }

    // Spot-check the merged cash account (A: 1500.00 DR / 0 CR; B: 2500.50 DR / 120.25 CR)
    const cash = res.rows.find((r) => r.code === "1110")!;
    expect(cash.periodDebit).toBe("4000.50");
    expect(cash.periodCredit).toBe("120.25");
    expect(cash.closingDebit).toBe("3880.25");
  });

  test("single-entity consolidation reproduces the entity's own TB rows and digest", async () => {
    const solo = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA], FROM, TO),
    );
    const own = await runInOrgTx(zdb.db, orgId, (tx) =>
      new LedgerQueryService(tx).getTrialBalance(entityA, FROM, TO),
    );

    expect(solo.rows).toHaveLength(own.rows.length);
    for (const ownRow of own.rows) {
      const soloRow = solo.rows.find((r) => r.code === ownRow.code)!;
      expect(soloRow.accountId).toBe(ownRow.accountId);
      expect(soloRow.nameEn).toBe(ownRow.nameEn);
      expect(soloRow.accountType).toBe(ownRow.accountType);
      for (const field of [
        "openingDebit",
        "openingCredit",
        "periodDebit",
        "periodCredit",
        "closingDebit",
        "closingCredit",
      ] as const) {
        expect(soloRow[field]).toBe(ownRow[field]);
      }
    }
    // Same canonical rows => same integrity digest (existing TB digest pattern reused)
    expect(solo.sha256Digest).toBe(own.sha256Digest);
  });

  test("consolidated digest is deterministic and follows the canonical rows-only pattern (AC5)", async () => {
    const res = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityB], FROM, TO),
    );
    const again = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityB], FROM, TO),
    );
    expect(again.sha256Digest).toBe(res.sha256Digest);
    expect(res.sha256Digest).toBe(
      canonicalDigest(
        res.rows.map((r) => ({
          code: r.code,
          openingDebit: r.openingDebit,
          openingCredit: r.openingCredit,
          periodDebit: r.periodDebit,
          periodCredit: r.periodCredit,
          closingDebit: r.closingDebit,
          closingCredit: r.closingCredit,
        })),
      ),
    );
    // Rows are code-ASC like the per-entity TB
    const codes = res.rows.map((r) => r.code);
    expect(codes).toEqual([...codes].sort());
  });

  test("duplicate entityIds are deduplicated and never double-counted (AC1 / review Major 3)", async () => {
    const deduped = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance(
        [entityA, entityA, entityB],
        FROM,
        TO,
      ),
    );
    const once = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityB], FROM, TO),
    );

    expect(deduped.entities).toHaveLength(2);
    expect(deduped.entities.map((e) => e.entityId)).toEqual([entityA, entityB]);
    expect(deduped.rows).toEqual(once.rows);
    expect(deduped.sha256Digest).toBe(once.sha256Digest);
  });

  test("entity outside the caller's org raises CONSOLIDATION_SCOPE_MISMATCH (NOT_IN_ORG)", async () => {
    // Org-wide-permission holders reach the RLS scope check; entity-scoped users
    // are stopped earlier by the route's per-entity ledger:read loop (403).
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityC], FROM, TO),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    const structured = (err as LedgerDomainError).structured;
    expect(structured.code).toBe("CONSOLIDATION_SCOPE_MISMATCH");
    expect(structured.fixTarget).toBe("none");
    const exclusions = structured.context?.exclusions as Array<{
      entityId: string;
      reason: string;
    }>;
    expect(exclusions).toEqual([{ entityId: entityC, reason: "NOT_IN_ORG" }]);
  });

  test("functional-currency mismatch raises CONSOLIDATION_SCOPE_MISMATCH (CURRENCY_MISMATCH)", async () => {
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityD], FROM, TO),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    const structured = (err as LedgerDomainError).structured;
    expect(structured.code).toBe("CONSOLIDATION_SCOPE_MISMATCH");
    const exclusions = structured.context?.exclusions as Array<{
      entityId: string;
      legalName?: string;
      reason: string;
    }>;
    expect(exclusions).toEqual([
      { entityId: entityD, legalName: "Consol Entity D USD", reason: "CURRENCY_MISMATCH" },
    ]);
  });

  test("localization-pack mismatch raises CONSOLIDATION_SCOPE_MISMATCH (PACK_MISMATCH)", async () => {
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityE], FROM, TO),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    const structured = (err as LedgerDomainError).structured;
    expect(structured.code).toBe("CONSOLIDATION_SCOPE_MISMATCH");
    const exclusions = structured.context?.exclusions as Array<{
      entityId: string;
      legalName?: string;
      reason: string;
    }>;
    expect(exclusions).toEqual([
      { entityId: entityE, legalName: "Consol Entity E Global", reason: "PACK_MISMATCH" },
    ]);
  });

  test("empty entity selection is rejected as a scope error (defensive guard)", async () => {
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([], FROM, TO),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    expect((err as LedgerDomainError).structured.code).toBe("CONSOLIDATION_SCOPE_MISMATCH");
  });

  test("consolidated P&L reconciles: net income = revenue - expenses = sum of per-entity P&L (AC4)", async () => {
    const cons = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedProfitAndLoss([entityA, entityB], FROM, TO),
    );
    const pnlA = await runInOrgTx(zdb.db, orgId, (tx) =>
      new LedgerQueryService(tx).getProfitAndLoss(entityA, FROM, TO),
    );
    const pnlB = await runInOrgTx(zdb.db, orgId, (tx) =>
      new LedgerQueryService(tx).getProfitAndLoss(entityB, FROM, TO),
    );

    expect(cons.totalRevenue).toBe("3500.50");
    expect(cons.totalExpenses).toBe("120.25");
    expect(cons.netIncome).toBe("3380.25");
    expect(new Decimal(cons.totalRevenue).minus(cons.totalExpenses).equals(cons.netIncome)).toBe(
      true,
    );
    // Equals the sum of the entities' own P&L results
    expect(new Decimal(pnlA.totalRevenue).plus(pnlB.totalRevenue).equals(cons.totalRevenue)).toBe(
      true,
    );
    expect(
      new Decimal(pnlA.totalExpenses).plus(pnlB.totalExpenses).equals(cons.totalExpenses),
    ).toBe(true);
    expect(new Decimal(pnlA.netIncome).plus(pnlB.netIncome).equals(cons.netIncome)).toBe(true);
  });

  test("consolidated balance sheet reconciles: total assets = total liabilities + equity (AC4)", async () => {
    const cons = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedBalanceSheet([entityA, entityB], TO),
    );

    expect(cons.asOfDate).toBe(TO);
    expect(cons.totalAssets).toBe("3880.25");
    expect(cons.totalLiabilities).toBe("300.00");
    expect(cons.totalEquity).toBe("3580.25");
    expect(cons.currentEarnings).toBe("3380.25");
    expect(new Decimal(cons.totalLiabilities).plus(cons.totalEquity).equals(cons.totalAssets)).toBe(
      true,
    );
  });
});
