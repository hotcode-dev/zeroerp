import {
  type CounterpartyLegalType,
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  type FxRateType,
  type HumanPostingActor,
  newUuidV7,
  type OpsDomainEvent,
  type TaxRegime,
  type TaxReportingAction,
  type UUIDv7,
} from "@zeroerp/contracts";
import type { DocumentService, SequenceService } from "@zeroerp/core";
import { type PgBoss, runInOrgTx, toPgBossDb, type ZeroErpKysely } from "@zeroerp/db";
import {
  type FiscalPeriodService,
  LedgerDomainError,
  type LedgerPostingService,
  LedgerQueryService,
} from "@zeroerp/ledger";
import Decimal from "decimal.js";
import { computeFieldDiffs, DraftConflictError } from "./drafts.service.ts";
import type { ModuleRegistry } from "./module-registry.ts";
import { zeroerpMetrics } from "./telemetry.ts";
import type { UpcasterRegistry } from "./upcasters.ts";

export interface ApproveDraftInput {
  orgId: UUIDv7;
  entityId: UUIDv7;
  draftId: UUIDv7;
  expectedVersion: number;
  /** Full 64-hex SHA-256 or >= 12-hex prefix (compact Telegram callback). */
  contentSha256OrPrefix: string;
  actor: HumanPostingActor;
  correlationId: string;
  idempotencyKey?: string;
}

export interface ApproveDraftResult {
  documentId: UUIDv7;
  journalEntryId: UUIDv7;
  docNumber: string;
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
    private readonly modules: ModuleRegistry,
    private readonly documents: DocumentService,
    private readonly sequences: SequenceService,
    private readonly ledgerPosting: LedgerPostingService,
    private readonly periods: FiscalPeriodService,
    private readonly upcasters: UpcasterRegistry,
    private readonly boss?: PgBoss,
  ) {}

  async approveAndPostDraft(input: ApproveDraftInput): Promise<ApproveDraftResult> {
    // 1. Pre-TX read for FX lookup (never hold DB locks across external calls).
    const preRead = await runInOrgTx(this.db, input.orgId, async (tx) => {
      const entity = await tx
        .selectFrom("sys.entities")
        .selectAll()
        .where("id", "=", input.entityId)
        .executeTakeFirstOrThrow();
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
      rawPrePayload.docDate ?? rawPrePayload.taxDate ?? new Date().toISOString().slice(0, 10),
    ) as FiscalDate;

    let lockedFxRate: DecimalString = "1";
    let lockedFxType: FxRateType = "identity";
    if (currency !== preRead.entity.functional_currency) {
      if (typeof rawPrePayload.fxRate === "string" && /^\d+(\.\d+)?$/.test(rawPrePayload.fxRate)) {
        lockedFxRate = rawPrePayload.fxRate;
        lockedFxType = "execution";
      } else {
        const fxRow = await runInOrgTx(this.db, input.orgId, (tx) =>
          new LedgerQueryService(tx).getEffectiveFxRate(
            input.entityId,
            currency,
            preRead.entity.functional_currency as CurrencyCode,
            taxDate,
            "central_bank_buy",
          ),
        );
        if (!fxRow) {
          throw new LedgerDomainError({
            code: "MISSING_FX_RATE",
            userMessage: `No exchange rate found for ${currency}/${preRead.entity.functional_currency} on or before ${taxDate}.`,
            technicalDetail: `currency=${currency}, taxDate=${taxDate}`,
            recoveryHint: "Enter an execution FX rate or import daily central-bank rates.",
            fixTarget: "fx_rate_input",
          });
        }
        lockedFxRate = fxRow.rate;
        lockedFxType = "central_bank_buy";
      }
    }

    const pack = this.modules.getLocalizationPack(preRead.entity.active_pack_id);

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

      // Pure in-memory tax computation + posting plan inside TX (zero network I/O).
      const taxResult = pack.computeDocumentTaxes(
        {
          docType,
          taxRegime: regime.taxRegime,
          currency,
          functionalCurrency: preRead.entity.functional_currency as CurrencyCode,
          fxRate: lockedFxRate,
          counterpartyLegalType: contact.legal_type as CounterpartyLegalType,
          lines: normalizedLines,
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

      // Write ops.* commercial document + tax snapshot lines + ops.domain_events.
      await this.documents.createPostedDocument(tx, {
        id: documentId,
        orgId: input.orgId,
        entityId: input.entityId,
        docType,
        docNumber: seq.formatted,
        contactId: contact.id,
        issueDate: taxDate,
        taxDate,
        currency,
        fxRate: lockedFxRate,
        fxRateType: lockedFxType,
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
        counterpartySnapshot: {
          name: contact.name,
          ...(contact.tax_id ? { taxId: contact.tax_id } : {}),
          ...(contact.sub_unit_code ? { branch: contact.sub_unit_code } : {}),
        },
      });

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

      await tx
        .insertInto("ops.domain_events")
        .values({
          id: eventId,
          org_id: input.orgId,
          entity_id: input.entityId,
          event_type: event.eventType,
          schema_version: 1,
          accounting_date: taxDate,
          actor_jsonb: JSON.stringify(input.actor),
          correlation_id: input.correlationId,
          idempotency_key: event.idempotencyKey,
          payload_jsonb: JSON.stringify(event.payload),
        })
        .execute();

      // Post to immutable double-entry ledger via zeroerp_ledger_writer.
      try {
        await this.ledgerPosting.postEntry(tx, {
          ...plan,
          ...(draft.attachment_sha256 ? { attachmentSha256: draft.attachment_sha256 } : {}),
        });
      } catch (err) {
        zeroerpMetrics.ledgerConstraintViolations.add(1);
        throw err;
      }

      // Mark draft posted atomically.
      await tx
        .updateTable("sys.drafts")
        .set({
          status: "posted",
          version: draft.version + 1,
          committed_ref: documentId,
          approval_idempotency_key: input.idempotencyKey ?? null,
          updated_at: new Date(),
        })
        .where("id", "=", draft.id)
        .execute();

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

      if (input.idempotencyKey) {
        await tx
          .insertInto("sys.idempotency_keys")
          .values({
            org_id: input.orgId,
            scope: `draft.approve:${input.draftId}`,
            key: input.idempotencyKey,
            request_hash: draft.content_sha256,
            response_status: 200,
            response_body_jsonb: JSON.stringify(result),
          })
          .onConflict((oc) => oc.columns(["org_id", "scope", "key"]).doNothing())
          .execute();
      }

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
      const origDoc = await tx
        .selectFrom("ops.commercial_documents")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.originalDocumentId)
        .forUpdate()
        .executeTakeFirstOrThrow();

      const origLines = await tx
        .selectFrom("ledger.journal_lines")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("entry_id", "=", origDoc.journal_entry_id)
        .execute();

      const origDocLines = await tx
        .selectFrom("ops.commercial_document_lines")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("document_id", "=", origDoc.id)
        .execute();

      const querySvc = new LedgerQueryService(tx);
      const origPeriod = await querySvc.getPeriodForDate(input.entityId, origDoc.tax_date);
      let effectiveDate: FiscalDate = origDoc.tax_date;
      let taxReportingAction: TaxReportingAction = "normal";

      if (!origPeriod || origPeriod.status !== "open") {
        const nextOpen = await this.periods.findEarliestOpenPeriod(
          tx,
          input.entityId,
          origDoc.tax_date,
        );
        if (!nextOpen) {
          throw new LedgerDomainError({
            code: "NO_OPEN_FISCAL_PERIOD",
            userMessage: "No open fiscal period is available to post this correction.",
            technicalDetail: `Original date ${origDoc.tax_date} is locked and no subsequent open period exists`,
            recoveryHint: "Create an open fiscal period before running Edit & Correct.",
            fixTarget: "open_period_picker",
          });
        }
        effectiveDate = nextOpen.startDate;
        taxReportingAction = "prior_period_amendment";
      }

      // 1. Post exact offsetting reversal entry (swapping debits and credits).
      const reversalEntryId = newUuidV7();
      await this.ledgerPosting.postEntry(tx, {
        entryId: reversalEntryId,
        orgId: input.orgId,
        entityId: input.entityId,
        entryDate: effectiveDate,
        entryType: "reversal",
        reversesEntryId: origDoc.journal_entry_id,
        sourceModule: "core.invoicing",
        sourceType: "EntryReversed",
        sourceEventId: newUuidV7(),
        postedByActorType: "human",
        postedByUserId: input.actor.userId,
        traceId: input.correlationId,
        orchestratorAuthorized: true,
        lines: origLines.map((l) => ({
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
        })),
      });

      // 2. Mark original document superseded (preserving cancelled tax invoice number if any).
      await this.documents.markSupersededOrVoided(tx, {
        entityId: input.entityId,
        documentId: origDoc.id,
        status: "superseded",
        reversalJournalEntryId: reversalEntryId,
        cancelReason: input.reason,
      });

      // 3. Create replacement document & balanced replacement ledger entry.
      const entity = await tx
        .selectFrom("sys.entities")
        .selectAll()
        .where("id", "=", input.entityId)
        .executeTakeFirstOrThrow();
      const contact = await tx
        .selectFrom("ops.contacts")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", origDoc.contact_id)
        .executeTakeFirstOrThrow();

      const pack = this.modules.getLocalizationPack(origDoc.pack_id);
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
        taxDate: origDoc.tax_date,
        currency: origDoc.currency as CurrencyCode,
        fxRate: origDoc.fx_rate,
        fxRateType: origDoc.fx_rate_type as FxRateType,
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
        counterpartySnapshot: {
          name: contact.name,
          ...(contact.tax_id ? { taxId: contact.tax_id } : {}),
          ...(contact.sub_unit_code ? { branch: contact.sub_unit_code } : {}),
        },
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
      const origDoc = await tx
        .selectFrom("ops.commercial_documents")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.documentId)
        .forUpdate()
        .executeTakeFirstOrThrow();

      if (origDoc.status === "voided" || origDoc.status === "superseded") {
        throw new Error(`DOCUMENT_ALREADY_${origDoc.status.toUpperCase()}`);
      }

      const origLines = await tx
        .selectFrom("ledger.journal_lines")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("entry_id", "=", origDoc.journal_entry_id)
        .execute();

      const querySvc = new LedgerQueryService(tx);
      const origPeriod = await querySvc.getPeriodForDate(input.entityId, origDoc.tax_date);
      let effectiveDate: FiscalDate = origDoc.tax_date;
      let taxReportingAction: TaxReportingAction = "normal";

      if (!origPeriod || origPeriod.status !== "open") {
        const nextOpen = await this.periods.findEarliestOpenPeriod(
          tx,
          input.entityId,
          origDoc.tax_date,
        );
        if (!nextOpen) {
          throw new LedgerDomainError({
            code: "NO_OPEN_FISCAL_PERIOD",
            userMessage: "No open fiscal period is available to void this document.",
            technicalDetail: `Original date ${origDoc.tax_date} is locked and no subsequent open period exists`,
            recoveryHint: "Create an open fiscal period before voiding.",
            fixTarget: "open_period_picker",
          });
        }
        effectiveDate = nextOpen.startDate;
        taxReportingAction = "prior_period_amendment";
      }

      const reversalEntryId = newUuidV7();
      await this.ledgerPosting.postEntry(tx, {
        entryId: reversalEntryId,
        orgId: input.orgId,
        entityId: input.entityId,
        entryDate: effectiveDate,
        entryType: "reversal",
        reversesEntryId: origDoc.journal_entry_id,
        sourceModule: "core.invoicing",
        sourceType: "EntryReversed",
        sourceEventId: newUuidV7(),
        postedByActorType: "human",
        postedByUserId: input.actor.userId,
        traceId: input.correlationId,
        orchestratorAuthorized: true,
        lines: origLines.map((l) => ({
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
        })),
      });

      await this.documents.markSupersededOrVoided(tx, {
        entityId: input.entityId,
        documentId: origDoc.id,
        status: "voided",
        reversalJournalEntryId: reversalEntryId,
        cancelReason: input.reason,
      });

      return { reversalJournalEntryId: reversalEntryId, effectiveDate, taxReportingAction };
    });
  }
}
