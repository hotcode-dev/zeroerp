import {
  type CommercialDocType,
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  type FxRateType,
  newUuidV7,
  type TaxRegime,
  type TaxReportingAction,
} from "@zeroerp/contracts";
import type { ComputedTaxLine } from "@zeroerp/contracts/server";
import type { DbTx } from "@zeroerp/db";
import Decimal from "decimal.js";
import type { TaxRegistrationService } from "./tax-registrations.service.ts";

export interface CreateCommercialDocInput {
  id?: string;
  orgId: string;
  entityId: string;
  docType: CommercialDocType;
  docNumber: string;
  contactId: string;
  issueDate: FiscalDate;
  dueDate?: FiscalDate;
  taxDate: FiscalDate;
  currency: CurrencyCode;
  fxRate: DecimalString;
  fxRateType: FxRateType;
  fxRateDate?: FiscalDate;
  fxRateSource?: string;
  subtotalTx: DecimalString;
  taxTotalTx: DecimalString;
  grandTotalTx: DecimalString;
  grandTotalBase: DecimalString;
  packId: string;
  packVersion: string;
  taxReportingAction?: TaxReportingAction;
  parentDocumentId?: string;
  supersedesDocumentId?: string;
  journalEntryId: string;
  issuerSnapshot: Record<string, unknown>;
  attachmentSha256?: string;
  ext?: Record<string, unknown>;
  lines: ReadonlyArray<{
    lineNo: number;
    itemId?: string;
    description: string;
    accountId: string;
    quantity: DecimalString;
    unitPriceTx: DecimalString;
    lineAmountTx: DecimalString;
    taxPoint: "accrual" | "cash";
    taxDeductibility: "deductible" | "non_deductible" | "exempt";
    isReverseCharge: boolean;
    taxBorneBy: "payee" | "payer_one_time" | "payer_recurring";
    isContinuousContract: boolean;
    whtIncomeType?: string;
  }>;
  taxLines?: readonly ComputedTaxLine[];
  counterpartySnapshot: {
    name: string;
    taxId?: string;
    branch?: string;
  };
}

/**
 * Single source (Ponytail Rung 2) for the contact counterparty snapshot
 * written alongside posted commercial documents: the byte-identical
 * conditional-spread object was inlined at three sites — the credit-note
 * handler in the apps/api documents route and the posted +
 * reversal/replacement document writes in the packages/runtime posting
 * orchestrator. `taxId`/`branch` are omitted when the source contact
 * columns (ops.contacts.tax_id / sub_unit_code, both nullable) are null
 * or empty. The return type is tied to the input type above so drift
 * fails `bun run typecheck`.
 */
export function buildCounterpartySnapshot(contact: {
  name: string;
  tax_id: string | null;
  sub_unit_code: string | null;
}): CreateCommercialDocInput["counterpartySnapshot"] {
  return {
    name: contact.name,
    ...(contact.tax_id ? { taxId: contact.tax_id } : {}),
    ...(contact.sub_unit_code ? { branch: contact.sub_unit_code } : {}),
  };
}

export class DocumentService {
  constructor(private readonly taxRegistrations: TaxRegistrationService) {}

  /**
   * Resolves effective tax regime:
   * - For Credit Notes, Debit Notes, or settlements referencing a parent document,
   *   INHERITS the parent document's pinned `tax_regime`, `pack_id`, and `pack_version`
   *   (preventing mid-year VAT cutover from applying 7% VAT to pre-VAT Credit Notes).
   * - For standalone documents, resolves by `taxDate` via `ops.entity_tax_registrations`.
   */
  async resolveDocumentTaxRegime(
    tx: DbTx,
    input: {
      entityId: string;
      taxDate: FiscalDate;
      parentDocumentId?: string;
      fallbackPackId: string;
      fallbackPackVersion: string;
    },
  ): Promise<{ taxRegime: TaxRegime; packId: string; packVersion: string }> {
    if (input.parentDocumentId) {
      const parent = await tx
        .selectFrom("ops.commercial_documents")
        .select(["tax_regime", "pack_id", "pack_version"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.parentDocumentId)
        .executeTakeFirstOrThrow();

      return {
        taxRegime: parent.tax_regime as TaxRegime,
        packId: parent.pack_id,
        packVersion: parent.pack_version,
      };
    }

    const active = await this.taxRegistrations.resolveRegimeOnDate(
      tx,
      input.entityId,
      input.taxDate,
    );
    return {
      taxRegime: active.taxRegime,
      packId: input.fallbackPackId,
      packVersion: input.fallbackPackVersion,
    };
  }

  async createPostedDocument(
    tx: DbTx,
    input: CreateCommercialDocInput,
  ): Promise<{ id: string; taxRegime: TaxRegime }> {
    const resolved = await this.resolveDocumentTaxRegime(tx, {
      entityId: input.entityId,
      taxDate: input.taxDate,
      ...(input.parentDocumentId ? { parentDocumentId: input.parentDocumentId } : {}),
      fallbackPackId: input.packId,
      fallbackPackVersion: input.packVersion,
    });

    const id = input.id ?? newUuidV7();
    await tx
      .insertInto("ops.commercial_documents")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        doc_type: input.docType,
        doc_number: input.docNumber,
        status: "posted",
        contact_id: input.contactId,
        issue_date: input.issueDate,
        due_date: input.dueDate ?? null,
        tax_date: input.taxDate,
        currency: input.currency,
        fx_rate: input.fxRate,
        fx_rate_type: input.fxRateType,
        fx_rate_date: input.fxRateDate ?? input.taxDate,
        fx_rate_source: input.fxRateSource ?? "system",
        subtotal_tx: input.subtotalTx,
        tax_total_tx: input.taxTotalTx,
        grand_total_tx: input.grandTotalTx,
        open_balance_tx: input.grandTotalTx,
        grand_total_base: input.grandTotalBase,
        open_balance_base: input.grandTotalBase,
        pack_id: resolved.packId,
        pack_version: resolved.packVersion,
        tax_regime: resolved.taxRegime,
        tax_reporting_action: input.taxReportingAction ?? "normal",
        parent_document_id: input.parentDocumentId ?? null,
        supersedes_document_id: input.supersedesDocumentId ?? null,
        journal_entry_id: input.journalEntryId,
        issuer_snapshot_jsonb: JSON.stringify(input.issuerSnapshot),
        attachment_sha256: input.attachmentSha256 ?? null,
        ext: JSON.stringify(input.ext ?? {}),
      })
      .execute();

    await tx
      .insertInto("ops.commercial_document_lines")
      .values(
        input.lines.map((l) => ({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          document_id: id,
          line_no: l.lineNo,
          item_id: l.itemId ?? null,
          description: l.description,
          account_id: l.accountId,
          quantity: l.quantity,
          unit_price_tx: l.unitPriceTx,
          line_amount_tx: l.lineAmountTx,
          tax_point: l.taxPoint,
          tax_deductibility: l.taxDeductibility,
          is_reverse_charge: l.isReverseCharge,
          tax_borne_by: l.taxBorneBy,
          is_continuous_contract: l.isContinuousContract,
          wht_income_type: l.whtIncomeType ?? null,
        })),
      )
      .execute();

    if (input.taxLines && input.taxLines.length > 0) {
      const taxMonth = input.taxDate.slice(0, 7);
      await tx
        .insertInto("ops.document_tax_lines")
        .values(
          input.taxLines.map((tl) => ({
            id: newUuidV7(),
            org_id: input.orgId,
            entity_id: input.entityId,
            document_id: id,
            tax_type: tl.taxType,
            tax_rate: tl.taxRate,
            taxable_base_tx: tl.taxableBaseTx,
            tax_amount_tx: tl.taxAmountTx,
            taxable_base_base_ccy: tl.taxableBaseBaseCcy,
            tax_amount_base_ccy: tl.taxAmountBaseCcy,
            tax_point_date: input.taxDate,
            tax_month: taxMonth,
            tax_reporting_action: input.taxReportingAction ?? "normal",
            wht_income_type: tl.whtIncomeType ?? null,
            pnd_form: tl.pndForm ?? null,
            counterparty_tax_id_snapshot: input.counterpartySnapshot.taxId ?? null,
            counterparty_branch_snapshot: input.counterpartySnapshot.branch ?? null,
            counterparty_name_snapshot: input.counterpartySnapshot.name,
            pack_id: resolved.packId,
            pack_version: resolved.packVersion,
          })),
        )
        .execute();
    }

    return { id, taxRegime: resolved.taxRegime };
  }

  async markSupersededOrVoided(
    tx: DbTx,
    input: {
      entityId: string;
      documentId: string;
      status: "superseded" | "voided";
      reversalJournalEntryId: string;
      cancelReason?: string;
    },
  ): Promise<void> {
    const existing = await tx
      .selectFrom("ops.commercial_documents")
      .select(["id", "open_balance_tx", "grand_total_tx"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.documentId)
      .forUpdate()
      .executeTakeFirstOrThrow();

    if (!new Decimal(existing.open_balance_tx).eq(new Decimal(existing.grand_total_tx))) {
      throw new Error(
        `Document ${existing.id} cannot be ${input.status} while active unreversed payments exist (open_balance_tx=${existing.open_balance_tx}, grand_total_tx=${existing.grand_total_tx})`,
      );
    }

    await tx
      .updateTable("ops.commercial_documents")
      .set({
        status: input.status,
        open_balance_tx: "0",
        open_balance_base: "0",
        reversal_journal_entry_id: input.reversalJournalEntryId,
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.documentId)
      .execute();

    // Preserve cancelled Thai Tax Invoice numbers as 0.00 CANCELLED rows per §86/4.
    await tx
      .updateTable("ops.tax_documents")
      .set({
        status: "cancelled",
        cancelled_at: new Date(),
        cancelled_reason: input.cancelReason ?? input.status,
      })
      .where("entity_id", "=", input.entityId)
      .where("commercial_document_id", "=", input.documentId)
      .where("status", "=", "issued")
      .execute();
  }

  /**
   * Attaches a delayed vendor Tax Invoice to an existing bill (`TaxInvoiceAttached`),
   * inserting `ops.tax_documents` and recording the claimable `vat_input` line in the
   * claim month (reclassifying `VAT_INPUT_DEFERRED` -> `VAT_INPUT`).
   */
  async attachVendorTaxInvoice(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      documentId: string;
      vendorTaxInvoiceNo: string;
      claimDate: FiscalDate;
      inputVatBase: DecimalString;
      taxableBaseBaseCcy: DecimalString;
      packId: string;
      packVersion: string;
    },
  ): Promise<{ taxDocumentId: string; claimMonth: string }> {
    const doc = await tx
      .selectFrom("ops.commercial_documents")
      .select(["id", "contact_id", "tax_regime", "issuer_snapshot_jsonb"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.documentId)
      .forUpdate()
      .executeTakeFirstOrThrow();

    const contact = await tx
      .selectFrom("ops.contacts")
      .select(["name", "tax_id", "sub_unit_code"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", doc.contact_id)
      .executeTakeFirstOrThrow();

    const taxDocumentId = newUuidV7();
    await tx
      .insertInto("ops.tax_documents")
      .values({
        id: taxDocumentId,
        org_id: input.orgId,
        entity_id: input.entityId,
        doc_type: "tax_invoice",
        doc_number: input.vendorTaxInvoiceNo,
        status: "issued",
        issue_date: input.claimDate,
        commercial_document_id: doc.id,
        issuer_snapshot_jsonb:
          typeof doc.issuer_snapshot_jsonb === "string"
            ? doc.issuer_snapshot_jsonb
            : JSON.stringify(doc.issuer_snapshot_jsonb ?? {}),
      })
      .execute();

    const claimMonth = input.claimDate.slice(0, 7);
    await tx
      .insertInto("ops.document_tax_lines")
      .values({
        id: newUuidV7(),
        org_id: input.orgId,
        entity_id: input.entityId,
        document_id: doc.id,
        tax_document_id: taxDocumentId,
        tax_type: "vat_input",
        tax_rate: "0.07",
        taxable_base_tx: input.taxableBaseBaseCcy,
        tax_amount_tx: input.inputVatBase,
        taxable_base_base_ccy: input.taxableBaseBaseCcy,
        tax_amount_base_ccy: input.inputVatBase,
        tax_point_date: input.claimDate,
        tax_month: claimMonth,
        tax_reporting_action: "normal",
        counterparty_tax_id_snapshot: contact.tax_id,
        counterparty_branch_snapshot: contact.sub_unit_code,
        counterparty_name_snapshot: contact.name,
        pack_id: input.packId,
        pack_version: input.packVersion,
      })
      .execute();

    return { taxDocumentId, claimMonth };
  }

  /**
   * Issues a statutory `ops.tax_documents` row (`tax_invoice`, `tax_credit_note`, or `wht_certificate`).
   */
  async issueTaxDocument(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      docType: "tax_invoice" | "tax_credit_note" | "wht_certificate";
      docNumber: string;
      issueDate: FiscalDate;
      commercialDocumentId: string;
      paymentId?: string;
      paymentAllocationId?: string;
      whtBookNo?: string;
      whtSeqNo?: number;
      issuerSnapshot: Record<string, unknown>;
    },
  ): Promise<{ id: string }> {
    const id = newUuidV7();
    await tx
      .insertInto("ops.tax_documents")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        doc_type: input.docType,
        doc_number: input.docNumber,
        wht_book_no: input.whtBookNo ?? null,
        wht_seq_no: input.whtSeqNo ?? null,
        status: "issued",
        issue_date: input.issueDate,
        commercial_document_id: input.commercialDocumentId,
        payment_id: input.paymentId ?? null,
        payment_allocation_id: input.paymentAllocationId ?? null,
        issuer_snapshot_jsonb: JSON.stringify(input.issuerSnapshot),
      })
      .execute();
    return { id };
  }
}
