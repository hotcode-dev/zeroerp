import { resolve } from "node:path";
import type { DecimalString, FiscalDate } from "@zeroerp/contracts";
import type {
  DocumentTemplateSpec,
  LocalizationPack,
  StatementImportPreset,
  StatutoryDocKind,
  TaxReminderContext,
  TaxReminderItem,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import { botFxRateProvider } from "./bot-fx.ts";
import { buildThaiCoaTemplate } from "./coa.ts";
import { thaiEtdaCiiSerializer } from "./etda-cii.ts";
import {
  formatThaiAmountInWords,
  formatThaiBranchCode,
  formatThaiLegalDate,
} from "./formatters.ts";
import { buildThaiMcpTools } from "./mcp-tools.ts";
import { promptPayMiniQrExtractor } from "./mini-qr.ts";
import { buildThaiPostingPlan } from "./posting-rules.ts";
import { THAI_STATUTORY_REPORTS } from "./reports.ts";
import { ThaiDocumentExtensionSchema, ThaiPartyExtensionSchema } from "./schemas.ts";
import { computeThaiDocumentTaxes, computeThaiSettlementDeductions } from "./tax-calculator.ts";

export * from "./bot-fx.ts";
export * from "./coa.ts";
export * from "./formatters.ts";
export * from "./mcp-tools.ts";
export * from "./mini-qr.ts";
export * from "./posting-rules.ts";
export * from "./reports.ts";
export * from "./schemas.ts";
export * from "./tax-calculator.ts";

const PACK_ROOT_DIR = resolve(import.meta.dir, "..");
const TEMPLATE_FILE_BY_KIND: Record<StatutoryDocKind, string> = {
  invoice: "templates/invoice.typ",
  tax_invoice_receipt: "templates/tax-invoice-receipt.typ",
  credit_note: "templates/credit-note.typ",
  wht_50_tawi: "templates/wht-50-tawi.typ",
};

function nextMonthFilingDate(taxMonth: string, day: number): FiscalDate {
  const [yStr, mStr] = taxMonth.split("-");
  let year = Number.parseInt(yStr ?? "2026", 10);
  let month = Number.parseInt(mStr ?? "1", 10) + 1;
  if (month > 12) {
    year += 1;
    month = 1;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` as FiscalDate;
}

export function computeThaiTaxReminders(ctx: TaxReminderContext): TaxReminderItem[] {
  const reminders: TaxReminderItem[] = [];
  const eFilingWhtPp36Due = nextMonthFilingDate(ctx.taxMonth, 15);
  const eFilingPp30Due = nextMonthFilingDate(ctx.taxMonth, 23);

  const activeRows = ctx.snapshots.filter((s) => s.taxDocumentStatus !== "cancelled");

  // 1. VAT-Registered only: PP 30 Net VAT & Deferred Input VAT awaiting vendor Tax Invoices.
  if (ctx.taxRegime === "vat_registered") {
    let vatOutput = new Decimal(0);
    let vatInput = new Decimal(0);
    let pp30Count = 0;
    for (const r of activeRows) {
      if (r.taxType === "vat_output") {
        vatOutput = vatOutput.plus(r.taxAmountBaseCcy);
        pp30Count += 1;
      } else if (r.taxType === "vat_input") {
        vatInput = vatInput.plus(r.taxAmountBaseCcy);
        pp30Count += 1;
      }
    }
    const netVat = vatOutput.minus(vatInput).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
    reminders.push({
      id: "pp30",
      code: "PP30",
      titleEn: "PP 30 Monthly VAT Return",
      titleLocal: "ภ.พ. 30 แบบแสดงรายการภาษีมูลค่าเพิ่ม",
      dueDate: eFilingPp30Due,
      amountBase: netVat as DecimalString,
      itemCount: pp30Count,
      severity: "action_required",
    });

    if (ctx.deferredInputVatDocCount > 0) {
      reminders.push({
        id: "deferred_input_vat",
        code: "VAT_DEFERRED",
        titleEn: "Deferred Input VAT Awaiting Vendor Tax Invoices",
        titleLocal: "ภาษีซื้อยังไม่ถึงกำหนด (รอใบกำกับภาษีผู้ขาย)",
        dueDate: eFilingPp30Due,
        amountBase: new Decimal(ctx.deferredInputVatBase)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          .toFixed(2) as DecimalString,
        itemCount: ctx.deferredInputVatDocCount,
        severity: "action_required",
      });
    }
  }

  // 2. Both Non-VAT and VAT-Registered: PP 36 foreign-service reverse-charge VAT (7%).
  let pp36Total = new Decimal(0);
  let pp36Count = 0;
  for (const r of activeRows) {
    if (r.taxType === "vat_reverse_charge") {
      pp36Total = pp36Total.plus(r.taxAmountBaseCcy);
      pp36Count += 1;
    }
  }
  reminders.push({
    id: "pp36",
    code: "PP36",
    titleEn: "PP 36 Foreign Service Reverse-Charge VAT",
    titleLocal: "ภ.พ. 36 ภาษีมูลค่าเพิ่มบริการต่างประเทศ",
    dueDate: eFilingWhtPp36Due,
    amountBase: pp36Total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2) as DecimalString,
    itemCount: pp36Count,
    severity: pp36Count > 0 ? "action_required" : "info",
  });

  // 3. Both Non-VAT and VAT-Registered: PND 3 / 53 / 54 Withholding Tax payable.
  const pndForms: ReadonlyArray<{
    form: "pnd3" | "pnd53" | "pnd54";
    code: string;
    titleEn: string;
    titleLocal: string;
  }> = [
    {
      form: "pnd3",
      code: "PND3",
      titleEn: "PND 3 Individual Withholding Tax",
      titleLocal: "ภ.ง.ด. 3 ภาษีหัก ณ ที่จ่ายบุคคลธรรมดา",
    },
    {
      form: "pnd53",
      code: "PND53",
      titleEn: "PND 53 Corporate Withholding Tax",
      titleLocal: "ภ.ง.ด. 53 ภาษีหัก ณ ที่จ่ายนิติบุคคล",
    },
    {
      form: "pnd54",
      code: "PND54",
      titleEn: "PND 54 Foreign Corporate Withholding Tax",
      titleLocal: "ภ.ง.ด. 54 ภาษีหัก ณ ที่จ่ายบริษัทต่างประเทศ",
    },
  ];

  let anyWht = false;
  for (const def of pndForms) {
    let total = new Decimal(0);
    let count = 0;
    for (const r of activeRows) {
      if (r.taxType === "wht_payable" && r.pndForm === def.form) {
        total = total.plus(r.taxAmountBaseCcy);
        count += 1;
      }
    }
    if (count > 0) {
      anyWht = true;
      reminders.push({
        id: def.form,
        code: def.code,
        titleEn: def.titleEn,
        titleLocal: def.titleLocal,
        dueDate: eFilingWhtPp36Due,
        amountBase: total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2) as DecimalString,
        itemCount: count,
        severity: "action_required",
      });
    }
  }

  if (!anyWht) {
    reminders.push({
      id: "pnd_wht",
      code: "PND3/53/54",
      titleEn: "PND 3 / 53 / 54 Withholding Tax",
      titleLocal: "ภ.ง.ด. 3 / 53 / 54 ภาษีหัก ณ ที่จ่าย",
      dueDate: eFilingWhtPp36Due,
      amountBase: "0.00",
      itemCount: 0,
      severity: "info",
    });
  }

  return reminders;
}

export function resolveThaiDocumentTemplate(kind: StatutoryDocKind): DocumentTemplateSpec {
  return {
    templatePath: resolve(PACK_ROOT_DIR, TEMPLATE_FILE_BY_KIND[kind]),
    rootDir: PACK_ROOT_DIR,
    fontDirs: [resolve(PACK_ROOT_DIR, "fonts")],
  };
}

export const THAI_STATEMENT_PRESETS: readonly StatementImportPreset[] = [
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

export const thaiLocalizationPack: LocalizationPack = {
  packApiVersion: 1,
  moduleApiVersion: 1,
  builtin: false,
  requires: {
    "core.ledger": "^0.1.0",
    "core.invoicing": "^0.1.0",
    "core.expenses": "^0.1.0",
    "core.settlements": "^0.1.0",
  },
  id: "pack.th",
  description:
    "Thailand localization pack: Thai COA, 7% VAT, WHT (PND.3/53), 50 Tawi certificates, BOT FX rates, and ETDA e-Tax Invoice.",
  translations: {
    th: {
      "module.description":
        "ชุดกฎหมายบัญชีไทย: ผังบัญชีไทย VAT 7% ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.3/53) หนังสือรับรอง 50 ทวิ อัตราแลกเปลี่ยน ธปท. และ ETDA e-Tax Invoice",
    },
  },
  packageName: "@zeroerp/pack-th",
  version: "0.1.0",
  kind: "localization",
  countryCode: "TH",
  partyExtensionSchema: ThaiPartyExtensionSchema,
  documentExtensionSchema: ThaiDocumentExtensionSchema,
  coaTemplate: buildThaiCoaTemplate,
  computeDocumentTaxes: computeThaiDocumentTaxes,
  computeSettlementDeductions: computeThaiSettlementDeductions,
  buildPostingPlan: buildThaiPostingPlan,
  formatters: {
    formatLegalDate: formatThaiLegalDate,
    formatAmountInWords: formatThaiAmountInWords,
    formatSubUnitCode: formatThaiBranchCode,
  },
  statutoryReports: THAI_STATUTORY_REPORTS,
  statementPresets: THAI_STATEMENT_PRESETS,
  whtMatchRates: ["0.01", "0.02", "0.03", "0.05"],
  resolveDefaultFxRateType: (side) => (side === "ar" ? "central_bank_buy" : "central_bank_sell"),
  computeTaxReminders: computeThaiTaxReminders,
  resolveDocumentTemplate: resolveThaiDocumentTemplate,
  paymentProofExtractor: promptPayMiniQrExtractor,
  fxRateProvider: botFxRateProvider,
  eInvoiceSerializer: thaiEtdaCiiSerializer,
  registerMcpTools: buildThaiMcpTools,
};
