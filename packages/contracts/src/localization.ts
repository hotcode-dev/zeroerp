import type { JournalEntryPlan, OpsDomainEvent } from "./events.ts";
import type { ZeroErpModule } from "./module.ts";
import type {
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
    | "wht_receivable";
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

export interface StatutoryReportDefinition {
  readonly id: string;
  readonly titleEn: string;
  readonly titleLocal?: string;
  formatCsv(rows: readonly PersistedTaxLineSnapshot[]): string;
  formatXlsx?(rows: readonly PersistedTaxLineSnapshot[]): Promise<Uint8Array>;
}

// Phase 2C non-normative e-invoicing placeholders.
export interface EInvoiceSerializerPort {
  serialize(doc: Record<string, unknown>): Promise<Uint8Array>;
}

export interface DocumentSignerPort {
  sign(pdfBytes: Uint8Array): Promise<Uint8Array>;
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
  resolveDocumentTemplate?(kind: StatutoryDocKind): DocumentTemplateSpec;
  paymentProofExtractor?: PaymentProofExtractorPort;
  paymentProofVerifier?: PaymentProofVerifierPort;
  fxRateProvider?: FxRateProviderPort;
  eInvoiceSerializer?: EInvoiceSerializerPort;
  documentSigner?: DocumentSignerPort;
}

export interface ConnectorSyncContext {
  readonly orgId: UUIDv7;
  readonly entityId: UUIDv7;
  readonly sinceIso?: string;
}

export interface ExternalEventBatch {
  readonly provider: string;
  readonly events: readonly {
    externalEventId: string;
    eventDate?: FiscalDate;
    amountTx?: DecimalString;
    currency?: CurrencyCode;
    rawPayload: Record<string, unknown>;
  }[];
}

export interface ExternalConnector extends ZeroErpModule {
  readonly kind: "connector";
  readonly connectorApiVersion: 1;
  readonly providerKey: string;
  syncExternalEvents(ctx: ConnectorSyncContext): Promise<ExternalEventBatch>;
  handleWebhook?(req: Request): Promise<Response>;
}
