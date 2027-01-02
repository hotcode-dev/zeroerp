import type { z } from "zod";
import type { DraftEnvelope, DraftWarning } from "./drafts.ts";
import type {
  AccountType,
  CommercialDocType,
  ContactCreateFieldsSchema,
  CurrencyCode,
  DecimalString,
  FiscalDate,
  FiscalPeriodStatus,
  FxRateType,
  ModuleSlug,
  NormalBalance,
  PermissionString,
  SystemAccountRole,
  UUIDv7,
} from "./primitives.ts";

// 1. Read-only Ledger query port (mutations live in Ledger Accounts/Posting/Periods services).
export interface TrialBalanceRow {
  accountId: UUIDv7;
  code: string;
  nameEn: string;
  nameLocal?: string;
  accountType: AccountType;
  openingDebit: DecimalString;
  openingCredit: DecimalString;
  periodDebit: DecimalString;
  periodCredit: DecimalString;
  closingDebit: DecimalString;
  closingCredit: DecimalString;
}

export interface LedgerQueryPort {
  getSystemAccounts(entityId: UUIDv7): Promise<Record<SystemAccountRole, UUIDv7>>;
  getTrialBalance(
    entityId: UUIDv7,
    fromDate: FiscalDate,
    toDate: FiscalDate,
  ): Promise<{ rows: TrialBalanceRow[]; sha256Digest: string }>;
  getPeriodForDate(
    entityId: UUIDv7,
    date: FiscalDate,
  ): Promise<{
    id: UUIDv7;
    status: FiscalPeriodStatus;
    startDate: FiscalDate;
    endDate: FiscalDate;
  } | null>;
  getEffectiveFxRate(
    entityId: UUIDv7,
    baseCurrency: CurrencyCode,
    quoteCurrency: CurrencyCode,
    asOfDate: FiscalDate,
    rateType: Exclude<FxRateType, "identity">,
  ): Promise<{ rate: DecimalString; rateDate: FiscalDate; source: string } | null>;
}

// 2. Scoped storage port for optional ZeroErpModule records (never exposes raw DbTx).
export interface ModuleRecord {
  id: UUIDv7;
  moduleId: ModuleSlug;
  recordType: string;
  schemaVersion: number;
  uniqueKey?: string;
  sortKey?: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

// `ModuleStoragePort.put` input contract — the single source of truth for the
// port declaration AND both implementations (core `ModuleRecordsService`,
// module-sdk `InMemoryModuleStorage`), so the contract and the implementations
// can never drift (bivariant method params would allow it). Type-level drift
// guards live in packages/core/test/module-records-put-input-contracts.test.ts.
export interface ModuleStoragePutInput {
  recordType: string;
  recordId?: UUIDv7;
  schemaVersion: number;
  uniqueKey?: string;
  sortKey?: string;
  data: Record<string, unknown>;
}

export interface ModuleStoragePort {
  put(input: ModuleStoragePutInput): Promise<ModuleRecord>;
  get(
    recordType: string,
    recordId: UUIDv7,
    opts?: { includeDeleted?: boolean },
  ): Promise<ModuleRecord | null>;
  list(input: {
    recordType: string;
    limit: number;
    afterSortKey?: string;
    includeDeleted?: boolean;
  }): Promise<ModuleRecord[]>;
  delete(recordType: string, recordId: UUIDv7): Promise<boolean>;
  restore(recordType: string, recordId: UUIDv7): Promise<boolean>;
}

// 2b. Scoped draft-staging & attachment ports for module HTTP route handlers.
export interface ModuleDraftStagingPort {
  stageDraft(input: {
    kind: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string;
    attachmentSha256?: string;
    initialWarnings?: readonly DraftWarning[];
  }): Promise<DraftEnvelope>;
  getDraft?(draftId: UUIDv7): Promise<DraftEnvelope | null>;
}

export interface ModuleAttachmentPort {
  upload(input: {
    bytes: Uint8Array;
    mimeType: string;
    originalFilename?: string;
  }): Promise<{ id: UUIDv7; sha256: string; blobKey: string; duplicate: boolean }>;
  download(sha256: string): Promise<{
    stream: ReadableStream<Uint8Array>;
    mimeType: string;
    originalFilename?: string;
  } | null>;
}

// 2. Tenant-namespaced content-addressed BlobStore (<orgId>/<entityId>/<sha256>).
export interface BlobPutResult {
  blobKey: string;
  sha256: string;
  byteSize: number;
}

export interface BlobStore {
  put(orgId: UUIDv7, entityId: UUIDv7, bytes: Uint8Array, mimeType: string): Promise<BlobPutResult>;
  getStream(blobKey: string): Promise<ReadableStream<Uint8Array> | null>;
  exists(blobKey: string): Promise<boolean>;
  presign?(blobKey: string, ttlSec: number): Promise<string>;
}

// 4. Tiered AI extraction port.
export interface ExtractedDraftCandidate {
  vendorName?: string;
  vendorTaxId?: string;
  docDate?: FiscalDate;
  docNumber?: string;
  currency: CurrencyCode;
  amount: DecimalString;
  confidence: number;
  warnings: DraftWarning[];
  rawFields: Record<string, unknown>;
  matchedOpenDocumentId?: UUIDv7;
}

export interface DocumentExtractorPort {
  extract(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    bytes: Uint8Array;
    mimeType: string;
    filename?: string;
    sha256: string;
  }): Promise<ExtractedDraftCandidate>;
}

// 5. Pure country-pack payment proof extractor (e.g. PromptPay Mini-QR).
export interface PaymentProofExtraction {
  proofKind: string;
  externalRef: string;
  rawPayload: Record<string, unknown>;
}

export interface PaymentProofExtractorPort {
  extract(bytes: Uint8Array, mimeType: string): Promise<PaymentProofExtraction | null>;
}

// 6. Optional external payment proof verifier (e.g. bank Open API / EasySlip / SlipOK).
export interface PaymentProofVerificationResult {
  status: "verified" | "unverified_qr_fallback" | "failed";
  verifiedAmount?: DecimalString;
  verifiedDate?: FiscalDate;
  receiverAccount?: string;
  raw?: Record<string, unknown>;
}

export interface PaymentProofVerifierPort {
  verify(proof: PaymentProofExtraction): Promise<PaymentProofVerificationResult>;
}

// 7. Sandboxed Typst PDF renderer port.
export interface PdfRendererPort {
  render(input: {
    templatePath: string;
    rootDir: string;
    fontDirs: readonly string[];
    data: Record<string, unknown>;
    pdfStandard?: "a-3b";
  }): Promise<Uint8Array>;
}

// 8. Messaging channel adapter port (Telegram / LINE).
export interface ChannelAdapter {
  readonly channel: "telegram" | "line";
  verifyWebhook(req: Request, rawBody: ArrayBuffer): Promise<boolean>;
  sendDraftCard(input: {
    externalChatId: string;
    draft: DraftEnvelope;
    editUrl: string;
  }): Promise<void>;
}

// MCP master-data CRUD input contracts — the single source of truth for the
// shapes McpGatewayPort declares AND DbMcpGateway accepts, so the contract and
// the implementation can never drift (bivariant method params would allow it).
export interface McpCreateAccountInput {
  code: string;
  nameEn: string;
  nameLocal?: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  isControlAccount?: boolean;
}

// Single source: the base field set lives in ContactCreateFieldsSchema
// (primitives.ts); the port alias is its inferred type, so the contract and
// every entrypoint that derives from it can never drift.
export type McpCreateContactInput = z.infer<typeof ContactCreateFieldsSchema>;

export interface McpUpdateContactInput {
  contactId: UUIDv7;
  name?: string;
  nameLocal?: string;
  taxId?: string;
  subUnitCode?: string;
  isActive?: boolean;
}

export interface McpCreateItemInput {
  sku?: string;
  name: string;
  nameLocal?: string;
  defaultTaxPoint?: "accrual" | "cash";
  defaultAccountId?: UUIDv7;
  unitPrice?: DecimalString;
  currency?: CurrencyCode;
}

export interface McpUpdateItemInput {
  itemId: UUIDv7;
  name?: string;
  nameLocal?: string;
  defaultTaxPoint?: "accrual" | "cash";
  defaultAccountId?: UUIDv7;
  unitPrice?: DecimalString;
  isActive?: boolean;
}

// 9. Entity-scoped MCP gateway backed strictly by zeroerp_mcp_ro_draft pool + PII masking.
//    Supports full read queries, draft staging/reject/restore, and soft-deletable master-data CRUD.
//    Never posts to the ledger, approves drafts, locks periods, or hard-deletes any record.
export interface McpGatewayPort {
  readonly orgId: UUIDv7;
  readonly entityId: UUIDv7;
  getEntity(): Promise<Record<string, unknown> | null>;
  getTrialBalance(fromDate: FiscalDate, toDate: FiscalDate): Promise<TrialBalanceRow[]>;
  getPnl(fromDate: FiscalDate, toDate: FiscalDate): Promise<Record<string, unknown>>;
  getBalanceSheet(asOfDate: FiscalDate): Promise<Record<string, unknown>>;
  listAccounts(input: { includeArchived?: boolean }): Promise<Record<string, unknown>[]>;
  createAccount(input: McpCreateAccountInput): Promise<{ id: UUIDv7 }>;
  setAccountArchived(accountId: UUIDv7, archived: boolean): Promise<{ ok: true }>;
  listJournalEntries(input: { limit: number }): Promise<Record<string, unknown>[]>;
  listFiscalPeriods(): Promise<Record<string, unknown>[]>;
  listFxRates(input: { limit: number }): Promise<Record<string, unknown>[]>;
  listDocuments(input: {
    docType?: string;
    status?: string;
    limit: number;
  }): Promise<Record<string, unknown>[]>;
  getDocument(documentId: UUIDv7): Promise<Record<string, unknown> | null>;
  listSettlements(input: { limit: number }): Promise<Record<string, unknown>[]>;
  listBankAccounts(): Promise<Record<string, unknown>[]>;
  getReconciliationStatus(input: {
    bankAccountId?: UUIDv7;
    asOfDate?: FiscalDate;
  }): Promise<Record<string, unknown>[]>;
  listTaxRegistrations(): Promise<Record<string, unknown>[]>;
  listModules(): Promise<Record<string, unknown>[]>;
  listPendingDrafts(input: { limit: number; includeRejected?: boolean }): Promise<DraftEnvelope[]>;
  getDraft(draftId: UUIDv7): Promise<DraftEnvelope | null>;
  stageDraft(input: {
    moduleId: ModuleSlug;
    kind: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<DraftEnvelope>;
  updateDraft(input: {
    draftId: UUIDv7;
    expectedVersion: number;
    payload: Record<string, unknown>;
  }): Promise<DraftEnvelope>;
  rejectDraft(draftId: UUIDv7): Promise<{ ok: true }>;
  restoreDraft(draftId: UUIDv7): Promise<DraftEnvelope | null>;
  searchContacts(input: {
    query?: string;
    limit: number;
    includeArchived?: boolean;
  }): Promise<Record<string, unknown>[]>;
  createContact(input: McpCreateContactInput): Promise<{ id: UUIDv7 }>;
  updateContact(input: McpUpdateContactInput): Promise<{ id: UUIDv7; ok: true }>;
  listItems(input: { includeArchived?: boolean }): Promise<Record<string, unknown>[]>;
  createItem(input: McpCreateItemInput): Promise<{ id: UUIDv7 }>;
  updateItem(input: McpUpdateItemInput): Promise<{ id: UUIDv7; ok: true }>;

  // Procurement read + trigger-guarded draft-only operations (Milestone 3)
  procurement?: McpProcurementPort;

  // Sales Quotations read + trigger-guarded draft-only operations
  quotations?: McpQuotationPort;

  // 2-Step human confirmation handoff (MCP may only insert pending challenges & read status)
  confirmations?: McpConfirmationPort;
}

export interface McpProcurementPort {
  listPurchaseOrders(opts?: {
    status?: string;
    limit?: number;
  }): Promise<Record<string, unknown>[]>;
  getPurchaseOrder(poId: UUIDv7): Promise<Record<string, unknown> | null>;
  listGoodsReceipts(opts?: {
    purchaseOrderId?: UUIDv7;
    limit?: number;
  }): Promise<Record<string, unknown>[]>;
  listVendorCatalog(opts?: {
    vendorId?: UUIDv7;
    itemId?: UUIDv7;
  }): Promise<Record<string, unknown>[]>;
  listPurchaseRequisitions(opts?: {
    status?: string;
    limit?: number;
  }): Promise<Record<string, unknown>[]>;
  listRfqs(opts?: { status?: string; limit?: number }): Promise<Record<string, unknown>[]>;
  getRfqComparison(rfqId: UUIDv7): Promise<Record<string, unknown> | null>;
  getBillMatchForDraft(draftId: UUIDv7): Promise<Record<string, unknown>[]>;
  draftPurchaseOrder(input: {
    vendorId: UUIDv7;
    orderDate: FiscalDate;
    expectedDeliveryDate?: FiscalDate;
    currency: CurrencyCode;
    notes?: string;
    lines: readonly {
      itemId?: UUIDv7;
      description: string;
      accountId?: UUIDv7;
      matchMode?: "two_way" | "three_way";
      qtyOrdered: DecimalString;
      unitPriceTx: DecimalString;
      budgetCategory?: string;
    }[];
  }): Promise<{ id: UUIDv7; poNumber: string; grandTotalTx: DecimalString }>;
  draftPurchaseRequisition(input: {
    requestDate: FiscalDate;
    neededByDate?: FiscalDate;
    currency: CurrencyCode;
    department?: string;
    notes?: string;
    lines: readonly {
      itemId?: UUIDv7;
      preferredVendorId?: UUIDv7;
      description: string;
      qtyRequested: DecimalString;
      estimatedUnitPriceTx?: DecimalString;
      budgetCategory?: string;
    }[];
  }): Promise<{ id: UUIDv7; prNumber: string; estimatedTotalTx: DecimalString }>;
  draftRfq(input: {
    title: string;
    issueDate: FiscalDate;
    dueDate?: FiscalDate;
    currency: CurrencyCode;
    notes?: string;
    vendorIds?: readonly UUIDv7[];
    lines: readonly {
      requisitionLineId?: UUIDv7;
      itemId?: UUIDv7;
      description: string;
      qtyRequested: DecimalString;
      targetUnitPriceTx?: DecimalString;
      budgetCategory?: string;
    }[];
  }): Promise<{ id: UUIDv7; rfqNumber: string; lineCount: number; vendorCount: number }>;
  draftRfqQuote(input: {
    rfqId: UUIDv7;
    vendorId: UUIDv7;
    quoteReference?: string;
    quoteDate: FiscalDate;
    currency: CurrencyCode;
    notes?: string;
    lines: readonly {
      rfqLineId: UUIDv7;
      qtyOffered: DecimalString;
      unitPriceTx: DecimalString;
      leadTimeDays?: number;
    }[];
  }): Promise<{ id: UUIDv7; totalTx: DecimalString }>;
  stageMatchedBillDraft(input: {
    poId: UUIDv7;
    billDate: FiscalDate;
    lines: readonly {
      poLineId: UUIDv7;
      quantity: DecimalString;
      unitPriceTx: DecimalString;
      accountId: UUIDv7;
    }[];
  }): Promise<{ draftId: UUIDv7; hasVarianceHold: boolean; warningCount: number }>;
}

export interface McpQuotationPort {
  listQuotations(opts?: {
    status?: string;
    customerId?: UUIDv7;
    limit?: number;
  }): Promise<Record<string, unknown>[]>;
  getQuotation(quotationId: UUIDv7): Promise<Record<string, unknown> | null>;
  draftQuotation(input: {
    customerId: UUIDv7;
    issueDate: FiscalDate;
    validUntil?: FiscalDate;
    currency: CurrencyCode;
    taxRate?: DecimalString;
    reference?: string;
    paymentTerms?: string;
    notes?: string;
    termsAndConditions?: string;
    lines: readonly {
      itemId?: UUIDv7;
      accountId?: UUIDv7;
      description: string;
      quantity: DecimalString;
      unitPriceTx: DecimalString;
      discountTx?: DecimalString;
      taxPoint?: "cash" | "accrual";
    }[];
  }): Promise<{ id: UUIDv7; quotationNumber: string; grandTotalTx: DecimalString }>;
}

export type McpConfirmationTargetKind = "draft" | "quotation" | "purchase_order";

export type McpConfirmationAction =
  | "approve_draft"
  | "send_quotation"
  | "accept_quotation"
  | "convert_quotation"
  | "approve_po";

export interface McpConfirmationChallengeView {
  id: UUIDv7;
  targetKind: McpConfirmationTargetKind;
  targetId: UUIDv7;
  action: McpConfirmationAction;
  status: "pending" | "approved" | "rejected" | "expired";
  contentSha256: string;
  expectedVersion: number | null;
  summary: Record<string, unknown>;
  requestedNote: string | null;
  expiresAt: string;
  decidedAt: string | null;
  approvedByDisplayName: string | null;
  decisionNote: string | null;
  result: Record<string, unknown> | null;
}

export interface McpConfirmationPort {
  requestConfirmation(input: {
    targetKind: McpConfirmationTargetKind;
    targetId: UUIDv7;
    action: McpConfirmationAction;
    note?: string;
    ttlMinutes?: number;
  }): Promise<{
    id: UUIDv7;
    targetKind: McpConfirmationTargetKind;
    targetId: UUIDv7;
    action: McpConfirmationAction;
    contentSha256: string;
    expiresAt: string;
    summary: Record<string, unknown>;
  }>;
  getConfirmationStatus(challengeId: UUIDv7): Promise<McpConfirmationChallengeView | null>;
}

// 10. Per-org monthly BYOK Vision usage quota port.
export interface UsageQuotaPort {
  checkAndConsume(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    metric: "vision_extract" | "vision_escalate" | "pdf_render" | "assistant_chat";
    units: number;
    inputTokens?: number;
    outputTokens?: number;
  }): Promise<{ allowed: boolean; remaining: number }>;
}

// 11. Open bill/invoice matcher port for payment slips.
export interface OpenDocumentMatchPort {
  findCandidateMatches(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    amount: DecimalString;
    currency: CurrencyCode;
    slipDate: FiscalDate;
  }): Promise<
    Array<{
      documentId: UUIDv7;
      docNumber: string;
      docType?: CommercialDocType;
      contactId?: UUIDv7;
      openBalanceTx: DecimalString;
      subtotalTx?: DecimalString;
      impliedWhtTx?: DecimalString;
      issueDate: FiscalDate;
    }>
  >;
}

// 12. Attachment & payment proof deduplication port.
export interface AttachmentDedupePort {
  hasAttachmentSha256(orgId: UUIDv7, entityId: UUIDv7, sha256: string): Promise<boolean>;
  recordPaymentProof(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    proofKind: string;
    externalRef: string;
    verificationStatus: "verified" | "unverified_qr_fallback" | "failed";
    attachmentSha256: string;
    rawPayload: Record<string, unknown>;
  }): Promise<{ duplicate: boolean }>;
}

// 13. Chat user pairing & per-sender RBAC lookup port.
export interface ChatBindingRbacPort {
  resolveSender(
    channel: "telegram" | "line",
    externalUserId: string,
  ): Promise<{
    orgId: UUIDv7;
    entityId: UUIDv7;
    userId: UUIDv7;
    permissions: readonly PermissionString[];
    chatBindingId: UUIDv7;
  } | null>;
}

// 14. Read-only persisted tax snapshot query port (passed to pure LocalizationPack formatters/tools).
export interface PersistedTaxLineSnapshot {
  documentId: UUIDv7;
  docNumber: string;
  taxDocumentNo?: string;
  taxDocumentStatus?: "issued" | "cancelled";
  taxType: string;
  taxRate: DecimalString;
  currency?: CurrencyCode;
  taxableBaseTx?: DecimalString;
  fxRate?: DecimalString;
  taxableBaseBaseCcy: DecimalString;
  taxAmountBaseCcy: DecimalString;
  taxPointDate: FiscalDate;
  taxMonth: string;
  taxReportingAction: "normal" | "prior_period_amendment";
  taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring";
  whtIncomeType?: string;
  pndForm?: "pnd3" | "pnd53" | "pnd54";
  counterpartyTaxId?: string;
  counterpartyBranch?: string;
  counterpartyCountry?: string;
  counterpartyName: string;
}

export interface TaxSnapshotQueryPort {
  listTaxLinesByMonth(input: {
    entityId: UUIDv7;
    taxMonth: string;
    taxTypes?: readonly string[];
    includeAmendments?: boolean;
  }): Promise<PersistedTaxLineSnapshot[]>;
}

// 15. Optional central-bank FX rate importer port (implemented by packs such as pack-th).
export interface FxRateProviderPort {
  parseRatesCsv(csvText: string): Array<{
    baseCurrency: CurrencyCode;
    quoteCurrency: CurrencyCode;
    rateDate: FiscalDate;
    rateType: "central_bank_buy" | "central_bank_sell" | "mid";
    rate: DecimalString;
    source: string;
  }>;
  parseCentralBankRatesJson?(payload: unknown): Array<{
    baseCurrency: CurrencyCode;
    quoteCurrency: CurrencyCode;
    rateDate: FiscalDate;
    rateType: "central_bank_buy" | "central_bank_sell" | "mid";
    rate: DecimalString;
    source: string;
  }>;
  per100Currencies?: readonly CurrencyCode[];
}

// 10. Phase 2C E-Invoicing ports (ETDA PDF/A-3 + CII XML, OASIS UBL 2.1 / PEPPOL BIS 3.0).
export type EInvoiceFormat = "etda_cii_pdfa3" | "ubl21_peppol";

export type EInvoiceSubmissionStatus =
  | "generated"
  | "signed"
  | "submitting"
  | "submitted"
  | "accepted"
  | "rejected";

export interface EInvoicePartySnapshot {
  readonly legalName: string;
  readonly taxId?: string;
  readonly branchCode?: string;
  readonly address?: string;
  readonly countryCode?: string;
  readonly email?: string;
  readonly peppolEndpointId?: string;
  readonly peppolSchemeId?: string;
}

export interface EInvoiceLineItem {
  readonly lineNo: number;
  readonly description: string;
  readonly quantity: DecimalString;
  readonly unitPriceTx: DecimalString;
  readonly lineAmountTx: DecimalString;
  readonly taxRate?: DecimalString;
  readonly taxCategoryCode?: "S" | "Z" | "E" | "AE" | "O";
}

export interface EInvoiceTaxSummary {
  readonly taxType: string;
  readonly taxRate: DecimalString;
  readonly taxableBaseTx: DecimalString;
  readonly taxAmountTx: DecimalString;
  readonly categoryCode?: "S" | "Z" | "E" | "AE" | "O";
}

export interface EInvoiceDocumentInput {
  readonly documentId: UUIDv7;
  readonly docNumber: string;
  readonly docType:
    | "invoice"
    | "bill"
    | "receipt"
    | "credit_note"
    | "debit_note"
    | "advance_deposit";
  readonly issueDate: FiscalDate;
  readonly dueDate?: FiscalDate;
  readonly currency: CurrencyCode;
  readonly taxRegime: "non_vat" | "vat_registered" | "sales_tax";
  readonly subtotalTx: DecimalString;
  readonly taxTotalTx: DecimalString;
  readonly grandTotalTx: DecimalString;
  readonly notes?: string;
  readonly referenceDocNumber?: string;
  readonly seller: EInvoicePartySnapshot;
  readonly buyer: EInvoicePartySnapshot;
  readonly lines: readonly EInvoiceLineItem[];
  readonly taxLines: readonly EInvoiceTaxSummary[];
}

export interface EInvoiceSerializedOutput {
  readonly format: EInvoiceFormat;
  readonly xmlFilename: string;
  readonly xml: string;
  readonly warnings: string[];
}

export interface EInvoiceSerializerPort {
  readonly format: EInvoiceFormat;
  readonly xmlFilename: string;
  serialize(input: EInvoiceDocumentInput): EInvoiceSerializedOutput;
}

export interface PdfA3EmbedderPort {
  embedXml(
    pdfBytes: Uint8Array,
    input: {
      filename: string;
      xmlBytes: Uint8Array;
      mimeType: string;
      description?: string;
    },
  ): Promise<Uint8Array>;
}

export interface DocumentSignerPort {
  readonly signerId: string;
  signXml(xml: string): Promise<{
    signedXml: string;
    signatureFingerprint: string;
    certSubject: string;
  }>;
}

export interface EInvoiceTransportPort {
  readonly transportId: string;
  submit(input: {
    idempotencyKey: string;
    format: EInvoiceFormat;
    xmlBytes: Uint8Array;
    pdfA3Bytes?: Uint8Array;
    recipientEndpointId?: string;
  }): Promise<{
    status: "submitted" | "accepted" | "rejected";
    transportRef: string;
    detail?: Record<string, unknown>;
  }>;
}

// 17. Phase 2E Optional Email Delivery Port (Noop default, Resend HTTP API, SMTP via nodemailer).
export interface EmailAttachment {
  readonly filename: string;
  readonly content: Uint8Array;
  readonly contentType: string;
}

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly attachments?: readonly EmailAttachment[];
}

export interface EmailDeliveryResult {
  readonly status: "sent" | "skipped" | "failed";
  readonly messageId?: string;
  readonly error?: string;
}

export interface EmailDeliveryPort {
  readonly provider: "none" | "resend" | "smtp";
  send(message: EmailMessage): Promise<EmailDeliveryResult>;
}
