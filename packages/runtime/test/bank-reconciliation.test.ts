import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type JournalLinePlan, newUuidV7 } from "@zeroerp/contracts";
import type { LocalizationPack } from "@zeroerp/contracts/server";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import Decimal from "decimal.js";
import { StatementValidationError } from "../src/bank-reconciliation.service.ts";
import { createZeroErpRuntime } from "../src/index.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

function r2(d: Decimal): string {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

const reconTestPack: LocalizationPack = {
  packApiVersion: 1,
  moduleApiVersion: 1,
  builtin: false,
  id: "pack.recon",
  version: "1.0.0",
  kind: "localization",
  countryCode: "XX",
  whtMatchRates: ["0.01", "0.02", "0.03", "0.05"],
  resolveDefaultFxRateType: (side) => (side === "ar" ? "central_bank_buy" : "central_bank_sell"),
  coaTemplate: () => ({
    accounts: [
      {
        code: "1110",
        nameEn: "Cash Control",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "CASH_DEFAULT",
      },
      {
        code: "1119",
        nameEn: "Cash in Transit",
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
        code: "2130",
        nameEn: "Advance Deposit",
        accountType: "liability",
        normalBalance: "credit",
        isControlAccount: true,
        systemRole: "ADVANCE_DEPOSIT_LIABILITY",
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
      {
        code: "3100",
        nameEn: "Opening Equity",
        accountType: "equity",
        normalBalance: "credit",
        isControlAccount: false,
        systemRole: "OPENING_BALANCE_EQUITY",
      },
      {
        code: "3200",
        nameEn: "Retained Earnings",
        accountType: "equity",
        normalBalance: "credit",
        isControlAccount: false,
        systemRole: "RETAINED_EARNINGS",
      },
      {
        code: "4100",
        nameEn: "Service Revenue",
        accountType: "revenue",
        normalBalance: "credit",
        isControlAccount: false,
      },
      {
        code: "4210",
        nameEn: "FX Gain Realized",
        accountType: "revenue",
        normalBalance: "credit",
        isControlAccount: false,
        systemRole: "FX_GAIN_REALIZED",
      },
      {
        code: "4220",
        nameEn: "FX Gain Unrealized",
        accountType: "revenue",
        normalBalance: "credit",
        isControlAccount: false,
        systemRole: "FX_GAIN_UNREALIZED",
      },
      {
        code: "5100",
        nameEn: "Hosting Expense",
        accountType: "expense",
        normalBalance: "debit",
        isControlAccount: false,
      },
      {
        code: "5250",
        nameEn: "Bank Fees",
        accountType: "expense",
        normalBalance: "debit",
        isControlAccount: false,
        systemRole: "BANK_FEES_EXPENSE",
      },
      {
        code: "5260",
        nameEn: "WHT Absorbed",
        accountType: "expense",
        normalBalance: "debit",
        isControlAccount: false,
        systemRole: "WHT_ABSORBED_EXPENSE",
      },
      {
        code: "5310",
        nameEn: "FX Loss Realized",
        accountType: "expense",
        normalBalance: "debit",
        isControlAccount: false,
        systemRole: "FX_LOSS_REALIZED",
      },
      {
        code: "5320",
        nameEn: "FX Loss Unrealized",
        accountType: "expense",
        normalBalance: "debit",
        isControlAccount: false,
        systemRole: "FX_LOSS_UNREALIZED",
      },
      {
        code: "5999",
        nameEn: "Rounding",
        accountType: "expense",
        normalBalance: "debit",
        isControlAccount: false,
        systemRole: "ROUNDING_VARIANCE",
      },
    ],
  }),
  computeDocumentTaxes: (ctx) => {
    const subtotal = ctx.lines.reduce((acc, l) => acc.plus(l.lineAmountTx), new Decimal(0));
    return {
      subtotalTx: r2(subtotal),
      taxTotalTx: "0.00",
      grandTotalTx: r2(subtotal),
      taxLines: [],
    };
  },
  computeSettlementDeductions: () => ({
    whtRate: "0",
    assessableIncomeTx: "0",
    assessableIncomeBase: "0",
    whtAmountTx: "0",
    whtAmountBase: "0",
    whtAbsorbedBase: "0",
  }),
  buildPostingPlan: (event, accounts, fx) => {
    const entryId = newUuidV7();
    const funcCcy = fx.functionalCurrency;
    const baseHeader = {
      entryId,
      orgId: event.orgId,
      entityId: event.entityId,
      entryDate: event.accountingDate,
      entryType: "standard" as const,
      sourceModule: "pack.recon",
      sourceType: event.eventType,
      sourceEventId: event.eventId,
      postedByActorType: "human" as const,
      postedByUserId: event.actor.userId,
      traceId: event.correlationId,
      orchestratorAuthorized: true,
    };
    const funcLine = (accountId: string, dr: Decimal, cr: Decimal) => ({
      accountId,
      txCurrency: funcCcy,
      txDebit: dr.gt(0) ? r2(dr) : "0",
      txCredit: cr.gt(0) ? r2(cr) : "0",
      fxRate: "1",
      fxRateType: "identity" as const,
      fxRateSource: "system",
      fxRateDate: event.accountingDate,
      baseDebit: dr.gt(0) ? r2(dr) : "0",
      baseCredit: cr.gt(0) ? r2(cr) : "0",
      isFunctionalAdjustment: false,
    });

    if (event.eventType === "SalesInvoicePosted") {
      const p = event.payload;
      const amtTx = new Decimal(p.grandTotalTx);
      const amtBase = amtTx.mul(p.fxRate);
      return {
        ...baseHeader,
        lines: [
          {
            accountId: accounts.AR_CONTROL,
            txCurrency: p.currency,
            txDebit: r2(amtTx),
            txCredit: "0",
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: r2(amtBase),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          },
          {
            accountId: p.lines[0]!.accountId,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: r2(amtTx),
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: "0",
            baseCredit: r2(amtBase),
            isFunctionalAdjustment: false,
          },
        ],
      };
    }

    if (event.eventType === "PurchaseBillPosted") {
      const p = event.payload;
      const amtTx = new Decimal(p.grandTotalTx);
      const amtBase = amtTx.mul(p.fxRate);
      return {
        ...baseHeader,
        lines: [
          {
            accountId: p.lines[0]!.accountId,
            txCurrency: p.currency,
            txDebit: r2(amtTx),
            txCredit: "0",
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: r2(amtBase),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          },
          {
            accountId: accounts.AP_CONTROL,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: r2(amtTx),
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: "0",
            baseCredit: r2(amtBase),
            isFunctionalAdjustment: false,
          },
        ],
      };
    }

    if (event.eventType === "SettlementPosted") {
      const p = event.payload;
      const netCashTx = new Decimal(p.netCashTx);
      const settleFx = new Decimal(p.settlementFxRate);
      const totalAllocTx = p.allocations.reduce(
        (acc, a) => acc.plus(a.allocatedDocCcy),
        new Decimal(0),
      );
      const totalBookedBase = p.allocations.reduce((acc, a) => {
        const settled = new Decimal(a.settledFunctionalCcy);
        const fxDelta = new Decimal(a.realizedFxGainLoss);
        return acc.plus(p.direction === "inbound" ? settled.minus(fxDelta) : settled.plus(fxDelta));
      }, new Decimal(0));
      const totalFxNet = p.allocations.reduce(
        (acc, a) => acc.plus(a.realizedFxGainLoss),
        new Decimal(0),
      );
      const lines =
        p.direction === "inbound"
          ? [
              {
                accountId: p.cashAccountId,
                txCurrency: p.currency,
                txDebit: r2(netCashTx),
                txCredit: "0",
                fxRate: p.settlementFxRate,
                fxRateType: p.settlementFxType,
                fxRateSource: p.settlementFxSource,
                fxRateDate: p.settlementFxDate,
                baseDebit: r2(netCashTx.mul(settleFx)),
                baseCredit: "0",
                isFunctionalAdjustment: false,
              },
              {
                accountId: accounts.AR_CONTROL,
                txCurrency: p.currency,
                txDebit: "0",
                txCredit: r2(totalAllocTx),
                fxRate:
                  p.currency === funcCcy ? "1" : totalBookedBase.div(totalAllocTx).toFixed(10),
                fxRateType: p.settlementFxType,
                fxRateSource: "booking",
                fxRateDate: p.settlementFxDate,
                baseDebit: "0",
                baseCredit: r2(totalBookedBase),
                isFunctionalAdjustment: false,
              },
            ]
          : [
              {
                accountId: accounts.AP_CONTROL,
                txCurrency: p.currency,
                txDebit: r2(totalAllocTx),
                txCredit: "0",
                fxRate:
                  p.currency === funcCcy ? "1" : totalBookedBase.div(totalAllocTx).toFixed(10),
                fxRateType: p.settlementFxType,
                fxRateSource: "booking",
                fxRateDate: p.settlementFxDate,
                baseDebit: r2(totalBookedBase),
                baseCredit: "0",
                isFunctionalAdjustment: false,
              },
              {
                accountId: p.cashAccountId,
                txCurrency: p.currency,
                txDebit: "0",
                txCredit: r2(netCashTx),
                fxRate: p.settlementFxRate,
                fxRateType: p.settlementFxType,
                fxRateSource: p.settlementFxSource,
                fxRateDate: p.settlementFxDate,
                baseDebit: "0",
                baseCredit: r2(netCashTx.mul(settleFx)),
                isFunctionalAdjustment: false,
              },
            ];
      if (totalFxNet.gt(0))
        lines.push(funcLine(accounts.FX_GAIN_REALIZED, new Decimal(0), totalFxNet));
      else if (totalFxNet.lt(0))
        lines.push(funcLine(accounts.FX_LOSS_REALIZED, totalFxNet.abs(), new Decimal(0)));
      return { ...baseHeader, lines };
    }

    if (event.eventType === "BankTransactionPosted") {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const amountTx = new Decimal(p.amountTx);
      const bankFeeTx = new Decimal(p.bankFeeTx ?? "0");
      const amountBase = new Decimal(r2(amountTx.mul(rate)));
      const feeBase = bankFeeTx.gt(0) ? new Decimal(r2(bankFeeTx.mul(rate))) : new Decimal(0);
      const lines: JournalLinePlan[] = [];
      const isClearing = Boolean(
        p.clearsJournalLineId &&
          p.clearedOriginalCurrency &&
          p.clearedOriginalTxAmount &&
          p.clearedOriginalBaseAmount,
      );

      if (p.direction === "inbound") {
        lines.push({
          accountId: p.glAccountId,
          txCurrency: p.currency,
          txDebit: r2(amountTx),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: r2(amountBase),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
        if (isClearing) {
          const cTx = new Decimal(p.clearedOriginalTxAmount!);
          const cBase = new Decimal(p.clearedOriginalBaseAmount!);
          const cCcy = p.clearedOriginalCurrency!;
          lines.push({
            accountId: p.counterAccountId,
            txCurrency: cCcy,
            txDebit: "0",
            txCredit: r2(cTx),
            fxRate: cCcy === funcCcy ? "1" : cBase.div(cTx).toFixed(10),
            fxRateType: cCcy === funcCcy ? "identity" : "execution",
            fxRateSource: "clearing_lot",
            fxRateDate: p.txnDate,
            baseDebit: "0",
            baseCredit: r2(cBase),
            isFunctionalAdjustment: false,
          });
          const fxDelta = amountBase.minus(cBase);
          if (fxDelta.gt(0))
            lines.push(funcLine(accounts.FX_GAIN_REALIZED, new Decimal(0), fxDelta));
          else if (fxDelta.lt(0))
            lines.push(funcLine(accounts.FX_LOSS_REALIZED, fxDelta.abs(), new Decimal(0)));
        } else {
          lines.push({
            accountId: p.counterAccountId,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: r2(amountTx),
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: "0",
            baseCredit: r2(amountBase),
            isFunctionalAdjustment: false,
          });
        }
      } else {
        if (bankFeeTx.gt(0)) {
          lines.push({
            accountId: accounts.BANK_FEES_EXPENSE,
            txCurrency: p.currency,
            txDebit: r2(bankFeeTx),
            txCredit: "0",
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: r2(feeBase),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });
        }
        const counterTx = amountTx.minus(bankFeeTx);
        const counterBase = amountBase.minus(feeBase);
        lines.push({
          accountId: p.counterAccountId,
          txCurrency: p.currency,
          txDebit: r2(counterTx),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: r2(counterBase),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
        lines.push({
          accountId: p.glAccountId,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(amountTx),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: "0",
          baseCredit: r2(amountBase),
          isFunctionalAdjustment: false,
        });
      }
      return { ...baseHeader, lines };
    }

    throw new Error(`Unsupported event: ${event.eventType}`);
  },
  formatters: {
    formatLegalDate: (d) => d,
    formatAmountInWords: (a, c) => `${a} ${c}`,
  },
  statutoryReports: [],
};

describe("Milestone 2.1 Bank Reconciliation, Clearing Lots & Bounded Reversals", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let blobDir: string;
  let runtime: ReturnType<typeof createZeroErpRuntime>;
  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };
  let customerId: string;
  let vendorId: string;
  let revenueAcctId: string;
  let expenseAcctId: string;
  let clearingAcctId: string;
  let janPeriodId: string;
  let febPeriodId: string;
  let marPeriodId: string;

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    blobDir = join(tmpdir(), `zeroerp-recon-${Date.now()}`);
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [reconTestPack],
    });

    // Seed org, user, entity, CoA, fiscal periods (Jan, Feb, Mar 2026), contacts, and FX rates.
    const email = `recon-${orgId.slice(-12)}@test.local`;
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}::uuid, ${`recon-${orgId.slice(-12)}`}, 'Recon Test Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES (${userId}::uuid, ${email}, ${email}, 'hash', 'Recon Owner')
    `.execute(migratorDb.db);
    await seedOrgMemberWithRole(migratorDb.db, orgId, userId, "owner");
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
      VALUES (${entityId}::uuid, ${orgId}::uuid, 'Recon Test Co.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.recon', '00000')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const seeded = await runtime.accounts.seedCoa(tx, {
        orgId,
        entityId,
        plan: reconTestPack.coaTemplate(),
        isVatRegistered: false,
      });
      revenueAcctId = seeded["4100"]!;
      expenseAcctId = seeded["5100"]!;
      clearingAcctId = seeded["1119"]!;

      await runtime.taxRegistrations.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "non_vat",
        effectiveFrom: "2026-01-01",
        branchCode: "00000",
      });

      const pJan = await runtime.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-01",
        startDate: "2026-01-01",
        endDate: "2026-01-31",
      });
      const pFeb = await runtime.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-02",
        startDate: "2026-02-01",
        endDate: "2026-02-28",
      });
      const pMar = await runtime.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-03",
        startDate: "2026-03-01",
        endDate: "2026-03-31",
      });
      janPeriodId = pJan.id;
      febPeriodId = pFeb.id;
      marPeriodId = pMar.id;

      const cust = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "customer",
        legalType: "foreign_corporate",
        name: "Global SaaS Client",
      });
      const vend = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Thai Cloud Vendor",
      });
      customerId = cust.id;
      vendorId = vend.id;

      await runtime.fxRates.upsertRate(tx, {
        orgId,
        entityId,
        baseCurrency: "USD",
        quoteCurrency: "THB",
        rateDate: "2026-01-15",
        rateType: "central_bank_buy",
        rate: "35.000000",
        source: "test_seed",
      });
      await runtime.fxRates.upsertRate(tx, {
        orgId,
        entityId,
        baseCurrency: "USD",
        quoteCurrency: "THB",
        rateDate: "2026-01-31",
        rateType: "central_bank_sell",
        rate: "35.000000",
        source: "test_seed",
      });
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("CUJ 2 + Trigger Guards: 1:1 bank GL with locked_currency, atomic rollback, 1-to-N settlement, cross-month 1119 Wise -> KBank clearing to 0.00 variance, and bounded reversals", async () => {
    // 1. Create 11101 KBank THB (opening balance 100,000 THB) and 11102 Wise USD (opening 0)
    const kbank = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "KBank THB",
      institutionCode: "KBANK",
      currency: "THB",
      openingBalanceTx: "100000.00",
      openingBalanceDate: "2026-01-01",
      actor,
      correlationId: "trace-bank-1",
    });
    const wise = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "Wise USD",
      institutionCode: "WISE",
      currency: "USD",
      presetId: "wise_csv",
      openingBalanceTx: "0.00",
      openingBalanceDate: "2026-01-01",
      actor,
      correlationId: "trace-bank-2",
    });
    expect(kbank.glAccountCode).toBe("11101");
    expect(wise.glAccountCode).toBe("11102");
    expect(kbank.openingJournalEntryId).toBeDefined();

    // 2. Verify locked_currency blocks wrong-currency manual journal under zeroerp_ledger_writer
    let lockedCcyErr: unknown;
    try {
      await runInOrgTx(zdb.db, orgId, (tx) =>
        runtime.ledgerPosting.postEntry(tx, {
          entryId: newUuidV7(),
          orgId,
          entityId,
          entryDate: "2026-01-10",
          entryType: "standard",
          sourceModule: "test",
          sourceType: "ManualJournalPosted",
          sourceEventId: newUuidV7(),
          postedByActorType: "human",
          postedByUserId: userId,
          traceId: "trace-wrong-ccy",
          orchestratorAuthorized: true,
          lines: [
            {
              accountId: kbank.glAccountId,
              txCurrency: "USD", // KBank is locked to THB!
              txDebit: "100.00",
              txCredit: "0",
              fxRate: "35.00",
              fxRateType: "execution",
              fxRateSource: "manual",
              fxRateDate: "2026-01-10",
              baseDebit: "3500.00",
              baseCredit: "0",
              isFunctionalAdjustment: false,
            },
            {
              accountId: revenueAcctId,
              txCurrency: "USD",
              txDebit: "0",
              txCredit: "100.00",
              fxRate: "35.00",
              fxRateType: "execution",
              fxRateSource: "manual",
              fxRateDate: "2026-01-10",
              baseDebit: "0",
              baseCredit: "3500.00",
              isFunctionalAdjustment: false,
            },
          ],
        }),
      );
    } catch (err) {
      lockedCcyErr = err;
    }
    expect(lockedCcyErr).toBeInstanceOf(LedgerDomainError);
    expect((lockedCcyErr as LedgerDomainError).structured.code).toBe("BANK_GL_CURRENCY_MISMATCH");

    // 3. Atomic import rollback + row parse error rejection (422)
    const badCsv = new TextEncoder().encode(
      `Date,Amount,Currency,Description,Payment Reference,Running Balance\nNOT-A-DATE,100.00,USD,Bad,R1,`,
    );
    let parseErr: unknown;
    try {
      await runtime.bankReconciliation.commitStatementImport({
        orgId,
        entityId,
        bankAccountId: wise.id,
        bytes: badCsv,
        format: "csv",
        originalFilename: "bad.csv",
        importedByUserId: userId,
      });
    } catch (err) {
      parseErr = err;
    }
    expect(parseErr).toBeInstanceOf(StatementValidationError);
    expect((parseErr as StatementValidationError).httpStatus).toBe(422);

    const tempCsv = new TextEncoder().encode(
      `Date,Amount,Currency,Description,Payment Reference,Running Balance\n15-01-2026,10.00,USD,Temp Line,TMP-1,10.00`,
    );
    const tempImport = await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: wise.id,
      bytes: tempCsv,
      format: "csv",
      originalFilename: "temp.csv",
      importedByUserId: userId,
    });
    expect(tempImport.importedCount).toBe(1);
    const rolled = await runtime.bankReconciliation.rollbackStatementImport(
      orgId,
      entityId,
      tempImport.importId,
    );
    expect(rolled.rolledBack).toBe(true);
    expect(rolled.linesCount).toBe(1);

    // 4. Stage & approve two USD invoices ($1,000 and $500)
    const inv1Draft = await runtime.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      payload: {
        contactId: customerId,
        accountId: revenueAcctId,
        docDate: "2026-01-15",
        currency: "USD",
        amount: "1000.00",
        description: "SaaS Jan Invoice 1",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const inv2Draft = await runtime.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      payload: {
        contactId: customerId,
        accountId: revenueAcctId,
        docDate: "2026-01-15",
        currency: "USD",
        amount: "500.00",
        description: "SaaS Jan Invoice 2",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const inv1 = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: inv1Draft.id,
      expectedVersion: inv1Draft.version,
      contentSha256OrPrefix: inv1Draft.contentSha256,
      actor,
      correlationId: "trace-inv1",
    });
    const inv2 = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: inv2Draft.id,
      expectedVersion: inv2Draft.version,
      contentSha256OrPrefix: inv2Draft.contentSha256,
      actor,
      correlationId: "trace-inv2",
    });

    // 5. Upload Wise January CSV: +$1,500 customer payout + -$1,500 transfer out (incl. $20 fee -> $1,480 to 1119)
    const wiseJanCsv = new TextEncoder().encode(
      [
        `Date,Amount,Currency,Description,Payment Reference,Running Balance`,
        `31-01-2026,"1,500.00",USD,Customer Payout Batch,PAY-1500,"1,500.00"`,
        `31-01-2026,"-1,500.00",USD,Wise Transfer to KBank,WISE-TX-01,"0.00"`,
      ].join("\n"),
    );
    const wiseImport = await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: wise.id,
      bytes: wiseJanCsv,
      format: "csv",
      originalFilename: "wise-jan-2026.csv",
      importedByUserId: userId,
    });
    expect(wiseImport.importedCount).toBe(2);

    const wiseReconBefore = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      wise.id,
      "2026-01-31",
    );
    expect(wiseReconBefore.unmatchedLines.length).toBe(2);
    const wiseInflowLine = wiseReconBefore.unmatchedLines.find(
      (l) => l.signedAmountTx === "1500.00",
    )!;
    const wiseOutflowLine = wiseReconBefore.unmatchedLines.find(
      (l) => l.signedAmountTx === "-1500.00",
    )!;

    // 6. 1-to-N settlement matching: settle BOTH USD invoices ($1,000 + $500) against the single +$1,500 Wise line
    const settledBatch = await runtime.bankReconciliation.settleAndLinkStatementLine({
      orgId,
      entityId,
      bankAccountId: wise.id,
      statementLineId: wiseInflowLine.id,
      direction: "inbound",
      contactId: customerId,
      paymentDate: "2026-01-31",
      grossAmountTx: "1500.00",
      bankFeeTx: "0.00",
      whtDeductedTx: "0.00",
      netCashTx: "1500.00",
      settlementFxRate: "35.00",
      allocations: [
        { documentId: inv1.documentId!, allocatedDocCcy: "1000.00" },
        { documentId: inv2.documentId!, allocatedDocCcy: "500.00" },
      ],
      actor,
      correlationId: "trace-settle-1ton",
    });
    expect(settledBatch.linkId).toBeDefined();

    // Blocked rollback once a line has an active link (409)
    let rollbackBlocked: unknown;
    try {
      await runtime.bankReconciliation.rollbackStatementImport(
        orgId,
        entityId,
        wiseImport.importId,
      );
    } catch (err) {
      rollbackBlocked = err;
    }
    expect(rollbackBlocked).toBeInstanceOf(StatementValidationError);
    expect((rollbackBlocked as StatementValidationError).httpStatus).toBe(409);

    // 7. Book Wise outbound payout withdrawal ($1,500 = $1,480 DR 1119 + $20 DR Bank Fees / $1,500 CR 11102 Wise)
    const wiseTransit = await runtime.bankReconciliation.bookBankTransactionAndLink({
      orgId,
      entityId,
      bankAccountId: wise.id,
      statementLineId: wiseOutflowLine.id,
      txnDate: "2026-01-31",
      direction: "outbound",
      amountTx: "1500.00",
      bankFeeTx: "20.00",
      counterAccountId: clearingAcctId,
      fxRate: "35.00",
      memo: "Wise USD transfer to KBank THB",
      actor,
      correlationId: "trace-wise-out",
    });
    expect(wiseTransit.journalEntryId).toBeDefined();

    // Verify Wise USD as of Jan 31 has 0 unmatched lines and 0.00 variance!
    const wiseJanDone = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      wise.id,
      "2026-01-31",
    );
    expect(wiseJanDone.summary.unmatchedCount).toBe(0);
    expect(wiseJanDone.summary.varianceTx).toBe("0.00");

    // 8. Upload Feb KBank THB CSV receiving ฿50,320 from Wise (custom mapper with Buddhist Era date 02/02/2569!)
    const kbankFebCsv = new TextEncoder().encode(
      `Date,Details,Withdrawal,Deposit\n02/02/2569,Wise Transfer Arrival,,"50,320.00"\n`,
    );
    await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: kbank.id,
      bytes: kbankFebCsv,
      format: "csv",
      originalFilename: "kbank-feb-2026.csv",
      customMapper: {
        headerRowIndex: 0,
        dateColumn: "Date",
        dateFormat: "DMY",
        yearOffset: -543,
        fallbackEncoding: "windows-874",
        descriptionColumn: "Details",
        amountMode: "split_debit_credit",
        debitColumn: "Withdrawal",
        creditColumn: "Deposit",
      },
      importedByUserId: userId,
    });

    const kbankRecon = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      kbank.id,
      "2026-02-28",
    );
    expect(kbankRecon.unmatchedLines.length).toBe(1);
    const kbankLine = kbankRecon.unmatchedLines[0]!;
    expect(kbankLine.txnDate).toBe("2026-02-02");

    // Tier 3 proposal should automatically detect the open USD 1119 transit lot!
    const tier3Prop = kbankRecon.proposals.find(
      (p) =>
        p.statementLineId === kbankLine.id && p.tier === 3 && p.kind === "clear_payout_transit",
    );
    expect(tier3Prop).toBeDefined();
    expect(tier3Prop!.clearedOriginalCurrency).toBe("USD");
    expect(tier3Prop!.clearedOriginalTxAmount).toBe("1480.00");
    expect(tier3Prop!.clearedOriginalBaseAmount).toBe("51800.00");

    // Clear the 1119 USD lot into KBank THB (฿50,320 vs ฿51,800 cost basis => ฿1,480 realized FX loss)
    const kbankCleared = await runtime.bankReconciliation.bookBankTransactionAndLink({
      orgId,
      entityId,
      bankAccountId: kbank.id,
      statementLineId: kbankLine.id,
      txnDate: "2026-02-02",
      direction: "inbound",
      amountTx: "50320.00",
      counterAccountId: clearingAcctId,
      clearsJournalLineId: tier3Prop!.targetId,
      memo: "Clear Wise USD payout into KBank THB",
      actor,
      correlationId: "trace-kbank-clear",
    });
    expect(kbankCleared.clearingLotLinkId).toBeDefined();

    // Verify both KBank THB (as of Feb 28) and 1119 transit net balance are 0.00!
    const kbankFebDone = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      kbank.id,
      "2026-02-28",
    );
    expect(kbankFebDone.summary.unmatchedCount).toBe(0);
    expect(kbankFebDone.summary.varianceTx).toBe("0.00");
    expect(kbankFebDone.summary.statementClosingTx).toBe("150320.00");
    expect(kbankFebDone.summary.ledgerCashClosingTx).toBe("150320.00");

    // 9. Trigger Guards: cross-account mismatch, over-allocation, immutability
    const crossAcctCsv = new TextEncoder().encode(
      `Date,Amount,Currency,Description,Payment Reference,Running Balance\n05-02-2026,50.00,USD,Extra Line,EXT-1,50.00`,
    );
    await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: wise.id,
      bytes: crossAcctCsv,
      format: "csv",
      originalFilename: "wise-feb-guard.csv",
      importedByUserId: userId,
    });
    const wiseFebView = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      wise.id,
      "2026-02-28",
    );
    const extraWiseLine = wiseFebView.unmatchedLines[0]!;

    // Cross-account / cross-currency link attempt (Wise USD stmt line -> KBank THB journal line)
    const kbankJournalLine = await runInOrgTx(zdb.db, orgId, (tx) =>
      tx
        .selectFrom("ledger.journal_lines")
        .select("id")
        .where("entity_id", "=", entityId)
        .where("entry_id", "=", kbankCleared.journalEntryId)
        .where("account_id", "=", kbank.glAccountId)
        .executeTakeFirstOrThrow(),
    );
    let mismatchErr: unknown;
    try {
      await runtime.bankReconciliation.linkStatementLines({
        orgId,
        entityId,
        bankAccountId: wise.id,
        links: [
          {
            statementLineId: extraWiseLine.id,
            journalLineId: kbankJournalLine.id,
            allocatedAmountTx: "50.00",
          },
        ],
        actorUserId: userId,
      });
    } catch (err) {
      mismatchErr = err;
    }
    expect(mismatchErr).toBeInstanceOf(LedgerDomainError);
    expect((mismatchErr as LedgerDomainError).structured.code).toBe(
      "RECONCILIATION_ACCOUNT_MISMATCH",
    );

    // Over-allocation rejection (trying to link already fully-linked Wise cash line again)
    const wiseCashLine = await runInOrgTx(zdb.db, orgId, (tx) =>
      tx
        .selectFrom("ledger.journal_lines")
        .select("id")
        .where("entity_id", "=", entityId)
        .where("entry_id", "=", settledBatch.journalEntryId)
        .where("account_id", "=", wise.glAccountId)
        .executeTakeFirstOrThrow(),
    );
    let overAllocErr: unknown;
    try {
      await runtime.bankReconciliation.linkStatementLines({
        orgId,
        entityId,
        bankAccountId: wise.id,
        links: [
          {
            statementLineId: extraWiseLine.id,
            journalLineId: wiseCashLine.id,
            allocatedAmountTx: "50.00",
          },
        ],
        actorUserId: userId,
      });
    } catch (err) {
      overAllocErr = err;
    }
    expect(overAllocErr).toBeInstanceOf(LedgerDomainError);
    expect((overAllocErr as LedgerDomainError).structured.code).toBe(
      "RECONCILIATION_OVERALLOCATED",
    );

    // Active-link mutation rejection (RECONCILIATION_IMMUTABLE)
    let immutableErr: unknown;
    try {
      await runInOrgTx(zdb.db, orgId, (tx) =>
        tx
          .updateTable("ops.bank_reconciliation_links")
          .set({ allocated_amount_tx: "1.00" })
          .where("id", "=", settledBatch.linkId)
          .execute(),
      );
    } catch (err) {
      immutableErr = err;
    }
    expect(String(immutableErr)).toContain("RECONCILIATION_IMMUTABLE");

    // 10. Reversal guard: cannot reverse originating 1119 Wise withdrawal while clearing lot is active!
    let clearedLotBlockErr: unknown;
    try {
      await runtime.orchestrator.reverseBankTransaction({
        orgId,
        entityId,
        journalEntryId: wiseTransit.journalEntryId,
        reason: "Try reversing cleared originating lot",
        actor,
        correlationId: "trace-rev-block",
      });
    } catch (err) {
      clearedLotBlockErr = err;
    }
    expect(clearedLotBlockErr).toBeInstanceOf(LedgerDomainError);
    expect((clearedLotBlockErr as LedgerDomainError).structured.code).toBe(
      "RECONCILIATION_IMMUTABLE",
    );

    // 11. Reverse KBank clearing entry in open Feb period -> auto-unreconciles KBank link & marks clearing lot reversed!
    const revKbank = await runtime.orchestrator.reverseBankTransaction({
      orgId,
      entityId,
      journalEntryId: kbankCleared.journalEntryId,
      reason: "Correct KBank clearing entry",
      actor,
      correlationId: "trace-rev-kbank",
    });
    expect(revKbank.unreconciledLinksCount).toBe(1);

    // Now KBank statement line is back to 'unmatched', and reversing wiseTransit is unblocked!
    const kbankAfterRev = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      kbank.id,
      "2026-02-28",
    );
    expect(kbankAfterRev.summary.unmatchedCount).toBe(1);

    // 12. Soft-closed period guards: reject unreconcile AND reject reversal in soft_closed period!
    await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.periods.transitionStatus(tx, {
        entityId,
        periodId: janPeriodId,
        nextStatus: "soft_closed",
        actorUserId: userId,
      }),
    );

    let softClosedUnreconErr: unknown;
    try {
      await runtime.bankReconciliation.unreconcileLink({
        orgId,
        entityId,
        linkId: settledBatch.linkId,
        actorUserId: userId,
        reason: "Try unreconcile in soft_closed",
      });
    } catch (err) {
      softClosedUnreconErr = err;
    }
    expect(softClosedUnreconErr).toBeInstanceOf(LedgerDomainError);
    expect((softClosedUnreconErr as LedgerDomainError).structured.code).toBe(
      "RECONCILIATION_LOCKED",
    );

    let softClosedRevErr: unknown;
    try {
      await runtime.orchestrator.reversePayment({
        orgId,
        entityId,
        paymentId: settledBatch.paymentId,
        reason: "Try reverse in soft_closed",
        actor,
        correlationId: "trace-rev-soft",
      });
    } catch (err) {
      softClosedRevErr = err;
    }
    expect(softClosedRevErr).toBeInstanceOf(LedgerDomainError);
    expect((softClosedRevErr as LedgerDomainError).structured.code).toBe(
      "LEDGER_PERIOD_SOFT_CLOSED",
    );

    // 13. Lock Jan period: reject locked-period CSV import (422), permit locked-period payment reversal into Feb while preserving Jan link!
    await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.periods.transitionStatus(tx, {
        entityId,
        periodId: janPeriodId,
        nextStatus: "locked",
        actorUserId: userId,
      }),
    );

    let lockedImportErr: unknown;
    try {
      await runtime.bankReconciliation.commitStatementImport({
        orgId,
        entityId,
        bankAccountId: wise.id,
        bytes: new TextEncoder().encode(
          `Date,Amount,Currency,Description,Payment Reference,Running Balance\n20-01-2026,12.00,USD,Late Jan Line,LATE-1,`,
        ),
        format: "csv",
        originalFilename: "late-jan.csv",
        importedByUserId: userId,
      });
    } catch (err) {
      lockedImportErr = err;
    }
    expect(lockedImportErr).toBeInstanceOf(LedgerDomainError);
    expect((lockedImportErr as LedgerDomainError).structured.code).toBe("LEDGER_PERIOD_LOCKED");

    const revLockedPayment = await runtime.orchestrator.reversePayment({
      orgId,
      entityId,
      paymentId: settledBatch.paymentId,
      reason: "Locked-period reversal lands in earliest open period",
      actor,
      correlationId: "trace-rev-locked",
    });
    expect(revLockedPayment.effectiveDate).toBe("2026-02-01");
    expect(revLockedPayment.unreconciledLinksCount).toBe(0); // Historical Jan link stays immutable!

    // 14. Cross-month clearing permitted: open-period (Mar) statement line linking to open-period (Feb) GL cash line
    //     + `core.payment` draft approval!
    const billDraft = await runtime.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expenseAcctId,
        docDate: "2026-02-27",
        currency: "THB",
        amount: "2500.00",
        description: "Feb Cloud Hosting Bill",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const postedBill = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: billDraft.id,
      expectedVersion: billDraft.version,
      contentSha256OrPrefix: billDraft.contentSha256,
      actor,
      correlationId: "trace-bill",
    });

    const payDraft = await runtime.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.settlements",
      kind: "core.payment",
      payload: {
        direction: "outbound",
        contactId: vendorId,
        paymentDate: "2026-02-28",
        docDate: "2026-02-28",
        currency: "THB",
        grossAmountTx: "2500.00",
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: "2500.00",
        cashAccountId: kbank.glAccountId,
        allocations: [{ documentId: postedBill.documentId!, allocatedDocCcy: "2500.00" }],
      },
      sourceActor: "system_worker",
      actorId: "worker:ocr",
      sourceChannel: "telegram",
    });
    const approvedPay = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: payDraft.id,
      expectedVersion: payDraft.version,
      contentSha256OrPrefix: payDraft.contentSha256,
      actor,
      correlationId: "trace-pay-draft",
    });
    expect(approvedPay.paymentId).toBeDefined();
    expect(approvedPay.journalEntryId).toBeDefined();

    // Lock Feb, keep Mar open, upload Mar statement line clearing the Feb 28 payment -> cross-month clearing succeeds!
    await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.periods.transitionStatus(tx, {
        entityId,
        periodId: febPeriodId,
        nextStatus: "locked",
        actorUserId: userId,
      }),
    );

    await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: kbank.id,
      bytes: new TextEncoder().encode(
        `Date,Details,Withdrawal,Deposit\n02/03/2569,Vendor Transfer,"2,500.00",\n`,
      ),
      format: "csv",
      originalFilename: "kbank-mar-2026.csv",
      customMapper: {
        headerRowIndex: 0,
        dateColumn: "Date",
        dateFormat: "DMY",
        yearOffset: -543,
        fallbackEncoding: "utf-8",
        descriptionColumn: "Details",
        amountMode: "split_debit_credit",
        debitColumn: "Withdrawal",
        creditColumn: "Deposit",
      },
      importedByUserId: userId,
    });

    const marView = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      kbank.id,
      "2026-03-31",
    );
    const marLine = marView.unmatchedLines.find((l) => l.txnDate === "2026-03-02")!;
    const payCashLine = await runInOrgTx(zdb.db, orgId, (tx) =>
      tx
        .selectFrom("ledger.journal_lines")
        .select("id")
        .where("entity_id", "=", entityId)
        .where("entry_id", "=", approvedPay.journalEntryId)
        .where("account_id", "=", kbank.glAccountId)
        .executeTakeFirstOrThrow(),
    );

    const crossMonthLink = await runtime.bankReconciliation.linkStatementLines({
      orgId,
      entityId,
      bankAccountId: kbank.id,
      links: [
        {
          statementLineId: marLine.id,
          journalLineId: payCashLine.id,
          allocatedAmountTx: "-2500.00",
        },
      ],
      actorUserId: userId,
    });
    expect(crossMonthLink.linkIds.length).toBe(1);
    expect(marPeriodId).toBeDefined();
  });

  // Regression guard for the shared fetch-or-404 bank-account helper: every
  // statement/reconciliation entry point must throw the identical 404
  // (code + message + status) when the bank account does not exist.
  test("shared bank-account fetch-or-404 guard: missing account throws STATEMENT_IMPORT_NOT_FOUND 404 from all five entry points", async () => {
    const missing = newUuidV7();
    const expectNotFound = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (err) {
        expect(err).toBeInstanceOf(StatementValidationError);
        const e = err as StatementValidationError;
        expect(e.code).toBe("STATEMENT_IMPORT_NOT_FOUND");
        expect(e.message).toBe(`Bank account ${missing} not found`);
        expect(e.httpStatus).toBe(404);
        return;
      }
      throw new Error("expected StatementValidationError(404) but no error was thrown");
    };

    await expectNotFound(() =>
      runtime.bankReconciliation.previewStatementImport({
        orgId,
        entityId,
        bankAccountId: missing,
        bytes: new Uint8Array(0),
        format: "auto",
      }),
    );
    await expectNotFound(() =>
      runtime.bankReconciliation.commitStatementImport({
        orgId,
        entityId,
        bankAccountId: missing,
        bytes: new Uint8Array(0),
        format: "auto",
        originalFilename: "missing.csv",
        importedByUserId: userId,
      }),
    );
    await expectNotFound(() =>
      runtime.bankReconciliation.getReconciliationView(orgId, entityId, missing),
    );
    await expectNotFound(() =>
      runtime.bankReconciliation.settleAndLinkStatementLine({
        orgId,
        entityId,
        bankAccountId: missing,
        statementLineId: newUuidV7(),
        direction: "inbound",
        contactId: newUuidV7(),
        paymentDate: "2026-01-15",
        grossAmountTx: "100.00",
        netCashTx: "100.00",
        allocations: [],
        actor,
        correlationId: "guard-test",
      }),
    );
    await expectNotFound(() =>
      runtime.bankReconciliation.bookBankTransactionAndLink({
        orgId,
        entityId,
        bankAccountId: missing,
        statementLineId: newUuidV7(),
        txnDate: "2026-01-15",
        direction: "outbound",
        amountTx: "50.00",
        counterAccountId: newUuidV7(),
        memo: "guard test",
        actor,
        correlationId: "guard-test",
      }),
    );
  });

  // Regression guard for the shared locked-statement-line guard extracted onto
  // lockAndVerifyStatementLine: both posting methods must keep throwing the
  // identical RECONCILIATION_ACCOUNT_MISMATCH domain error when the target
  // statement line belongs to a different bank account.
  test("posting dedupe guard: cross-account statement line throws RECONCILIATION_ACCOUNT_MISMATCH from both posting methods", async () => {
    const mkAccount = (name: string, institutionCode: string, correlationId: string) =>
      runtime.bankReconciliation.createBankAccount({
        orgId,
        entityId,
        name,
        institutionCode,
        currency: "USD",
        presetId: "wise_csv",
        openingBalanceTx: "0.00",
        openingBalanceDate: "2026-01-01",
        actor,
        correlationId,
      });
    const acctA = await mkAccount("Dedupe Guard A", "DEDUPE-A", "trace-dedupe-a");
    const acctB = await mkAccount("Dedupe Guard B", "DEDUPE-B", "trace-dedupe-b");

    // One statement line lives on account A only.
    await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: acctA.id,
      bytes: new TextEncoder().encode(
        `Date,Amount,Currency,Description,Payment Reference,Running Balance\n15-03-2026,10.00,USD,Cross Guard Line,DED-X,10.00`,
      ),
      format: "csv",
      originalFilename: "dedupe-guard.csv",
      importedByUserId: userId,
    });
    const viewA = await runtime.bankReconciliation.getReconciliationView(
      orgId,
      entityId,
      acctA.id,
      "2026-03-31",
    );
    const foreignLine = viewA.unmatchedLines[0]!;

    const expectMismatch = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (err) {
        expect(err).toBeInstanceOf(LedgerDomainError);
        const e = err as LedgerDomainError;
        expect(e.structured.code).toBe("RECONCILIATION_ACCOUNT_MISMATCH");
        expect(e.structured.userMessage).toBe("Statement line not found on this bank account.");
        return;
      }
      throw new Error(
        "expected LedgerDomainError(RECONCILIATION_ACCOUNT_MISMATCH) but no error was thrown",
      );
    };

    await expectMismatch(() =>
      runtime.bankReconciliation.settleAndLinkStatementLine({
        orgId,
        entityId,
        bankAccountId: acctB.id,
        statementLineId: foreignLine.id,
        direction: "inbound",
        contactId: newUuidV7(),
        paymentDate: "2026-03-15",
        grossAmountTx: "10.00",
        netCashTx: "10.00",
        settlementFxRate: "35.00",
        allocations: [],
        actor,
        correlationId: "guard-test-settle",
      }),
    );
    await expectMismatch(() =>
      runtime.bankReconciliation.bookBankTransactionAndLink({
        orgId,
        entityId,
        bankAccountId: acctB.id,
        statementLineId: foreignLine.id,
        txnDate: "2026-03-15",
        direction: "outbound",
        amountTx: "10.00",
        counterAccountId: newUuidV7(),
        fxRate: "35.00",
        memo: "guard test",
        actor,
        correlationId: "guard-test-book",
      }),
    );
  });

  // Regression guard for the shared statement-import preamble helper
  // (prepareStatementImportContext): the sha256 duplicate-file lookup moved
  // onto the helper, so the preview "already imported" warning and the commit
  // 409 throw must keep firing from their two divergent call sites.
  test("statement-import dedupe preamble: re-importing the same file 409s on commit and warns on preview", async () => {
    const acct = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "Dedupe Guard USD",
      institutionCode: "DEDUPE",
      currency: "USD",
      presetId: "wise_csv",
      openingBalanceTx: "0.00",
      openingBalanceDate: "2026-01-01",
      actor,
      correlationId: "trace-dedupe-1",
    });
    const csv = new TextEncoder().encode(
      `Date,Amount,Currency,Description,Payment Reference,Running Balance\n15-03-2026,10.00,USD,Dedupe Line,DED-1,10.00`,
    );
    const importInput = {
      orgId,
      entityId,
      bankAccountId: acct.id,
      bytes: csv,
      format: "csv" as const,
      originalFilename: "dedupe.csv",
      importedByUserId: userId,
    };

    // First commit of the file succeeds through the shared preamble.
    const first = await runtime.bankReconciliation.commitStatementImport(importInput);
    expect(first.importedCount).toBe(1);

    // Byte-identical re-commit -> 409 STATEMENT_IMPORT_DUPLICATE_FILE
    // (helper's sha256 lookup + commit's divergent throw).
    let dupErr: unknown;
    try {
      await runtime.bankReconciliation.commitStatementImport(importInput);
    } catch (err) {
      dupErr = err;
    }
    expect(dupErr).toBeInstanceOf(StatementValidationError);
    const dup = dupErr as StatementValidationError;
    expect(dup.code).toBe("STATEMENT_IMPORT_DUPLICATE_FILE");
    expect(dup.httpStatus).toBe(409);
    expect(dup.details).toEqual({ existingImportId: first.importId });

    // Preview of the already-imported file -> "already imported" warning plus
    // the row-level fingerprint duplicate skip.
    const preview = await runtime.bankReconciliation.previewStatementImport({
      orgId,
      entityId,
      bankAccountId: acct.id,
      bytes: csv,
      format: "csv",
    });
    expect(preview.warnings).toContain(
      "This exact file (SHA-256) was already imported for this bank account.",
    );
    expect(preview.skippedDuplicates).toBe(1);

    // A different file on the same account -> no false warning (the guard did
    // not over-fire for a non-matching sha256).
    const otherCsv = new TextEncoder().encode(
      `Date,Amount,Currency,Description,Payment Reference,Running Balance\n16-03-2026,11.00,USD,Dedupe Line 2,DED-2,11.00`,
    );
    const previewOther = await runtime.bankReconciliation.previewStatementImport({
      orgId,
      entityId,
      bankAccountId: acct.id,
      bytes: otherCsv,
      format: "csv",
    });
    expect(previewOther.warnings).not.toContain(
      "This exact file (SHA-256) was already imported for this bank account.",
    );
  });

  // Regression guard for the shared soft-closed reversal guard extracted onto
  // assertPeriodReversible: reverseBankTransaction must keep throwing the
  // LEDGER_PERIOD_SOFT_CLOSED domain error — with the bank-transaction noun and
  // the plain recovery hint — when the original entry's period is soft_closed.
  test("reversal dedupe guard: reverseBankTransaction rejects soft_closed periods with the bank-transaction message", async () => {
    const acct = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "Reversal Guard THB",
      institutionCode: "REV-GUARD",
      currency: "THB",
      presetId: "wise_csv",
      openingBalanceTx: "0.00",
      openingBalanceDate: "2026-01-01",
      actor,
      correlationId: "trace-rev-guard",
    });

    // Standalone BankTransactionPosted entry in the open Mar period
    // (THB = functional currency, so no FX lookup is involved).
    const posted = await runtime.orchestrator.postBankTransaction({
      orgId,
      entityId,
      bankAccountId: acct.id,
      txnDate: "2026-03-15",
      direction: "inbound",
      amountTx: "1000.00",
      counterAccountId: revenueAcctId,
      memo: "Reversal guard deposit",
      actor,
      correlationId: "trace-rev-guard-post",
    });
    expect(posted.journalEntryId).toBeDefined();

    await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.periods.transitionStatus(tx, {
        entityId,
        periodId: marPeriodId,
        nextStatus: "soft_closed",
        actorUserId: userId,
      }),
    );

    let softClosedErr: unknown;
    try {
      await runtime.orchestrator.reverseBankTransaction({
        orgId,
        entityId,
        journalEntryId: posted.journalEntryId,
        reason: "Try reversing in soft_closed Mar",
        actor,
        correlationId: "trace-rev-guard-rev",
      });
    } catch (err) {
      softClosedErr = err;
    }
    expect(softClosedErr).toBeInstanceOf(LedgerDomainError);
    const e = softClosedErr as LedgerDomainError;
    expect(e.structured.code).toBe("LEDGER_PERIOD_SOFT_CLOSED");
    expect(e.structured.userMessage).toBe(
      "Cannot reverse a bank transaction in a Ready for CPA Review (soft_closed) period.",
    );
    expect(e.structured.recoveryHint).toBe("Reopen the period to 'open' before reversing.");
  });
});
