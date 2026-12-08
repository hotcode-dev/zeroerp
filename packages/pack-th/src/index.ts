import { resolve } from "node:path";
import type {
  DocumentTemplateSpec,
  LocalizationPack,
  StatutoryDocKind,
} from "@zeroerp/contracts/server";
import { botFxRateProvider } from "./bot-fx.ts";
import { buildThaiCoaTemplate } from "./coa.ts";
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

export function resolveThaiDocumentTemplate(kind: StatutoryDocKind): DocumentTemplateSpec {
  return {
    templatePath: resolve(PACK_ROOT_DIR, TEMPLATE_FILE_BY_KIND[kind]),
    rootDir: PACK_ROOT_DIR,
    fontDirs: [resolve(PACK_ROOT_DIR, "fonts")],
  };
}

export const thaiLocalizationPack: LocalizationPack = {
  moduleApiVersion: 1,
  packApiVersion: 1,
  id: "pack.th",
  packageName: "@zeroerp/pack-th",
  version: "0.1.0",
  kind: "localization",
  builtin: false,
  countryCode: "TH",
  requires: {
    "core.ledger": "^0.1.0",
    "core.invoicing": "^0.1.0",
    "core.expenses": "^0.1.0",
    "core.settlements": "^0.1.0",
  },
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
  resolveDocumentTemplate: resolveThaiDocumentTemplate,
  paymentProofExtractor: promptPayMiniQrExtractor,
  fxRateProvider: botFxRateProvider,
  registerMcpTools: buildThaiMcpTools,
};
