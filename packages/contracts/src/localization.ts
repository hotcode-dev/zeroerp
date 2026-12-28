import type { JournalEntryPlan, OpsDomainEvent } from "./events.ts";
import type { ZeroErpModule } from "./module.ts";
import type {
  EInvoiceSerializerPort,
  FxRateProviderPort,
  PaymentProofExtractorPort,
  PaymentProofVerifierPort,
  PersistedTaxLineSnapshot,
} from "./ports.ts";
import type {
  CounterpartyLegalType,
  CurrencyCode,
  DecimalString,
  FiscalDate,
  FxRateType,
  SystemAccountRole,
  TaxBorneBy,
  TaxDeductibility,
  TaxPoint,
  TaxRegime,
  UUIDv7,
} from "./primitives.ts";

export interface CoaSeedAccount {
  code: string;
  nameEn: string;
  nameLocal?: string;
  accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
  normalBalance: "debit" | "credit";
  isControlAccount?: boolean;
  systemRole?: SystemAccountRole;
  inactiveInNonVat?: boolean;
}

export interface CoaSeedPlan {
  accounts: readonly CoaSeedAccount[];
}

export interface TaxContextLine {
  lineNo: number;
  lineAmountTx: DecimalString;
  taxPoint: TaxPoint;
  taxDeductibility: TaxDeductibility;
  isReverseCharge: boolean;
  taxBorneBy: TaxBorneBy;
  isContinuousContract: boolean;
  whtIncomeType?: string;
  explicitTaxRate?: DecimalString;
}

export interface TaxContext {
  docType: "invoice" | "bill" | "receipt" | "credit_note" | "debit_note" | "advance_deposit";
  taxRegime: TaxRegime;
  currency: CurrencyCode;
  functionalCurrency: CurrencyCode;
  fxRate: DecimalString;
  counterpartyLegalType: CounterpartyLegalType;
  lines: readonly TaxContextLine[];
}

export interface ComputedTaxLine {
  taxType:
    | "vat_output"
    | "vat_output_deferred"
    | "vat_input"
    | "vat_input_deferred"
    | "vat_non_deductible"
    | "vat_reverse_charge"
    | "wht_payable"
    | "wht_receivable"
    | "sales_tax_output";
  taxRate: DecimalString;
  taxableBaseTx: DecimalString;
  taxAmountTx: DecimalString;
  taxableBaseBaseCcy: DecimalString;
  taxAmountBaseCcy: DecimalString;
  whtIncomeType?: string;
  pndForm?: "pnd3" | "pnd53" | "pnd54";
}

export interface TaxComputationResult {
  subtotalTx: DecimalString;
  taxTotalTx: DecimalString;
  grandTotalTx: DecimalString;
  taxLines: readonly ComputedTaxLine[];
}

export interface SettlementTaxContext {
  direction: "inbound" | "outbound";
  taxRegime: TaxRegime;
  counterpartyLegalType: CounterpartyLegalType;
  currency: CurrencyCode;
  functionalCurrency: CurrencyCode;
  settlementFxRate: DecimalString;
  preVatSettledBaseTx: DecimalString;
  taxBorneBy: TaxBorneBy;
  isContinuousContract: boolean;
  whtIncomeType?: string;
  explicitTaxRate?: DecimalString;
}

export interface DeductionResult {
  whtRate: DecimalString;
  assessableIncomeTx: DecimalString;
  assessableIncomeBase: DecimalString;
  whtAmountTx: DecimalString;
  whtAmountBase: DecimalString;
  whtAbsorbedBase: DecimalString;
  pndForm?: "pnd3" | "pnd53" | "pnd54";
}

export type SystemAccountMap = Readonly<Record<SystemAccountRole, UUIDv7>>;

export interface LockedFxMap {
  readonly functionalCurrency: CurrencyCode;
  readonly functionalScale: number;
  readonly rates: Readonly<
    Record<string, { rate: DecimalString; source: string; date: FiscalDate }>
  >;
}

export type StatutoryDocKind = "invoice" | "tax_invoice_receipt" | "credit_note" | "wht_50_tawi";

export interface DocumentTemplateSpec {
  readonly templatePath: string;
  readonly rootDir: string;
  readonly fontDirs: readonly string[];
}

export interface StatutoryFilingMeta {
  readonly payerTaxId?: string;
  readonly payerBranch?: string;
  readonly payerLegalName?: string;
  readonly taxMonth: string;
}

export interface StatutoryTextExport {
  readonly content: string;
  readonly filenameSuffix: string;
  readonly warnings: string[];
}

export interface StatutoryReportDefinition {
  readonly id: string;
  readonly titleEn: string;
  readonly titleLocal?: string;
  formatCsv(rows: readonly PersistedTaxLineSnapshot[]): string;
  formatXlsx?(rows: readonly PersistedTaxLineSnapshot[]): Promise<Uint8Array>;
  formatText?(
    rows: readonly PersistedTaxLineSnapshot[],
    meta?: StatutoryFilingMeta,
  ): StatutoryTextExport;
}

export interface StatementImportPreset {
  readonly id: string;
  readonly label: string;
  readonly institutionCode: string;
  readonly headerRowIndex: number;
  readonly dateColumn: string;
  readonly dateFormat: "ISO" | "DMY" | "MDY" | "D_MMM_Y";
  readonly yearOffset?: number;
  readonly fallbackEncoding: "utf-8" | "windows-874" | "windows-1252";
  readonly descriptionColumn: string;
  readonly referenceColumn?: string;
  readonly amountMode: "signed" | "split_debit_credit";
  readonly amountColumn?: string;
  readonly debitColumn?: string;
  readonly creditColumn?: string;
  readonly balanceColumn?: string;
}

/**
 * Built-in bank statement import presets. Single source of truth shared by
 * `@zeroerp/core` (`BUILTIN_STATEMENT_PRESETS`) and the localization packs, so
 * the runtime's per-pack preset merge (`resolvePresetsForPack`) can never
 * silently diverge from core.
 */
export const WISE_CSV_PRESET: StatementImportPreset = {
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
};

export const STRIPE_BALANCE_CSV_PRESET: StatementImportPreset = {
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
};

export interface TaxReminderContext {
  readonly taxRegime: TaxRegime;
  readonly taxMonth: string;
  readonly snapshots: readonly PersistedTaxLineSnapshot[];
  readonly deferredInputVatDocCount: number;
  readonly deferredInputVatBase: DecimalString;
}

export interface TaxReminderItem {
  readonly id: string;
  readonly code: string;
  readonly titleEn: string;
  readonly titleLocal?: string;
  readonly dueDate: FiscalDate;
  readonly amountBase: DecimalString;
  readonly itemCount: number;
  readonly severity: "info" | "action_required";
}

export interface LocalizationPack extends ZeroErpModule {
  readonly kind: "localization";
  readonly packApiVersion: 1;
  readonly countryCode: string;
  coaTemplate(): CoaSeedPlan;
  computeDocumentTaxes(ctx: TaxContext, asOfDate: FiscalDate): TaxComputationResult;
  computeSettlementDeductions(ctx: SettlementTaxContext, asOfDate: FiscalDate): DeductionResult;
  buildPostingPlan(
    event: OpsDomainEvent,
    accounts: SystemAccountMap,
    fx: LockedFxMap,
  ): JournalEntryPlan;
  formatters: {
    formatLegalDate(date: FiscalDate, locale: string): string;
    formatAmountInWords(amount: DecimalString, currency: string, locale: string): string;
    formatSubUnitCode?(code: string, locale: string): string;
  };
  statutoryReports: readonly StatutoryReportDefinition[];
  statementPresets?: readonly StatementImportPreset[];
  whtMatchRates?: readonly DecimalString[];
  resolveDefaultFxRateType?(side: "ar" | "ap"): Exclude<FxRateType, "identity">;
  computeTaxReminders?(ctx: TaxReminderContext): readonly TaxReminderItem[];
  resolveDocumentTemplate?(kind: StatutoryDocKind): DocumentTemplateSpec;
  paymentProofExtractor?: PaymentProofExtractorPort;
  paymentProofVerifier?: PaymentProofVerifierPort;
  fxRateProvider?: FxRateProviderPort;
  eInvoiceSerializer?: EInvoiceSerializerPort;
}
