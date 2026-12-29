import { z } from "zod";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  FxRateTypeSchema,
  type HumanPostingActorSchema,
  JournalEntryTypeSchema,
  TaxBorneBySchema,
  TaxDeductibilitySchema,
  TaxPointSchema,
  TaxRegimeSchema,
  TaxReportingActionSchema,
  UuidSchema,
} from "./primitives.ts";

export const OpsEventTypeSchema = z
  .enum([
    "SalesInvoicePosted",
    "PurchaseBillPosted",
    "SettlementPosted",
    "BankTransactionPosted",
    "AdvanceReceived",
    "AdvanceApplied",
    "CreditNotePosted",
    "DebitNotePosted",
    "TaxInvoiceAttached",
    "ManualJournalPosted",
    "EntryReversed",
    "PeriodFXRevaluationPosted",
  ])
  .meta({ id: "OpsEventType" });
export type OpsEventType = z.infer<typeof OpsEventTypeSchema>;

export const DocumentLinePayloadSchema = z.object({
  lineNo: z.number().int().positive(),
  description: z.string().min(1),
  accountId: UuidSchema,
  quantity: DecimalStringSchema,
  unitPriceTx: DecimalStringSchema,
  lineAmountTx: DecimalStringSchema,
  taxPoint: TaxPointSchema,
  taxDeductibility: TaxDeductibilitySchema,
  isReverseCharge: z.boolean().default(false),
  taxBorneBy: TaxBorneBySchema.default("payee"),
  isContinuousContract: z.boolean().default(false),
  whtIncomeType: z.string().min(1).optional(),
});
export type DocumentLinePayload = z.infer<typeof DocumentLinePayloadSchema>;

export const CommercialDocumentEventPayloadSchema = z.object({
  documentId: UuidSchema,
  docNumber: z.string().min(1),
  contactId: UuidSchema,
  issueDate: FiscalDateSchema,
  taxDate: FiscalDateSchema,
  currency: CurrencyCodeSchema,
  fxRate: DecimalStringSchema,
  fxRateType: FxRateTypeSchema,
  fxRateDate: FiscalDateSchema,
  fxRateSource: z.string().min(1),
  subtotalTx: DecimalStringSchema,
  taxTotalTx: DecimalStringSchema,
  grandTotalTx: DecimalStringSchema,
  taxRegime: TaxRegimeSchema,
  taxReportingAction: TaxReportingActionSchema.default("normal"),
  lines: z.array(DocumentLinePayloadSchema).min(1),
});

export const SettlementAllocationPayloadSchema = z.object({
  documentId: UuidSchema,
  allocatedDocCcy: DecimalStringSchema,
  bookingFxRate: DecimalStringSchema,
  settlementFxRate: DecimalStringSchema,
  settledFunctionalCcy: DecimalStringSchema,
  realizedFxGainLoss: DecimalStringSchema,
  taxDocumentId: UuidSchema.optional(),
  taxDocumentNumber: z.string().optional(),
  deferredVatClearedBase: DecimalStringSchema.optional(),
  outputVatDueBase: DecimalStringSchema.optional(),
  vatFxDeltaBase: DecimalStringSchema.optional(),
});
export type SettlementAllocationPayload = z.infer<typeof SettlementAllocationPayloadSchema>;

export const SettlementPostedPayloadSchema = z.object({
  paymentId: UuidSchema,
  direction: z.enum(["inbound", "outbound"]),
  contactId: UuidSchema,
  paymentDate: FiscalDateSchema,
  currency: CurrencyCodeSchema,
  grossAmountTx: DecimalStringSchema,
  bankFeeTx: DecimalStringSchema,
  whtDeductedTx: DecimalStringSchema,
  whtAbsorbedBase: DecimalStringSchema.optional(),
  netCashTx: DecimalStringSchema,
  settlementFxRate: DecimalStringSchema,
  settlementFxType: FxRateTypeSchema,
  settlementFxDate: FiscalDateSchema,
  settlementFxSource: z.string().min(1),
  cashAccountId: UuidSchema,
  allocations: z.array(SettlementAllocationPayloadSchema).min(1),
});

export const BankTransactionPostedPayloadSchema = z.object({
  bankAccountId: UuidSchema,
  glAccountId: UuidSchema,
  txnDate: FiscalDateSchema,
  direction: z.enum(["inbound", "outbound"]),
  amountTx: DecimalStringSchema,
  bankFeeTx: DecimalStringSchema.default("0"),
  currency: CurrencyCodeSchema,
  counterAccountId: UuidSchema,
  fxRate: DecimalStringSchema,
  fxRateType: FxRateTypeSchema,
  fxRateDate: FiscalDateSchema,
  fxRateSource: z.string().min(1),
  clearsJournalLineId: UuidSchema.optional(),
  clearedOriginalCurrency: CurrencyCodeSchema.optional(),
  clearedOriginalTxAmount: DecimalStringSchema.optional(),
  clearedOriginalBaseAmount: DecimalStringSchema.optional(),
  memo: z.string().min(1),
});

export const AdvanceReceivedPayloadSchema = z.object({
  documentId: UuidSchema,
  docNumber: z.string().min(1),
  contactId: UuidSchema,
  receiptDate: FiscalDateSchema,
  currency: CurrencyCodeSchema,
  fxRate: DecimalStringSchema,
  netAdvanceTx: DecimalStringSchema,
  vatAmountTx: DecimalStringSchema,
  whtDeductedTx: DecimalStringSchema,
  cashAccountId: UuidSchema,
  taxDocumentNumber: z.string().optional(),
});

export const AdvanceAppliedPayloadSchema = z.object({
  advanceDocumentId: UuidSchema,
  targetInvoiceId: UuidSchema,
  appliedDate: FiscalDateSchema,
  currency: CurrencyCodeSchema,
  bookingFxRate: DecimalStringSchema,
  appliedAmountTx: DecimalStringSchema,
});

export const CreditOrDebitNotePayloadSchema = CommercialDocumentEventPayloadSchema.extend({
  originalDocumentId: UuidSchema,
  originalTaxInvoiceNo: z.string().optional(),
  reasonCode: z.string().min(1),
  unpaidPortionVatBase: DecimalStringSchema.optional(),
  paidPortionVatBase: DecimalStringSchema.optional(),
});

export const TaxInvoiceAttachedPayloadSchema = z.object({
  documentId: UuidSchema,
  taxDocumentId: UuidSchema,
  vendorTaxInvoiceNo: z.string().min(1),
  claimDate: FiscalDateSchema,
  inputVatBase: DecimalStringSchema,
});

export const ManualJournalLineInputSchema = z.object({
  accountId: UuidSchema,
  txCurrency: CurrencyCodeSchema,
  txDebit: DecimalStringSchema,
  txCredit: DecimalStringSchema,
  fxRate: DecimalStringSchema,
  fxRateType: FxRateTypeSchema,
  fxRateSource: z.string().min(1),
  fxRateDate: FiscalDateSchema,
  baseDebit: DecimalStringSchema,
  baseCredit: DecimalStringSchema,
  isFunctionalAdjustment: z.boolean().default(false),
});

export const ManualJournalPostedPayloadSchema = z.object({
  entryType: JournalEntryTypeSchema,
  memo: z.string().min(1),
  lines: z.array(ManualJournalLineInputSchema).min(2),
});

export const EntryReversedPayloadSchema = z.object({
  reversesEntryId: UuidSchema,
  reason: z.string().min(1),
  orchestratorAuthorized: z.boolean().default(false),
});

export const PeriodFXRevaluationPayloadSchema = z.object({
  periodEndDate: FiscalDateSchema,
  lines: z
    .array(
      z.object({
        accountId: UuidSchema,
        txCurrency: CurrencyCodeSchema,
        baseDelta: DecimalStringSchema,
        fxRate: DecimalStringSchema,
        fxRateSource: z.string().min(1),
      }),
    )
    .min(1),
});

export const OpsEventPayloadSchemas = {
  SalesInvoicePosted: CommercialDocumentEventPayloadSchema,
  PurchaseBillPosted: CommercialDocumentEventPayloadSchema,
  SettlementPosted: SettlementPostedPayloadSchema,
  BankTransactionPosted: BankTransactionPostedPayloadSchema,
  AdvanceReceived: AdvanceReceivedPayloadSchema,
  AdvanceApplied: AdvanceAppliedPayloadSchema,
  CreditNotePosted: CreditOrDebitNotePayloadSchema,
  DebitNotePosted: CreditOrDebitNotePayloadSchema,
  TaxInvoiceAttached: TaxInvoiceAttachedPayloadSchema,
  ManualJournalPosted: ManualJournalPostedPayloadSchema,
  EntryReversed: EntryReversedPayloadSchema,
  PeriodFXRevaluationPosted: PeriodFXRevaluationPayloadSchema,
} as const;

export type OpsEventPayloadMap = {
  [K in OpsEventType]: z.infer<(typeof OpsEventPayloadSchemas)[K]>;
};

export interface DomainEventEnvelope<
  TType extends OpsEventType = OpsEventType,
  TPayload = OpsEventPayloadMap[TType],
> {
  eventId: string;
  eventType: TType;
  schemaVersion: number;
  orgId: string;
  entityId: string;
  occurredAt: string;
  accountingDate: string;
  actor: z.infer<typeof HumanPostingActorSchema>;
  correlationId: string;
  idempotencyKey: string;
  payload: TPayload;
}

export type OpsDomainEvent = {
  [K in OpsEventType]: DomainEventEnvelope<K, OpsEventPayloadMap[K]>;
}[OpsEventType];

export const JournalLinePlanSchema = ManualJournalLineInputSchema.meta({ id: "JournalLinePlan" });
export type JournalLinePlan = z.infer<typeof JournalLinePlanSchema>;

export const JournalEntryPlanSchema = z
  .object({
    entryId: UuidSchema,
    orgId: UuidSchema,
    entityId: UuidSchema,
    entryDate: FiscalDateSchema,
    entryType: JournalEntryTypeSchema,
    reversesEntryId: UuidSchema.optional(),
    sourceModule: z.string().min(1),
    sourceType: OpsEventTypeSchema,
    sourceEventId: UuidSchema,
    postedByActorType: z.literal("human"),
    postedByUserId: UuidSchema,
    traceId: z.string().min(1),
    attachmentSha256: z.string().length(64).optional(),
    orchestratorAuthorized: z.boolean().default(false),
    lines: z.array(JournalLinePlanSchema).min(2),
  })
  .meta({ id: "JournalEntryPlan" });
export type JournalEntryPlan = z.infer<typeof JournalEntryPlanSchema>;

export const LedgerErrorCodeSchema = z
  .enum([
    "LEDGER_IMMUTABLE_ENTRY",
    "LEDGER_POST_COMMIT_APPEND",
    "LEDGER_UNBALANCED_ENTRY",
    "LEDGER_PERIOD_NOT_FOUND",
    "LEDGER_PERIOD_LOCKED",
    "LEDGER_PERIOD_SOFT_CLOSED",
    "LEDGER_FUNCTIONAL_SCALE_MISMATCH",
    "LEDGER_FUNCTIONAL_IDENTITY_MISMATCH",
    "LEDGER_INVALID_ADJUSTMENT_LINE",
    "SUBLEDGER_DIRECT_REVERSAL_FORBIDDEN",
    "SYSTEM_ACCOUNT_UNMAPPED",
    "MISSING_FX_RATE",
    "STALE_FX_RATE",
    "NO_OPEN_FISCAL_PERIOD",
    "TAX_INVOICE_DATE_REGRESSION",
    "SEQUENCE_LOCK_TIMEOUT",
    "DOUBLE_REVERSAL_CONFLICT",
    "CLOSE_GATE_FAILED",
    "PERIOD_CONCURRENT_POSTING",
    "RECONCILIATION_LOCKED",
    "RECONCILIATION_ACCOUNT_MISMATCH",
    "RECONCILIATION_OVERALLOCATED",
    "RECONCILIATION_IMMUTABLE",
    "BANK_GL_CURRENCY_MISMATCH",
    "FX_MANUAL_OVERRIDE_PROTECTED",
    "CONSOLIDATION_SCOPE_MISMATCH",
    "CONSOLIDATION_FX_RATE_MISSING",
    "CONSOLIDATION_ACCOUNT_UNMAPPED",
  ])
  .meta({ id: "LedgerErrorCode" });
export type LedgerErrorCode = z.infer<typeof LedgerErrorCodeSchema>;

export const LedgerFixTargetSchema = z
  .enum(["open_period_picker", "fx_rate_input", "account_mapper", "draft_editor", "none"])
  .meta({ id: "LedgerFixTarget" });
export type LedgerFixTarget = z.infer<typeof LedgerFixTargetSchema>;

export const StructuredLedgerErrorSchema = z
  .object({
    code: LedgerErrorCodeSchema,
    userMessage: z.string().min(1),
    technicalDetail: z.string().min(1),
    recoveryHint: z.string().min(1),
    fixTarget: LedgerFixTargetSchema,
    context: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: "StructuredLedgerError" });
export type StructuredLedgerError = z.infer<typeof StructuredLedgerErrorSchema>;
