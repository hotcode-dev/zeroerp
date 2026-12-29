import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type JournalEntryPlan, newUuidV7 } from "@zeroerp/contracts";
import {
  CONSOLIDATION_ACCOUNT_TREE,
  CONSOLIDATION_PACK_ACCOUNT_MAP,
  CONSOLIDATION_TREE_ID,
} from "@zeroerp/contracts/server";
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

describe("@zeroerp/ledger multi-entity consolidation (Increments 1-3: currency translation + cross-pack tree mapping)", () => {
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
  const entityE = newUuidV7(); // org1, pack.global (cross-pack happy path, Increment 3)
  const entityF = newUuidV7(); // org1, pack.th with an unmapped custom code 9999 (dedicated fail-closed fixture — review nit 1)
  const entityG = newUuidV7(); // org1, unknown pack (fail-closed A10)
  const userId = newUuidV7();

  const accountIdsA: Record<string, string> = {};
  const accountIdsB: Record<string, string> = {};
  const accountIdsD: Record<string, string> = {};
  const accountIdsE: Record<string, string> = {};
  const accountIdsF: Record<string, string> = {};

  const coaPlan = {
    accounts: [
      {
        code: "1110",
        nameEn: "Cash",
        accountType: "asset" as const,
        normalBalance: "debit" as const,
      },
      {
        code: "2110",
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
        code: "5100",
        nameEn: "Expense",
        accountType: "expense" as const,
        normalBalance: "debit" as const,
      },
    ],
  };

  /**
   * Global-template code subset for entityE (pack.global): every code maps
   * onto the shared tree (1010/2000/3000 via role anchors, 4000/5000 via
   * identity), so 1010 merges with entityA's 1110 (both CASH_DEFAULT anchors).
   */
  const globalCoaPlan = {
    accounts: [
      {
        code: "1010",
        nameEn: "Cash (Global)",
        accountType: "asset" as const,
        normalBalance: "debit" as const,
      },
      {
        code: "2000",
        nameEn: "Accounts Payable (Global)",
        accountType: "liability" as const,
        normalBalance: "credit" as const,
      },
      {
        code: "3000",
        nameEn: "Owner Equity (Global)",
        accountType: "equity" as const,
        normalBalance: "credit" as const,
      },
      {
        code: "4000",
        nameEn: "Revenue (Global)",
        accountType: "revenue" as const,
        normalBalance: "credit" as const,
      },
      {
        code: "5000",
        nameEn: "Expense (Global)",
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
        (${entityE}, ${orgId}, 'Consol Entity E Global', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.global'),
        (${entityF}, ${orgId}, 'Consol Entity F Unmapped', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
        (${entityG}, ${orgId}, 'Consol Entity G Unknown Pack', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.unknown'),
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
          glLine(accountIdsA["2110"]!, "0", "300.00", "2026-12-06"),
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
          glLine(accountIdsB["5100"]!, "120.25", "0", "2026-12-08"),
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
          glLine(accountIdsD["5100"]!, "40.00", "0", "2026-12-10", "USD"),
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

      // Entity E (pack.global): Global-template COA + period + entries so the
      // cross-pack happy path (Increment 3) merges real rows onto tree nodes.
      Object.assign(
        accountIdsE,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityE,
          isVatRegistered: false,
          plan: globalCoaPlan,
        }),
      );
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityE,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      // Entity E: cash 600 revenue (THB — same currency as entityA, no FX needed)
      await posting.postEntry(
        tx,
        entry(entityE, "2026-12-11", [
          glLine(accountIdsE["1010"]!, "600.00", "0", "2026-12-11"),
          glLine(accountIdsE["4000"]!, "0", "600.00", "2026-12-11"),
        ]),
      );

      // Entity F: dedicated fail-closed fixture (review nit 1) — COA with a
      // custom code 9999 that has no mapping onto the consolidation tree, plus
      // a posted entry so the unmapped code is real ledger data, not just COA
      // metadata. Kept orthogonal: no happy-path test reads entityF's TB.
      Object.assign(
        accountIdsF,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityF,
          isVatRegistered: false,
          plan: {
            accounts: [
              {
                code: "1110",
                nameEn: "Cash",
                accountType: "asset" as const,
                normalBalance: "debit" as const,
              },
              {
                code: "9999",
                nameEn: "Unmapped Suspense",
                accountType: "asset" as const,
                normalBalance: "debit" as const,
              },
            ],
          },
        }),
      );
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityF,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      await posting.postEntry(
        tx,
        entry(entityF, "2026-12-12", [
          glLine(accountIdsF["9999"]!, "50.00", "0", "2026-12-12"),
          glLine(accountIdsF["1110"]!, "0", "50.00", "2026-12-12"),
        ]),
      );

      // Entity G: unknown active_pack_id — the mapping pre-pass has no pack map
      // for it, so every COA code fails closed (A10).
      await accounts.seedCoa(tx, {
        orgId,
        entityId: entityG,
        isVatRegistered: false,
        plan: {
          accounts: [
            {
              code: "1110",
              nameEn: "Cash",
              accountType: "asset" as const,
              normalBalance: "debit" as const,
            },
          ],
        },
      });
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
    expect(res.accountTreeId).toBe(CONSOLIDATION_TREE_ID);
    expect(res.entities.map((e) => e.entityId)).toEqual([entityA, entityB]);

    // Increment 3: consolidated rows are keyed on shared tree nodes, so the
    // code set equals each entity's own COA codes mapped through the pack map.
    const packMap = CONSOLIDATION_PACK_ACCOUNT_MAP["pack.th"]!;
    const codesA = tbA.rows.map((r) => r.code).sort();
    const codesB = tbB.rows.map((r) => r.code).sort();
    const mappedCodesA = tbA.rows.map((r) => packMap[r.code]!).sort();
    const codesCons = res.rows.map((r) => r.code).sort();
    expect(codesCons).toEqual(mappedCodesA);
    expect(codesA).toEqual(codesB);

    for (const consRow of res.rows) {
      const rowA = tbA.rows.find((r) => packMap[r.code] === consRow.code)!;
      const rowB = tbB.rows.find((r) => packMap[r.code] === consRow.code)!;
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

    // Spot-check the merged cash account (tree node 1010 — both entities' 1110
    // CASH_DEFAULT anchor; A: 1500.00 DR / 0 CR; B: 2500.50 DR / 120.25 CR)
    const cash = res.rows.find((r) => r.code === "1010")!;
    expect(cash.nameEn).toBe("Cash & Bank (Default)");
    expect(cash.periodDebit).toBe("4000.50");
    expect(cash.periodCredit).toBe("120.25");
    expect(cash.closingDebit).toBe("3880.25");
  });

  test("single-entity consolidation maps the entity's COA onto tree nodes; amounts, source identity, and the canonical digest pattern hold (Increment 3)", async () => {
    const solo = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA], FROM, TO),
    );
    const own = await runInOrgTx(zdb.db, orgId, (tx) =>
      new LedgerQueryService(tx).getTrialBalance(entityA, FROM, TO),
    );
    const packMap = CONSOLIDATION_PACK_ACCOUNT_MAP["pack.th"]!;

    // The fixture COA maps injectively, so the solo view keeps one row per own row.
    expect(solo.rows).toHaveLength(own.rows.length);
    for (const ownRow of own.rows) {
      const soloRow = solo.rows.find((r) => r.code === packMap[ownRow.code]!)!;
      // Row metadata is the canonical tree node (Global code space), not the
      // source row's; the source account UUID rides along (first occurrence).
      const node = CONSOLIDATION_ACCOUNT_TREE.find((n) => n.code === soloRow.code)!;
      expect(soloRow.accountId).toBe(ownRow.accountId);
      expect(soloRow.nameEn).toBe(node.nameEn);
      expect(soloRow.accountType).toBe(node.accountType);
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
    // Canonical rows-only digest over the MAPPED rows (existing TB digest pattern reused)
    expect(solo.sha256Digest).toBe(
      canonicalDigest(
        solo.rows.map((r) => ({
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
    // Rows are tree-code-ASC (the shared consolidation tree's canonical order)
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

  test("Increment 3: cross-pack consolidation — Thai + Global entities merge onto shared tree nodes with per-contribution pack/code disclosure (AC1/AC2)", async () => {
    // entityE (pack.global) carries Global-template codes: its 1010 (the
    // CASH_DEFAULT role anchor) merges with entityA's 1110 (also CASH_DEFAULT)
    // onto tree node 1010 — the code-first anchor rule would have misfiled
    // Thai 3100/5100 (see the contracts conformance guard).
    const res = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityE], FROM, TO),
    );

    expect(res.accountTreeId).toBe(CONSOLIDATION_TREE_ID);
    expect(res.entities.map((e) => e.activePackId)).toEqual(["pack.th", "pack.global"]);

    const cash = res.rows.find((r) => r.code === "1010")!;
    expect(cash.nameEn).toBe("Cash & Bank (Default)");
    // A: cash DR 1500.00 (1000+500); E: cash DR 600.00 → one merged row.
    expect(cash.periodDebit).toBe("2100.00");

    // Every contribution discloses its source pack + source code (AC2 traceability).
    const contribA = cash.contributions.find((x) => x.entityId === entityA)!;
    const contribE = cash.contributions.find((x) => x.entityId === entityE)!;
    expect(contribA.sourcePackId).toBe("pack.th");
    expect(contribA.mappedFromCode).toBe("1110");
    expect(contribE.sourcePackId).toBe("pack.global");
    expect(contribE.mappedFromCode).toBe("1010");

    // Row total equals the sum of the displayed contributions exactly.
    const sumPeriodDebit = cash.contributions
      .map((x) => new Decimal(x.periodDebit))
      .reduce((acc, v) => acc.plus(v), new Decimal(0));
    expect(sumPeriodDebit.toFixed(2)).toBe(cash.periodDebit);
  });

  test("Increment 3: an unmapped account code fails closed with CONSOLIDATION_ACCOUNT_UNMAPPED naming entity/pack/code (AC3)", async () => {
    // Dedicated fixture entityF (review nit 1): custom code 9999 with no tree
    // mapping. The pre-pass runs BEFORE any merging — no partial result.
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityA, entityF], FROM, TO),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    const structured = (err as LedgerDomainError).structured;
    expect(structured.code).toBe("CONSOLIDATION_ACCOUNT_UNMAPPED");
    expect(structured.fixTarget).toBe("account_mapper");
    expect(structured.context?.unmappedAccounts).toEqual([
      {
        entityId: entityF,
        legalName: "Consol Entity F Unmapped",
        packId: "pack.th",
        code: "9999",
      },
    ]);
  });

  test("Increment 3 + review Major 1: the mapping pre-pass runs BEFORE the FX pre-pass — an entity with both an unmapped code and a missing rate reports CONSOLIDATION_ACCOUNT_UNMAPPED", async () => {
    // entityF (THB) with reportingCurrency=EUR would fail the FX pre-pass too
    // (no USD/EUR-style rate), but the mapping pre-pass applies to every
    // request and throws first — deterministic error selection.
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityF], FROM, TO, "EUR"),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    expect((err as LedgerDomainError).structured.code).toBe("CONSOLIDATION_ACCOUNT_UNMAPPED");
  });

  test("Increment 3: an unknown active_pack_id fails closed (A10) — every COA code is reported unmapped", async () => {
    const err = await runInOrgTx(zdb.db, orgId, (tx) =>
      new ConsolidationService(tx).getConsolidatedTrialBalance([entityG], FROM, TO),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerDomainError);
    const structured = (err as LedgerDomainError).structured;
    expect(structured.code).toBe("CONSOLIDATION_ACCOUNT_UNMAPPED");
    const unmapped = structured.context?.unmappedAccounts as Array<{
      entityId: string;
      packId: string;
      code: string;
    }>;
    expect(unmapped.length).toBeGreaterThan(0);
    expect(unmapped.every((m) => m.entityId === entityG && m.packId === "pack.unknown")).toBe(true);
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
    const cash = res.rows.find((r) => r.code === "1010")!;
    expect(cash.periodDebit).toBe("7500.50"); // A 1500.00 + B 2500.50 + D 3500.00
    expect(cash.periodCredit).toBe("1520.25"); // B 120.25 + D 1400.00
    expect(cash.closingDebit).toBe("5980.25"); // A 1500.00 + B 2380.25 + D 2100.00
    expect(cash.closingCredit).toBe("0.00");

    const revenue = res.rows.find((r) => r.code === "4000")!;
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
    const cash = res.rows.find((r) => r.code === "1010")!;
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
    const cash = res.rows.find((r) => r.code === "1010")!;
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
