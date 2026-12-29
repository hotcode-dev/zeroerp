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
  const accountIdsD: Record<string, string> = {};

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

  /**
   * Journal line helper. `currency` defaults to THB; entityD (USD functional)
   * posts native USD lines — the LEDGER_FUNCTIONAL_IDENTITY_MISMATCH trigger
   * (0003_ledger_schema.sql) requires fx_rate = 1 when tx_currency = the
   * entity's functional currency, so the same shape works for both.
   */
  function glLine(
    accountId: string,
    debit: string,
    credit: string,
    date: string,
    currency: "THB" | "USD" = "THB",
  ) {
    return {
      accountId,
      txCurrency: currency,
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
    lines: ReturnType<typeof glLine>[],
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
          glLine(accountIdsA["1110"]!, "1000.00", "0", "2026-12-05"),
          glLine(accountIdsA["4100"]!, "0", "1000.00", "2026-12-05"),
        ]),
      );
      await posting.postEntry(
        tx,
        entry(entityA, "2026-12-06", [
          glLine(accountIdsA["1110"]!, "500.00", "0", "2026-12-06"),
          glLine(accountIdsA["2100"]!, "0", "300.00", "2026-12-06"),
          glLine(accountIdsA["3100"]!, "0", "200.00", "2026-12-06"),
        ]),
      );
      // Entity B: cash 2500.50 revenue; expense 120.25 paid from cash
      await posting.postEntry(
        tx,
        entry(entityB, "2026-12-07", [
          glLine(accountIdsB["1110"]!, "2500.50", "0", "2026-12-07"),
          glLine(accountIdsB["4100"]!, "0", "2500.50", "2026-12-07"),
        ]),
      );
      await posting.postEntry(
        tx,
        entry(entityB, "2026-12-08", [
          glLine(accountIdsB["5110"]!, "120.25", "0", "2026-12-08"),
          glLine(accountIdsB["1110"]!, "0", "120.25", "2026-12-08"),
        ]),
      );

      // Entity D (USD functional): COA + fiscal period + native USD entries so the
      // mixed-currency translation tests translate real rows (review Major 2:
      // without these, entityD's TB is empty and AC1/AC5 become vacuous). Lines
      // use txCurrency USD + fxRate 1 per the LEDGER_FUNCTIONAL_IDENTITY_MISMATCH
      // trigger (0003_ledger_schema.sql:258-263).
      Object.assign(
        accountIdsD,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityD,
          isVatRegistered: false,
          plan: coaPlan,
        }),
      );
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityD,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      // Entity D: cash 100 revenue; expense 40 paid from cash (native USD)
      await posting.postEntry(
        tx,
        entry(entityD, "2026-12-09", [
          glLine(accountIdsD["1110"]!, "100.00", "0", "2026-12-09", "USD"),
          glLine(accountIdsD["4100"]!, "0", "100.00", "2026-12-09", "USD"),
        ]),
      );
      await posting.postEntry(
        tx,
        entry(entityD, "2026-12-10", [
          glLine(accountIdsD["5110"]!, "40.00", "0", "2026-12-10", "USD"),
          glLine(accountIdsD["1110"]!, "0", "40.00", "2026-12-10", "USD"),
        ]),
      );
      // Period-end USD→THB rate for entityD. Pair direction mirrors the posting
      // flow: base_currency = entity functional (USD), quote_currency = reporting
      // (THB); rate = units of quote per 1 unit of base, so translation is × rate.
      // Only this directional row exists — an inverted (THB→USD) lookup would find
      // nothing and fail closed with CONSOLIDATION_FX_RATE_MISSING (review nit:
      // the directional test errors on inversion, it does not yield 1/35).
      await sql`
        INSERT INTO ledger.fx_rates (id, org_id, entity_id, base_currency, quote_currency, rate_date, rate_type, rate, source)
        VALUES (${newUuidV7()}, ${orgId}, ${entityD}, 'USD', 'THB', ${TO}, 'mid', '35.0000000000', 'period-end-test')
      `.execute(tx);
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

  test("Increment 2: mixed-currency translation — USD entity × period-end rate into THB with full fx disclosure (AC1/AC4/AC5)", async () => {
    const res = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance(
        [entityA, entityB, entityD],
        FROM,
        TO,
        "THB",
      ),
    );

    expect(res.reportingCurrency).toBe("THB");
    // functionalCurrency stays the reference entity's currency (TB echo decision).
    expect(res.functionalCurrency).toBe("THB");

    // Directional math: entityD USD 100.00 cash × 35 = 3500.00 THB; USD 40.00
    // expense × 35 = 1400.00 THB. Only the base=USD/quote=THB row exists, so an
    // inverted (base=THB/quote=USD) lookup would find nothing and fail closed —
    // it cannot silently yield 1/35.
    const cash = res.rows.find((r) => r.code === "1110")!;
    expect(cash.periodDebit).toBe("7500.50"); // A 1500.00 + B 2500.50 + D 3500.00
    expect(cash.periodCredit).toBe("1520.25"); // B 120.25 + D 1400.00
    expect(cash.closingDebit).toBe("5980.25"); // A 1500.00 + B 2380.25 + D 2100.00
    expect(cash.closingCredit).toBe("0.00");

    const revenue = res.rows.find((r) => r.code === "4100")!;
    expect(revenue.periodCredit).toBe("7000.50"); // 1000.00 + 2500.50 + 3500.00

    // Row total equals the sum of the displayed contributions exactly (each
    // contribution is rounded to 2 decimals before accumulation).
    const sumPeriodDebit = cash.contributions
      .map((x) => new Decimal(x.periodDebit))
      .reduce((acc, v) => acc.plus(v), new Decimal(0));
    expect(sumPeriodDebit.toFixed(2)).toBe(cash.periodDebit);

    // fx disclosure: translated contribution carries rate/rateDate/source/rateType;
    // same-currency contributions carry none.
    const contribD = cash.contributions.find((x) => x.entityId === entityD)!;
    expect(contribD.fx).toEqual({
      rate: "35.0000000000",
      rateDate: TO,
      source: "period-end-test",
      rateType: "mid",
    });
    const contribA = cash.contributions.find((x) => x.entityId === entityA)!;
    expect(contribA.fx).toBeUndefined();

    // P&L and BS forwarders translate the same rows (exact decimal values).
    const pnl = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedProfitAndLoss(
        [entityA, entityB, entityD],
        FROM,
        TO,
        "THB",
      ),
    );
    expect(pnl.totalRevenue).toBe("7000.50");
    expect(pnl.totalExpenses).toBe("1520.25");
    expect(pnl.netIncome).toBe("5480.25");

    const bs = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedBalanceSheet(
        [entityA, entityB, entityD],
        TO,
        "THB",
      ),
    );
    expect(bs.totalAssets).toBe("5980.25");
    expect(bs.totalLiabilities).toBe("300.00");
    expect(bs.totalEquity).toBe("5680.25");
    expect(bs.currentEarnings).toBe("5480.25");
    expect(new Decimal(bs.totalLiabilities).plus(bs.totalEquity).equals(bs.totalAssets)).toBe(true);
  });

  test("Increment 2: rate selection is deterministic — latest rate_date ≤ as-of wins; same-date ties break by rate_type precedence (mid > execution > buy > sell)", async () => {
    // Competing rows for entityD's USD→THB pair: two on 2026-12-29 (mid 33,
    // central_bank_buy 34); the beforeAll row sits on 2026-12-31 (mid 35).
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await sql`
        INSERT INTO ledger.fx_rates (id, org_id, entity_id, base_currency, quote_currency, rate_date, rate_type, rate, source)
        VALUES
          (${newUuidV7()}, ${orgId}, ${entityD}, 'USD', 'THB', '2026-12-29', 'mid', '33.0000000000', 'tiebreak-test'),
          (${newUuidV7()}, ${orgId}, ${entityD}, 'USD', 'THB', '2026-12-29', 'central_bank_buy', '34.0000000000', 'tiebreak-test')
      `.execute(tx);
    });

    // as-of 2026-12-29 excludes the 12-31 row (rate_date ≤ as-of boundary);
    // among the two 12-29 rows, mid (precedence first) beats central_bank_buy.
    const res = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance(
        [entityD],
        "2026-12-01",
        "2026-12-29",
        "THB",
      ),
    );
    const cash = res.rows.find((r) => r.code === "1110")!;
    const contrib = cash.contributions[0]!;
    expect(contrib.fx?.rate).toBe("33.0000000000");
    expect(contrib.fx?.rateType).toBe("mid");
    expect(contrib.fx?.rateDate).toBe("2026-12-29");
    expect(cash.periodDebit).toBe("3300.00"); // USD 100.00 × 33
  });

  test("Increment 2: missing period-end rate fails closed with CONSOLIDATION_FX_RATE_MISSING naming entity/pair/date (AC3)", async () => {
    // USD→EUR pair has no fx_rates row on/before TO → structured 4xx, never a
    // partial or silently untranslated result.
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityD], FROM, TO, "EUR"),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    const structured = (err as LedgerDomainError).structured;
    expect(structured.code).toBe("CONSOLIDATION_FX_RATE_MISSING");
    expect(structured.fixTarget).toBe("fx_rate_input");
    expect(structured.context?.missingRates).toEqual([
      {
        entityId: entityD,
        legalName: "Consol Entity D USD",
        baseCurrency: "USD",
        quoteCurrency: "EUR",
        asOfDate: TO,
      },
    ]);
    expect(structured.context?.asOfDate).toBe(TO);
  });

  test("Increment 2: reportingCurrency disables the CURRENCY_MISMATCH branch — a reporting-currency entity is included even when the reference entity differs (review Major 1)", async () => {
    // scope = [entityD(USD), entityA(THB)] with reportingCurrency=THB: the
    // reference is entityD (USD ≠ THB), but entityA is in the reporting currency
    // and must be included untranslated — the currency branch is disabled
    // entirely in translation mode (scope validation = NOT_IN_ORG + PACK only).
    const res = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityD, entityA], FROM, TO, "THB"),
    );
    expect(res.entities.map((e) => e.entityId)).toEqual([entityD, entityA]);
    const cash = res.rows.find((r) => r.code === "1110")!;
    expect(cash.periodDebit).toBe("5000.00"); // D 3500.00 + A 1500.00
    expect(cash.contributions.find((x) => x.entityId === entityD)!.fx?.rate).toBe("35.0000000000");
    expect(cash.contributions.find((x) => x.entityId === entityA)!.fx).toBeUndefined();
  });

  test("Increment 2: reportingCurrency matching every entity's currency translates nothing — rows byte-identical to the no-param run", async () => {
    const withParam = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityB], FROM, TO, "THB"),
    );
    const withoutParam = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityB], FROM, TO),
    );

    expect(withParam.reportingCurrency).toBe("THB");
    expect(withParam.rows).toEqual(withoutParam.rows);
    expect(withParam.sha256Digest).toBe(withoutParam.sha256Digest);
    for (const row of withParam.rows) {
      for (const contrib of row.contributions) {
        expect(contrib.fx).toBeUndefined();
      }
    }
  });
});
