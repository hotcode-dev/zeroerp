import type { DecimalString, FiscalDate } from "@zeroerp/contracts";
import type {
  LocalizationPack,
  StatementImportPreset,
  TaxReminderContext,
  TaxReminderItem,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import { z } from "zod";
import { buildGlobalCoaTemplate } from "./coa.ts";
import { formatGlobalAmountInWords, formatGlobalLegalDate } from "./formatters.ts";
import { buildGlobalPostingPlan } from "./posting-rules.ts";
import { GLOBAL_STATUTORY_REPORTS } from "./reports.ts";
import { computeGlobalDocumentTaxes, computeGlobalSettlementDeductions } from "./tax-calculator.ts";
import { globalUblPeppolSerializer } from "./ubl-peppol.ts";

export * from "./coa.ts";
export * from "./formatters.ts";
export * from "./posting-rules.ts";
export * from "./reports.ts";
export * from "./tax-calculator.ts";

export const GlobalPartyExtensionSchema = z.object({
  countryCode: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  taxRegistrationId: z.string().max(64).optional(),
});

export const GlobalDocumentExtensionSchema = z.object({
  taxJurisdiction: z.string().max(64).optional(),
  taxRate: z.string().optional(),
});

function nextMonthDueDate(taxMonth: string, day: number): FiscalDate {
  const [yStr, mStr] = taxMonth.split("-");
  let year = Number.parseInt(yStr ?? "2026", 10);
  let month = Number.parseInt(mStr ?? "1", 10) + 1;
  if (month > 12) {
    year += 1;
    month = 1;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` as FiscalDate;
}

export function computeGlobalTaxReminders(ctx: TaxReminderContext): TaxReminderItem[] {
  const reminders: TaxReminderItem[] = [];
  const activeRows = ctx.snapshots.filter((s) => s.taxDocumentStatus !== "cancelled");
  const dueDate = nextMonthDueDate(ctx.taxMonth, 20);

  if (ctx.taxRegime === "sales_tax") {
    let salesTaxOutput = new Decimal(0);
    let count = 0;
    for (const r of activeRows) {
      if (r.taxType === "sales_tax_output") {
        salesTaxOutput = salesTaxOutput.plus(r.taxAmountBaseCcy);
        count += 1;
      }
    }
    reminders.push({
      id: "sales_tax_return",
      code: "SALES_TAX",
      titleEn: "Sales Tax Return",
      dueDate,
      amountBase: salesTaxOutput
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .toFixed(2) as DecimalString,
      itemCount: count,
      severity: count > 0 ? "action_required" : "info",
    });
  } else if (ctx.taxRegime === "vat_registered") {
    let vatOutput = new Decimal(0);
    let vatInput = new Decimal(0);
    let count = 0;
    for (const r of activeRows) {
      if (r.taxType === "vat_output") {
        vatOutput = vatOutput.plus(r.taxAmountBaseCcy);
        count += 1;
      } else if (r.taxType === "vat_input") {
        vatInput = vatInput.plus(r.taxAmountBaseCcy);
        count += 1;
      }
    }
    const netVat = vatOutput.minus(vatInput).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
    reminders.push({
      id: "vat_return",
      code: "VAT",
      titleEn: "VAT Return",
      dueDate,
      amountBase: netVat as DecimalString,
      itemCount: count,
      severity: count > 0 ? "action_required" : "info",
    });
  }

  return reminders;
}

export const GLOBAL_STATEMENT_PRESETS: readonly StatementImportPreset[] = [
  {
    id: "wise_csv",
    label: "Wise Business CSV",
    institutionCode: "WISE",
    headerRowIndex: 0,
    dateColumn: "Date",
    dateFormat: "DMY",
    fallbackEncoding: "utf-8",
    descriptionColumn: "Description",
    referenceColumn: "Payment Reference",
    amountMode: "signed",
    amountColumn: "Amount",
    balanceColumn: "Running Balance",
  },
  {
    id: "stripe_balance_csv",
    label: "Stripe Balance Transactions CSV",
    institutionCode: "STRIPE",
    headerRowIndex: 0,
    dateColumn: "Created (UTC)",
    dateFormat: "ISO",
    fallbackEncoding: "utf-8",
    descriptionColumn: "Description",
    referenceColumn: "id",
    amountMode: "signed",
    amountColumn: "Net",
  },
];

export const globalLocalizationPack: LocalizationPack = {
  packApiVersion: 1,
  moduleApiVersion: 1,
  builtin: false,
  requires: {
    "core.ledger": "^0.1.0",
    "core.invoicing": "^0.1.0",
    "core.expenses": "^0.1.0",
    "core.settlements": "^0.1.0",
  },
  id: "pack.global",
  description:
    "International localization pack: multi-currency accounting, OFX/ISO 20022 camt.053 statements, and UBL/Peppol e-invoicing.",
  translations: {
    th: {
      "module.description":
        "ชุดกฎหมายบัญชีสากล: บัญชีหลายสกุลเงิน รายการเดินบัญชี OFX/ISO 20022 camt.053 และใบกำกับภาษี UBL/Peppol",
    },
  },
  packageName: "@zeroerp/pack-global",
  version: "0.1.0",
  kind: "localization",
  countryCode: "XX",
  partyExtensionSchema: GlobalPartyExtensionSchema,
  documentExtensionSchema: GlobalDocumentExtensionSchema,
  coaTemplate: buildGlobalCoaTemplate,
  computeDocumentTaxes: computeGlobalDocumentTaxes,
  computeSettlementDeductions: computeGlobalSettlementDeductions,
  buildPostingPlan: buildGlobalPostingPlan,
  formatters: {
    formatLegalDate: formatGlobalLegalDate,
    formatAmountInWords: formatGlobalAmountInWords,
  },
  statutoryReports: GLOBAL_STATUTORY_REPORTS,
  statementPresets: GLOBAL_STATEMENT_PRESETS,
  resolveDefaultFxRateType: (side) => (side === "ar" ? "central_bank_buy" : "central_bank_sell"),
  computeTaxReminders: computeGlobalTaxReminders,
  eInvoiceSerializer: globalUblPeppolSerializer,
};
