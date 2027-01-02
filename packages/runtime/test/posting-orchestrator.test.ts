import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import { buildPostingPlanEngine, type LocalizationPack } from "@zeroerp/contracts/server";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import Decimal from "decimal.js";
import { DraftConflictError } from "../src/drafts.service.ts";
import {
  createZeroErpRuntime,
  insertDomainEvent,
  matchPreVatWhtAmount,
  parseJsonObject,
} from "../src/index.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

// Minimal local test LocalizationPack (keeps packages/runtime free of pack-th import per Layer 3 DAG).
const stubPack: LocalizationPack = {
  packApiVersion: 1,
  moduleApiVersion: 1,
  builtin: false,
  id: "pack.stub",
  version: "1.0.0",
  kind: "localization",
  countryCode: "XX",
  whtMatchRates: ["0.01", "0.02", "0.03", "0.05"],
  resolveDefaultFxRateType: (side) => (side === "ar" ? "central_bank_buy" : "central_bank_sell"),
  coaTemplate: () => ({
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
        code: "1119",
        nameEn: "Payout Clearing",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "PAYOUT_CLEARING",
      },
      {
        code: "1120",
        nameEn: "AR",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "AR_CONTROL",
      },
      {
        code: "1151",
        nameEn: "Input VAT",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "VAT_INPUT",
      },
      {
        code: "1152",
        nameEn: "Deferred Input VAT",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "VAT_INPUT_DEFERRED",
      },
      {
        code: "1155",
        nameEn: "WHT Receivable",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "WHT_RECEIVABLE",
      },
      {
        code: "2110",
        nameEn: "AP",
        accountType: "liability",
        normalBalance: "credit",
        isControlAccount: true,
        systemRole: "AP_CONTROL",
      },
      {
        code: "2151",
        nameEn: "Output VAT",
        accountType: "liability",
        normalBalance: "credit",
        isControlAccount: true,
        systemRole: "VAT_OUTPUT",
      },
      {
        code: "2152",
        nameEn: "Deferred Output VAT",
        accountType: "liability",
        normalBalance: "credit",
        isControlAccount: true,
        systemRole: "VAT_OUTPUT_DEFERRED",
      },
      {
        code: "2155",
        nameEn: "WHT Payable",
        accountType: "liability",
        normalBalance: "credit",
        isControlAccount: true,
        systemRole: "WHT_PAYABLE",
      },
      { code: "4100", nameEn: "Revenue", accountType: "revenue", normalBalance: "credit" },
      {
        code: "4910",
        nameEn: "FX Gain Realized",
        accountType: "revenue",
        normalBalance: "credit",
        systemRole: "FX_GAIN_REALIZED",
      },
      { code: "5210", nameEn: "Expense", accountType: "expense", normalBalance: "debit" },
      {
        code: "5220",
        nameEn: "Bank Fees",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "BANK_FEES_EXPENSE",
      },
      {
        code: "5230",
        nameEn: "WHT Absorbed",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "WHT_ABSORBED_EXPENSE",
      },
      {
        code: "5910",
        nameEn: "FX Loss Realized",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "FX_LOSS_REALIZED",
      },
      {
        code: "5990",
        nameEn: "Rounding",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "ROUNDING_VARIANCE",
      },
    ],
  }),
  computeDocumentTaxes: (ctx) => {
    const sub = ctx.lines.reduce((s, l) => s.plus(l.lineAmountTx), new Decimal(0));
    const vat =
      ctx.taxRegime === "vat_registered"
        ? sub.mul("0.07").toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : new Decimal(0);
    const fx = new Decimal(ctx.fxRate);
    return {
      subtotalTx: sub.toFixed(2),
      taxTotalTx: vat.toFixed(2),
      grandTotalTx: sub.plus(vat).toFixed(2),
      taxLines: vat.gt(0)
        ? [
            {
              taxType: ctx.docType === "bill" ? "vat_input" : "vat_output",
              taxRate: "0.07",
              taxableBaseTx: sub.toFixed(2),
              taxAmountTx: vat.toFixed(2),
              taxableBaseBaseCcy: sub.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              taxAmountBaseCcy: vat.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            },
          ]
        : [],
    };
  },
  computeSettlementDeductions: (ctx) => ({
    whtRate: "0",
    assessableIncomeTx: ctx.preVatSettledBaseTx,
    assessableIncomeBase: ctx.preVatSettledBaseTx,
    whtAmountTx: "0.00",
    whtAmountBase: "0.00",
    whtAbsorbedBase: "0.00",
  }),
  buildPostingPlan: (event, accounts, fx) => {
    const scale = fx.functionalScale;
    const funcCcy = fx.functionalCurrency;
    const baseHeader = {
      entryId: newUuidV7(),
      orgId: event.orgId,
      entityId: event.entityId,
      entryDate: event.accountingDate,
      entryType: "standard" as const,
      sourceModule: "pack.stub",
      sourceType: event.eventType,
      sourceEventId: event.eventId,
      postedByActorType: "human" as const,
      postedByUserId: event.actor.userId,
      traceId: event.correlationId,
      orchestratorAuthorized: true,
    };

    if (event.eventType === "SalesInvoicePosted") {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const sub = new Decimal(p.subtotalTx);
      const tax = new Decimal(p.taxTotalTx);
      const grand = new Decimal(p.grandTotalTx);
      const lines = [
        {
          accountId: accounts.AR_CONTROL,
          txCurrency: p.currency,
          txDebit: grand.toFixed(scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: grand.mul(rate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
        {
          accountId: p.lines[0]!.accountId,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: sub.toFixed(scale),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: "0",
          baseCredit: sub.mul(rate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale),
          isFunctionalAdjustment: false,
        },
      ];
      if (tax.gt(0)) {
        lines.push({
          accountId: accounts.VAT_OUTPUT,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: tax.toFixed(scale),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: "0",
          baseCredit: tax.mul(rate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale),
          isFunctionalAdjustment: false,
        });
      }
      return { ...baseHeader, lines };
    }

    if (event.eventType === "PurchaseBillPosted") {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const sub = new Decimal(p.subtotalTx);
      const tax = new Decimal(p.taxTotalTx);
      const grand = new Decimal(p.grandTotalTx);
      const lines = [
        {
          accountId: p.lines[0]!.accountId,
          txCurrency: p.currency,
          txDebit: sub.toFixed(scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: sub.mul(rate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
      ];
      if (tax.gt(0)) {
        lines.push({
          accountId: accounts.VAT_INPUT,
          txCurrency: p.currency,
          txDebit: tax.toFixed(scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: tax.mul(rate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
      }
      lines.push({
        accountId: accounts.AP_CONTROL,
        txCurrency: p.currency,
        txDebit: "0",
        txCredit: grand.toFixed(scale),
        fxRate: p.fxRate,
        fxRateType: p.fxRateType,
        fxRateSource: p.fxRateSource,
        fxRateDate: p.fxRateDate,
        baseDebit: "0",
        baseCredit: grand.mul(rate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale),
        isFunctionalAdjustment: false,
      });
      return { ...baseHeader, lines };
    }

    if (event.eventType === "SettlementPosted") {
      const p = event.payload;
      const settleFx = new Decimal(p.settlementFxRate);
      const netCashTx = new Decimal(p.netCashTx);
      const whtTx = new Decimal(p.whtDeductedTx);
      const totalAllocTx = p.allocations.reduce(
        (acc, a) => acc.plus(a.allocatedDocCcy),
        new Decimal(0),
      );
      const totalBookedBase = p.allocations.reduce((acc, a) => {
        const s = new Decimal(a.settledFunctionalCcy);
        const fxDelta = new Decimal(a.realizedFxGainLoss);
        return acc.plus(p.direction === "inbound" ? s.minus(fxDelta) : s.plus(fxDelta));
      }, new Decimal(0));
      const totalFxNet = p.allocations.reduce(
        (acc, a) => acc.plus(a.realizedFxGainLoss),
        new Decimal(0),
      );
      const lines = [];
      if (p.direction === "outbound") {
        lines.push({
          accountId: accounts.AP_CONTROL,
          txCurrency: p.currency,
          txDebit: totalAllocTx.toFixed(scale),
          txCredit: "0",
          fxRate: p.currency === funcCcy ? "1" : totalBookedBase.div(totalAllocTx).toFixed(10),
          fxRateType: p.settlementFxType,
          fxRateSource: "booking",
          fxRateDate: p.settlementFxDate,
          baseDebit: totalBookedBase.toFixed(scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
        if (whtTx.gt(0)) {
          lines.push({
            accountId: accounts.WHT_PAYABLE,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: whtTx.toFixed(scale),
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: p.settlementFxSource,
            fxRateDate: p.settlementFxDate,
            baseDebit: "0",
            baseCredit: whtTx
              .mul(settleFx)
              .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP)
              .toFixed(scale),
            isFunctionalAdjustment: false,
          });
        }
        lines.push({
          accountId: p.cashAccountId,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: netCashTx.toFixed(scale),
          fxRate: p.settlementFxRate,
          fxRateType: p.settlementFxType,
          fxRateSource: p.settlementFxSource,
          fxRateDate: p.settlementFxDate,
          baseDebit: "0",
          baseCredit: netCashTx
            .mul(settleFx)
            .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP)
            .toFixed(scale),
          isFunctionalAdjustment: false,
        });
      } else {
        lines.push({
          accountId: p.cashAccountId,
          txCurrency: p.currency,
          txDebit: netCashTx.toFixed(scale),
          txCredit: "0",
          fxRate: p.settlementFxRate,
          fxRateType: p.settlementFxType,
          fxRateSource: p.settlementFxSource,
          fxRateDate: p.settlementFxDate,
          baseDebit: netCashTx
            .mul(settleFx)
            .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP)
            .toFixed(scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
        if (whtTx.gt(0)) {
          // Mirror production SettlementPosted inbound (contracts posting-plan): the withheld
          // amount is a receivable from the government (WHT_RECEIVABLE debit) so the entry
          // stays balanced when a customer pays net of WHT.
          lines.push({
            accountId: accounts.WHT_RECEIVABLE,
            txCurrency: p.currency,
            txDebit: whtTx.toFixed(scale),
            txCredit: "0",
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: p.settlementFxSource,
            fxRateDate: p.settlementFxDate,
            baseDebit: whtTx
              .mul(settleFx)
              .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP)
              .toFixed(scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });
        }
        lines.push({
          accountId: accounts.AR_CONTROL,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: totalAllocTx.toFixed(scale),
          fxRate: p.currency === funcCcy ? "1" : totalBookedBase.div(totalAllocTx).toFixed(10),
          fxRateType: p.settlementFxType,
          fxRateSource: "booking",
          fxRateDate: p.settlementFxDate,
          baseDebit: "0",
          baseCredit: totalBookedBase.toFixed(scale),
          isFunctionalAdjustment: false,
        });
      }
      if (totalFxNet.gt(0)) {
        lines.push({
          accountId: accounts.FX_GAIN_REALIZED,
          txCurrency: funcCcy,
          txDebit: "0",
          txCredit: totalFxNet.toFixed(scale),
          fxRate: "1",
          fxRateType: "identity" as const,
          fxRateSource: "system",
          fxRateDate: event.accountingDate,
          baseDebit: "0",
          baseCredit: totalFxNet.toFixed(scale),
          isFunctionalAdjustment: false,
        });
      } else if (totalFxNet.lt(0)) {
        lines.push({
          accountId: accounts.FX_LOSS_REALIZED,
          txCurrency: funcCcy,
          txDebit: totalFxNet.abs().toFixed(scale),
          txCredit: "0",
          fxRate: "1",
          fxRateType: "identity" as const,
          fxRateSource: "system",
          fxRateDate: event.accountingDate,
          baseDebit: totalFxNet.abs().toFixed(scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
      }
      return { ...baseHeader, lines };
    }

    if (event.eventType === "BankTransactionPosted") {
      // Delegate to the shared contracts engine (fee split / clearing lot / FX logic).
      return buildPostingPlanEngine(event, accounts, fx, { sourceModule: "pack.stub" });
    }

    throw new Error(`Unexpected event ${event.eventType}`);
  },
  formatters: {
    formatLegalDate: (d) => d,
    formatAmountInWords: (a, c) => `${c} ${a}`,
  },
  statutoryReports: [],
};

type MirrorLine = {
  account_id: string;
  tx_debit: string;
  tx_credit: string;
  base_debit: string;
  base_credit: string;
};

/** Canonical sorted keys for offsetting-reversal line comparisons. */
const mirrorKeys = (lines: readonly MirrorLine[]): string[] =>
  lines
    .map((l) => `${l.account_id}|${l.tx_debit}|${l.tx_credit}|${l.base_debit}|${l.base_credit}`)
    .sort();

/** The same lines with transaction/base debits and credits swapped (what a reversal posts). */
const swapDebitsCredits = (lines: readonly MirrorLine[]) =>
  lines.map((l) => ({
    ...l,
    tx_debit: l.tx_credit,
    tx_credit: l.tx_debit,
    base_debit: l.base_credit,
    base_credit: l.base_debit,
  }));

describe("PostingOrchestrator, Bulk Approve, Locked-Period Edit & Correct, DbMcpGateway & Watchdog", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const blobDir = join(tmpdir(), `zeroerp-rt-blob-${Date.now()}`);

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  let expAcctId = "";
  let vendorId = "";
  let pNovId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`rt-${orgId.slice(-12)}`}, 'Runtime Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Runtime Entity', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.stub')
    `.execute(migratorDb.db);

    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const seeded = await rt.accounts.seedCoa(tx, {
        orgId,
        entityId,
        plan: stubPack.coaTemplate(),
        isVatRegistered: false,
      });
      expAcctId = seeded["5210"]!;
      const pNov = await rt.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-11",
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      });
      pNovId = pNov.id;
      await rt.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-12",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
      });
      const v = await rt.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Cloud Provider",
        taxId: "0105560000018",
        bankCode: "004",
        bankAccountNo: "1234567890",
      });
      vendorId = v.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("concurrent approve yields 1 success + 1 DraftConflictError, same Idempotency-Key replays cached 200", async () => {
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });

    const draft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expAcctId,
        docDate: "2026-11-15",
        currency: "THB",
        amount: "1000.00",
        description: "November Cloud Bill",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    expect(draft.riskTier).toBe("routine");

    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };
    const [r1, r2] = await Promise.allSettled([
      rt.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: draft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: draft.contentSha256.slice(0, 12), // tests 12-hex compact prefix too
        actor,
        correlationId: "corr-1",
        idempotencyKey: "idem-approve-1",
      }),
      rt.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: draft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: draft.contentSha256,
        actor,
        correlationId: "corr-2",
        idempotencyKey: "idem-approve-2",
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(DraftConflictError);

    const winner = (
      fulfilled[0] as PromiseFulfilledResult<{
        documentId: string;
        journalEntryId: string;
        docNumber: string;
      }>
    ).value;
    const winningKey = r1.status === "fulfilled" ? "idem-approve-1" : "idem-approve-2";

    // Same Idempotency-Key replays cached result cleanly
    const replay = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: draft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: draft.contentSha256,
      actor,
      correlationId: "corr-replay",
      idempotencyKey: winningKey,
    });
    expect(replay).toEqual(winner);

    // Lock November period and run "Edit & Correct" ($1,000 -> $100) -> lands in open Dec period as prior_period_amendment
    await runInOrgTx(zdb.db, orgId, (tx) =>
      rt.periods.transitionStatus(tx, {
        entityId,
        periodId: pNovId,
        nextStatus: "locked",
        actorUserId: userId,
      }),
    );

    const corrected = await rt.orchestrator.editAndCorrectDocument({
      orgId,
      entityId,
      originalDocumentId: winner.documentId,
      correctedAmountTx: "100.00",
      reason: "Miskeyed zero",
      actor,
      correlationId: "corr-edit",
    });
    expect(corrected.effectiveDate).toBe("2026-12-01");
    expect(corrected.taxReportingAction).toBe("prior_period_amendment");

    // Integrity Watchdog passes with 0.00 AP variance
    const audit = await rt.watchdog.verifyEntity(orgId, entityId);
    expect(audit.ok).toBe(true);
    expect(audit.apVariance).toBe("0.00");

    // Edit & Correct posts an exact offsetting reversal: header fields + mirror lines
    const [corrEntry, corrRevLines, corrOrigLines] = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const entry = await tx
        .selectFrom("ledger.journal_entries")
        .selectAll()
        .where("id", "=", corrected.reversalJournalEntryId)
        .executeTakeFirstOrThrow();
      const revLines = await tx
        .selectFrom("ledger.journal_lines")
        .selectAll()
        .where("entry_id", "=", corrected.reversalJournalEntryId)
        .execute();
      const origLines = await tx
        .selectFrom("ledger.journal_lines")
        .selectAll()
        .where("entry_id", "=", winner.journalEntryId)
        .execute();
      return [entry, revLines, origLines] as const;
    });
    expect(corrEntry.entry_type).toBe("reversal");
    expect(corrEntry.reverses_entry_id).toBe(winner.journalEntryId);
    expect(corrEntry.source_module).toBe("core.invoicing");
    expect(corrEntry.source_type).toBe("EntryReversed");
    expect(corrEntry.entry_date).toBe("2026-12-01");
    expect(corrEntry.trace_id).toBe("corr-edit");
    expect(mirrorKeys(corrRevLines)).toEqual(mirrorKeys(swapDebitsCredits(corrOrigLines)));
  });

  test("bulkApproveDrafts rejects needs_attention drafts server-side and DbMcpGateway masks PII", async () => {
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });

    const flagged = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expAcctId,
        docDate: "2026-12-05",
        currency: "THB",
        amount: "250.00",
      },
      sourceActor: "system_worker",
      actorId: "ocr",
      sourceChannel: "telegram",
      confidence: 0.62,
    });
    expect(flagged.riskTier).toBe("needs_attention");

    await expect(
      rt.orchestrator.bulkApproveDrafts({
        orgId,
        entityId,
        items: [{ draftId: flagged.id, expectedVersion: 1, contentSha256: flagged.contentSha256 }],
        actor: { type: "human", userId, authSurface: "web_cookie" },
        correlationId: "bulk-1",
      }),
    ).rejects.toThrow(/BULK_NEEDS_ATTENTION_FORBIDDEN/);

    // DbMcpGateway masks Thai Tax ID and bank account number on searchContacts
    const mcpGw = rt.createMcpGateway(orgId, entityId, "key-test");
    const contacts = await mcpGw.searchContacts({ query: "Cloud", limit: 10 });
    expect(contacts).toHaveLength(1);
    expect(contacts[0]?.taxIdMasked).toBe("*********0018");
    expect(contacts[0]?.bankAccountLast4).toBe("****7890");
  });

  test("postSettlement enforces per-allocation WHT, cash conservation, domain_events emission, and Watchdog handles Month 1 + Month 2 + vendor tax invoices", async () => {
    const org2 = newUuidV7();
    const ent2 = newUuidV7();
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${org2}, ${`rt2-${org2.slice(-12)}`}, 'Runtime Org 2')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
      VALUES (${ent2}, ${org2}, 'Runtime Entity 2', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.stub', '00000')
    `.execute(migratorDb.db);

    let ent2Exp = "";
    let ent2Rev = "";
    let ent2Cash = "";
    let ent2Vendor = "";
    let ent2Cust = "";

    await runInOrgTx(zdb.db, org2, async (tx) => {
      const seeded = await rt.accounts.seedCoa(tx, {
        orgId: org2,
        entityId: ent2,
        plan: stubPack.coaTemplate(),
        isVatRegistered: true,
      });
      ent2Exp = seeded["5210"]!;
      ent2Rev = seeded["4100"]!;
      ent2Cash = seeded["1110"]!;

      await rt.taxRegistrations.addRegistration(tx, {
        orgId: org2,
        entityId: ent2,
        taxRegime: "vat_registered",
        effectiveFrom: "2026-01-01",
      });
      await rt.periods.createPeriod(tx, {
        orgId: org2,
        entityId: ent2,
        name: "2026-11",
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      });
      await rt.periods.createPeriod(tx, {
        orgId: org2,
        entityId: ent2,
        name: "2026-12",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
      });
      ent2Vendor = (
        await rt.contacts.createContact(tx, {
          orgId: org2,
          entityId: ent2,
          contactType: "vendor",
          legalType: "corporate",
          name: "Mixed Vendor Co.",
          taxId: "0105560000018",
        })
      ).id;
      ent2Cust = (
        await rt.contacts.createContact(tx, {
          orgId: org2,
          entityId: ent2,
          contactType: "customer",
          legalType: "corporate",
          name: "VAT Customer Co.",
          taxId: "0105561111111",
        })
      ).id;
    });

    // Month 1 (2026-11) & Month 2 (2026-12) accrual VAT invoices issue statutory tax_invoices across 2 periods
    for (const [m, date] of [
      ["m1", "2026-11-15"],
      ["m2", "2026-12-10"],
    ] as const) {
      const d = await rt.drafts.createDraft(zdb.db, {
        orgId: org2,
        entityId: ent2,
        moduleId: "core.invoicing",
        kind: "core.invoice",
        payload: {
          contactId: ent2Cust,
          accountId: ent2Rev,
          docDate: date,
          currency: "THB",
          amount: "1000.00",
          taxPoint: "accrual",
          description: `Goods sale ${m}`,
        },
        sourceActor: "human",
        actorId: userId,
        sourceChannel: "web",
      });
      await rt.orchestrator.approveAndPostDraft({
        orgId: org2,
        entityId: ent2,
        draftId: d.id,
        expectedVersion: 1,
        contentSha256OrPrefix: d.contentSha256,
        actor,
        correlationId: `inv-${m}`,
      });
    }

    // Two bills: 0%-goods (no whtIncomeType) + 3%-services (10,000 + 7% VAT = 10,700)
    const goodsDraft = await rt.drafts.createDraft(zdb.db, {
      orgId: org2,
      entityId: ent2,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: ent2Vendor,
        accountId: ent2Exp,
        docDate: "2026-12-05",
        currency: "THB",
        amount: "5000.00",
        description: "Office Goods (0% WHT)",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const goodsBill = await rt.orchestrator.approveAndPostDraft({
      orgId: org2,
      entityId: ent2,
      draftId: goodsDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: goodsDraft.contentSha256,
      actor,
      correlationId: "goods-bill",
    });

    const svcDraft = await rt.drafts.createDraft(zdb.db, {
      orgId: org2,
      entityId: ent2,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: ent2Vendor,
        accountId: ent2Exp,
        docDate: "2026-12-06",
        currency: "THB",
        amount: "10000.00",
        whtIncomeType: "service_professional",
        description: "Consulting Services (3% WHT)",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const svcBill = await rt.orchestrator.approveAndPostDraft({
      orgId: org2,
      entityId: ent2,
      draftId: svcDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: svcDraft.contentSha256,
      actor,
      correlationId: "svc-bill",
    });

    // Attach an inbound vendor tax invoice to goodsBill -> MUST NOT cause Watchdog sequence gap!
    await runInOrgTx(zdb.db, org2, (tx) =>
      rt.documents.attachVendorTaxInvoice(tx, {
        orgId: org2,
        entityId: ent2,
        documentId: goodsBill.documentId!,
        vendorTaxInvoiceNo: "VND-TIV-999",
        claimDate: "2026-12-07",
        inputVatBase: "350.00",
        taxableBaseBaseCcy: "5000.00",
        packId: "pack.stub",
        packVersion: "1.0.0",
      }),
    );

    // Pre-VAT 3% WHT matcher matches svcBill (subtotal 10,000 + 700 VAT = 10,700 - 300 WHT = 10,400 net)
    const pureMatch = matchPreVatWhtAmount({
      amountTx: "10400.00",
      openBalanceTx: "10700.00",
      subtotalTx: "10000.00",
      whtMatchRates: ["0.01", "0.02", "0.03", "0.05"],
    });
    expect(pureMatch).toEqual({ matched: true, impliedWhtTx: "300.00" });

    const candidates = await rt.openDocumentMatcher.findCandidateMatches({
      orgId: org2,
      entityId: ent2,
      amount: "10400.00",
      currency: "THB",
      slipDate: "2026-12-08",
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.documentId).toBe(svcBill.documentId);
    expect(candidates[0]?.docType).toBe("bill");
    expect(candidates[0]?.contactId).toBe(ent2Vendor);
    expect(candidates[0]?.impliedWhtTx).toBe("300.00");

    // Cash conservation violation rejected
    await expect(
      rt.orchestrator.postSettlement({
        orgId: org2,
        entityId: ent2,
        direction: "outbound",
        contactId: ent2Vendor,
        paymentDate: "2026-12-12",
        currency: "THB",
        grossAmountTx: "16050.00",
        bankFeeTx: "0.00",
        whtDeductedTx: "300.00",
        netCashTx: "16000.00",
        cashAccountId: ent2Cash,
        allocations: [
          { documentId: goodsBill.documentId!, allocatedDocCcy: "5350.00" },
          { documentId: svcBill.documentId!, allocatedDocCcy: "10700.00" },
        ],
        actor,
        correlationId: "bad-cash",
      }),
    ).rejects.toThrow(/SETTLEMENT_CASH_CONSERVATION_FAILED/);

    // Valid mixed settlement attributes 300.00 WHT exclusively to svcBill (0% goods gets 0 WHT)
    const settled = await rt.orchestrator.postSettlement({
      orgId: org2,
      entityId: ent2,
      direction: "outbound",
      contactId: ent2Vendor,
      paymentDate: "2026-12-12",
      currency: "THB",
      grossAmountTx: "16050.00",
      bankFeeTx: "0.00",
      whtDeductedTx: "300.00",
      netCashTx: "15750.00",
      cashAccountId: ent2Cash,
      allocations: [
        { documentId: goodsBill.documentId!, allocatedDocCcy: "5350.00" },
        { documentId: svcBill.documentId!, allocatedDocCcy: "10700.00" },
      ],
      actor,
      correlationId: "mixed-settle",
    });
    expect(settled.taxDocumentIds).toHaveLength(1);
    expect(settled.cashJournalLineId).toBeTruthy();

    // Verify WHT certificate linked strictly to svcBill & ops.domain_events SettlementPosted persisted
    const [whtDoc, domainEvt] = await runInOrgTx(zdb.db, org2, async (tx) => {
      const td = await tx
        .selectFrom("ops.tax_documents")
        .select(["commercial_document_id", "doc_type"])
        .where("id", "=", settled.taxDocumentIds![0]!)
        .executeTakeFirstOrThrow();
      const evt = await tx
        .selectFrom("ops.domain_events")
        .select(["event_type"])
        .where("entity_id", "=", ent2)
        .where("event_type", "=", "SettlementPosted")
        .executeTakeFirst();
      return [td, evt] as const;
    });
    expect(whtDoc.doc_type).toBe("wht_certificate");
    expect(whtDoc.commercial_document_id).toBe(svcBill.documentId!);
    expect(domainEvt?.event_type).toBe("SettlementPosted");

    // Field-level guard on the deduped WHT payable tax line (Rung-2 shared-base contract):
    // all ten shared fields must land on the row linked to the issued certificate.
    const payableLines = await runInOrgTx(zdb.db, org2, (tx) =>
      tx
        .selectFrom("ops.document_tax_lines")
        .selectAll()
        .where("payment_id", "=", settled.paymentId)
        .where("tax_type", "=", "wht_payable")
        .execute(),
    );
    expect(payableLines).toHaveLength(1);
    const payable = payableLines[0]!;
    expect(payable.document_id).toBe(svcBill.documentId!);
    expect(payable.tax_document_id).toBe(settled.taxDocumentIds![0]!);
    expect(payable.tax_rate).toBe("0.030000");
    expect(payable.taxable_base_tx).toBe("10000.000000");
    expect(payable.tax_amount_tx).toBe("300.000000");
    expect(payable.taxable_base_base_ccy).toBe("10000.000000");
    expect(payable.tax_amount_base_ccy).toBe("300.000000");
    expect(payable.wht_income_type).toBe("service_professional");
    expect(payable.pnd_form).toBe("pnd53");
    expect(payable.pack_id).toBe("pack.stub");
    expect(payable.pack_version).toBe("1.0.0");
    expect(payable.tax_point_date).toBe("2026-12-12");
    expect(payable.tax_month).toBe("2026-12");

    // IntegrityWatchdogService passes Month-1 + Month-2 sequences + inbound vendor tax invoice + 0.00 AR/AP variance!
    const report = await rt.watchdog.verifyEntity(org2, ent2);
    expect(report.sequenceGaps).toEqual([]);
    expect(report.arVariance).toBe("0.00");
    expect(report.apVariance).toBe("0.00");
    expect(report.ok).toBe(true);
  });

  test("postSettlement inbound WHT records a wht_receivable tax line with NULL tax_document_id and issues no certificate", async () => {
    const org3 = newUuidV7();
    const ent3 = newUuidV7();
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${org3}, ${`rt3-${org3.slice(-12)}`}, 'Runtime Org 3')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
      VALUES (${ent3}, ${org3}, 'Runtime Entity 3', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.stub', '00000')
    `.execute(migratorDb.db);

    let ent3Rev = "";
    let ent3Cash = "";
    let ent3Cust = "";
    await runInOrgTx(zdb.db, org3, async (tx) => {
      const seeded = await rt.accounts.seedCoa(tx, {
        orgId: org3,
        entityId: ent3,
        plan: stubPack.coaTemplate(),
        isVatRegistered: false,
      });
      ent3Rev = seeded["4100"]!;
      ent3Cash = seeded["1110"]!;
      await rt.periods.createPeriod(tx, {
        orgId: org3,
        entityId: ent3,
        name: "2026-12",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
      });
      ent3Cust = (
        await rt.contacts.createContact(tx, {
          orgId: org3,
          entityId: ent3,
          contactType: "customer",
          legalType: "corporate",
          name: "Withholding Customer Co.",
          taxId: "0105562222222",
        })
      ).id;
    });

    // Non-VAT entity -> invoice posts with tax_total_tx 0.00, so the full allocation is pre-VAT base.
    const invDraft = await rt.drafts.createDraft(zdb.db, {
      orgId: org3,
      entityId: ent3,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      payload: {
        contactId: ent3Cust,
        accountId: ent3Rev,
        docDate: "2026-12-05",
        currency: "THB",
        amount: "1000.00",
        description: "Consulting invoice (customer withholds 3%)",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const inv = await rt.orchestrator.approveAndPostDraft({
      orgId: org3,
      entityId: ent3,
      draftId: invDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: invDraft.contentSha256,
      actor,
      correlationId: "inbound-wht-inv",
    });

    // Customer pays 970.00 cash and remits 30.00 WHT: inbound settlement, explicit per-alloc WHT.
    const settled = await rt.orchestrator.postSettlement({
      orgId: org3,
      entityId: ent3,
      direction: "inbound",
      contactId: ent3Cust,
      paymentDate: "2026-12-12",
      currency: "THB",
      grossAmountTx: "1000.00",
      bankFeeTx: "0.00",
      whtDeductedTx: "30.00",
      netCashTx: "970.00",
      cashAccountId: ent3Cash,
      allocations: [
        {
          documentId: inv.documentId!,
          allocatedDocCcy: "1000.00",
          whtDeductedTx: "30.00",
          whtIncomeType: "service_professional",
        },
      ],
      actor,
      correlationId: "inbound-wht-settle",
    });

    // Receivable branch issues no statutory certificate (unlike the outbound wht_payable branch).
    expect(settled.taxDocumentIds).toBeUndefined();
    expect(settled.cashJournalLineId).toBeTruthy();

    // Field-level guard on the deduped WHT receivable tax line: the ten shared fields must
    // match the payable branch contract field-for-field; only tax_document_id/tax_type differ.
    const receivableLines = await runInOrgTx(zdb.db, org3, (tx) =>
      tx
        .selectFrom("ops.document_tax_lines")
        .selectAll()
        .where("payment_id", "=", settled.paymentId)
        .where("tax_type", "=", "wht_receivable")
        .execute(),
    );
    expect(receivableLines).toHaveLength(1);
    const receivable = receivableLines[0]!;
    expect(receivable.document_id).toBe(inv.documentId!);
    expect(receivable.tax_document_id).toBeNull();
    expect(receivable.tax_rate).toBe("0.030000");
    expect(receivable.taxable_base_tx).toBe("1000.000000");
    expect(receivable.tax_amount_tx).toBe("30.000000");
    expect(receivable.taxable_base_base_ccy).toBe("1000.000000");
    expect(receivable.tax_amount_base_ccy).toBe("30.000000");
    expect(receivable.wht_income_type).toBe("service_professional");
    expect(receivable.pnd_form).toBe("pnd53");
    expect(receivable.pack_id).toBe("pack.stub");
    expect(receivable.pack_version).toBe("1.0.0");
    expect(receivable.tax_point_date).toBe("2026-12-12");
    expect(receivable.tax_month).toBe("2026-12");

    // The payment row itself links to the settled invoice and decrements its open balance.
    const [allocRow, invRow] = await runInOrgTx(zdb.db, org3, async (tx) => {
      const alloc = await tx
        .selectFrom("ops.payment_allocations")
        .select(["document_id", "tax_document_id"])
        .where("payment_id", "=", settled.paymentId)
        .executeTakeFirstOrThrow();
      const doc = await tx
        .selectFrom("ops.commercial_documents")
        .select(["open_balance_tx"])
        .where("id", "=", inv.documentId!)
        .executeTakeFirstOrThrow();
      return [alloc, doc] as const;
    });
    expect(allocRow.document_id).toBe(inv.documentId!);
    expect(allocRow.tax_document_id).toBeNull();
    expect(invRow.open_balance_tx).toBe("0.000000");
  });

  test("voidDocument posts an offsetting reversal mirror entry, links it to the voided document, and rejects double-void", async () => {
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    const draft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expAcctId,
        docDate: "2026-12-15",
        currency: "THB",
        amount: "750.00",
        description: "Duplicate bill to void",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const posted = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: draft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: draft.contentSha256,
      actor,
      correlationId: "corr-void-pre",
    });

    const voided = await rt.orchestrator.voidDocument({
      orgId,
      entityId,
      documentId: posted.documentId!,
      reason: "Posted twice by mistake",
      actor,
      correlationId: "corr-void",
    });

    const [doc, voidEntry, voidRevLines, voidOrigLines] = await runInOrgTx(
      zdb.db,
      orgId,
      async (tx) => {
        const d = await tx
          .selectFrom("ops.commercial_documents")
          .select(["status", "reversal_journal_entry_id", "tax_date"])
          .where("id", "=", posted.documentId!)
          .executeTakeFirstOrThrow();
        const entry = await tx
          .selectFrom("ledger.journal_entries")
          .selectAll()
          .where("id", "=", voided.reversalJournalEntryId)
          .executeTakeFirstOrThrow();
        const revLines = await tx
          .selectFrom("ledger.journal_lines")
          .selectAll()
          .where("entry_id", "=", voided.reversalJournalEntryId)
          .execute();
        const origLines = await tx
          .selectFrom("ledger.journal_lines")
          .selectAll()
          .where("entry_id", "=", posted.journalEntryId)
          .execute();
        return [d, entry, revLines, origLines] as const;
      },
    );

    // Open December period -> reversal lands on the document's tax date, normal reporting
    expect(voided.effectiveDate).toBe("2026-12-15");
    expect(voided.effectiveDate).toBe(doc.tax_date);
    expect(voided.taxReportingAction).toBe("normal");

    // Document marked voided and linked to the reversal entry
    expect(doc.status).toBe("voided");
    expect(doc.reversal_journal_entry_id).toBe(voided.reversalJournalEntryId);

    // Reversal header fields match the shared postOffsettingReversal contract
    expect(voidEntry.entry_type).toBe("reversal");
    expect(voidEntry.reverses_entry_id).toBe(posted.journalEntryId);
    expect(voidEntry.source_module).toBe("core.invoicing");
    expect(voidEntry.source_type).toBe("EntryReversed");
    expect(voidEntry.entry_date).toBe("2026-12-15");
    expect(voidEntry.trace_id).toBe("corr-void");

    // Reversal lines are the exact offsetting mirror of the original lines
    expect(mirrorKeys(voidRevLines)).toEqual(mirrorKeys(swapDebitsCredits(voidOrigLines)));

    // Voiding an already-voided document is rejected
    await expect(
      rt.orchestrator.voidDocument({
        orgId,
        entityId,
        documentId: posted.documentId!,
        reason: "Again",
        actor,
        correlationId: "corr-void-2",
      }),
    ).rejects.toThrow(/DOCUMENT_ALREADY_VOIDED/);
  });

  test("insertDomainEvent persists the full ops.domain_events row shape (single-source domain-event insert)", async () => {
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };
    const eventId = newUuidV7();
    const payload = {
      reversesEntryId: newUuidV7(),
      reason: "unit-test payload",
      orchestratorAuthorized: true,
    };

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await insertDomainEvent(tx, {
        id: eventId,
        orgId,
        entityId,
        eventType: "EntryReversed",
        accountingDate: "2026-12-29",
        actor,
        correlationId: "corr-domain-event-shape",
        idempotencyKey: `domain-event-shape:${eventId}`,
        payload,
      });
    });

    const row = await runInOrgTx(zdb.db, orgId, async (tx) =>
      tx
        .selectFrom("ops.domain_events")
        .selectAll()
        .where("id", "=", eventId)
        .executeTakeFirstOrThrow(),
    );
    expect(row.org_id).toBe(orgId);
    expect(row.entity_id).toBe(entityId);
    expect(row.event_type).toBe("EntryReversed");
    expect(row.schema_version).toBe(1);
    expect(row.accounting_date).toBe("2026-12-29");
    expect(row.actor_jsonb).toEqual(actor);
    expect(row.correlation_id).toBe("corr-domain-event-shape");
    expect(row.idempotency_key).toBe(`domain-event-shape:${eventId}`);
    expect(row.payload_jsonb).toEqual(payload);
  });

  test("editAndCorrectDocument moves a soft_closed-period correction into the earliest open period as prior_period_amendment", async () => {
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    // Open Jan 2027 so the soft_closed Dec correction has a landing period.
    await runInOrgTx(zdb.db, orgId, (tx) =>
      rt.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2027-01",
        startDate: "2027-01-01",
        endDate: "2027-01-31",
      }),
    );

    // Post a December bill while the Dec period is still open.
    const draft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expAcctId,
        docDate: "2026-12-15",
        currency: "THB",
        amount: "400.00",
        description: "Soft-closed correction bill",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const posted = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: draft.id,
      expectedVersion: draft.version,
      contentSha256OrPrefix: draft.contentSha256,
      actor,
      correlationId: "corr-softcorr-pre",
    });

    // Soft-close December: Edit & Correct must still move to the earliest open period
    // (its predicate is `!== "open"`, unlike the reversal flows' `=== "locked"`).
    const pDecId = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const row = await tx
        .selectFrom("ledger.fiscal_periods")
        .select("id")
        .where("entity_id", "=", entityId)
        .where("start_date", "=", "2026-12-01")
        .executeTakeFirstOrThrow();
      return row.id;
    });
    await runInOrgTx(zdb.db, orgId, (tx) =>
      rt.periods.transitionStatus(tx, {
        entityId,
        periodId: pDecId,
        nextStatus: "soft_closed",
        actorUserId: userId,
      }),
    );

    const corrected = await rt.orchestrator.editAndCorrectDocument({
      orgId,
      entityId,
      originalDocumentId: posted.documentId!,
      correctedAmountTx: "400.00",
      reason: "soft_closed must move the correction like locked",
      actor,
      correlationId: "corr-softcorr",
    });
    expect(corrected.effectiveDate).toBe("2027-01-01");
    expect(corrected.taxReportingAction).toBe("prior_period_amendment");
  });

  test("editAndCorrectDocument marks the original superseded and links the replacement (field-level rows produced by the shared reversal+mark sequence)", async () => {
    const org4 = newUuidV7();
    const ent4 = newUuidV7();
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${org4}, ${`rt4-${org4.slice(-12)}`}, 'Runtime Org 4')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${ent4}, ${org4}, 'Runtime Entity 4', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.stub')
    `.execute(migratorDb.db);

    let expAcct4 = "";
    let vendor4 = "";
    let pMarId = "";
    await runInOrgTx(zdb.db, org4, async (tx) => {
      const seeded = await rt.accounts.seedCoa(tx, {
        orgId: org4,
        entityId: ent4,
        plan: stubPack.coaTemplate(),
        isVatRegistered: false,
      });
      expAcct4 = seeded["5210"]!;
      const pMar = await rt.periods.createPeriod(tx, {
        orgId: org4,
        entityId: ent4,
        name: "2027-03",
        startDate: "2027-03-01",
        endDate: "2027-03-31",
      });
      pMarId = pMar.id;
      await rt.periods.createPeriod(tx, {
        orgId: org4,
        entityId: ent4,
        name: "2027-04",
        startDate: "2027-04-01",
        endDate: "2027-04-30",
      });
      vendor4 = (
        await rt.contacts.createContact(tx, {
          orgId: org4,
          entityId: ent4,
          contactType: "vendor",
          legalType: "corporate",
          name: "Supersede Check Vendor",
          taxId: "0105560000021",
        })
      ).id;
    });

    // Post a March bill while March is open, then lock March so the correction
    // must land in the open April period as prior_period_amendment.
    const billDraft = await rt.drafts.createDraft(zdb.db, {
      orgId: org4,
      entityId: ent4,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendor4,
        accountId: expAcct4,
        docDate: "2027-03-10",
        currency: "THB",
        amount: "800.00",
        description: "Supersede field-level bill",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const postedBill = await rt.orchestrator.approveAndPostDraft({
      orgId: org4,
      entityId: ent4,
      draftId: billDraft.id,
      expectedVersion: billDraft.version,
      contentSha256OrPrefix: billDraft.contentSha256,
      actor,
      correlationId: "corr-revmark-pre",
    });

    await runInOrgTx(zdb.db, org4, (tx) =>
      rt.periods.transitionStatus(tx, {
        entityId: ent4,
        periodId: pMarId,
        nextStatus: "locked",
        actorUserId: userId,
      }),
    );

    const corrected = await rt.orchestrator.editAndCorrectDocument({
      orgId: org4,
      entityId: ent4,
      originalDocumentId: postedBill.documentId!,
      correctedAmountTx: "750.00",
      reason: "field-level supersede check",
      actor,
      correlationId: "corr-revmark",
    });
    expect(corrected.effectiveDate).toBe("2027-04-01");
    expect(corrected.taxReportingAction).toBe("prior_period_amendment");

    // Field-level assertions on the rows produced by the shared
    // reverseAndMarkOriginal sequence: the original is marked superseded,
    // zeroed out, and linked to the reversal; the replacement is linked back
    // via supersedes_document_id and carries the prior_period_amendment tag.
    const [origRow, replRow, revEntry, replEntry, revLines, origLines] = await runInOrgTx(
      zdb.db,
      org4,
      async (tx) => {
        const o = await tx
          .selectFrom("ops.commercial_documents")
          .select(["status", "reversal_journal_entry_id", "open_balance_tx", "open_balance_base"])
          .where("id", "=", postedBill.documentId!)
          .executeTakeFirstOrThrow();
        const r = await tx
          .selectFrom("ops.commercial_documents")
          .select(["status", "supersedes_document_id", "tax_reporting_action", "journal_entry_id"])
          .where("id", "=", corrected.replacementDocumentId)
          .executeTakeFirstOrThrow();
        const re = await tx
          .selectFrom("ledger.journal_entries")
          .selectAll()
          .where("id", "=", corrected.reversalJournalEntryId)
          .executeTakeFirstOrThrow();
        const pe = await tx
          .selectFrom("ledger.journal_entries")
          .selectAll()
          .where("id", "=", corrected.replacementJournalEntryId)
          .executeTakeFirstOrThrow();
        const rl = await tx
          .selectFrom("ledger.journal_lines")
          .selectAll()
          .where("entry_id", "=", corrected.reversalJournalEntryId)
          .execute();
        const ol = await tx
          .selectFrom("ledger.journal_lines")
          .selectAll()
          .where("entry_id", "=", postedBill.journalEntryId)
          .execute();
        return [o, r, re, pe, rl, ol] as const;
      },
    );

    // Step C (status: "superseded") landed on the original document row.
    expect(origRow.status).toBe("superseded");
    expect(origRow.reversal_journal_entry_id).toBe(corrected.reversalJournalEntryId);
    expect(origRow.open_balance_tx).toBe("0.000000");
    expect(origRow.open_balance_base).toBe("0.000000");

    // Step A's taxReportingAction tag landed on the replacement document row.
    expect(replRow.status).toBe("posted");
    expect(replRow.supersedes_document_id).toBe(postedBill.documentId!);
    expect(replRow.tax_reporting_action).toBe("prior_period_amendment");
    expect(replRow.journal_entry_id).toBe(corrected.replacementJournalEntryId);

    // Step B's reversal entry header matches the shared postOffsettingReversal contract.
    expect(revEntry.entry_type).toBe("reversal");
    expect(revEntry.reverses_entry_id).toBe(postedBill.journalEntryId);
    expect(revEntry.source_module).toBe("core.invoicing");
    expect(revEntry.source_type).toBe("EntryReversed");
    expect(revEntry.entry_date).toBe("2027-04-01");
    expect(revEntry.trace_id).toBe("corr-revmark");

    // The replacement entry posted as a standard PurchaseBillPosted in April.
    expect(replEntry.entry_type).toBe("standard");
    expect(replEntry.source_type).toBe("PurchaseBillPosted");
    expect(replEntry.entry_date).toBe("2027-04-01");

    // Reversal lines are the exact offsetting mirror of the original lines.
    expect(mirrorKeys(revLines)).toEqual(mirrorKeys(swapDebitsCredits(origLines)));
  });

  test("all four reversal/correction flows throw NO_OPEN_FISCAL_PERIOD with their per-site messages when no open period exists on/after the original date", async () => {
    const org3 = newUuidV7();
    const ent3 = newUuidV7();
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${org3}, ${`rt3-${org3.slice(-12)}`}, 'Runtime Org 3')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${ent3}, ${org3}, 'Runtime Entity 3', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.stub')
    `.execute(migratorDb.db);

    let expAcct3 = "";
    let vendor3 = "";
    let pFebId = "";
    await runInOrgTx(zdb.db, org3, async (tx) => {
      const seeded = await rt.accounts.seedCoa(tx, {
        orgId: org3,
        entityId: ent3,
        plan: stubPack.coaTemplate(),
        isVatRegistered: false,
      });
      expAcct3 = seeded["5210"]!;
      const pFeb = await rt.periods.createPeriod(tx, {
        orgId: org3,
        entityId: ent3,
        name: "2027-02",
        startDate: "2027-02-01",
        endDate: "2027-02-28",
      });
      pFebId = pFeb.id;
      vendor3 = (
        await rt.contacts.createContact(tx, {
          orgId: org3,
          entityId: ent3,
          contactType: "vendor",
          legalType: "corporate",
          name: "No-Open Period Vendor",
          taxId: "0105560000019",
        })
      ).id;
    });
    expect(pFebId).toBeTruthy();

    // Bank account first: its GL account hosts the payment's cash leg and the bank transfer.
    // Zero opening balance keeps createBankAccount off the opening-balance entry path
    // (the stub CoA has no OPENING_BALANCE_EQUITY role).
    const kbank3 = await rt.bankReconciliation.createBankAccount({
      orgId: org3,
      entityId: ent3,
      name: "No-Open KBank THB",
      institutionCode: "KBANK",
      currency: "THB",
      openingBalanceTx: "0.00",
      openingBalanceDate: "2027-02-01",
      actor,
      correlationId: "corr-noopen-bank",
    });

    // Post a bill, settle it with a payment, and post a bank transfer while Feb 2027 is open.
    const billDraft = await rt.drafts.createDraft(zdb.db, {
      orgId: org3,
      entityId: ent3,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendor3,
        accountId: expAcct3,
        docDate: "2027-02-15",
        currency: "THB",
        amount: "900.00",
        description: "No-open-period bill",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const postedBill = await rt.orchestrator.approveAndPostDraft({
      orgId: org3,
      entityId: ent3,
      draftId: billDraft.id,
      expectedVersion: billDraft.version,
      contentSha256OrPrefix: billDraft.contentSha256,
      actor,
      correlationId: "corr-noopen-bill",
    });

    const payDraft = await rt.drafts.createDraft(zdb.db, {
      orgId: org3,
      entityId: ent3,
      moduleId: "core.settlements",
      kind: "core.payment",
      payload: {
        direction: "outbound",
        contactId: vendor3,
        paymentDate: "2027-02-20",
        docDate: "2027-02-20",
        currency: "THB",
        grossAmountTx: "900.00",
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: "900.00",
        cashAccountId: kbank3.glAccountId,
        allocations: [{ documentId: postedBill.documentId!, allocatedDocCcy: "900.00" }],
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const approvedPay = await rt.orchestrator.approveAndPostDraft({
      orgId: org3,
      entityId: ent3,
      draftId: payDraft.id,
      expectedVersion: payDraft.version,
      contentSha256OrPrefix: payDraft.contentSha256,
      actor,
      correlationId: "corr-noopen-pay",
    });
    expect(approvedPay.paymentId).toBeDefined();

    const bankTx = await rt.orchestrator.postBankTransaction({
      orgId: org3,
      entityId: ent3,
      bankAccountId: kbank3.id,
      txnDate: "2027-02-22",
      direction: "outbound",
      amountTx: "500.00",
      counterAccountId: expAcct3,
      memo: "No-open-period bank transfer",
      actor,
      correlationId: "corr-noopen-txn",
    });

    // Lock Feb 2027: the entity now has no open period on/after any original date.
    await runInOrgTx(zdb.db, org3, (tx) =>
      rt.periods.transitionStatus(tx, {
        entityId: ent3,
        periodId: pFebId,
        nextStatus: "locked",
        actorUserId: userId,
      }),
    );

    const expectNoOpen = async (
      fn: () => Promise<unknown>,
      userMessage: string,
      technicalDetail: string,
      recoveryHint: string,
    ) => {
      let err: unknown;
      try {
        await fn();
      } catch (caught) {
        err = caught;
      }
      expect(err).toBeInstanceOf(LedgerDomainError);
      const structured = (err as LedgerDomainError).structured;
      expect(structured.code).toBe("NO_OPEN_FISCAL_PERIOD");
      expect(structured.userMessage).toBe(userMessage);
      expect(structured.technicalDetail).toBe(technicalDetail);
      expect(structured.recoveryHint).toBe(recoveryHint);
      expect(structured.fixTarget).toBe("open_period_picker");
    };

    await expectNoOpen(
      () =>
        rt.orchestrator.editAndCorrectDocument({
          orgId: org3,
          entityId: ent3,
          originalDocumentId: postedBill.documentId!,
          correctedAmountTx: "900.00",
          reason: "No open period for correction",
          actor,
          correlationId: "corr-noopen-correct",
        }),
      "No open fiscal period is available to post this correction.",
      "Original date 2027-02-15 is locked and no subsequent open period exists",
      "Create an open fiscal period before running Edit & Correct.",
    );

    await expectNoOpen(
      () =>
        rt.orchestrator.voidDocument({
          orgId: org3,
          entityId: ent3,
          documentId: postedBill.documentId!,
          reason: "No open period for void",
          actor,
          correlationId: "corr-noopen-void",
        }),
      "No open fiscal period is available to void this document.",
      "Original date 2027-02-15 is locked and no subsequent open period exists",
      "Create an open fiscal period before voiding.",
    );

    await expectNoOpen(
      () =>
        rt.orchestrator.reversePayment({
          orgId: org3,
          entityId: ent3,
          paymentId: approvedPay.paymentId!,
          reason: "No open period for payment reversal",
          actor,
          correlationId: "corr-noopen-revpay",
        }),
      "No open fiscal period is available to reverse this payment.",
      "origEntryDate=2027-02-20",
      "Create an open fiscal period before reversing.",
    );

    await expectNoOpen(
      () =>
        rt.orchestrator.reverseBankTransaction({
          orgId: org3,
          entityId: ent3,
          journalEntryId: bankTx.journalEntryId,
          reason: "No open period for bank reversal",
          actor,
          correlationId: "corr-noopen-revbank",
        }),
      "No open fiscal period is available to reverse this bank transaction.",
      "origEntryDate=2027-02-22",
      "Create an open fiscal period before reversing.",
    );
  });

  test("core.journal branch posts through the shared violation wrapper and marks the draft posted (committed_ref = entryId)", async () => {
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });

    const journalDraft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.journal",
      kind: "core.journal",
      payload: {
        docDate: "2026-12-15",
        currency: "THB",
        memo: "December accrual adjustment",
        lines: [
          { accountCode: "5210", debit: "250.00" },
          { accountCode: "1110", credit: "250.00" },
        ],
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });

    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };
    const result = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: journalDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: journalDraft.contentSha256,
      actor,
      correlationId: "corr-journal-manual",
      idempotencyKey: "idem-journal-manual",
    });

    // Field-level assertions on the produced rows: the ledger entry landed via
    // the shared postEntryCountingViolations wrapper, and the draft was marked
    // posted by the shared markDraftPosted helper (version bump, committed_ref
    // = entryId, idempotency-key stamp) — the single source of truth for all
    // three approve branches.
    const [draftRow, entryRow, lines, cashAcctId, expenseAcctId] = await runInOrgTx(
      zdb.db,
      orgId,
      async (tx) => {
        const d = await tx
          .selectFrom("sys.drafts")
          .selectAll()
          .where("id", "=", journalDraft.id)
          .executeTakeFirstOrThrow();
        const e = await tx
          .selectFrom("ledger.journal_entries")
          .selectAll()
          .where("id", "=", result.journalEntryId)
          .executeTakeFirstOrThrow();
        const ls = await tx
          .selectFrom("ledger.journal_lines")
          .select(["account_id", "tx_debit", "tx_credit", "base_debit", "base_credit"])
          .where("entry_id", "=", result.journalEntryId)
          .execute();
        const accts = await tx
          .selectFrom("ledger.accounts")
          .select(["id", "code"])
          .where("entity_id", "=", entityId)
          .where("code", "in", ["1110", "5210"])
          .execute();
        const byCode = new Map(accts.map((a) => [a.code, a.id]));
        return [d, e, ls, byCode.get("1110")!, byCode.get("5210")!] as const;
      },
    );

    expect(draftRow.status).toBe("posted");
    expect(draftRow.version).toBe(2);
    expect(draftRow.committed_ref).toBe(result.journalEntryId);
    expect(draftRow.approval_idempotency_key).toBe("idem-journal-manual");

    expect(entryRow.source_type).toBe("ManualJournalPosted");
    expect(entryRow.source_module).toBe("core.journal");
    expect(entryRow.entry_type).toBe("standard");
    expect(entryRow.entry_date).toBe("2026-12-15");

    expect(lines).toHaveLength(2);
    const debitLine = lines.find((l) => l.account_id === expenseAcctId);
    const creditLine = lines.find((l) => l.account_id === cashAcctId);
    expect(debitLine).toBeDefined();
    expect(creditLine).toBeDefined();
    // 5210 Expense debits 250.000000; 1110 Cash credits 250.000000 (THB functional).
    expect(debitLine!.tx_debit).toBe("250.000000");
    expect(debitLine!.tx_credit).toBe("0.000000");
    expect(debitLine!.base_debit).toBe("250.000000");
    expect(creditLine!.tx_credit).toBe("250.000000");
    expect(creditLine!.tx_debit).toBe("0.000000");
    expect(creditLine!.base_credit).toBe("250.000000");
  });

  test("functional-base dedupe: posted + Edit&Correct replacement rows carry single-source computeFunctionalBase totals and round-trip the issuer snapshot (field-level DB rows)", async () => {
    const org5 = newUuidV7();
    const ent5 = newUuidV7();
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [stubPack],
    });
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${org5}, ${`rt5-${org5.slice(-12)}`}, 'Runtime Org 5')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
      VALUES (${ent5}, ${org5}, 'Functional Base Entity', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.stub', '00000')
    `.execute(migratorDb.db);

    let revAcct5 = "";
    let cust5 = "";
    await runInOrgTx(zdb.db, org5, async (tx) => {
      const seeded = await rt.accounts.seedCoa(tx, {
        orgId: org5,
        entityId: ent5,
        plan: stubPack.coaTemplate(),
        isVatRegistered: false,
      });
      revAcct5 = seeded["4100"]!;
      cust5 = (
        await rt.contacts.createContact(tx, {
          orgId: org5,
          entityId: ent5,
          contactType: "customer",
          legalType: "corporate",
          name: "USD Customer Co.",
        })
      ).id;
      await rt.periods.createPeriod(tx, {
        orgId: org5,
        entityId: ent5,
        name: "2027-05",
        startDate: "2027-05-01",
        endDate: "2027-05-31",
      });
    });

    // USD invoice at an explicit execution rate: 1.00 × 33.345 = 33.345
    // -> HALF_UP to 2 places = 33.35 (ROUND_HALF_EVEN would give 33.34, so
    // this pins the rounding mode of the single-source helper).
    const invDraft = await rt.drafts.createDraft(zdb.db, {
      orgId: org5,
      entityId: ent5,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      payload: {
        contactId: cust5,
        accountId: revAcct5,
        docDate: "2027-05-10",
        currency: "USD",
        fxRate: "33.345",
        amount: "1.00",
        taxPoint: "accrual",
        description: "USD invoice, explicit execution rate",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const inv = await rt.orchestrator.approveAndPostDraft({
      orgId: org5,
      entityId: ent5,
      draftId: invDraft.id,
      expectedVersion: invDraft.version,
      contentSha256OrPrefix: invDraft.contentSha256,
      actor,
      correlationId: "fbase-inv",
    });

    // Field-level assertions on the posted row: the functional-currency base
    // came from the single-source computeFunctionalBase helper (the
    // approve-draft write site).
    const invRow = await runInOrgTx(zdb.db, org5, (tx) =>
      tx
        .selectFrom("ops.commercial_documents")
        .select([
          "currency",
          "fx_rate",
          "fx_rate_type",
          "fx_rate_source",
          "grand_total_tx",
          "grand_total_base",
          "open_balance_tx",
          "open_balance_base",
          "issuer_snapshot_jsonb",
        ])
        .where("id", "=", inv.documentId!)
        .executeTakeFirstOrThrow(),
    );
    expect(invRow.currency).toBe("USD");
    expect(invRow.fx_rate).toBe("33.3450000000");
    expect(invRow.fx_rate_type).toBe("execution");
    expect(invRow.fx_rate_source).toBe("manual_override");
    expect(invRow.grand_total_tx).toBe("1.000000");
    expect(invRow.grand_total_base).toBe("33.350000");
    expect(invRow.open_balance_tx).toBe("1.000000");
    expect(invRow.open_balance_base).toBe("33.350000");

    // Edit & Correct while May is still open: the replacement lands on the
    // original date as `normal`. Replacement base = 2.00 × the PINNED 33.345
    // (the original document's fx_rate, not a re-resolved rate) = 66.69 —
    // the Edit & Correct write site of the shared helper.
    const corrected = await rt.orchestrator.editAndCorrectDocument({
      orgId: org5,
      entityId: ent5,
      originalDocumentId: inv.documentId!,
      correctedAmountTx: "2.00",
      reason: "functional-base replacement check",
      actor,
      correlationId: "fbase-correct",
    });
    expect(corrected.effectiveDate).toBe("2027-05-10");
    expect(corrected.taxReportingAction).toBe("normal");

    const [origRow, replRow] = await runInOrgTx(zdb.db, org5, async (tx) => {
      const o = await tx
        .selectFrom("ops.commercial_documents")
        .select(["status", "issuer_snapshot_jsonb"])
        .where("id", "=", inv.documentId!)
        .executeTakeFirstOrThrow();
      const r = await tx
        .selectFrom("ops.commercial_documents")
        .select([
          "status",
          "supersedes_document_id",
          "tax_reporting_action",
          "fx_rate",
          "grand_total_tx",
          "grand_total_base",
          "issuer_snapshot_jsonb",
        ])
        .where("id", "=", corrected.replacementDocumentId)
        .executeTakeFirstOrThrow();
      return [o, r] as const;
    });

    expect(origRow.status).toBe("superseded");
    expect(replRow.status).toBe("posted");
    expect(replRow.supersedes_document_id).toBe(inv.documentId!);
    expect(replRow.tax_reporting_action).toBe("normal");
    expect(replRow.fx_rate).toBe("33.3450000000");
    expect(replRow.grand_total_tx).toBe("2.000000");
    expect(replRow.grand_total_base).toBe("66.690000");

    // The replacement's issuer snapshot is the parsed original through the
    // shared parseJsonObject guard — field-for-field the entity snapshot
    // written at posting time (NOT NULL, app-written JSONB column).
    const origSnap = parseJsonObject(origRow.issuer_snapshot_jsonb);
    const replSnap = parseJsonObject(replRow.issuer_snapshot_jsonb);
    expect(replSnap).toEqual(origSnap);
    expect(replSnap.legalName).toBe("Functional Base Entity");
    expect(replSnap.branchCode).toBe("00000");
  });
});
