import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type JournalEntryPlan, newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runInOrgTx, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import Decimal from "decimal.js";
import fc from "fast-check";
import { AccountService } from "../src/accounts.service.ts";
import { LedgerIntegrityAuditor } from "../src/auditor.service.ts";
import { FiscalPeriodService } from "../src/periods.service.ts";
import { LedgerDomainError, LedgerPostingService } from "../src/posting.service.ts";
import { LedgerQueryService } from "../src/query.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

describe("@zeroerp/ledger posting, rounding variance, control guards, and Trial Balance", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const posting = new LedgerPostingService();
  const accounts = new AccountService();
  const periods = new FiscalPeriodService();
  const auditor = new LedgerIntegrityAuditor();

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  let cashId = "";
  let arId = "";
  let revId = "";
  let roundId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`ledger-org-${orgId.slice(-12)}`}, 'Ledger Test Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Ledger Test Entity', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const seeded = await accounts.seedCoa(tx, {
        orgId,
        entityId,
        isVatRegistered: false,
        plan: {
          accounts: [
            {
              code: "1110",
              nameEn: "Cash",
              accountType: "asset",
              normalBalance: "debit",
              isControlAccount: true,
              systemRole: "CASH_DEFAULT",
            },
            {
              code: "1120",
              nameEn: "AR",
              accountType: "asset",
              normalBalance: "debit",
              isControlAccount: true,
              systemRole: "AR_CONTROL",
            },
            { code: "4100", nameEn: "Revenue", accountType: "revenue", normalBalance: "credit" },
            {
              code: "5990",
              nameEn: "Rounding Variance",
              accountType: "expense",
              normalBalance: "debit",
              systemRole: "ROUNDING_VARIANCE",
            },
          ],
        },
      });
      cashId = seeded["1110"]!;
      arId = seeded["1120"]!;
      revId = seeded["4100"]!;
      roundId = seeded["5990"]!;

      await periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-12",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
      });
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("posts balanced entry, auto-balances <= 0.01 rounding residual, and rejects > 0.01 imbalance", async () => {
    // 0.01 residual auto-balanced via ROUNDING_VARIANCE
    const entry1: JournalEntryPlan = {
      entryId: newUuidV7(),
      orgId,
      entityId,
      entryDate: "2026-12-08",
      entryType: "standard",
      sourceModule: "core.invoicing",
      sourceType: "SalesInvoicePosted",
      sourceEventId: newUuidV7(),
      postedByActorType: "human",
      postedByUserId: userId,
      traceId: "t-round",
      orchestratorAuthorized: true,
      lines: [
        {
          accountId: arId,
          txCurrency: "USD",
          txDebit: "100.00",
          txCredit: "0",
          fxRate: "33.3334",
          fxRateType: "central_bank_buy",
          fxRateSource: "bot",
          fxRateDate: "2026-12-08",
          baseDebit: "3333.34",
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
        {
          accountId: revId,
          txCurrency: "USD",
          txDebit: "0",
          txCredit: "100.00",
          fxRate: "33.3333",
          fxRateType: "central_bank_buy",
          fxRateSource: "bot",
          fxRateDate: "2026-12-08",
          baseDebit: "0",
          baseCredit: "3333.33",
          isFunctionalAdjustment: false,
        },
      ],
    };

    const res = await runInOrgTx(zdb.db, orgId, (tx) =>
      posting.postEntry(tx, entry1, { roundingAccountId: roundId, functionalCurrency: "THB" }),
    );
    expect(res.roundingApplied).toBe("0.01");

    // > 0.01 imbalance rejected before DB write with StructuredLedgerError
    const badEntry: JournalEntryPlan = {
      ...entry1,
      entryId: newUuidV7(),
      sourceEventId: newUuidV7(),
      lines: [entry1.lines[0]!, { ...entry1.lines[1]!, baseCredit: "3333.00" }],
    };
    await expect(
      runInOrgTx(zdb.db, orgId, (tx) => posting.postEntry(tx, badEntry)),
    ).rejects.toBeInstanceOf(LedgerDomainError);
  });

  test("blocks direct manual reversals touching subledger control accounts, allows orchestratorAuthorized", async () => {
    const revPlan: JournalEntryPlan = {
      entryId: newUuidV7(),
      orgId,
      entityId,
      entryDate: "2026-12-09",
      entryType: "reversal",
      sourceModule: "core.ledger",
      sourceType: "EntryReversed",
      sourceEventId: newUuidV7(),
      postedByActorType: "human",
      postedByUserId: userId,
      traceId: "t-ctrl",
      orchestratorAuthorized: false,
      lines: [
        {
          accountId: revId,
          txCurrency: "THB",
          txDebit: "100.00",
          txCredit: "0",
          fxRate: "1",
          fxRateType: "identity",
          fxRateSource: "system",
          fxRateDate: "2026-12-09",
          baseDebit: "100.00",
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
        {
          accountId: cashId,
          txCurrency: "THB",
          txDebit: "0",
          txCredit: "100.00",
          fxRate: "1",
          fxRateType: "identity",
          fxRateSource: "system",
          fxRateDate: "2026-12-09",
          baseDebit: "0",
          baseCredit: "100.00",
          isFunctionalAdjustment: false,
        },
      ],
    };

    try {
      await runInOrgTx(zdb.db, orgId, (tx) => posting.postEntry(tx, revPlan));
      expect.unreachable("Should reject direct control-account reversal");
    } catch (err) {
      expect(err).toBeInstanceOf(LedgerDomainError);
      expect((err as LedgerDomainError).structured.code).toBe(
        "SUBLEDGER_DIRECT_REVERSAL_FORBIDDEN",
      );
    }

    await runInOrgTx(zdb.db, orgId, (tx) =>
      posting.postEntry(tx, { ...revPlan, orchestratorAuthorized: true }),
    );
  });

  test("property-based fuzz: random balanced multi-currency plans keep Trial Balance net = 0.00", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 3000, max: 3800 }),
        async (centsUsd, fxScaled) => {
          const usd = new Decimal(centsUsd).div(100);
          const fx = new Decimal(fxScaled).div(100);
          const thb = usd.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          const plan: JournalEntryPlan = {
            entryId: newUuidV7(),
            orgId,
            entityId,
            entryDate: "2026-12-10",
            entryType: "standard",
            sourceModule: "core.invoicing",
            sourceType: "SalesInvoicePosted",
            sourceEventId: newUuidV7(),
            postedByActorType: "human",
            postedByUserId: userId,
            traceId: "fuzz",
            orchestratorAuthorized: true,
            lines: [
              {
                accountId: arId,
                txCurrency: "USD",
                txDebit: usd.toFixed(2),
                txCredit: "0",
                fxRate: fx.toFixed(4),
                fxRateType: "central_bank_buy",
                fxRateSource: "bot",
                fxRateDate: "2026-12-10",
                baseDebit: thb.toFixed(2),
                baseCredit: "0",
                isFunctionalAdjustment: false,
              },
              {
                accountId: revId,
                txCurrency: "USD",
                txDebit: "0",
                txCredit: usd.toFixed(2),
                fxRate: fx.toFixed(4),
                fxRateType: "central_bank_buy",
                fxRateSource: "bot",
                fxRateDate: "2026-12-10",
                baseDebit: "0",
                baseCredit: thb.toFixed(2),
                isFunctionalAdjustment: false,
              },
            ],
          };
          await runInOrgTx(zdb.db, orgId, (tx) => posting.postEntry(tx, plan));
        },
      ),
      { numRuns: 10 },
    );

    const { audit, tb } = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const a = await auditor.auditEntity(tx, entityId);
      const q = new LedgerQueryService(tx);
      const t = await q.getTrialBalance(entityId, "2026-12-01", "2026-12-31");
      return { audit: a, tb: t };
    });

    expect(audit.ok).toBe(true);
    expect(audit.trialBalanceNet).toBe("0.00");
    expect(tb.sha256Digest).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("periodNotFoundError factory", () => {
  test("returns a LedgerDomainError instance", async () => {
    const { periodNotFoundError, LedgerDomainError } = await import("../src/posting.service.ts");
    const err = periodNotFoundError("test-period-123");
    expect(err).toBeInstanceOf(LedgerDomainError);
    expect(err).toBeInstanceOf(Error);
  });

  test("has correct structured error properties", async () => {
    const { periodNotFoundError } = await import("../src/posting.service.ts");
    const err = periodNotFoundError("period-abc");

    expect(err.structured.code).toBe("LEDGER_PERIOD_NOT_FOUND");
    expect(err.structured.userMessage).toBe("Fiscal period not found.");
    expect(err.structured.technicalDetail).toBe("periodId=period-abc");
    expect(err.structured.recoveryHint).toBe("Select an existing fiscal period.");
    expect(err.structured.fixTarget).toBe("open_period_picker");
  });

  test("error message includes code and userMessage", async () => {
    const { periodNotFoundError } = await import("../src/posting.service.ts");
    const err = periodNotFoundError("period-xyz");

    expect(err.message).toBe("LEDGER_PERIOD_NOT_FOUND: Fiscal period not found.");
    expect(err.name).toBe("LedgerDomainError");
  });

  test("technicalDetail includes the periodId parameter", async () => {
    const { periodNotFoundError } = await import("../src/posting.service.ts");

    const err1 = periodNotFoundError("period-1");
    expect(err1.structured.technicalDetail).toBe("periodId=period-1");

    const err2 = periodNotFoundError("period-2");
    expect(err2.structured.technicalDetail).toBe("periodId=period-2");

    const err3 = periodNotFoundError("uuid-123e4567-e89b-12d3-a456-426614174000");
    expect(err3.structured.technicalDetail).toBe(
      "periodId=uuid-123e4567-e89b-12d3-a456-426614174000",
    );
  });

  test("can be thrown and caught", async () => {
    const { periodNotFoundError, LedgerDomainError } = await import("../src/posting.service.ts");

    expect(() => {
      throw periodNotFoundError("test-period");
    }).toThrow(LedgerDomainError);

    try {
      throw periodNotFoundError("caught-period");
    } catch (err) {
      expect(err).toBeInstanceOf(LedgerDomainError);
      const ledgerErr = err as InstanceType<typeof LedgerDomainError>;
      expect(ledgerErr.structured.code).toBe("LEDGER_PERIOD_NOT_FOUND");
      expect(ledgerErr.structured.technicalDetail).toBe("periodId=caught-period");
    }
  });
});
