import {
  type JournalEntryPlan,
  type JournalLinePlan,
  newUuidV7,
  type OpsDomainEvent,
} from "@zeroerp/contracts";
import type {
  CoaSeedPlan,
  ComputedTaxLine,
  LocalizationPack,
  LockedFxMap,
  SystemAccountMap,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";

const FLAT_TAX_RATE = new Decimal("0.05");

function r2(d: Decimal, scale: number): string {
  return d.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale);
}

/**
 * Minimal country-agnostic stub LocalizationPack (`0%` Non-VAT / flat `5%` VAT)
 * proving Goal G7: Core + Ledger + Runtime operate with zero Thailand-specific coupling.
 */
export const minimalStubPack: LocalizationPack = {
  packApiVersion: 1,
  moduleApiVersion: 1,
  builtin: false,
  requires: {
    "core.ledger": "^0.1.0",
    "core.invoicing": "^0.1.0",
    "core.expenses": "^0.1.0",
    "core.settlements": "^0.1.0",
  },
  id: "pack.minimal",
  packageName: "@zeroerp/pack-minimal-stub",
  version: "0.1.0",
  kind: "localization",
  countryCode: "XX",
  coaTemplate(): CoaSeedPlan {
    return {
      accounts: [
        {
          code: "1000",
          nameEn: "Cash",
          accountType: "asset",
          normalBalance: "debit",
          systemRole: "CASH_DEFAULT",
        },
        {
          code: "1090",
          nameEn: "Payout Clearing",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "PAYOUT_CLEARING",
        },
        {
          code: "1100",
          nameEn: "Accounts Receivable",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "AR_CONTROL",
        },
        {
          code: "1200",
          nameEn: "Vendor Advances",
          accountType: "asset",
          normalBalance: "debit",
          systemRole: "VENDOR_ADVANCES",
        },
        {
          code: "1300",
          nameEn: "Input Tax",
          accountType: "asset",
          normalBalance: "debit",
          systemRole: "VAT_INPUT",
          inactiveInNonVat: true,
        },
        {
          code: "1310",
          nameEn: "Deferred Input Tax",
          accountType: "asset",
          normalBalance: "debit",
          systemRole: "VAT_INPUT_DEFERRED",
          inactiveInNonVat: true,
        },
        {
          code: "1350",
          nameEn: "WHT Receivable",
          accountType: "asset",
          normalBalance: "debit",
          systemRole: "WHT_RECEIVABLE",
        },
        {
          code: "2000",
          nameEn: "Accounts Payable",
          accountType: "liability",
          normalBalance: "credit",
          isControlAccount: true,
          systemRole: "AP_CONTROL",
        },
        {
          code: "2100",
          nameEn: "Customer Advances",
          accountType: "liability",
          normalBalance: "credit",
          systemRole: "ADVANCE_DEPOSIT_LIABILITY",
        },
        {
          code: "2200",
          nameEn: "Output Tax",
          accountType: "liability",
          normalBalance: "credit",
          systemRole: "VAT_OUTPUT",
          inactiveInNonVat: true,
        },
        {
          code: "2210",
          nameEn: "Deferred Output Tax",
          accountType: "liability",
          normalBalance: "credit",
          systemRole: "VAT_OUTPUT_DEFERRED",
          inactiveInNonVat: true,
        },
        {
          code: "2250",
          nameEn: "WHT Payable",
          accountType: "liability",
          normalBalance: "credit",
          systemRole: "WHT_PAYABLE",
        },
        {
          code: "3000",
          nameEn: "Owner Equity",
          accountType: "equity",
          normalBalance: "credit",
          systemRole: "OWNER_EQUITY",
        },
        {
          code: "3100",
          nameEn: "Retained Earnings",
          accountType: "equity",
          normalBalance: "credit",
          systemRole: "RETAINED_EARNINGS",
        },
        {
          code: "3900",
          nameEn: "Opening Balance Equity",
          accountType: "equity",
          normalBalance: "credit",
          systemRole: "OPENING_BALANCE_EQUITY",
        },
        { code: "4000", nameEn: "Revenue", accountType: "revenue", normalBalance: "credit" },
        {
          code: "4900",
          nameEn: "Realized FX Gain",
          accountType: "revenue",
          normalBalance: "credit",
          systemRole: "FX_GAIN_REALIZED",
        },
        {
          code: "4910",
          nameEn: "Unrealized FX Gain",
          accountType: "revenue",
          normalBalance: "credit",
          systemRole: "FX_GAIN_UNREALIZED",
        },
        {
          code: "5000",
          nameEn: "Operating Expense",
          accountType: "expense",
          normalBalance: "debit",
        },
        {
          code: "5100",
          nameEn: "Bank Fees",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "BANK_FEES_EXPENSE",
        },
        {
          code: "5150",
          nameEn: "WHT Absorbed",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "WHT_ABSORBED_EXPENSE",
        },
        {
          code: "5900",
          nameEn: "Realized FX Loss",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "FX_LOSS_REALIZED",
        },
        {
          code: "5910",
          nameEn: "Unrealized FX Loss",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "FX_LOSS_UNREALIZED",
        },
        {
          code: "5990",
          nameEn: "Rounding Variance",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "ROUNDING_VARIANCE",
        },
      ],
    };
  },
  computeDocumentTaxes(ctx) {
    const fx = new Decimal(ctx.fxRate);
    let sub = new Decimal(0);
    let tax = new Decimal(0);
    const taxLines: ComputedTaxLine[] = [];
    for (const l of ctx.lines) {
      const amt = new Decimal(l.lineAmountTx);
      sub = sub.plus(amt);
      if (ctx.taxRegime === "vat_registered" && l.taxDeductibility !== "exempt") {
        const t = amt.mul(FLAT_TAX_RATE).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        tax = tax.plus(t);
        taxLines.push({
          taxType: ctx.docType === "bill" ? "vat_input" : "vat_output",
          taxRate: "0.05",
          taxableBaseTx: amt.toFixed(2),
          taxAmountTx: t.toFixed(2),
          taxableBaseBaseCcy: amt.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
          taxAmountBaseCcy: t.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
        });
      }
    }
    return {
      subtotalTx: sub.toFixed(2),
      taxTotalTx: tax.toFixed(2),
      grandTotalTx: sub.plus(tax).toFixed(2),
      taxLines,
    };
  },
  computeSettlementDeductions(ctx) {
    const base = new Decimal(ctx.preVatSettledBaseTx);
    const baseB = base.mul(ctx.settlementFxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
      whtRate: "0",
      assessableIncomeTx: base.toFixed(2),
      assessableIncomeBase: baseB.toFixed(2),
      whtAmountTx: "0.00",
      whtAmountBase: "0.00",
      whtAbsorbedBase: "0.00",
    };
  },
  buildPostingPlan(
    event: OpsDomainEvent,
    accounts: SystemAccountMap,
    fx: LockedFxMap,
  ): JournalEntryPlan {
    const scale = fx.functionalScale;
    const baseHeader = {
      entryId: newUuidV7(),
      orgId: event.orgId,
      entityId: event.entityId,
      entryDate: event.accountingDate,
      sourceModule: "pack.minimal",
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
      const grand = new Decimal(p.grandTotalTx);
      const lines: JournalLinePlan[] = [
        {
          accountId: accounts.AR_CONTROL,
          txCurrency: p.currency,
          txDebit: r2(grand, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: r2(grand.mul(rate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
        ...p.lines.map((l) => ({
          accountId: l.accountId,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(new Decimal(l.lineAmountTx), scale),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: "0",
          baseCredit: r2(new Decimal(l.lineAmountTx).mul(rate), scale),
          isFunctionalAdjustment: false,
        })),
      ];
      const tax = new Decimal(p.taxTotalTx);
      if (tax.gt(0)) {
        lines.push({
          accountId: accounts.VAT_OUTPUT,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(tax, scale),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: "0",
          baseCredit: r2(tax.mul(rate), scale),
          isFunctionalAdjustment: false,
        });
      }
      return { ...baseHeader, entryType: "standard", lines };
    }

    if (event.eventType === "PurchaseBillPosted") {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const grand = new Decimal(p.grandTotalTx);
      const lines: JournalLinePlan[] = [
        ...p.lines.map((l) => ({
          accountId: l.accountId,
          txCurrency: p.currency,
          txDebit: r2(new Decimal(l.lineAmountTx), scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: r2(new Decimal(l.lineAmountTx).mul(rate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        })),
      ];
      const tax = new Decimal(p.taxTotalTx);
      if (tax.gt(0)) {
        lines.push({
          accountId: accounts.VAT_INPUT,
          txCurrency: p.currency,
          txDebit: r2(tax, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: p.fxRateSource,
          fxRateDate: p.fxRateDate,
          baseDebit: r2(tax.mul(rate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
      }
      lines.push({
        accountId: accounts.AP_CONTROL,
        txCurrency: p.currency,
        txDebit: "0",
        txCredit: r2(grand, scale),
        fxRate: p.fxRate,
        fxRateType: p.fxRateType,
        fxRateSource: p.fxRateSource,
        fxRateDate: p.fxRateDate,
        baseDebit: "0",
        baseCredit: r2(grand.mul(rate), scale),
        isFunctionalAdjustment: false,
      });
      return { ...baseHeader, entryType: "standard", lines };
    }

    throw new Error(`pack.minimal stub does not implement ${event.eventType}`);
  },
  formatters: {
    formatLegalDate: (d) => d,
    formatAmountInWords: (a, c) => `${c} ${a}`,
  },
  computeTaxReminders: (ctx) => {
    if (ctx.taxRegime !== "vat_registered") return [];
    let total = new Decimal(0);
    let count = 0;
    for (const s of ctx.snapshots) {
      if (s.taxType === "vat_output") {
        total = total.plus(s.taxAmountBaseCcy);
        count += 1;
      } else if (s.taxType === "vat_input") {
        total = total.minus(s.taxAmountBaseCcy);
        count += 1;
      }
    }
    return [
      {
        id: "generic_vat",
        code: "VAT",
        titleEn: "Periodic VAT Return",
        dueDate: `${ctx.taxMonth}-28`,
        amountBase: total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
        itemCount: count,
        severity: count > 0 ? "action_required" : "info",
      },
    ];
  },
  statutoryReports: [],
};
