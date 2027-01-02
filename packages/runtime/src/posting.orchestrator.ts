import {
  addDaysToFiscalDate,
  type CounterpartyLegalType,
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  type FiscalPeriodStatus,
  type FxRateType,
  type HumanPostingActor,
  type JournalEntryPlan,
  newUuidV7,
  type OpsDomainEvent,
  type ProcurementActorRole,
  type TaxRegime,
  type TaxReportingAction,
  todayFiscalDate,
  type UUIDv7,
} from "@zeroerp/contracts";
import {
  type BankAccountsService,
  buildCounterpartySnapshot,
  computeAllocationFx,
  type DocumentService,
  type ProcurementService,
  type SalesQuotationService,
  type SequenceService,
  type SettlementService,
} from "@zeroerp/core";
import {
  type DbTx,
  fetchEntityRowById,
  type PgBoss,
  runInOrgTx,
  toPgBossDb,
  type ZeroErpKysely,
} from "@zeroerp/db";
import {
  type FiscalPeriodService,
  LedgerDomainError,
  type LedgerPostingService,
  LedgerQueryService,
} from "@zeroerp/ledger";
import Decimal from "decimal.js";
import { computeFieldDiffs, DraftConflictError } from "./drafts.service.ts";
import type { FxResolverService } from "./fx-resolver.service.ts";
import type { LocalizationPackRegistry } from "./pack-registry.ts";
import { zeroerpMetrics } from "./telemetry.ts";
import type { UpcasterRegistry } from "./upcasters.ts";

/** Minimal shape of a `ledger.journal_lines` row needed to build an offsetting reversal. */
interface ReversalSourceLine {
  account_id: string;
  base_credit: string;
  base_debit: string;
  fx_rate: string;
  fx_rate_date: string;
  fx_rate_source: string;
  fx_rate_type: string;
  is_functional_adjustment: boolean;
  tx_credit: string;
  tx_currency: string;
  tx_debit: string;
}

/**
 * Maps original journal lines to offsetting reversal lines: swaps debits/credits
 * and copies the fx fields. Single source of truth for the reversal line mapping
 * shared by the Edit & Correct / Void flows, `reversePayment`, and
 * `reverseBankTransaction`.
 */
export function mapReversalLines(origLines: readonly ReversalSourceLine[]) {
  return origLines.map((l) => ({
    accountId: l.account_id,
    txCurrency: l.tx_currency,
    txDebit: l.tx_credit,
    txCredit: l.tx_debit,
    fxRate: l.fx_rate,
    fxRateType: l.fx_rate_type as FxRateType,
    fxRateSource: l.fx_rate_source,
    fxRateDate: l.fx_rate_date,
    baseDebit: l.base_credit,
    baseCredit: l.base_debit,
    isFunctionalAdjustment: l.is_functional_adjustment,
  }));
}

export interface PostSettlementAllocationInput {
  documentId: UUIDv7;
  allocatedDocCcy: DecimalString;
  whtDeductedTx?: DecimalString;
  whtIncomeType?: string;
  taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring";
}

/** Entity metadata row resolved by `resolveEntityAndFxPreTx` for the posting flows. */
export interface ResolvedPostingEntity {
  legal_name: string;
  legal_name_local: string | null;
  tax_id: string | null;
  branch_code: string;
  functional_currency: string;
  functional_currency_scale: number;
  active_pack_id: string;
}

/** Pre-TX FX quartet (rate, type, date, source) resolved for the posting flows. */
export interface ResolvedFxContext {
  fxRate: DecimalString;
  fxType: FxRateType;
  fxDate: FiscalDate;
  fxSource: string;
}

/**
 * Full resolved posting context: entity metadata + pre-TX FX quartet. Shared
 * by `postSettlement`, `postBankTransaction`, and `BankReconciliationService`
 * (single source of truth; previously inlined 3x in this module).
 */
export type ResolvedPostingContext = { entity: ResolvedPostingEntity } & ResolvedFxContext;

/**
 * Narrow bank-transaction posting context: only the functional-currency fields
 * `postBankTransactionInTx` needs (the legal/tax identity fields are unused
 * there), so it must not be widened to the full entity.
 */
export type ResolvedBankPostingContext = {
  entity: Omit<ResolvedPostingEntity, "legal_name" | "legal_name_local" | "tax_id" | "branch_code">;
} & ResolvedFxContext;

/**
 * Actor/audit contract shared by every posting and approval operation.
 * Single source for the 5-field block previously copy-pasted 3x across the
 * settlement, approve-draft, and bank-transaction input interfaces, so a
 * contract change (new audit field, tightened correlationId) lands once and
 * cannot drift between the three posting paths.
 */
export interface PostingActorContext {
  actor: HumanPostingActor;
  approverRole?: ProcurementActorRole;
  varianceOverrideReason?: string;
  correlationId: string;
  idempotencyKey?: string;
}

export interface PostSettlementInput extends PostingActorContext {
  orgId: UUIDv7;
  entityId: UUIDv7;
  direction: "inbound" | "outbound";
  contactId: UUIDv7;
  paymentDate: FiscalDate;
  currency: CurrencyCode;
  grossAmountTx: DecimalString;
  bankFeeTx?: DecimalString;
  whtDeductedTx?: DecimalString;
  netCashTx: DecimalString;
  taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring";
  whtIncomeType?: string;
  settlementFxRate?: DecimalString;
  settlementFxType?: FxRateType;
  settlementFxDate?: FiscalDate;
  settlementFxSource?: string;
  cashAccountId: UUIDv7;
  attachmentSha256?: string;
  allocations: readonly PostSettlementAllocationInput[];
}

export interface PostSettlementResult {
  paymentId: UUIDv7;
  journalEntryId: UUIDv7;
  realizedFxTotalBase: DecimalString;
  taxDocumentIds?: UUIDv7[];
  cashJournalLineId?: UUIDv7;
}

export interface ApproveDraftInput extends PostingActorContext {
  orgId: UUIDv7;
  entityId: UUIDv7;
  draftId: UUIDv7;
  expectedVersion: number;
  /** Full 64-hex SHA-256 or >= 12-hex prefix (compact Telegram callback). */
  contentSha256OrPrefix: string;
}

export interface ApproveDraftResult {
  journalEntryId: UUIDv7;
  documentId?: UUIDv7;
  docNumber?: string;
  paymentId?: UUIDv7;
}

/**
 * Records the approve-draft idempotency row shared by all three approve branches
 * (payment, journal, invoice/bill). No-op when no idempotency key is supplied;
 * ON CONFLICT DO NOTHING keeps duplicate replays safe.
 */
export async function recordDraftApprovalIdempotency(
  tx: DbTx,
  input: { orgId: UUIDv7; draftId: UUIDv7; idempotencyKey?: string },
  contentSha256: string,
  result: ApproveDraftResult,
): Promise<void> {
  if (!input.idempotencyKey) return;
  await tx
    .insertInto("sys.idempotency_keys")
    .values({
      org_id: input.orgId,
      scope: `draft.approve:${input.draftId}`,
      key: input.idempotencyKey,
      request_hash: contentSha256,
      response_status: 200,
      response_body_jsonb: JSON.stringify(result),
    })
    .onConflict((oc) => oc.columns(["org_id", "scope", "key"]).doNothing())
    .execute();
}

/**
 * Writes an immutable `ops.domain_events` row. Shared by every posting and
 * reversal path so the domain-event insert shape lives in one place. The
 * caller generates `id`: some paths embed it in the OpsDomainEvent envelope
 * before the insert, or reuse it as `sourceEventId` afterwards.
 */
export async function insertDomainEvent(
  tx: DbTx,
  params: {
    id: UUIDv7;
    orgId: UUIDv7;
    entityId: UUIDv7;
    eventType: string;
    accountingDate: FiscalDate;
    actor: HumanPostingActor;
    correlationId: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await tx
    .insertInto("ops.domain_events")
    .values({
      id: params.id,
      org_id: params.orgId,
      entity_id: params.entityId,
      event_type: params.eventType,
      schema_version: 1,
      accounting_date: params.accountingDate,
      actor_jsonb: JSON.stringify(params.actor),
      correlation_id: params.correlationId,
      idempotency_key: params.idempotencyKey,
      payload_jsonb: JSON.stringify(params.payload),
    })
    .execute();
}

/**
 * Loads the original commercial document with a row lock, scoped to an entity.
 * Shared by the Edit & Correct and Void flows so the locked-load shape lives
 * in one place; the caller picks which document id to lock.
 */
async function loadOriginalDocumentForUpdate(tx: DbTx, entityId: UUIDv7, documentId: UUIDv7) {
  return tx
    .selectFrom("ops.commercial_documents")
    .selectAll()
    .where("entity_id", "=", entityId)
    .where("id", "=", documentId)
    .forUpdate()
    .executeTakeFirstOrThrow();
}

/**
 * Loads every journal line of a ledger entry, scoped to an entity.
 * Shared by the Edit & Correct, Void, and payment/bank reversal flows.
 */
async function loadEntryLines(tx: DbTx, entityId: UUIDv7, entryId: UUIDv7) {
  return tx
    .selectFrom("ledger.journal_lines")
    .selectAll()
    .where("entity_id", "=", entityId)
    .where("entry_id", "=", entryId)
    .execute();
}

export interface PostBankTransactionInput extends PostingActorContext {
  orgId: UUIDv7;
  entityId: UUIDv7;
  bankAccountId: UUIDv7;
  txnDate: FiscalDate;
  direction: "inbound" | "outbound";
  amountTx: DecimalString;
  bankFeeTx?: DecimalString;
  counterAccountId: UUIDv7;
  fxRate?: DecimalString;
  fxRateType?: FxRateType;
  fxRateDate?: FiscalDate;
  fxRateSource?: string;
  clearsJournalLineId?: UUIDv7;
  memo: string;
}

export interface PostBankTransactionResult {
  journalEntryId: UUIDv7;
  cashJournalLineId: UUIDv7;
  clearingLotLinkId?: UUIDv7;
}

export interface ReversePaymentResult {
  reversalJournalEntryId: UUIDv7;
  effectiveDate: FiscalDate;
  unreconciledLinksCount: number;
}

export interface ReverseBankTransactionResult {
  reversalJournalEntryId: UUIDv7;
  effectiveDate: FiscalDate;
  unreconciledLinksCount: number;
}

export interface BulkApproveItem {
  draftId: UUIDv7;
  expectedVersion: number;
  contentSha256: string;
}

/**
 * 1-hop synchronous Ops -> Ledger orchestrator:
 * 1. Pre-TX: fetch FX rates (zero DB locks held).
 * 2. In-TX (`runInOrgTx`): `FOR UPDATE` CAS on `sys.drafts` -> pure in-memory tax + `buildPostingPlan` ->
 *    atomic `ops.document_sequences` -> `ops.*` + `ops.domain_events` -> `ledger.postEntry` ->
 *    transactional `pg-boss` outbox -> `COMMIT`.
 */
export class PostingOrchestrator {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly packs: LocalizationPackRegistry,
    private readonly documents: DocumentService,
    private readonly settlements: SettlementService,
    private readonly sequences: SequenceService,
    private readonly ledgerPosting: LedgerPostingService,
    private readonly periods: FiscalPeriodService,
    private readonly upcasters: UpcasterRegistry,
    private readonly boss?: PgBoss,
    private readonly bankAccounts?: BankAccountsService,
    private readonly fxResolver?: FxResolverService,
    private readonly procurement?: ProcurementService,
    private readonly quotations?: SalesQuotationService,
  ) {}

  /**
   * Marks a draft `posted` inside the posting transaction: bumps the version,
   * stamps the committed ledger/settlement/document reference, and records the
   * approval idempotency key. Shared by the payment, manual-journal, and
   * invoice/bill branches of `approveAndPostDraft` (previously inlined 3x).
   */
  private async markDraftPosted(
    tx: DbTx,
    draft: { id: string; version: number },
    committedRef: string,
    idempotencyKey?: string,
  ): Promise<void> {
    await tx
      .updateTable("sys.drafts")
      .set({
        status: "posted",
        version: draft.version + 1,
        committed_ref: committedRef,
        approval_idempotency_key: idempotencyKey ?? null,
        updated_at: new Date(),
      })
      .where("id", "=", draft.id)
      .execute();
  }

  /**
   * Wraps `ledgerPosting.postEntry` with the constraint-violation metric: any
   * error is counted on `zeroerpMetrics.ledgerConstraintViolations` before it
   * is rethrown. Used by the manual-journal and invoice/bill branches; the
   * remaining postEntry call sites deliberately do NOT count violations.
   */
  private async postEntryCountingViolations(
    tx: DbTx,
    plan: JournalEntryPlan,
  ): Promise<Awaited<ReturnType<LedgerPostingService["postEntry"]>>> {
    try {
      return await this.ledgerPosting.postEntry(tx, plan);
    } catch (err) {
      zeroerpMetrics.ledgerConstraintViolations.add(1);
      throw err;
    }
  }

  async approveAndPostDraft(input: ApproveDraftInput): Promise<ApproveDraftResult> {
    // 1. Pre-TX read for FX lookup (never hold DB locks across external calls).
    const preRead = await runInOrgTx(this.db, input.orgId, async (tx) => {
      const entity = await fetchEntityRowById(tx, input.entityId);
      const draft = await tx
        .selectFrom("sys.drafts")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.draftId)
        .executeTakeFirstOrThrow();
      return { entity, draft };
    });

    const rawPrePayload = (
      typeof preRead.draft.payload_jsonb === "string"
        ? JSON.parse(preRead.draft.payload_jsonb)
        : preRead.draft.payload_jsonb
    ) as Record<string, unknown>;
    const currency = String(
      rawPrePayload.currency ?? preRead.entity.functional_currency,
    ) as CurrencyCode;
    const taxDate = String(
      rawPrePayload.paymentDate ??
        rawPrePayload.docDate ??
        rawPrePayload.taxDate ??
        todayFiscalDate(),
    ) as FiscalDate;

    const pack = this.packs.get(preRead.entity.active_pack_id);
    const isPaymentPre = preRead.draft.kind === "core.payment";
    const isInvoicePre = preRead.draft.kind === "core.invoice";
    const fxSide = isPaymentPre
      ? rawPrePayload.direction === "inbound"
        ? "ar"
        : "ap"
      : isInvoicePre
        ? "ar"
        : "ap";

    const explicitFxCandidate =
      typeof rawPrePayload.settlementFxRate === "string"
        ? rawPrePayload.settlementFxRate
        : typeof rawPrePayload.fxRate === "string"
          ? rawPrePayload.fxRate
          : undefined;

    let lockedFxRate: DecimalString = "1";
    let lockedFxType: FxRateType = "identity";
    let lockedFxDate: FiscalDate = taxDate;
    let lockedFxSource = "system";
    if (currency !== preRead.entity.functional_currency) {
      if (this.fxResolver) {
        const defaultFxType = pack.resolveDefaultFxRateType?.(fxSide) ?? "central_bank_buy";
        const resolved = await this.fxResolver.resolveOrFetch({
          orgId: input.orgId,
          entityId: input.entityId,
          baseCurrency: currency,
          quoteCurrency: preRead.entity.functional_currency as CurrencyCode,
          docDate: taxDate,
          rateType: defaultFxType,
          packId: preRead.entity.active_pack_id,
          ...(explicitFxCandidate ? { explicitFxRate: explicitFxCandidate } : {}),
        });
        lockedFxRate = resolved.rate;
        lockedFxType = resolved.rateType;
        lockedFxDate = resolved.rateDate;
        lockedFxSource = resolved.source;
      } else if (explicitFxCandidate && /^\d+(\.\d+)?$/.test(explicitFxCandidate)) {
        lockedFxRate = explicitFxCandidate;
        lockedFxType = "execution";
        lockedFxDate = taxDate;
        lockedFxSource = "manual_override";
      } else {
        const defaultFxType = pack.resolveDefaultFxRateType?.(fxSide) ?? "central_bank_buy";
        const fxRow = await runInOrgTx(this.db, input.orgId, (tx) =>
          new LedgerQueryService(tx).getEffectiveFxRate(
            input.entityId,
            currency,
            preRead.entity.functional_currency as CurrencyCode,
            taxDate,
            defaultFxType,
          ),
        );
        if (!fxRow) {
          throw new LedgerDomainError({
            code: "MISSING_FX_RATE",
            userMessage: `No exchange rate found for ${currency}/${preRead.entity.functional_currency} on or before ${taxDate}.`,
            technicalDetail: `currency=${currency}, taxDate=${taxDate}, rateType=${defaultFxType}`,
            recoveryHint: "Enter an execution FX rate or import daily central-bank rates.",
            fixTarget: "fx_rate_input",
          });
        }
        lockedFxRate = fxRow.rate;
        lockedFxType = defaultFxType;
        lockedFxDate = fxRow.rateDate;
        lockedFxSource = fxRow.source;
      }
    }

    // 2. Single atomic PostgreSQL transaction.
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      // Idempotency replay check inside TX.
      if (input.idempotencyKey) {
        const prevKey = await tx
          .selectFrom("sys.idempotency_keys")
          .select(["response_body_jsonb"])
          .where("scope", "=", `draft.approve:${input.draftId}`)
          .where("key", "=", input.idempotencyKey)
          .executeTakeFirst();
        if (prevKey) {
          const parsed = (
            typeof prevKey.response_body_jsonb === "string"
              ? JSON.parse(prevKey.response_body_jsonb)
              : prevKey.response_body_jsonb
          ) as ApproveDraftResult;
          return parsed;
        }
      }

      // CAS lock sys.drafts row FOR UPDATE.
      const draft = await tx
        .selectFrom("sys.drafts")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.draftId)
        .forUpdate()
        .executeTakeFirstOrThrow();

      const actualPayload = (
        typeof draft.payload_jsonb === "string"
          ? JSON.parse(draft.payload_jsonb)
          : draft.payload_jsonb
      ) as Record<string, unknown>;

      const shaMatches =
        input.contentSha256OrPrefix.length >= 12 &&
        draft.content_sha256.startsWith(input.contentSha256OrPrefix);

      if (draft.status !== "pending" || draft.version !== input.expectedVersion || !shaMatches) {
        zeroerpMetrics.draftVersionConflicts.add(1, { entityId: input.entityId });
        throw new DraftConflictError({
          code: "DRAFT_VERSION_CONFLICT",
          draftId: input.draftId,
          expectedVersion: input.expectedVersion,
          actualVersion: draft.version,
          actualContentSha256: draft.content_sha256,
          diffs: computeFieldDiffs({}, actualPayload),
        });
      }

      const upcast = this.upcasters.upcast(draft.kind, draft.schema_version, actualPayload);
      if (upcast.status !== "ok") {
        throw new Error(`Draft ${draft.id} requires re-extraction: ${upcast.reason}`);
      }
      const payload = upcast.payload;

      // Route `core.payment` drafts through unified PostingOrchestrator.postSettlementInTx().
      if (draft.kind === "core.payment") {
        const direction = (payload.direction === "inbound" ? "inbound" : "outbound") as
          | "inbound"
          | "outbound";
        const contactId = typeof payload.contactId === "string" ? payload.contactId : "";
        const cashAccountId =
          typeof payload.cashAccountId === "string"
            ? payload.cashAccountId
            : typeof payload.accountId === "string"
              ? payload.accountId
              : "";
        if (!contactId) {
          throw new Error(
            "PAYMENT_DRAFT_MISSING_CONTACT: contactId is required to approve payment",
          );
        }
        if (!cashAccountId) {
          throw new Error(
            "PAYMENT_DRAFT_MISSING_CASH_ACCOUNT: cashAccountId is required to approve payment",
          );
        }
        const rawAllocs = Array.isArray(payload.allocations)
          ? (payload.allocations as Array<Record<string, unknown>>)
          : [];
        if (rawAllocs.length === 0) {
          throw new Error(
            "PAYMENT_DRAFT_MISSING_ALLOCATIONS: at least one document allocation is required",
          );
        }
        const allocations: PostSettlementAllocationInput[] = rawAllocs.map((a) => ({
          documentId: String(a.documentId),
          allocatedDocCcy: String(a.allocatedDocCcy),
          ...(typeof a.whtDeductedTx === "string" ? { whtDeductedTx: a.whtDeductedTx } : {}),
          ...(typeof a.whtIncomeType === "string" ? { whtIncomeType: a.whtIncomeType } : {}),
          ...(a.taxBorneBy === "payee" ||
          a.taxBorneBy === "payer_one_time" ||
          a.taxBorneBy === "payer_recurring"
            ? { taxBorneBy: a.taxBorneBy }
            : {}),
        }));
        const grossAmountTx = String(
          payload.grossAmountTx ??
            allocations
              .reduce((acc, a) => acc.plus(new Decimal(a.allocatedDocCcy)), new Decimal(0))
              .toFixed(preRead.entity.functional_currency_scale),
        );
        const bankFeeTx = String(payload.bankFeeTx ?? "0");
        const whtDeductedTx = String(payload.whtDeductedTx ?? "0");
        const netCashTx = String(payload.netCashTx ?? payload.amount ?? grossAmountTx);

        const settled = await this.postSettlementInTx(
          tx,
          {
            orgId: input.orgId,
            entityId: input.entityId,
            direction,
            contactId,
            paymentDate: taxDate,
            currency,
            grossAmountTx,
            bankFeeTx,
            whtDeductedTx,
            netCashTx,
            ...(payload.taxBorneBy === "payee" ||
            payload.taxBorneBy === "payer_one_time" ||
            payload.taxBorneBy === "payer_recurring"
              ? { taxBorneBy: payload.taxBorneBy }
              : {}),
            ...(typeof payload.whtIncomeType === "string"
              ? { whtIncomeType: payload.whtIncomeType }
              : {}),
            cashAccountId,
            ...(draft.attachment_sha256 ? { attachmentSha256: draft.attachment_sha256 } : {}),
            allocations,
            actor: input.actor,
            correlationId: input.correlationId,
            idempotencyKey: input.idempotencyKey ?? `draft:${draft.id}:v${draft.version}`,
          },
          {
            entity: preRead.entity,
            fxRate: lockedFxRate,
            fxType: lockedFxType,
            fxDate: lockedFxDate,
            fxSource: lockedFxSource,
          },
        );

        await this.markDraftPosted(tx, draft, settled.paymentId, input.idempotencyKey);

        const paymentResult: ApproveDraftResult = {
          journalEntryId: settled.journalEntryId,
          paymentId: settled.paymentId,
        };

        await recordDraftApprovalIdempotency(tx, input, draft.content_sha256, paymentResult);

        return paymentResult;
      }

      // Route `core.journal` drafts (e.g. ext.payroll monthly runs, manual adjustments) directly to ledger.
      if (draft.kind === "core.journal") {
        const entryDate = String(payload.entryDate ?? payload.payDate ?? taxDate) as FiscalDate;
        const memo =
          String(payload.memo ?? payload.description ?? "Journal entry").trim() || "Journal entry";
        const entryType =
          payload.entryType === "opening_balance" ||
          payload.entryType === "fx_revaluation" ||
          payload.entryType === "closing"
            ? payload.entryType
            : ("standard" as const);
        const rawJournalLines = Array.isArray(payload.lines)
          ? (payload.lines as Array<Record<string, unknown>>)
          : [];
        if (rawJournalLines.length < 2) {
          throw new LedgerDomainError({
            code: "LEDGER_UNBALANCED_ENTRY",
            userMessage: "A journal entry must contain at least 2 lines.",
            technicalDetail: `draftId=${draft.id}, lineCount=${rawJournalLines.length}`,
            recoveryHint: "Add debit and credit lines that balance before approving.",
            fixTarget: "draft_editor",
          });
        }

        // Resolve accountCode -> accountId from entity's active COA
        const neededCodes = Array.from(
          new Set(
            rawJournalLines
              .map((l) => (typeof l.accountCode === "string" ? l.accountCode.trim() : ""))
              .filter(Boolean),
          ),
        );
        const codeToId = new Map<string, UUIDv7>();
        if (neededCodes.length > 0) {
          const acctRows = await tx
            .selectFrom("ledger.accounts")
            .select(["id", "code"])
            .where("entity_id", "=", input.entityId)
            .where("archived_at", "is", null)
            .where("is_active", "=", true)
            .where("code", "in", neededCodes)
            .execute();
          for (const row of acctRows) {
            codeToId.set(row.code, row.id);
          }
          const missingCodes = neededCodes.filter((code) => !codeToId.has(code));
          if (missingCodes.length > 0) {
            throw new LedgerDomainError({
              code: "SYSTEM_ACCOUNT_UNMAPPED",
              userMessage: `Missing Chart of Accounts code(s): ${missingCodes.join(", ")}.`,
              technicalDetail: `entityId=${input.entityId}, missingCodes=${missingCodes.join(",")}`,
              recoveryHint: "Create the missing accounts in Chart of Accounts before posting.",
              fixTarget: "account_mapper",
            });
          }
        }

        const scale = preRead.entity.functional_currency_scale;
        const funcCcy = preRead.entity.functional_currency as CurrencyCode;
        const fxDec = new Decimal(lockedFxRate);
        let totalBaseDebit = new Decimal(0);
        let totalBaseCredit = new Decimal(0);

        const journalLines = rawJournalLines.map((line, idx) => {
          const accountId =
            typeof line.accountId === "string" && line.accountId.trim() !== ""
              ? line.accountId.trim()
              : typeof line.accountCode === "string"
                ? codeToId.get(line.accountCode.trim())
                : undefined;
          if (!accountId) {
            throw new LedgerDomainError({
              code: "SYSTEM_ACCOUNT_UNMAPPED",
              userMessage: `Journal line ${idx + 1} is missing an accountId or valid accountCode.`,
              technicalDetail: `draftId=${draft.id}, lineIndex=${idx}`,
              recoveryHint: "Map every journal line to an active account.",
              fixTarget: "account_mapper",
            });
          }

          const lineCcy = String(line.currency ?? currency) as CurrencyCode;
          const debitDec = new Decimal(String(line.debit ?? line.txDebit ?? "0"));
          const creditDec = new Decimal(String(line.credit ?? line.txCredit ?? "0"));
          if (debitDec.lt(0) || creditDec.lt(0) || (debitDec.gt(0) && creditDec.gt(0))) {
            throw new LedgerDomainError({
              code: "LEDGER_UNBALANCED_ENTRY",
              userMessage: `Journal line ${idx + 1} must have a non-negative debit or credit (not both).`,
              technicalDetail: `draftId=${draft.id}, lineIndex=${idx}, debit=${debitDec}, credit=${creditDec}`,
              recoveryHint: "Fix line debit/credit amounts in the draft.",
              fixTarget: "draft_editor",
            });
          }

          const isFunc = lineCcy === funcCcy;
          const txDebit = debitDec.toFixed(scale);
          const txCredit = creditDec.toFixed(scale);
          const baseDebit = isFunc
            ? txDebit
            : debitDec.mul(fxDec).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale);
          const baseCredit = isFunc
            ? txCredit
            : creditDec.mul(fxDec).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale);

          totalBaseDebit = totalBaseDebit.plus(baseDebit);
          totalBaseCredit = totalBaseCredit.plus(baseCredit);

          return {
            accountId,
            txCurrency: lineCcy,
            txDebit,
            txCredit,
            fxRate: isFunc ? "1" : lockedFxRate,
            fxRateType: isFunc ? ("identity" as const) : lockedFxType,
            fxRateSource: isFunc ? "system" : lockedFxSource,
            fxRateDate: isFunc ? entryDate : lockedFxDate,
            baseDebit,
            baseCredit,
            isFunctionalAdjustment: false,
          };
        });

        if (!totalBaseDebit.equals(totalBaseCredit) || totalBaseDebit.lte(0)) {
          throw new LedgerDomainError({
            code: "LEDGER_UNBALANCED_ENTRY",
            userMessage: `Debits (${totalBaseDebit.toFixed(scale)}) and credits (${totalBaseCredit.toFixed(scale)}) do not balance.`,
            technicalDetail: `draftId=${draft.id}, totalDR=${totalBaseDebit.toFixed(scale)}, totalCR=${totalBaseCredit.toFixed(scale)}`,
            recoveryHint: "Verify journal lines balance before approving.",
            fixTarget: "draft_editor",
          });
        }

        const entryId = newUuidV7();
        const eventId = newUuidV7();
        const eventIdempotencyKey =
          input.idempotencyKey ?? `draft:${draft.id}:v${draft.version}:journal`;

        await insertDomainEvent(tx, {
          id: eventId,
          orgId: input.orgId,
          entityId: input.entityId,
          eventType: "ManualJournalPosted",
          accountingDate: entryDate,
          actor: input.actor,
          correlationId: input.correlationId,
          idempotencyKey: eventIdempotencyKey,
          payload: {
            entryType,
            memo,
            lines: journalLines,
          },
        });

        await this.postEntryCountingViolations(tx, {
          entryId,
          orgId: input.orgId,
          entityId: input.entityId,
          entryDate,
          entryType,
          sourceModule: draft.module_id,
          sourceType: "ManualJournalPosted",
          sourceEventId: eventId,
          postedByActorType: "human",
          postedByUserId: input.actor.userId,
          traceId: input.correlationId,
          orchestratorAuthorized: false,
          lines: journalLines,
          ...(draft.attachment_sha256 ? { attachmentSha256: draft.attachment_sha256 } : {}),
        });

        await this.markDraftPosted(tx, draft, entryId, input.idempotencyKey);

        const journalResult: ApproveDraftResult = {
          journalEntryId: entryId,
        };

        await recordDraftApprovalIdempotency(tx, input, draft.content_sha256, journalResult);

        return journalResult;
      }

      const isInvoice = draft.kind === "core.invoice";
      const docType = isInvoice ? "invoice" : "bill";
      const contactId = String(payload.contactId);
      const contact = await tx
        .selectFrom("ops.contacts")
        .select(["id", "name", "tax_id", "sub_unit_code", "legal_type"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", contactId)
        .executeTakeFirstOrThrow();

      const parentDocumentId =
        typeof payload.parentDocumentId === "string" ? payload.parentDocumentId : undefined;
      const regime = await this.documents.resolveDocumentTaxRegime(tx, {
        entityId: input.entityId,
        taxDate,
        ...(parentDocumentId ? { parentDocumentId } : {}),
        fallbackPackId: pack.id,
        fallbackPackVersion: pack.version,
      });

      const rawLines = (payload.lines as Array<Record<string, unknown>> | undefined) ?? [
        {
          description: String(payload.description ?? "Operational entry"),
          accountId: String(payload.accountId),
          quantity: "1",
          unitPriceTx: String(payload.amount ?? "0"),
          lineAmountTx: String(payload.amount ?? "0"),
          taxPoint:
            payload.taxPoint === "accrual"
              ? "accrual"
              : payload.taxPoint === "cash"
                ? "cash"
                : isInvoice
                  ? "cash"
                  : "accrual",
          taxDeductibility:
            payload.taxDeductibility === "non_deductible" || payload.taxDeductibility === "exempt"
              ? payload.taxDeductibility
              : "deductible",
          isReverseCharge: Boolean(payload.isReverseCharge),
          taxBorneBy:
            payload.taxBorneBy === "payer_one_time" || payload.taxBorneBy === "payer_recurring"
              ? payload.taxBorneBy
              : "payee",
          isContinuousContract: Boolean(payload.isContinuousContract),
          ...(typeof payload.whtIncomeType === "string" && payload.whtIncomeType
            ? { whtIncomeType: payload.whtIncomeType }
            : {}),
        },
      ];

      const normalizedLines = rawLines.map((l, idx) => ({
        lineNo: idx + 1,
        ...(typeof l.itemId === "string" && l.itemId ? { itemId: l.itemId } : {}),
        description: String(l.description ?? "Line"),
        accountId: String(l.accountId),
        quantity: String(l.quantity ?? "1"),
        unitPriceTx: String(l.unitPriceTx ?? l.amount ?? "0"),
        lineAmountTx: String(l.lineAmountTx ?? l.amount ?? "0"),
        taxPoint: (l.taxPoint === "accrual" ? "accrual" : "cash") as "accrual" | "cash",
        taxDeductibility: (l.taxDeductibility ?? "deductible") as
          | "deductible"
          | "non_deductible"
          | "exempt",
        isReverseCharge: Boolean(l.isReverseCharge),
        taxBorneBy: (l.taxBorneBy ?? "payee") as "payee" | "payer_one_time" | "payer_recurring",
        isContinuousContract: Boolean(l.isContinuousContract),
        ...(typeof l.whtIncomeType === "string" ? { whtIncomeType: l.whtIncomeType } : {}),
      }));

      const taxContextLines = normalizedLines.map((nl, idx) => {
        const raw = rawLines[idx] as Record<string, unknown> | undefined;
        const ext =
          raw?.ext && typeof raw.ext === "object" ? (raw.ext as Record<string, unknown>) : null;
        const explicitRate =
          typeof raw?.explicitTaxRate === "string"
            ? raw.explicitTaxRate
            : typeof ext?.taxRate === "string"
              ? ext.taxRate
              : undefined;
        return {
          ...nl,
          ...(explicitRate ? { explicitTaxRate: explicitRate as DecimalString } : {}),
        };
      });

      // Pure in-memory tax computation + posting plan inside TX (zero network I/O).
      const taxResult = pack.computeDocumentTaxes(
        {
          docType,
          taxRegime: regime.taxRegime,
          currency,
          functionalCurrency: preRead.entity.functional_currency as CurrencyCode,
          fxRate: lockedFxRate,
          counterpartyLegalType: contact.legal_type as CounterpartyLegalType,
          lines: taxContextLines,
        },
        taxDate,
      );

      // Allocate document sequence BEFORE writing immutable ledger & ops records.
      const seqStart = performance.now();
      const seq = await this.sequences.nextNumber(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        branchCode: preRead.entity.branch_code,
        docType,
        docDate: taxDate,
      });
      zeroerpMetrics.docSequenceLockWaitMs.record(performance.now() - seqStart, { docType });

      const querySvc = new LedgerQueryService(tx);
      const sysAccounts = await querySvc.getSystemAccounts(input.entityId);

      const documentId = newUuidV7();
      const eventId = newUuidV7();
      const event: OpsDomainEvent = {
        eventId,
        eventType: isInvoice ? "SalesInvoicePosted" : "PurchaseBillPosted",
        schemaVersion: 1,
        orgId: input.orgId,
        entityId: input.entityId,
        occurredAt: new Date().toISOString(),
        accountingDate: taxDate,
        actor: input.actor,
        correlationId: input.correlationId,
        idempotencyKey: input.idempotencyKey ?? `draft:${draft.id}:v${draft.version}`,
        payload: {
          documentId,
          docNumber: seq.formatted,
          contactId: contact.id,
          issueDate: taxDate,
          taxDate,
          currency,
          fxRate: lockedFxRate,
          fxRateType: lockedFxType,
          fxRateDate: lockedFxDate,
          fxRateSource: lockedFxSource,
          subtotalTx: taxResult.subtotalTx,
          taxTotalTx: taxResult.taxTotalTx,
          grandTotalTx: taxResult.grandTotalTx,
          taxRegime: regime.taxRegime,
          taxReportingAction: "normal",
          lines: normalizedLines,
        },
      };

      const plan = pack.buildPostingPlan(event, sysAccounts, {
        functionalCurrency: preRead.entity.functional_currency as CurrencyCode,
        functionalScale: preRead.entity.functional_currency_scale,
        rates: {},
      });
      const grandBase = new Decimal(taxResult.grandTotalTx)
        .mul(lockedFxRate)
        .toDecimalPlaces(preRead.entity.functional_currency_scale, Decimal.ROUND_HALF_UP)
        .toFixed(preRead.entity.functional_currency_scale);

      const issuerSnapshot = {
        legalName: preRead.entity.legal_name,
        legalNameLocal: preRead.entity.legal_name_local,
        taxId: preRead.entity.tax_id,
        branchCode: preRead.entity.branch_code,
      };

      const dueDate: FiscalDate =
        typeof payload.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.dueDate)
          ? (payload.dueDate as FiscalDate)
          : addDaysToFiscalDate(taxDate, 30);

      // Write ops.* commercial document + tax snapshot lines + ops.domain_events.
      await this.documents.createPostedDocument(tx, {
        id: documentId,
        orgId: input.orgId,
        entityId: input.entityId,
        docType,
        docNumber: seq.formatted,
        contactId: contact.id,
        issueDate: taxDate,
        dueDate,
        taxDate,
        currency,
        fxRate: lockedFxRate,
        fxRateType: lockedFxType,
        fxRateDate: lockedFxDate,
        fxRateSource: lockedFxSource,
        subtotalTx: taxResult.subtotalTx,
        taxTotalTx: taxResult.taxTotalTx,
        grandTotalTx: taxResult.grandTotalTx,
        grandTotalBase: grandBase,
        packId: pack.id,
        packVersion: pack.version,
        ...(parentDocumentId ? { parentDocumentId } : {}),
        journalEntryId: plan.entryId,
        issuerSnapshot,
        ...(draft.attachment_sha256 ? { attachmentSha256: draft.attachment_sha256 } : {}),
        lines: normalizedLines,
        taxLines: taxResult.taxLines,
        counterpartySnapshot: buildCounterpartySnapshot(contact),
      });

      // Commit any active 2-way / 3-way procurement bill links (enforcing variance hold + override).
      if (!isInvoice && this.procurement) {
        await this.procurement.commitBillLinksOnPost(tx, {
          entityId: input.entityId,
          draftId: draft.id,
          documentId,
          approverUserId: input.actor.userId,
          ...(input.approverRole ? { approverRole: input.approverRole } : {}),
          ...(input.varianceOverrideReason
            ? { varianceOverrideReason: input.varianceOverrideReason }
            : {}),
        });
      }

      // Under accrual VAT (§78 goods), immediately issue the statutory Tax Invoice and link vat_output lines.
      // Service cash-basis invoices record vat_output_deferred and consume no Tax Invoice sequence until settlement.
      let issuedTaxDocumentId: string | undefined;
      let issuedTaxDocNumber: string | undefined;
      const hasImmediateOutputVat =
        isInvoice &&
        regime.taxRegime === "vat_registered" &&
        taxResult.taxLines.some(
          (tl) => tl.taxType === "vat_output" && new Decimal(tl.taxAmountTx).gt(0),
        );
      if (hasImmediateOutputVat) {
        const tivSeq = await this.sequences.nextNumber(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          branchCode: preRead.entity.branch_code,
          docType: "tax_invoice",
          docDate: taxDate,
        });
        const issued = await this.documents.issueTaxDocument(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          docType: "tax_invoice",
          docNumber: tivSeq.formatted,
          issueDate: taxDate,
          commercialDocumentId: documentId,
          issuerSnapshot,
        });
        issuedTaxDocumentId = issued.id;
        issuedTaxDocNumber = tivSeq.formatted;
        await tx
          .updateTable("ops.document_tax_lines")
          .set({ tax_document_id: issued.id })
          .where("entity_id", "=", input.entityId)
          .where("document_id", "=", documentId)
          .where("tax_type", "=", "vat_output")
          .execute();
      }

      await insertDomainEvent(tx, {
        id: eventId,
        orgId: input.orgId,
        entityId: input.entityId,
        eventType: event.eventType,
        accountingDate: taxDate,
        actor: input.actor,
        correlationId: input.correlationId,
        idempotencyKey: event.idempotencyKey,
        payload: event.payload,
      });

      // Post to immutable double-entry ledger via zeroerp_ledger_writer.
      await this.postEntryCountingViolations(tx, {
        ...plan,
        ...(draft.attachment_sha256 ? { attachmentSha256: draft.attachment_sha256 } : {}),
      });

      // Mark draft posted atomically.
      await this.markDraftPosted(tx, draft, documentId, input.idempotencyKey);

      if (docType === "invoice" && this.quotations && typeof payload.quotationId === "string") {
        await this.quotations.recordConvertedDocument(tx, {
          entityId: input.entityId,
          quotationId: payload.quotationId,
          documentId,
        });
      }

      const result: ApproveDraftResult = {
        documentId,
        journalEntryId: plan.entryId,
        docNumber: seq.formatted,
      };

      // Enqueue transactional pg-boss outbox PDF job ONLY if pack defines a template (Milestone 1B.2).
      if (this.boss && pack.resolveDocumentTemplate && docType === "invoice") {
        await this.boss.send(
          "pdf.render",
          {
            orgId: input.orgId,
            entityId: input.entityId,
            packId: pack.id,
            documentId,
            ...(issuedTaxDocumentId ? { taxDocumentId: issuedTaxDocumentId } : {}),
            docKind: issuedTaxDocumentId ? "tax_invoice_receipt" : "invoice",
            data: {
              docNumber: issuedTaxDocNumber ?? seq.formatted,
              issueDate: taxDate,
              issueDateBe: pack.formatters.formatLegalDate(taxDate, "th"),
              issuerName: issuerSnapshot.legalName,
              issuerNameLocal: issuerSnapshot.legalNameLocal,
              issuerTaxId: issuerSnapshot.taxId ?? "-",
              issuerBranch: issuerSnapshot.branchCode,
              issuerBranchLabel:
                pack.formatters.formatSubUnitCode?.(issuerSnapshot.branchCode, "th") ??
                "สำนักงานใหญ่",
              counterpartyName: contact.name,
              counterpartyTaxId: contact.tax_id ?? "-",
              counterpartyBranchLabel:
                pack.formatters.formatSubUnitCode?.(contact.sub_unit_code ?? "00000", "th") ??
                "สำนักงานใหญ่",
              currency,
              subtotalTx: taxResult.subtotalTx,
              taxTotalTx: taxResult.taxTotalTx,
              grandTotalTx: taxResult.grandTotalTx,
              amountInWords: pack.formatters.formatAmountInWords(
                taxResult.grandTotalTx,
                currency,
                "th",
              ),
              lines: normalizedLines.map((l) => ({
                description: l.description,
                lineAmountTx: l.lineAmountTx,
              })),
            },
          },
          { db: toPgBossDb(tx) },
        );
      }

      await recordDraftApprovalIdempotency(tx, input, draft.content_sha256, result);

      return result;
    });
  }

  /**
   * Bulk Approve:
   * - Rejects any `needs_attention` draft server-side with `BULK_NEEDS_ATTENTION_FORBIDDEN`.
   * - Sorts chronologically by `docDate` to prevent sequence date regressions.
   * - Executes independent per-draft transactions returning `{ succeeded, failed }`.
   */
  async bulkApproveDrafts(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    items: readonly BulkApproveItem[];
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<{
    succeeded: Array<{ draftId: UUIDv7; result: ApproveDraftResult }>;
    failed: Array<{ draftId: UUIDv7; code: string; message: string }>;
  }> {
    const ids = input.items.map((i) => i.draftId);
    const rows = await runInOrgTx(this.db, input.orgId, (tx) =>
      tx
        .selectFrom("sys.drafts")
        .select(["id", "risk_tier", "payload_jsonb"])
        .where("entity_id", "=", input.entityId)
        .where("id", "in", ids)
        .execute(),
    );

    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const item of input.items) {
      const row = byId.get(item.draftId);
      if (row && row.risk_tier === "needs_attention") {
        throw new Error(
          `BULK_NEEDS_ATTENTION_FORBIDDEN: Draft ${item.draftId} requires individual review`,
        );
      }
    }

    const sorted = [...input.items].sort((a, b) => {
      const pa = byId.get(a.draftId)?.payload_jsonb as Record<string, unknown> | undefined;
      const pb = byId.get(b.draftId)?.payload_jsonb as Record<string, unknown> | undefined;
      const da = String(pa?.docDate ?? "9999-12-31");
      const dbStr = String(pb?.docDate ?? "9999-12-31");
      return da.localeCompare(dbStr);
    });

    const succeeded: Array<{ draftId: UUIDv7; result: ApproveDraftResult }> = [];
    const failed: Array<{ draftId: UUIDv7; code: string; message: string }> = [];

    for (const item of sorted) {
      try {
        const result = await this.approveAndPostDraft({
          orgId: input.orgId,
          entityId: input.entityId,
          draftId: item.draftId,
          expectedVersion: item.expectedVersion,
          contentSha256OrPrefix: item.contentSha256,
          actor: input.actor,
          correlationId: input.correlationId,
        });
        succeeded.push({ draftId: item.draftId, result });
      } catch (err) {
        const code =
          err instanceof DraftConflictError
            ? err.conflict.code
            : err instanceof LedgerDomainError
              ? err.structured.code
              : "POSTING_FAILED";
        failed.push({ draftId: item.draftId, code, message: (err as Error).message });
      }
    }

    return { succeeded, failed };
  }

  /**
   * Resolves the effective posting date for the reversal/correction flows: when the
   * original fiscal period cannot host the entry directly, moves it to the earliest
   * open period (`NO_OPEN_FISCAL_PERIOD` if none exists). Shared by Edit & Correct,
   * Void, `reversePayment`, and `reverseBankTransaction`.
   *
   * `treatSoftClosedAsLocked` preserves the two period-status predicates: `true`
   * (Edit & Correct / Void) requires an `open` original period — a `soft_closed`
   * period also moves to a new one; `false` (payment / bank-transaction reversal)
   * moves only on `locked`, because `soft_closed` is rejected earlier by a separate
   * `LEDGER_PERIOD_SOFT_CLOSED` check.
   *
   * `applyTaxAction` tags the Edit & Correct / Void replacement with
   * `tax_reporting_action = 'prior_period_amendment'` so current-month filings stay
   * uncorrupted; the reversal flows leave it unset.
   */
  private async resolveEffectiveDateForPosting(
    tx: DbTx,
    entityId: UUIDv7,
    date: FiscalDate,
    ctx: {
      userMessage: string;
      technicalDetail: string;
      recoveryHint: string;
      treatSoftClosedAsLocked: boolean;
      applyTaxAction: boolean;
    },
  ): Promise<{ effectiveDate: FiscalDate; taxReportingAction?: TaxReportingAction }> {
    const querySvc = new LedgerQueryService(tx);
    const origPeriod = await querySvc.getPeriodForDate(entityId, date);
    const needsNewPeriod =
      !origPeriod ||
      (ctx.treatSoftClosedAsLocked ? origPeriod.status !== "open" : origPeriod.status === "locked");

    if (!needsNewPeriod) {
      return ctx.applyTaxAction
        ? { effectiveDate: date, taxReportingAction: "normal" }
        : { effectiveDate: date };
    }

    const nextOpen = await this.periods.findEarliestOpenPeriod(tx, entityId, date);
    if (!nextOpen) {
      throw new LedgerDomainError({
        code: "NO_OPEN_FISCAL_PERIOD",
        userMessage: ctx.userMessage,
        technicalDetail: ctx.technicalDetail,
        recoveryHint: ctx.recoveryHint,
        fixTarget: "open_period_picker",
      });
    }
    return ctx.applyTaxAction
      ? { effectiveDate: nextOpen.startDate, taxReportingAction: "prior_period_amendment" }
      : { effectiveDate: nextOpen.startDate };
  }

  /**
   * Plain-English atomic "Edit & Correct":
   * - Never mutates posted ledger rows or posted financial fields in place.
   * - If the original fiscal period is locked, posts reversal + replacement in the earliest open
   *   period (`NO_OPEN_FISCAL_PERIOD` if none exists) and tags VAT/WHT replacements with
   *   `tax_reporting_action = 'prior_period_amendment'` so current-month filings stay uncorrupted.
   */
  async editAndCorrectDocument(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    originalDocumentId: UUIDv7;
    correctedAmountTx: DecimalString;
    reason: string;
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<{
    reversalJournalEntryId: UUIDv7;
    replacementDocumentId: UUIDv7;
    replacementJournalEntryId: UUIDv7;
    effectiveDate: FiscalDate;
    taxReportingAction: TaxReportingAction;
  }> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const origDoc = await loadOriginalDocumentForUpdate(
        tx,
        input.entityId,
        input.originalDocumentId,
      );
      const origLines = await loadEntryLines(tx, input.entityId, origDoc.journal_entry_id);

      const origDocLines = await tx
        .selectFrom("ops.commercial_document_lines")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("document_id", "=", origDoc.id)
        .execute();

      const querySvc = new LedgerQueryService(tx);

      // 1-2. Post the offsetting reversal + mark the original superseded (shared sequence).
      const { reversalEntryId, effectiveDate, taxReportingAction } =
        await this.reverseAndMarkOriginal(tx, input, origDoc, origLines, {
          userMessage: "No open fiscal period is available to post this correction.",
          recoveryHint: "Create an open fiscal period before running Edit & Correct.",
          status: "superseded",
        });

      // 3. Create replacement document & balanced replacement ledger entry.
      const entity = await fetchEntityRowById(tx, input.entityId);
      const contact = await tx
        .selectFrom("ops.contacts")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", origDoc.contact_id)
        .executeTakeFirstOrThrow();

      const pack = this.packs.get(origDoc.pack_id);
      const seq = await this.sequences.nextNumber(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        branchCode: entity.branch_code,
        docType: origDoc.doc_type,
        docDate: effectiveDate,
      });

      const firstLine = origDocLines[0]!;
      const replacementLines = [
        {
          lineNo: 1,
          description: firstLine.description,
          accountId: firstLine.account_id,
          quantity: "1",
          unitPriceTx: input.correctedAmountTx,
          lineAmountTx: input.correctedAmountTx,
          taxPoint: firstLine.tax_point as "accrual" | "cash",
          taxDeductibility: firstLine.tax_deductibility as
            | "deductible"
            | "non_deductible"
            | "exempt",
          isReverseCharge: firstLine.is_reverse_charge,
          taxBorneBy: firstLine.tax_borne_by as "payee" | "payer_one_time" | "payer_recurring",
          isContinuousContract: firstLine.is_continuous_contract,
        },
      ];

      const taxRes = pack.computeDocumentTaxes(
        {
          docType: origDoc.doc_type as "invoice" | "bill",
          taxRegime: origDoc.tax_regime as TaxRegime,
          currency: origDoc.currency as CurrencyCode,
          functionalCurrency: entity.functional_currency as CurrencyCode,
          fxRate: origDoc.fx_rate,
          counterpartyLegalType: contact.legal_type as CounterpartyLegalType,
          lines: replacementLines,
        },
        origDoc.tax_date,
      );

      const sysAccounts = await querySvc.getSystemAccounts(input.entityId);
      const replacementDocId = newUuidV7();
      const replEventId = newUuidV7();
      const replEvent: OpsDomainEvent = {
        eventId: replEventId,
        eventType: origDoc.doc_type === "invoice" ? "SalesInvoicePosted" : "PurchaseBillPosted",
        schemaVersion: 1,
        orgId: input.orgId,
        entityId: input.entityId,
        occurredAt: new Date().toISOString(),
        accountingDate: effectiveDate,
        actor: input.actor,
        correlationId: input.correlationId,
        idempotencyKey: `edit-correct:${origDoc.id}:${replEventId}`,
        payload: {
          documentId: replacementDocId,
          docNumber: seq.formatted,
          contactId: origDoc.contact_id,
          issueDate: effectiveDate,
          taxDate: origDoc.tax_date,
          currency: origDoc.currency as CurrencyCode,
          fxRate: origDoc.fx_rate,
          fxRateType: origDoc.fx_rate_type as FxRateType,
          fxRateDate: origDoc.fx_rate_date as FiscalDate,
          fxRateSource: origDoc.fx_rate_source,
          subtotalTx: taxRes.subtotalTx,
          taxTotalTx: taxRes.taxTotalTx,
          grandTotalTx: taxRes.grandTotalTx,
          taxRegime: origDoc.tax_regime as TaxRegime,
          taxReportingAction,
          lines: replacementLines,
        },
      };

      const replPlan = pack.buildPostingPlan(replEvent, sysAccounts, {
        functionalCurrency: entity.functional_currency as CurrencyCode,
        functionalScale: entity.functional_currency_scale,
        rates: {},
      });

      const grandBase = new Decimal(taxRes.grandTotalTx)
        .mul(origDoc.fx_rate)
        .toDecimalPlaces(entity.functional_currency_scale, Decimal.ROUND_HALF_UP)
        .toFixed(entity.functional_currency_scale);

      await this.documents.createPostedDocument(tx, {
        id: replacementDocId,
        orgId: input.orgId,
        entityId: input.entityId,
        docType: origDoc.doc_type as "invoice" | "bill",
        docNumber: seq.formatted,
        contactId: origDoc.contact_id,
        issueDate: effectiveDate,
        dueDate: (origDoc.due_date as FiscalDate | null) ?? addDaysToFiscalDate(effectiveDate, 30),
        taxDate: origDoc.tax_date,
        currency: origDoc.currency as CurrencyCode,
        fxRate: origDoc.fx_rate,
        fxRateType: origDoc.fx_rate_type as FxRateType,
        fxRateDate: origDoc.fx_rate_date as FiscalDate,
        fxRateSource: origDoc.fx_rate_source,
        subtotalTx: taxRes.subtotalTx,
        taxTotalTx: taxRes.taxTotalTx,
        grandTotalTx: taxRes.grandTotalTx,
        grandTotalBase: grandBase,
        packId: origDoc.pack_id,
        packVersion: origDoc.pack_version,
        taxReportingAction,
        supersedesDocumentId: origDoc.id,
        journalEntryId: replPlan.entryId,
        issuerSnapshot: (typeof origDoc.issuer_snapshot_jsonb === "string"
          ? JSON.parse(origDoc.issuer_snapshot_jsonb)
          : origDoc.issuer_snapshot_jsonb) as Record<string, unknown>,
        lines: replacementLines,
        taxLines: taxRes.taxLines,
        counterpartySnapshot: buildCounterpartySnapshot(contact),
      });

      await this.ledgerPosting.postEntry(tx, replPlan);

      return {
        reversalJournalEntryId: reversalEntryId,
        replacementDocumentId: replacementDocId,
        replacementJournalEntryId: replPlan.entryId,
        effectiveDate,
        taxReportingAction,
      };
    });
  }

  /**
   * Posts an exact offsetting reversal entry (swapping debits and credits) that reverses the
   * journal entry `reversesEntryId`, landing in `effectiveDate`. Shared by the Edit & Correct
   * and Void document flows. Returns the reversal journal entry id.
   */
  private async postOffsettingReversal(
    tx: DbTx,
    ctx: {
      orgId: UUIDv7;
      entityId: UUIDv7;
      actor: HumanPostingActor;
      correlationId: string;
    },
    reversesEntryId: UUIDv7,
    origLines: readonly ReversalSourceLine[],
    effectiveDate: FiscalDate,
  ): Promise<UUIDv7> {
    const reversalEntryId = newUuidV7();
    await this.ledgerPosting.postEntry(tx, {
      entryId: reversalEntryId,
      orgId: ctx.orgId,
      entityId: ctx.entityId,
      entryDate: effectiveDate,
      entryType: "reversal",
      reversesEntryId,
      sourceModule: "core.invoicing",
      sourceType: "EntryReversed",
      sourceEventId: newUuidV7(),
      postedByActorType: "human",
      postedByUserId: ctx.actor.userId,
      traceId: ctx.correlationId,
      orchestratorAuthorized: true,
      lines: mapReversalLines(origLines),
    });
    return reversalEntryId;
  }

  /**
   * Shared 3-step reversal + original-marking sequence for the Edit & Correct and
   * Void flows: (A) resolve the effective posting date — moving to the earliest
   * open period when the original period is locked or soft-closed, and tagging
   * the replacement with `tax_reporting_action` (both flows require an `open`
   * original period and apply the tax-action tag); (B) post the exact offsetting
   * reversal entry; (C) mark the original document superseded/voided. The two
   * flows differ only in their `userMessage`/`recoveryHint` error strings and the
   * per-flow `status` value — both are passed through here, never unified. This
   * is financial-posting safety logic: single source so a fix to reversal
   * ordering or supersede tagging cannot diverge between the two flows.
   */
  private async reverseAndMarkOriginal(
    tx: DbTx,
    ctx: {
      orgId: UUIDv7;
      entityId: UUIDv7;
      actor: HumanPostingActor;
      correlationId: string;
      reason: string;
    },
    origDoc: { id: string; tax_date: string; journal_entry_id: string },
    origLines: readonly ReversalSourceLine[],
    opts: {
      userMessage: string;
      recoveryHint: string;
      status: "superseded" | "voided";
    },
  ): Promise<{
    reversalEntryId: UUIDv7;
    effectiveDate: FiscalDate;
    taxReportingAction: TaxReportingAction;
  }> {
    const { effectiveDate, taxReportingAction = "normal" } =
      await this.resolveEffectiveDateForPosting(tx, ctx.entityId, origDoc.tax_date, {
        userMessage: opts.userMessage,
        technicalDetail: `Original date ${origDoc.tax_date} is locked and no subsequent open period exists`,
        recoveryHint: opts.recoveryHint,
        treatSoftClosedAsLocked: true,
        applyTaxAction: true,
      });

    const reversalEntryId = await this.postOffsettingReversal(
      tx,
      ctx,
      origDoc.journal_entry_id,
      origLines,
      effectiveDate,
    );

    await this.documents.markSupersededOrVoided(tx, {
      entityId: ctx.entityId,
      documentId: origDoc.id,
      status: opts.status,
      reversalJournalEntryId: reversalEntryId,
      cancelReason: ctx.reason,
    });

    return { reversalEntryId, effectiveDate, taxReportingAction };
  }

  /**
   * Non-mutating document Void: posts an exact offsetting reversal entry (landing in the
   * earliest open fiscal period if the original period is locked) and marks the document `voided`.
   */
  async voidDocument(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    documentId: UUIDv7;
    reason: string;
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<{
    reversalJournalEntryId: UUIDv7;
    effectiveDate: FiscalDate;
    taxReportingAction: TaxReportingAction;
  }> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const origDoc = await loadOriginalDocumentForUpdate(tx, input.entityId, input.documentId);

      if (origDoc.status === "voided" || origDoc.status === "superseded") {
        throw new Error(`DOCUMENT_ALREADY_${origDoc.status.toUpperCase()}`);
      }

      const origLines = await loadEntryLines(tx, input.entityId, origDoc.journal_entry_id);

      // Post the offsetting reversal + mark the document voided (shared sequence).
      const { reversalEntryId, effectiveDate, taxReportingAction } =
        await this.reverseAndMarkOriginal(tx, input, origDoc, origLines, {
          userMessage: "No open fiscal period is available to void this document.",
          recoveryHint: "Create an open fiscal period before voiding.",
          status: "voided",
        });

      if (origDoc.doc_type === "bill" && this.procurement) {
        await this.procurement.releaseBillLinksOnVoid(tx, {
          entityId: input.entityId,
          documentId: origDoc.id,
        });
      }

      return { reversalJournalEntryId: reversalEntryId, effectiveDate, taxReportingAction };
    });
  }

  /**
   * Unified single-transaction settlement orchestrator used by `POST /api/v1/settlements`,
   * `core.payment` draft approval, and `/reconciliation` "Settle Open Document".
   *
   * Enforces:
   * - `allocations.length >= 1` and `SUM(allocations[].allocatedDocCcy) === grossAmountTx`
   * - Direction parity (`inbound` -> `invoice`, `outbound` -> `bill`) and currency match
   * - Cash conservation (`inbound`, `outbound payee`, `outbound payer_*`)
   * - Explicit per-allocation WHT attribution (defaulted from WHT-eligible doc lines only,
   *   never prorated across 0%-goods + 3%-services bills), issuing one 50 Tawi per WHT allocation
   * - Final-tranche `open_balance_base` rounding clamp
   * - Mandatory `ops.domain_events` (`SettlementPosted`) insert and FX metadata propagation
   */
  async postSettlement(input: PostSettlementInput): Promise<PostSettlementResult> {
    const resolved = await this.resolveEntityAndFxPreTx({
      orgId: input.orgId,
      entityId: input.entityId,
      currency: input.currency,
      txnDate: input.paymentDate,
      side: input.direction === "inbound" ? "ar" : "ap",
      ...(input.settlementFxRate ? { explicitFxRate: input.settlementFxRate } : {}),
      ...(input.settlementFxType ? { explicitFxType: input.settlementFxType } : {}),
      ...(input.settlementFxDate ? { explicitFxDate: input.settlementFxDate } : {}),
      ...(input.settlementFxSource ? { explicitFxSource: input.settlementFxSource } : {}),
    });

    return runInOrgTx(this.db, input.orgId, (tx) => this.postSettlementInTx(tx, input, resolved));
  }

  async postSettlementInTx(
    tx: DbTx,
    input: PostSettlementInput,
    resolved: ResolvedPostingContext,
  ): Promise<PostSettlementResult> {
    const { entity, fxRate, fxType, fxDate, fxSource } = resolved;
    const scale = entity.functional_currency_scale;

    if (input.allocations.length === 0) {
      throw new Error("SETTLEMENT_ALLOCATIONS_REQUIRED: at least one allocation is required");
    }

    const grossTx = new Decimal(input.grossAmountTx);
    const bankFeeTx = new Decimal(input.bankFeeTx ?? "0");
    const whtTx = new Decimal(input.whtDeductedTx ?? "0");
    const netCashTx = new Decimal(input.netCashTx);

    const allocSum = input.allocations.reduce(
      (acc, a) => acc.plus(new Decimal(a.allocatedDocCcy)),
      new Decimal(0),
    );
    if (!allocSum.eq(grossTx)) {
      throw new Error(
        `SETTLEMENT_ALLOCATION_SUM_MISMATCH: allocations sum ${allocSum.toFixed(scale)} does not equal grossAmountTx ${grossTx.toFixed(scale)}`,
      );
    }

    const contact = await tx
      .selectFrom("ops.contacts")
      .select(["name", "tax_id", "sub_unit_code", "legal_type"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.contactId)
      .executeTakeFirstOrThrow();

    const querySvc = new LedgerQueryService(tx);
    const sysAccounts = await querySvc.getSystemAccounts(input.entityId);
    const pack = this.packs.get(entity.active_pack_id);
    const paymentId = newUuidV7();
    const eventId = newUuidV7();
    const issuerSnapshot = {
      legalName: entity.legal_name,
      legalNameLocal: entity.legal_name_local,
      taxId: entity.tax_id,
      branchCode: entity.branch_code,
    };

    const uniqueDocIds = [...new Set(input.allocations.map((a) => a.documentId))].sort();
    const docs = await tx
      .selectFrom("ops.commercial_documents")
      .select([
        "id",
        "doc_type",
        "status",
        "fx_rate",
        "currency",
        "subtotal_tx",
        "grand_total_tx",
        "tax_total_tx",
        "open_balance_tx",
        "open_balance_base",
        "tax_regime",
        "pack_id",
        "pack_version",
      ])
      .where("entity_id", "=", input.entityId)
      .where("id", "in", uniqueDocIds)
      .orderBy("id", "asc")
      .forUpdate()
      .execute();

    const docMap = new Map(docs.map((d) => [d.id, d]));
    const expectedDocType = input.direction === "inbound" ? "invoice" : "bill";
    for (const a of input.allocations) {
      const d = docMap.get(a.documentId);
      if (!d) {
        throw new Error(`ALLOCATION_DOCUMENT_NOT_FOUND: ${a.documentId}`);
      }
      if (d.doc_type !== expectedDocType) {
        throw new Error(
          `SETTLEMENT_DIRECTION_MISMATCH: ${input.direction} payment cannot settle ${d.doc_type} document ${d.id}`,
        );
      }
      if (d.currency !== input.currency) {
        throw new Error(
          `SETTLEMENT_CURRENCY_MISMATCH: payment currency ${input.currency} does not match document ${d.id} currency ${d.currency}`,
        );
      }
    }

    const docLines = await tx
      .selectFrom("ops.commercial_document_lines")
      .select(["document_id", "line_no", "line_amount_tx", "wht_income_type", "tax_borne_by"])
      .where("entity_id", "=", input.entityId)
      .where("document_id", "in", uniqueDocIds)
      .orderBy("line_no", "asc")
      .execute();

    const linesByDoc = new Map<string, typeof docLines>();
    for (const l of docLines) {
      const list = linesByDoc.get(l.document_id);
      if (list) list.push(l);
      else linesByDoc.set(l.document_id, [l]);
    }

    const firstDocId = input.allocations[0]!.documentId;
    const firstDocLines = linesByDoc.get(firstDocId) ?? [];
    const firstWhtLine = docLines.find((l) => l.wht_income_type !== null) ?? firstDocLines[0];

    const effectiveTaxBorneBy =
      input.taxBorneBy ??
      (firstWhtLine?.tax_borne_by as "payee" | "payer_one_time" | "payer_recurring" | undefined) ??
      "payee";

    // Cash conservation enforcement (exact Decimal equality).
    if (input.direction === "inbound") {
      const lhs = netCashTx.plus(bankFeeTx).plus(whtTx);
      if (!lhs.eq(grossTx)) {
        throw new Error(
          `SETTLEMENT_CASH_CONSERVATION_FAILED: inbound requires netCashTx + bankFeeTx + whtDeductedTx (${lhs.toFixed(scale)}) === grossAmountTx (${grossTx.toFixed(scale)})`,
        );
      }
    } else if (effectiveTaxBorneBy === "payee") {
      const lhs = netCashTx.plus(whtTx);
      const rhs = grossTx.plus(bankFeeTx);
      if (!lhs.eq(rhs)) {
        throw new Error(
          `SETTLEMENT_CASH_CONSERVATION_FAILED: outbound payee requires netCashTx + whtDeductedTx (${lhs.toFixed(scale)}) === grossAmountTx + bankFeeTx (${rhs.toFixed(scale)})`,
        );
      }
    } else {
      const rhs = grossTx.plus(bankFeeTx);
      if (!netCashTx.eq(rhs)) {
        throw new Error(
          `SETTLEMENT_CASH_CONSERVATION_FAILED: outbound ${effectiveTaxBorneBy} requires netCashTx (${netCashTx.toFixed(scale)}) === grossAmountTx + bankFeeTx (${rhs.toFixed(scale)})`,
        );
      }
    }

    // Explicit per-allocation WHT attribution (never prorate onto 0%-goods bills when WHT-eligible lines exist).
    const hasExplicitAllocWht = input.allocations.some((a) => a.whtDeductedTx !== undefined);
    const perAllocWht: Decimal[] = [];
    if (hasExplicitAllocWht) {
      let sumPerAllocWht = new Decimal(0);
      for (const a of input.allocations) {
        const w = new Decimal(a.whtDeductedTx ?? "0");
        if (w.lt(0)) {
          throw new Error(
            `SETTLEMENT_WHT_NEGATIVE: negative per-allocation WHT on ${a.documentId}`,
          );
        }
        perAllocWht.push(w);
        sumPerAllocWht = sumPerAllocWht.plus(w);
      }
      if (!sumPerAllocWht.eq(whtTx)) {
        throw new Error(
          `SETTLEMENT_WHT_SUM_MISMATCH: sum(allocations[].whtDeductedTx)=${sumPerAllocWht.toFixed(scale)} !== whtDeductedTx=${whtTx.toFixed(scale)}`,
        );
      }
    } else if (whtTx.gt(0)) {
      const eligibleWeights = input.allocations.map((a) => {
        const d = docMap.get(a.documentId)!;
        const lines = linesByDoc.get(a.documentId) ?? [];
        const eligibleSum = lines
          .filter((l) => l.wht_income_type !== null && l.wht_income_type !== "")
          .reduce((acc, l) => acc.plus(new Decimal(l.line_amount_tx)), new Decimal(0));
        if (eligibleSum.lte(0) || new Decimal(d.grand_total_tx).lte(0)) {
          return new Decimal(0);
        }
        return eligibleSum.mul(new Decimal(a.allocatedDocCcy)).div(new Decimal(d.grand_total_tx));
      });
      const totalWeight = eligibleWeights.reduce((acc, w) => acc.plus(w), new Decimal(0));
      if (totalWeight.gt(0)) {
        const eligibleIndices = eligibleWeights
          .map((w, idx) => (w.gt(0) ? idx : -1))
          .filter((idx) => idx >= 0);
        const lastEligibleIdx = eligibleIndices[eligibleIndices.length - 1]!;
        let remainingWht = whtTx;
        for (let i = 0; i < input.allocations.length; i++) {
          const weight = eligibleWeights[i]!;
          if (weight.lte(0)) {
            perAllocWht.push(new Decimal(0));
          } else if (i === lastEligibleIdx) {
            perAllocWht.push(remainingWht);
          } else {
            const share = whtTx
              .mul(weight)
              .div(totalWeight)
              .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
            perAllocWht.push(share);
            remainingWht = remainingWht.minus(share);
          }
        }
      } else {
        // Fallback when no document lines declare wht_income_type: attribute to first allocation.
        for (let i = 0; i < input.allocations.length; i++) {
          perAllocWht.push(i === 0 ? whtTx : new Decimal(0));
        }
      }
    } else {
      for (let i = 0; i < input.allocations.length; i++) {
        perAllocWht.push(new Decimal(0));
      }
    }

    const whtAbsorbedBase =
      input.direction === "outbound" && effectiveTaxBorneBy !== "payee" && whtTx.gt(0)
        ? whtTx.mul(fxRate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale)
        : undefined;

    const deferredVatRows = await tx
      .selectFrom("ops.document_tax_lines")
      .select([
        "document_id",
        "tax_rate",
        "taxable_base_tx",
        "tax_amount_tx",
        "tax_amount_base_ccy",
      ])
      .where("entity_id", "=", input.entityId)
      .where("document_id", "in", uniqueDocIds)
      .where("tax_type", "=", "vat_output_deferred")
      .execute();

    const deferredByDoc = new Map<
      string,
      { rate: Decimal; baseTx: Decimal; vatTx: Decimal; vatBase: Decimal }
    >();
    for (const r of deferredVatRows) {
      const prev = deferredByDoc.get(r.document_id);
      if (!prev) {
        deferredByDoc.set(r.document_id, {
          rate: new Decimal(r.tax_rate),
          baseTx: new Decimal(r.taxable_base_tx),
          vatTx: new Decimal(r.tax_amount_tx),
          vatBase: new Decimal(r.tax_amount_base_ccy),
        });
      } else {
        prev.baseTx = prev.baseTx.plus(r.taxable_base_tx);
        prev.vatTx = prev.vatTx.plus(r.tax_amount_tx);
        prev.vatBase = prev.vatBase.plus(r.tax_amount_base_ccy);
      }
    }

    const pendingTaxInvoices: Array<{
      documentId: string;
      packId: string;
      packVersion: string;
      rate: string;
      dueBaseTx: string;
      dueVatTx: string;
      dueBaseBase: string;
      dueVatBase: string;
    }> = [];

    // Track remaining open balances across allocations in case a single document appears more than once.
    const runningOpenTx = new Map(docs.map((d) => [d.id, new Decimal(d.open_balance_tx)]));
    const runningOpenBase = new Map(docs.map((d) => [d.id, new Decimal(d.open_balance_base)]));

    const computedAllocs = [];
    for (const a of input.allocations) {
      const d = docMap.get(a.documentId)!;
      const openTxBefore = runningOpenTx.get(d.id)!;
      const openBaseBefore = runningOpenBase.get(d.id)!;
      const allocAmt = new Decimal(a.allocatedDocCcy);

      const fx = computeAllocationFx({
        direction: input.direction,
        allocatedDocCcy: a.allocatedDocCcy,
        bookingFxRate: d.fx_rate,
        settlementFxRate: fxRate,
        scale,
      });

      const remainingTx = openTxBefore.minus(allocAmt);
      const settledDec = new Decimal(fx.settledFunctionalCcy);
      const bookedDec = remainingTx.isZero()
        ? openBaseBefore
        : Decimal.min(new Decimal(fx.bookedFunctionalCcy), openBaseBefore);
      const realizedFxDec =
        input.direction === "inbound" ? settledDec.minus(bookedDec) : bookedDec.minus(settledDec);
      const remainingBase = remainingTx.isZero() ? new Decimal(0) : openBaseBefore.minus(bookedDec);

      runningOpenTx.set(d.id, remainingTx);
      runningOpenBase.set(d.id, remainingBase);

      let deferredVatClearedBase: string | undefined;
      let outputVatDueBase: string | undefined;

      const defVat = deferredByDoc.get(d.id);
      if (
        input.direction === "inbound" &&
        d.tax_regime === "vat_registered" &&
        defVat?.vatTx.gt(0) &&
        new Decimal(d.grand_total_tx).gt(0)
      ) {
        const ratio = allocAmt.div(d.grand_total_tx);
        const clearedBase = defVat.vatBase.mul(ratio).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
        const dueVatTx = defVat.vatTx.mul(ratio).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
        const dueBaseTx = defVat.baseTx.mul(ratio).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
        const dueVatBase = dueVatTx.mul(fxRate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
        const dueBaseBase = dueBaseTx.mul(fxRate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);

        deferredVatClearedBase = clearedBase.toFixed(scale);
        outputVatDueBase = dueVatBase.toFixed(scale);

        pendingTaxInvoices.push({
          documentId: d.id,
          packId: d.pack_id,
          packVersion: d.pack_version,
          rate: defVat.rate.toFixed(6),
          dueBaseTx: dueBaseTx.toFixed(scale),
          dueVatTx: dueVatTx.toFixed(scale),
          dueBaseBase: dueBaseBase.toFixed(scale),
          dueVatBase: dueVatBase.toFixed(scale),
        });
      }

      computedAllocs.push({
        documentId: a.documentId,
        allocatedDocCcy: allocAmt.toFixed(scale),
        bookingFxRate: d.fx_rate,
        settlementFxRate: fxRate,
        settledFunctionalCcy: settledDec.toFixed(scale),
        realizedFxGainLoss: realizedFxDec.toFixed(scale),
        ...(deferredVatClearedBase ? { deferredVatClearedBase } : {}),
        ...(outputVatDueBase ? { outputVatDueBase } : {}),
      });
    }

    const event: OpsDomainEvent = {
      eventId,
      eventType: "SettlementPosted",
      schemaVersion: 1,
      orgId: input.orgId,
      entityId: input.entityId,
      occurredAt: new Date().toISOString(),
      accountingDate: input.paymentDate,
      actor: input.actor,
      correlationId: input.correlationId,
      idempotencyKey: input.idempotencyKey ?? `settlement:${paymentId}`,
      payload: {
        paymentId,
        direction: input.direction,
        contactId: input.contactId,
        paymentDate: input.paymentDate,
        currency: input.currency,
        grossAmountTx: grossTx.toFixed(scale),
        bankFeeTx: bankFeeTx.toFixed(scale),
        whtDeductedTx: whtTx.toFixed(scale),
        ...(whtAbsorbedBase ? { whtAbsorbedBase } : {}),
        netCashTx: netCashTx.toFixed(scale),
        settlementFxRate: fxRate,
        settlementFxType: fxType,
        settlementFxDate: fxDate,
        settlementFxSource: fxSource,
        cashAccountId: input.cashAccountId,
        allocations: computedAllocs,
      },
    };

    const plan = pack.buildPostingPlan(event, sysAccounts, {
      functionalCurrency: entity.functional_currency as CurrencyCode,
      functionalScale: scale,
      rates: {},
    });

    // 1. Insert ops.payments + ops.payment_allocations and decrement open_balance_tx & open_balance_base.
    const settled = await this.settlements.recordSettlement(tx, {
      id: paymentId,
      orgId: input.orgId,
      entityId: input.entityId,
      direction: input.direction,
      contactId: input.contactId,
      paymentDate: input.paymentDate,
      currency: input.currency,
      functionalScale: scale,
      grossAmountTx: grossTx.toFixed(scale),
      bankFeeTx: bankFeeTx.toFixed(scale),
      whtDeductedTx: whtTx.toFixed(scale),
      netCashTx: netCashTx.toFixed(scale),
      settlementFxRate: fxRate,
      settlementFxType: fxType,
      settlementFxDate: fxDate,
      settlementFxSource: fxSource,
      cashAccountId: input.cashAccountId,
      journalEntryId: plan.entryId,
      ...(input.attachmentSha256 ? { attachmentSha256: input.attachmentSha256 } : {}),
      allocations: input.allocations.map((a) => ({
        documentId: a.documentId,
        allocatedDocCcy: a.allocatedDocCcy,
      })),
    });

    // 2. Persist immutable ops.domain_events row for SettlementPosted.
    await insertDomainEvent(tx, {
      id: eventId,
      orgId: input.orgId,
      entityId: input.entityId,
      eventType: event.eventType,
      accountingDate: input.paymentDate,
      actor: input.actor,
      correlationId: input.correlationId,
      idempotencyKey: event.idempotencyKey,
      payload: event.payload,
    });

    // 3. Issue payment-time statutory Tax Invoices & link back to ops.payment_allocations.
    const issuedTaxDocIds: UUIDv7[] = [];
    const taxLineInserts: Array<{
      documentId: string;
      taxDocumentId: string | null;
      taxType: "vat_output" | "wht_payable" | "wht_receivable";
      taxRate: string;
      taxableBaseTx: string;
      taxAmountTx: string;
      taxableBaseBaseCcy: string;
      taxAmountBaseCcy: string;
      whtIncomeType: string | null;
      pndForm: "pnd3" | "pnd53" | "pnd54" | null;
      packId: string;
      packVersion: string;
    }> = [];
    const pdfJobsToEnqueue: Array<{
      packId: string;
      documentId: string;
      taxDocumentId: string;
      docKind: "tax_invoice_receipt" | "wht_50_tawi";
    }> = [];

    for (const pti of pendingTaxInvoices) {
      const tivSeq = await this.sequences.nextNumber(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        branchCode: entity.branch_code,
        docType: "tax_invoice",
        docDate: input.paymentDate,
      });
      const issuedTiv = await this.documents.issueTaxDocument(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        docType: "tax_invoice",
        docNumber: tivSeq.formatted,
        issueDate: input.paymentDate,
        commercialDocumentId: pti.documentId,
        paymentId,
        issuerSnapshot,
      });
      issuedTaxDocIds.push(issuedTiv.id);
      await tx
        .updateTable("ops.payment_allocations")
        .set({ tax_document_id: issuedTiv.id })
        .where("entity_id", "=", input.entityId)
        .where("payment_id", "=", paymentId)
        .where("document_id", "=", pti.documentId)
        .execute();
      taxLineInserts.push({
        documentId: pti.documentId,
        taxDocumentId: issuedTiv.id,
        taxType: "vat_output",
        taxRate: pti.rate,
        taxableBaseTx: pti.dueBaseTx,
        taxAmountTx: pti.dueVatTx,
        taxableBaseBaseCcy: pti.dueBaseBase,
        taxAmountBaseCcy: pti.dueVatBase,
        whtIncomeType: null,
        pndForm: null,
        packId: pti.packId,
        packVersion: pti.packVersion,
      });
      pdfJobsToEnqueue.push({
        packId: pti.packId,
        documentId: pti.documentId,
        taxDocumentId: issuedTiv.id,
        docKind: "tax_invoice_receipt",
      });
    }

    // 4. Issue one statutory 50 Tawi certificate per WHT-bearing outbound allocation (and record tax lines).
    const pndForm: "pnd3" | "pnd53" | "pnd54" =
      contact.legal_type === "individual"
        ? "pnd3"
        : contact.legal_type === "foreign_corporate"
          ? "pnd54"
          : "pnd53";

    for (let i = 0; i < input.allocations.length; i++) {
      const alloc = input.allocations[i]!;
      const allocWht = perAllocWht[i]!;
      if (allocWht.lte(0)) continue;

      const doc = docMap.get(alloc.documentId)!;
      const docLineList = linesByDoc.get(alloc.documentId) ?? [];
      const docWhtLine = docLineList.find((l) => l.wht_income_type !== null);
      const allocWhtIncomeType =
        alloc.whtIncomeType ?? input.whtIncomeType ?? docWhtLine?.wht_income_type ?? null;

      const allocAmt = new Decimal(alloc.allocatedDocCcy);
      const whtBaseCcy = allocWht.mul(fxRate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
      const preVatBaseTx = allocAmt
        .minus(
          new Decimal(doc.tax_total_tx).gt(0) && new Decimal(doc.grand_total_tx).gt(0)
            ? new Decimal(doc.tax_total_tx).mul(allocAmt).div(doc.grand_total_tx)
            : new Decimal(0),
        )
        .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
      const preVatBaseCcy = preVatBaseTx.mul(fxRate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
      const effectiveRate = preVatBaseTx.gt(0)
        ? allocWht.div(preVatBaseTx).toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
        : new Decimal(0);

      const whtTaxLineBase = {
        documentId: doc.id,
        taxRate: effectiveRate.toFixed(6),
        taxableBaseTx: preVatBaseTx.toFixed(scale),
        taxAmountTx: allocWht.toFixed(scale),
        taxableBaseBaseCcy: preVatBaseCcy.toFixed(scale),
        taxAmountBaseCcy: whtBaseCcy.toFixed(scale),
        whtIncomeType: allocWhtIncomeType,
        pndForm,
        packId: doc.pack_id,
        packVersion: doc.pack_version,
      };

      if (input.direction === "outbound") {
        const whtSeq = await this.sequences.nextNumber(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          branchCode: entity.branch_code,
          docType: "wht_certificate",
          docDate: input.paymentDate,
        });
        const issuedWht = await this.documents.issueTaxDocument(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          docType: "wht_certificate",
          docNumber: whtSeq.formatted,
          whtBookNo: input.paymentDate.slice(0, 4),
          whtSeqNo: whtSeq.seq,
          issueDate: input.paymentDate,
          commercialDocumentId: doc.id,
          paymentId,
          issuerSnapshot,
        });
        issuedTaxDocIds.push(issuedWht.id);
        await tx
          .updateTable("ops.payment_allocations")
          .set({ tax_document_id: issuedWht.id })
          .where("entity_id", "=", input.entityId)
          .where("payment_id", "=", paymentId)
          .where("document_id", "=", doc.id)
          .where("tax_document_id", "is", null)
          .execute();
        taxLineInserts.push({
          ...whtTaxLineBase,
          taxDocumentId: issuedWht.id,
          taxType: "wht_payable",
        });
        pdfJobsToEnqueue.push({
          packId: doc.pack_id,
          documentId: doc.id,
          taxDocumentId: issuedWht.id,
          docKind: "wht_50_tawi",
        });
      } else {
        taxLineInserts.push({
          ...whtTaxLineBase,
          taxDocumentId: null,
          taxType: "wht_receivable",
        });
      }
    }

    if (taxLineInserts.length > 0) {
      await tx
        .insertInto("ops.document_tax_lines")
        .values(
          taxLineInserts.map((tl) => ({
            id: newUuidV7(),
            org_id: input.orgId,
            entity_id: input.entityId,
            document_id: tl.documentId,
            tax_document_id: tl.taxDocumentId,
            payment_id: paymentId,
            tax_type: tl.taxType,
            tax_rate: tl.taxRate,
            taxable_base_tx: tl.taxableBaseTx,
            tax_amount_tx: tl.taxAmountTx,
            taxable_base_base_ccy: tl.taxableBaseBaseCcy,
            tax_amount_base_ccy: tl.taxAmountBaseCcy,
            tax_point_date: input.paymentDate,
            tax_month: input.paymentDate.slice(0, 7),
            tax_reporting_action: "normal",
            wht_income_type: tl.whtIncomeType,
            pnd_form: tl.pndForm,
            counterparty_tax_id_snapshot: contact.tax_id ?? null,
            counterparty_branch_snapshot: contact.sub_unit_code ?? null,
            counterparty_name_snapshot: contact.name,
            pack_id: tl.packId,
            pack_version: tl.packVersion,
          })),
        )
        .execute();
    }

    // 5. Post balanced double-entry journal entry under zeroerp_ledger_writer.
    const posted = await this.ledgerPosting.postEntry(tx, {
      ...plan,
      ...(input.attachmentSha256 ? { attachmentSha256: input.attachmentSha256 } : {}),
    });

    // 6. Transactional outbox PDF render jobs.
    if (this.boss && pack.resolveDocumentTemplate) {
      for (const job of pdfJobsToEnqueue) {
        await this.boss.send(
          "pdf.render",
          {
            orgId: input.orgId,
            entityId: input.entityId,
            packId: job.packId,
            documentId: job.documentId,
            taxDocumentId: job.taxDocumentId,
            docKind: job.docKind,
          },
          { db: toPgBossDb(tx) },
        );
      }
    }

    const realizedFxTotalBase = settled.allocations
      .reduce((acc, item) => acc.plus(item.realizedFxGainLoss), new Decimal(0))
      .toFixed(scale);
    const cashJournalLineId = posted.lineIdsByAccount[input.cashAccountId]?.[0];

    return {
      paymentId: settled.paymentId,
      journalEntryId: plan.entryId,
      realizedFxTotalBase,
      ...(issuedTaxDocIds.length > 0 ? { taxDocumentIds: issuedTaxDocIds } : {}),
      ...(cashJournalLineId ? { cashJournalLineId } : {}),
    };
  }

  /**
   * Resolves entity metadata and pre-TX FX rate (zero DB locks held across potential external lookups).
   * Shared by `postSettlement`, `postBankTransaction`, and `BankReconciliationService`.
   */
  async resolveEntityAndFxPreTx(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    currency: CurrencyCode;
    txnDate: FiscalDate;
    side: "ar" | "ap";
    explicitFxRate?: DecimalString;
    explicitFxType?: FxRateType;
    explicitFxDate?: FiscalDate;
    explicitFxSource?: string;
  }): Promise<ResolvedPostingContext> {
    const entity = await runInOrgTx(this.db, input.orgId, (tx) =>
      tx
        .selectFrom("sys.entities")
        .select([
          "legal_name",
          "legal_name_local",
          "tax_id",
          "branch_code",
          "functional_currency",
          "functional_currency_scale",
          "active_pack_id",
        ])
        .where("id", "=", input.entityId)
        .executeTakeFirstOrThrow(),
    );

    const pack = this.packs.get(entity.active_pack_id);
    let fxRate: DecimalString = "1";
    let fxType: FxRateType = "identity";
    let fxDate: FiscalDate = input.txnDate;
    let fxSource = "system";

    if (input.currency !== entity.functional_currency) {
      if (this.fxResolver) {
        const defaultFxType = pack.resolveDefaultFxRateType?.(input.side) ?? "central_bank_buy";
        const resolved = await this.fxResolver.resolveOrFetch({
          orgId: input.orgId,
          entityId: input.entityId,
          baseCurrency: input.currency,
          quoteCurrency: entity.functional_currency as CurrencyCode,
          docDate: input.txnDate,
          rateType: defaultFxType,
          packId: entity.active_pack_id,
          ...(input.explicitFxRate ? { explicitFxRate: input.explicitFxRate } : {}),
          ...(input.explicitFxType ? { explicitFxType: input.explicitFxType } : {}),
          ...(input.explicitFxDate ? { explicitFxDate: input.explicitFxDate } : {}),
          ...(input.explicitFxSource ? { explicitFxSource: input.explicitFxSource } : {}),
        });
        fxRate = resolved.rate;
        fxType = resolved.rateType;
        fxDate = resolved.rateDate;
        fxSource = resolved.source;
      } else if (input.explicitFxRate && /^\d+(\.\d+)?$/.test(input.explicitFxRate)) {
        fxRate = input.explicitFxRate;
        fxType =
          input.explicitFxType && input.explicitFxType !== "identity"
            ? input.explicitFxType
            : "execution";
        fxDate = input.explicitFxDate ?? input.txnDate;
        fxSource = input.explicitFxSource ?? "manual_override";
      } else {
        const defaultFxType = pack.resolveDefaultFxRateType?.(input.side) ?? "central_bank_buy";
        const fxRow = await runInOrgTx(this.db, input.orgId, (tx) =>
          new LedgerQueryService(tx).getEffectiveFxRate(
            input.entityId,
            input.currency,
            entity.functional_currency as CurrencyCode,
            input.txnDate,
            defaultFxType,
          ),
        );
        if (!fxRow) {
          throw new LedgerDomainError({
            code: "MISSING_FX_RATE",
            userMessage: `No exchange rate found for ${input.currency}/${entity.functional_currency} on or before ${input.txnDate}.`,
            technicalDetail: `currency=${input.currency}, txnDate=${input.txnDate}, rateType=${defaultFxType}`,
            recoveryHint: "Enter an execution FX rate or import daily central-bank rates.",
            fixTarget: "fx_rate_input",
          });
        }
        fxRate = fxRow.rate;
        fxType = defaultFxType;
        fxDate = fxRow.rateDate;
        fxSource = fxRow.source;
      }
    }

    return { entity, fxRate, fxType, fxDate, fxSource };
  }

  /**
   * Posts a standalone bank transaction (`BankTransactionPosted`), supporting fee splits and
   * multi-currency `1119 PAYOUT_CLEARING` lot clearance tracked via `ops.clearing_lot_links`.
   */
  async postBankTransaction(input: PostBankTransactionInput): Promise<PostBankTransactionResult> {
    const bankAccount = await runInOrgTx(this.db, input.orgId, (tx) =>
      tx
        .selectFrom("ops.bank_accounts")
        .select(["id", "gl_account_id", "currency", "is_active"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.bankAccountId)
        .executeTakeFirstOrThrow(),
    );

    const resolved = await this.resolveEntityAndFxPreTx({
      orgId: input.orgId,
      entityId: input.entityId,
      currency: bankAccount.currency as CurrencyCode,
      txnDate: input.txnDate,
      side: input.direction === "inbound" ? "ar" : "ap",
      ...(input.fxRate ? { explicitFxRate: input.fxRate } : {}),
      ...(input.fxRateType ? { explicitFxType: input.fxRateType } : {}),
      ...(input.fxRateDate ? { explicitFxDate: input.fxRateDate } : {}),
      ...(input.fxRateSource ? { explicitFxSource: input.fxRateSource } : {}),
    });

    return runInOrgTx(this.db, input.orgId, (tx) =>
      this.postBankTransactionInTx(tx, input, resolved),
    );
  }

  async postBankTransactionInTx(
    tx: DbTx,
    input: PostBankTransactionInput,
    resolved: ResolvedBankPostingContext,
  ): Promise<PostBankTransactionResult> {
    const bankAccount = await tx
      .selectFrom("ops.bank_accounts")
      .select(["id", "gl_account_id", "currency", "is_active"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.bankAccountId)
      .executeTakeFirst();

    if (!bankAccount) {
      throw new Error(`BANK_ACCOUNT_NOT_FOUND: ${input.bankAccountId}`);
    }
    if (!bankAccount.is_active) {
      throw new Error(`BANK_ACCOUNT_INACTIVE: ${input.bankAccountId}`);
    }

    let clearedOriginalCurrency: CurrencyCode | undefined;
    let clearedOriginalTxAmount: DecimalString | undefined;
    let clearedOriginalBaseAmount: DecimalString | undefined;

    if (input.clearsJournalLineId) {
      const origLine = await tx
        .selectFrom("ledger.journal_lines")
        .select([
          "id",
          "account_id",
          "tx_currency",
          "tx_debit",
          "tx_credit",
          "base_debit",
          "base_credit",
        ])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.clearsJournalLineId)
        .executeTakeFirst();

      if (!origLine) {
        throw new Error(`CLEARING_LOT_NOT_FOUND: ${input.clearsJournalLineId}`);
      }
      if (origLine.account_id !== input.counterAccountId) {
        throw new LedgerDomainError({
          code: "RECONCILIATION_ACCOUNT_MISMATCH",
          userMessage:
            "Clearing lot journal line does not belong to the specified counter account.",
          technicalDetail: `originatingAccount=${origLine.account_id}, counterAccount=${input.counterAccountId}`,
          recoveryHint: "Select the matching clearing account (e.g. 1119 Cash in Transit).",
          fixTarget: "account_mapper",
        });
      }

      const txNet = new Decimal(origLine.tx_debit).minus(new Decimal(origLine.tx_credit));
      const baseNet = new Decimal(origLine.base_debit).minus(new Decimal(origLine.base_credit));
      if (input.direction === "inbound" && txNet.lte(0)) {
        throw new LedgerDomainError({
          code: "RECONCILIATION_ACCOUNT_MISMATCH",
          userMessage: "Inbound clearing must settle a debit transit lot.",
          technicalDetail: `originatingLine=${origLine.id}, txNet=${txNet.toFixed(2)}`,
          recoveryHint: "Choose an open debit transit lot for an inbound clearing deposit.",
          fixTarget: "none",
        });
      }
      if (input.direction === "outbound" && txNet.gte(0)) {
        throw new LedgerDomainError({
          code: "RECONCILIATION_ACCOUNT_MISMATCH",
          userMessage: "Outbound clearing must settle a credit transit lot.",
          technicalDetail: `originatingLine=${origLine.id}, txNet=${txNet.toFixed(2)}`,
          recoveryHint: "Choose an open credit transit lot for an outbound clearing withdrawal.",
          fixTarget: "none",
        });
      }

      const scale = resolved.entity.functional_currency_scale;
      clearedOriginalCurrency = origLine.tx_currency as CurrencyCode;
      clearedOriginalTxAmount = txNet.abs().toFixed(scale);
      clearedOriginalBaseAmount = baseNet.abs().toFixed(scale);
    }

    const querySvc = new LedgerQueryService(tx);
    const sysAccounts = await querySvc.getSystemAccounts(input.entityId);
    const pack = this.packs.get(resolved.entity.active_pack_id);
    const eventId = newUuidV7();
    const scale = resolved.entity.functional_currency_scale;

    const event: OpsDomainEvent = {
      eventId,
      eventType: "BankTransactionPosted",
      schemaVersion: 1,
      orgId: input.orgId,
      entityId: input.entityId,
      occurredAt: new Date().toISOString(),
      accountingDate: input.txnDate,
      actor: input.actor,
      correlationId: input.correlationId,
      idempotencyKey: input.idempotencyKey ?? `bank-txn:${eventId}`,
      payload: {
        bankAccountId: input.bankAccountId,
        glAccountId: bankAccount.gl_account_id,
        txnDate: input.txnDate,
        direction: input.direction,
        amountTx: new Decimal(input.amountTx).toFixed(scale),
        bankFeeTx: new Decimal(input.bankFeeTx ?? "0").toFixed(scale),
        currency: bankAccount.currency as CurrencyCode,
        counterAccountId: input.counterAccountId,
        fxRate: resolved.fxRate,
        fxRateType: resolved.fxType,
        fxRateDate: resolved.fxDate,
        fxRateSource: resolved.fxSource,
        ...(input.clearsJournalLineId ? { clearsJournalLineId: input.clearsJournalLineId } : {}),
        ...(clearedOriginalCurrency ? { clearedOriginalCurrency } : {}),
        ...(clearedOriginalTxAmount ? { clearedOriginalTxAmount } : {}),
        ...(clearedOriginalBaseAmount ? { clearedOriginalBaseAmount } : {}),
        memo: input.memo,
      },
    };

    const plan = pack.buildPostingPlan(event, sysAccounts, {
      functionalCurrency: resolved.entity.functional_currency as CurrencyCode,
      functionalScale: scale,
      rates: {},
    });

    await insertDomainEvent(tx, {
      id: eventId,
      orgId: input.orgId,
      entityId: input.entityId,
      eventType: event.eventType,
      accountingDate: input.txnDate,
      actor: input.actor,
      correlationId: input.correlationId,
      idempotencyKey: event.idempotencyKey,
      payload: event.payload,
    });

    const posted = await this.ledgerPosting.postEntry(tx, plan);
    const cashJournalLineId = posted.lineIdsByAccount[bankAccount.gl_account_id]?.[0];
    if (!cashJournalLineId) {
      throw new Error("BANK_TXN_MISSING_CASH_LINE: posted entry produced no cash journal line");
    }

    let clearingLotLinkId: UUIDv7 | undefined;
    if (input.clearsJournalLineId) {
      const lotId = newUuidV7();
      try {
        await tx
          .insertInto("ops.clearing_lot_links")
          .values({
            id: lotId,
            org_id: input.orgId,
            entity_id: input.entityId,
            originating_journal_line_id: input.clearsJournalLineId,
            clearing_journal_entry_id: plan.entryId,
            status: "active",
          })
          .execute();
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr.code === "23505") {
          throw new LedgerDomainError({
            code: "RECONCILIATION_OVERALLOCATED",
            userMessage: "This payout transit lot has already been cleared.",
            technicalDetail: `originatingJournalLineId=${input.clearsJournalLineId}`,
            recoveryHint: "Select an open transit lot or reverse the previous clearing entry.",
            fixTarget: "none",
          });
        }
        throw err;
      }
      clearingLotLinkId = lotId;
    }

    return {
      journalEntryId: plan.entryId,
      cashJournalLineId,
      ...(clearingLotLinkId ? { clearingLotLinkId } : {}),
    };
  }

  /**
   * Shared reversal tail: stamps the `EntryReversed` domain event and posts the exact
   * offsetting reversal JE for `reversesEntryId`. Used by `reversePayment` and
   * `reverseBankTransaction`; the per-flow differences (idempotency key, source module,
   * reversed-entry source) are parameterized. Returns the reversal journal entry id.
   */
  private async postReversalEntry(
    tx: DbTx,
    input: {
      orgId: UUIDv7;
      entityId: UUIDv7;
      actor: HumanPostingActor;
      correlationId: string;
      reversesEntryId: UUIDv7;
      origLines: readonly ReversalSourceLine[];
      effectiveDate: FiscalDate;
      idempotencyKey: string;
      sourceModule: string;
      reason: string;
    },
  ): Promise<UUIDv7> {
    const reversalEntryId = newUuidV7();
    const reversalEventId = newUuidV7();

    await insertDomainEvent(tx, {
      id: reversalEventId,
      orgId: input.orgId,
      entityId: input.entityId,
      eventType: "EntryReversed",
      accountingDate: input.effectiveDate,
      actor: input.actor,
      correlationId: input.correlationId,
      idempotencyKey: input.idempotencyKey,
      payload: {
        reversesEntryId: input.reversesEntryId,
        reason: input.reason,
        orchestratorAuthorized: true,
      },
    });

    await this.ledgerPosting.postEntry(tx, {
      entryId: reversalEntryId,
      orgId: input.orgId,
      entityId: input.entityId,
      entryDate: input.effectiveDate,
      entryType: "reversal",
      reversesEntryId: input.reversesEntryId,
      sourceModule: input.sourceModule,
      sourceType: "EntryReversed",
      sourceEventId: reversalEventId,
      postedByActorType: "human",
      postedByUserId: input.actor.userId,
      traceId: input.correlationId,
      orchestratorAuthorized: true,
      lines: mapReversalLines(input.origLines),
    });

    return reversalEntryId;
  }

  /** Shared reversal guard: reject reversal while the original period is `soft_closed`. */
  private assertPeriodReversible(
    origPeriod: { status: FiscalPeriodStatus } | null,
    entryDate: FiscalDate,
    messages: { userMessage: string; recoveryHint: string },
  ): void {
    if (origPeriod?.status === "soft_closed") {
      throw new LedgerDomainError({
        code: "LEDGER_PERIOD_SOFT_CLOSED",
        userMessage: messages.userMessage,
        technicalDetail: `entryDate=${entryDate}, periodStatus=soft_closed`,
        recoveryHint: messages.recoveryHint,
        fixTarget: "open_period_picker",
      });
    }
  }

  /** Shared reversal effective-date resolution (never shifts `soft_closed` to a new period). */
  private async resolveReversalEffectiveDate(
    tx: DbTx,
    entityId: UUIDv7,
    entryDate: FiscalDate,
    noun: string,
  ): Promise<{ effectiveDate: FiscalDate }> {
    return this.resolveEffectiveDateForPosting(tx, entityId, entryDate, {
      userMessage: `No open fiscal period is available to reverse this ${noun}.`,
      technicalDetail: `origEntryDate=${entryDate}`,
      recoveryHint: "Create an open fiscal period before reversing.",
      treatSoftClosedAsLocked: false,
      applyTaxAction: false,
    });
  }

  /** Shared reversal tail: flip active bank-reconciliation links on the reversed lines to `unreconciled`. */
  private async unreconcileActiveLinks(
    tx: DbTx,
    input: {
      entityId: UUIDv7;
      lineIds: readonly string[];
      actorUserId: string;
      reason: string;
    },
  ): Promise<number> {
    const updated = await tx
      .updateTable("ops.bank_reconciliation_links")
      .set({
        link_status: "unreconciled",
        unreconciled_by_user_id: input.actorUserId,
        unreconciled_at: new Date(),
        unreconcile_reason: input.reason,
      })
      .where("entity_id", "=", input.entityId)
      .where("link_status", "=", "active")
      .where("journal_line_id", "in", [...input.lineIds])
      .returning("id")
      .execute();
    return updated.length;
  }

  /**
   * Reverses a posted settlement payment:
   * - Rejects `soft_closed` periods (`LEDGER_PERIOD_SOFT_CLOSED`) and payments with `locked` tax documents.
   * - Posts exact offsetting `EntryReversed` JE (earliest open period if original is `locked`).
   * - Restores allocated documents' `open_balance_tx` and `open_balance_base` from `booked_functional_ccy`.
   * - Cancels open-period payment-time `ops.tax_documents`.
   * - In `open` periods, auto-unreconciles active `ops.bank_reconciliation_links` pointing to reversed cash lines.
   */
  async reversePayment(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    paymentId: UUIDv7;
    reason: string;
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<ReversePaymentResult> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const payment = await tx
        .selectFrom("ops.payments")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.paymentId)
        .forUpdate()
        .executeTakeFirst();

      if (!payment) {
        throw new Error(`PAYMENT_NOT_FOUND: ${input.paymentId}`);
      }
      if (payment.status === "reversed") {
        throw new Error(`PAYMENT_ALREADY_REVERSED: ${input.paymentId}`);
      }

      const origEntry = await tx
        .selectFrom("ledger.journal_entries")
        .select(["id", "entry_date"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", payment.journal_entry_id)
        .executeTakeFirstOrThrow();

      const querySvc = new LedgerQueryService(tx);
      const origPeriod = await querySvc.getPeriodForDate(input.entityId, origEntry.entry_date);

      this.assertPeriodReversible(origPeriod, origEntry.entry_date, {
        userMessage: "Cannot reverse a payment in a Ready for CPA Review (soft_closed) period.",
        recoveryHint: "Reopen the period to 'open' before reversing this payment.",
      });

      // Check linked payment-time tax documents (reject if any issued tax doc falls in a locked period).
      const linkedTaxDocs = await tx
        .selectFrom("ops.tax_documents")
        .select(["id", "issue_date", "status"])
        .where("entity_id", "=", input.entityId)
        .where("payment_id", "=", payment.id)
        .where("status", "=", "issued")
        .execute();

      for (const td of linkedTaxDocs) {
        const tdPeriod = await querySvc.getPeriodForDate(input.entityId, td.issue_date);
        if (tdPeriod?.status === "locked") {
          throw new LedgerDomainError({
            code: "LEDGER_PERIOD_LOCKED",
            userMessage:
              "Cannot reverse a payment whose issued statutory tax document is in a locked period.",
            technicalDetail: `taxDocumentId=${td.id}, issueDate=${td.issue_date}`,
            recoveryHint: "Use a prior-period amendment or Credit Note instead of reversing.",
            fixTarget: "open_period_picker",
          });
        }
      }

      const { effectiveDate } = await this.resolveReversalEffectiveDate(
        tx,
        input.entityId,
        origEntry.entry_date,
        "payment",
      );

      const origLines = await loadEntryLines(tx, input.entityId, payment.journal_entry_id);

      const reversalEntryId = await this.postReversalEntry(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        actor: input.actor,
        correlationId: input.correlationId,
        reversesEntryId: payment.journal_entry_id,
        origLines,
        effectiveDate,
        idempotencyKey: `payment-reverse:${payment.id}`,
        sourceModule: "core.settlements",
        reason: input.reason,
      });

      await tx
        .updateTable("ops.payments")
        .set({
          status: "reversed",
          reversal_journal_entry_id: reversalEntryId,
        })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", payment.id)
        .execute();

      // Restore allocated commercial documents' open_balance_tx & open_balance_base.
      const allocs = await tx
        .selectFrom("ops.payment_allocations")
        .select(["document_id", "allocated_doc_ccy", "booked_functional_ccy"])
        .where("entity_id", "=", input.entityId)
        .where("payment_id", "=", payment.id)
        .execute();

      const allocDocIds = [...new Set(allocs.map((a) => a.document_id))].sort();
      if (allocDocIds.length > 0) {
        const docs = await tx
          .selectFrom("ops.commercial_documents")
          .select(["id", "grand_total_tx", "open_balance_tx", "open_balance_base"])
          .where("entity_id", "=", input.entityId)
          .where("id", "in", allocDocIds)
          .orderBy("id", "asc")
          .forUpdate()
          .execute();

        const docState = new Map(
          docs.map((d) => [
            d.id,
            {
              grandTotalTx: new Decimal(d.grand_total_tx),
              openTx: new Decimal(d.open_balance_tx),
              openBase: new Decimal(d.open_balance_base),
            },
          ]),
        );

        for (const a of allocs) {
          const st = docState.get(a.document_id);
          if (!st) continue;
          st.openTx = st.openTx.plus(new Decimal(a.allocated_doc_ccy));
          st.openBase = st.openBase.plus(new Decimal(a.booked_functional_ccy));
        }

        for (const [docId, st] of docState) {
          const nextStatus = st.openTx.gte(st.grandTotalTx) ? "posted" : "partially_paid";
          await tx
            .updateTable("ops.commercial_documents")
            .set({
              open_balance_tx: st.openTx.toFixed(6),
              open_balance_base: st.openBase.toFixed(6),
              status: nextStatus,
            })
            .where("entity_id", "=", input.entityId)
            .where("id", "=", docId)
            .execute();
        }
      }

      // Cancel open-period payment-time tax documents.
      if (linkedTaxDocs.length > 0) {
        await tx
          .updateTable("ops.tax_documents")
          .set({
            status: "cancelled",
            cancelled_reason: input.reason,
            cancelled_at: new Date(),
          })
          .where("entity_id", "=", input.entityId)
          .where("payment_id", "=", payment.id)
          .where("status", "=", "issued")
          .execute();
      }

      // Auto-unreconcile active bank reconciliation links ONLY when original period is open.
      let unreconciledLinksCount = 0;
      if (origPeriod?.status === "open" && origLines.length > 0) {
        const lineIds = origLines.map((l) => l.id);
        const unreconcileReason = `Auto-unreconciled on payment reversal: ${input.reason}`;
        if (this.bankAccounts) {
          unreconciledLinksCount = await this.bankAccounts.unreconcileLinksByJournalLineIds(
            tx,
            input.entityId,
            lineIds,
            input.actor.userId,
            unreconcileReason,
          );
        } else {
          unreconciledLinksCount = await this.unreconcileActiveLinks(tx, {
            entityId: input.entityId,
            lineIds,
            actorUserId: input.actor.userId,
            reason: unreconcileReason,
          });
        }
      }

      return {
        reversalJournalEntryId: reversalEntryId,
        effectiveDate,
        unreconciledLinksCount,
      };
    });
  }

  /**
   * Reverses a standalone `BankTransactionPosted` journal entry:
   * - Rejects reversal if any line is referenced by an active `ops.clearing_lot_links` row.
   * - Rejects `soft_closed` periods (`LEDGER_PERIOD_SOFT_CLOSED`).
   * - Marks `ops.clearing_lot_links` as `'reversed'` when reversing a clearing entry.
   * - Auto-unreconciles active bank reconciliation links in `open` periods; preserves links in `locked` periods.
   */
  async reverseBankTransaction(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    journalEntryId: UUIDv7;
    reason: string;
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<ReverseBankTransactionResult> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const origEntry = await tx
        .selectFrom("ledger.journal_entries")
        .select(["id", "entry_date", "source_type", "entry_type"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.journalEntryId)
        .executeTakeFirst();

      if (!origEntry) {
        throw new Error(`BANK_TRANSACTION_NOT_FOUND: ${input.journalEntryId}`);
      }
      if (origEntry.source_type !== "BankTransactionPosted") {
        throw new Error(
          `BANK_TRANSACTION_INVALID_SOURCE: journal entry ${input.journalEntryId} is ${origEntry.source_type}`,
        );
      }

      const existingReversal = await tx
        .selectFrom("ledger.journal_entries")
        .select("id")
        .where("entity_id", "=", input.entityId)
        .where("reverses_entry_id", "=", origEntry.id)
        .executeTakeFirst();
      if (existingReversal) {
        throw new Error(`BANK_TRANSACTION_ALREADY_REVERSED: ${origEntry.id}`);
      }

      const origLines = await loadEntryLines(tx, input.entityId, origEntry.id);

      const lineIds = origLines.map((l) => l.id);

      // Block reversing an originating entry whose clearing lot has already been cleared.
      if (lineIds.length > 0) {
        const activeOriginatingLots = await tx
          .selectFrom("ops.clearing_lot_links")
          .select(["id", "originating_journal_line_id", "clearing_journal_entry_id"])
          .where("entity_id", "=", input.entityId)
          .where("status", "=", "active")
          .where("originating_journal_line_id", "in", lineIds)
          .execute();

        if (activeOriginatingLots.length > 0) {
          throw new LedgerDomainError({
            code: "RECONCILIATION_IMMUTABLE",
            userMessage:
              "Cannot reverse this payout transit entry because its clearing lot has already been cleared.",
            technicalDetail: `clearingEntryId=${activeOriginatingLots[0]!.clearing_journal_entry_id}`,
            recoveryHint: "Reverse the clearing bank transaction first.",
            fixTarget: "none",
          });
        }
      }

      const querySvc = new LedgerQueryService(tx);
      const origPeriod = await querySvc.getPeriodForDate(input.entityId, origEntry.entry_date);

      this.assertPeriodReversible(origPeriod, origEntry.entry_date, {
        userMessage:
          "Cannot reverse a bank transaction in a Ready for CPA Review (soft_closed) period.",
        recoveryHint: "Reopen the period to 'open' before reversing.",
      });

      const { effectiveDate } = await this.resolveReversalEffectiveDate(
        tx,
        input.entityId,
        origEntry.entry_date,
        "bank transaction",
      );

      const reversalEntryId = await this.postReversalEntry(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        actor: input.actor,
        correlationId: input.correlationId,
        reversesEntryId: origEntry.id,
        origLines,
        effectiveDate,
        idempotencyKey: `bank-txn-reverse:${origEntry.id}`,
        sourceModule: "core.banking",
        reason: input.reason,
      });

      // If this entry cleared a payout transit lot, reopen the lot by marking the link reversed.
      await tx
        .updateTable("ops.clearing_lot_links")
        .set({ status: "reversed", reversed_at: new Date() })
        .where("entity_id", "=", input.entityId)
        .where("clearing_journal_entry_id", "=", origEntry.id)
        .where("status", "=", "active")
        .execute();

      // Auto-unreconcile active bank reconciliation links ONLY when original period is open.
      let unreconciledLinksCount = 0;
      if (origPeriod?.status === "open" && lineIds.length > 0) {
        unreconciledLinksCount = await this.unreconcileActiveLinks(tx, {
          entityId: input.entityId,
          lineIds,
          actorUserId: input.actor.userId,
          reason: `Auto-unreconciled on bank transaction reversal: ${input.reason}`,
        });
      }

      return {
        reversalJournalEntryId: reversalEntryId,
        effectiveDate,
        unreconciledLinksCount,
      };
    });
  }
}
