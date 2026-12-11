import type { DocumentTemplateSpec, StatutoryDocKind } from "@zeroerp/contracts/server";
import { runInOrgTx, type ZeroErpKysely } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";

const PND_FORM_LABELS: Record<string, string> = {
  pnd3: "ภ.ง.ด. 3",
  pnd53: "ภ.ง.ด. 53",
  pnd54: "ภ.ง.ด. 54",
};

const WHT_INCOME_TYPE_LABELS: Record<string, string> = {
  transport: "ค่าขนส่ง (1%)",
  advertising: "ค่าโฆษณา (2%)",
  service_professional: "ค่าบริการ / วิชาชีพ (3%)",
  contractor: "ค่าจ้างทำของ (3%)",
  rent_property: "ค่าเช่าทรัพย์สิน (5%)",
  prize: "รางวัลในการประกวด/ชิงโชค (5%)",
  foreign_service_pnd54: "ค่าบริการจ่ายต่างประเทศ (15%)",
};

const TAX_BORNE_BY_LABELS: Record<string, string> = {
  payee: "หัก ณ ที่จ่าย",
  payer_one_time: "ออกให้ครั้งเดียว",
  payer_recurring: "ออกให้ตลอดไป",
};

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

export interface LoadedTaxDocumentPdfSpec {
  taxDocumentId: string;
  docNumber: string;
  cachedSha256: string | null;
  packId: string;
  docKind: StatutoryDocKind;
  spec: DocumentTemplateSpec;
  data: Record<string, unknown>;
}

/**
 * Loads an immutable statutory `ops.tax_documents` record together with its
 * persisted `issuer_snapshot_jsonb` and `ops.document_tax_lines` snapshots to build
 * deterministic Typst template input data. Safe for both `zeroerp_app` and
 * `zeroerp_worker_ro_draft` roles (read-only SELECTs).
 */
export async function loadTaxDocumentPdfPayload(
  db: ZeroErpKysely,
  runtime: ZeroErpRuntime,
  orgId: string,
  entityId: string,
  taxDocumentId: string,
): Promise<LoadedTaxDocumentPdfSpec | null> {
  const loaded = await runInOrgTx(db, orgId, async (tx) => {
    const td = await tx
      .selectFrom("ops.tax_documents")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", taxDocumentId)
      .executeTakeFirst();
    if (!td) return null;

    const doc = await tx
      .selectFrom("ops.commercial_documents")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", td.commercial_document_id)
      .executeTakeFirstOrThrow();

    const lines = await tx
      .selectFrom("ops.commercial_document_lines")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("document_id", "=", doc.id)
      .orderBy("line_no", "asc")
      .execute();

    const contact = await tx
      .selectFrom("ops.contacts")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", doc.contact_id)
      .executeTakeFirstOrThrow();

    const entity = await tx
      .selectFrom("sys.entities")
      .selectAll()
      .where("id", "=", entityId)
      .executeTakeFirstOrThrow();

    // Load tax snapshot lines directly linked to this statutory tax document first,
    // falling back to payment-linked or document-linked tax lines if none are tagged.
    let taxLines = await tx
      .selectFrom("ops.document_tax_lines")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("tax_document_id", "=", td.id)
      .execute();

    if (taxLines.length === 0 && td.payment_id) {
      taxLines = await tx
        .selectFrom("ops.document_tax_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("payment_id", "=", td.payment_id)
        .execute();
    }
    if (taxLines.length === 0) {
      taxLines = await tx
        .selectFrom("ops.document_tax_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("document_id", "=", doc.id)
        .execute();
    }

    let originalTaxInvoiceNo: string | undefined;
    if (doc.parent_document_id) {
      const parentTaxDoc = await tx
        .selectFrom("ops.tax_documents")
        .select(["doc_number"])
        .where("entity_id", "=", entityId)
        .where("commercial_document_id", "=", doc.parent_document_id)
        .where("doc_type", "=", "tax_invoice")
        .orderBy("created_at", "desc")
        .executeTakeFirst();
      if (parentTaxDoc) {
        originalTaxInvoiceNo = parentTaxDoc.doc_number;
      } else {
        const parentDoc = await tx
          .selectFrom("ops.commercial_documents")
          .select(["doc_number"])
          .where("entity_id", "=", entityId)
          .where("id", "=", doc.parent_document_id)
          .executeTakeFirst();
        originalTaxInvoiceNo = parentDoc?.doc_number;
      }
    }

    return { td, doc, lines, contact, entity, taxLines, originalTaxInvoiceNo };
  });

  if (!loaded) return null;

  const pack = runtime.moduleRegistry.getLocalizationPack(loaded.doc.pack_id);
  if (!pack.resolveDocumentTemplate) {
    return null;
  }

  const kindMap: Record<string, StatutoryDocKind> = {
    tax_invoice: "tax_invoice_receipt",
    tax_credit_note: "credit_note",
    wht_certificate: "wht_50_tawi",
  };
  const docKind = kindMap[loaded.td.doc_type] ?? "invoice";
  const spec = pack.resolveDocumentTemplate(docKind);

  // Preserve immutable issuer metadata from `issuer_snapshot_jsonb` (Entity A cutover safety).
  const tdSnap = parseJsonObject(loaded.td.issuer_snapshot_jsonb);
  const docSnap = parseJsonObject(loaded.doc.issuer_snapshot_jsonb);
  const issuerName = String(tdSnap.legalName ?? docSnap.legalName ?? loaded.entity.legal_name);
  const issuerNameLocal =
    (tdSnap.legalNameLocal ?? docSnap.legalNameLocal ?? loaded.entity.legal_name_local) ||
    undefined;
  const issuerTaxId = String(tdSnap.taxId ?? docSnap.taxId ?? loaded.entity.tax_id ?? "-");
  const issuerBranchCode = String(
    tdSnap.branchCode ?? docSnap.branchCode ?? loaded.entity.branch_code ?? "00000",
  );

  const firstTaxLine = loaded.taxLines[0];
  const counterpartyName =
    firstTaxLine?.counterparty_name_snapshot ?? loaded.contact.name_local ?? loaded.contact.name;
  const counterpartyTaxId =
    firstTaxLine?.counterparty_tax_id_snapshot ?? loaded.contact.tax_id ?? "-";
  const counterpartyBranch =
    firstTaxLine?.counterparty_branch_snapshot ?? loaded.contact.sub_unit_code ?? "00000";

  // Compute statutory WHT values from persisted WHT tax lines (never from VAT totals).
  const whtLines = loaded.taxLines.filter(
    (tl) => tl.tax_type === "wht_payable" || tl.tax_type === "wht_receivable",
  );
  const paidBaseThb =
    whtLines.length > 0
      ? whtLines.reduce((acc, tl) => acc.plus(tl.taxable_base_base_ccy), new Decimal(0)).toFixed(2)
      : new Decimal(loaded.doc.subtotal_tx)
          .mul(loaded.doc.fx_rate)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          .toFixed(2);
  const whtAmountThb =
    whtLines.length > 0
      ? whtLines.reduce((acc, tl) => acc.plus(tl.tax_amount_base_ccy), new Decimal(0)).toFixed(2)
      : "0.00";

  const firstWht = whtLines[0];
  const pndFormLabel = firstWht?.pnd_form
    ? (PND_FORM_LABELS[firstWht.pnd_form] ?? firstWht.pnd_form)
    : "ภ.ง.ด. 53";
  const incomeTypeKey = firstWht?.wht_income_type ?? loaded.lines[0]?.wht_income_type ?? "";
  const incomeTypeLabel = WHT_INCOME_TYPE_LABELS[incomeTypeKey] ?? "ค่าบริการ / วิชาชีพ";
  const taxBorneByKey = loaded.lines[0]?.tax_borne_by ?? "payee";
  const taxBorneByLabel = TAX_BORNE_BY_LABELS[taxBorneByKey] ?? "หัก ณ ที่จ่าย";

  // For payment-issued Tax Invoices (partial service settlements), prefer the tax lines' base/VAT totals.
  const vatLines = loaded.taxLines.filter((tl) => tl.tax_type === "vat_output");
  const subtotalTx =
    loaded.td.payment_id && vatLines.length > 0
      ? vatLines.reduce((acc, tl) => acc.plus(tl.taxable_base_base_ccy), new Decimal(0)).toFixed(2)
      : loaded.doc.subtotal_tx;
  const taxTotalTx =
    loaded.td.payment_id && vatLines.length > 0
      ? vatLines.reduce((acc, tl) => acc.plus(tl.tax_amount_base_ccy), new Decimal(0)).toFixed(2)
      : loaded.doc.tax_total_tx;
  const grandTotalTx =
    loaded.td.payment_id && vatLines.length > 0
      ? new Decimal(subtotalTx).plus(taxTotalTx).toFixed(2)
      : loaded.doc.grand_total_tx;
  const displayCurrency =
    loaded.td.payment_id && vatLines.length > 0
      ? loaded.entity.functional_currency
      : loaded.doc.currency;

  const docExt = parseJsonObject(loaded.doc.ext);
  const reasonCode =
    typeof docExt.reasonCode === "string"
      ? docExt.reasonCode
      : (loaded.lines[0]?.description ?? "-");

  const data: Record<string, unknown> = {
    docNumber: loaded.td.doc_number,
    bookNo: loaded.td.wht_book_no ?? "001",
    issueDate: loaded.td.issue_date,
    issueDateBe: pack.formatters.formatLegalDate(loaded.td.issue_date, "th"),
    paymentDateBe: pack.formatters.formatLegalDate(loaded.td.issue_date, "th"),
    issuerName,
    ...(issuerNameLocal ? { issuerNameLocal } : {}),
    issuerTaxId,
    issuerBranch: issuerBranchCode,
    issuerBranchLabel: pack.formatters.formatSubUnitCode?.(issuerBranchCode, "th") ?? "สำนักงานใหญ่",
    counterpartyName,
    counterpartyTaxId,
    counterpartyBranchLabel:
      pack.formatters.formatSubUnitCode?.(counterpartyBranch, "th") ?? "สำนักงานใหญ่",
    currency: displayCurrency,
    subtotalTx,
    taxTotalTx,
    grandTotalTx,
    paidBaseThb,
    whtAmountThb,
    pndFormLabel,
    incomeTypeLabel,
    taxBorneByLabel,
    ...(loaded.originalTaxInvoiceNo ? { originalTaxInvoiceNo: loaded.originalTaxInvoiceNo } : {}),
    reasonCode,
    amountInWords: pack.formatters.formatAmountInWords(grandTotalTx, displayCurrency, "th"),
    amountInWordsTh: pack.formatters.formatAmountInWords(whtAmountThb, "THB", "th"),
    lines: loaded.lines.map((l) => ({
      description: l.description,
      lineAmountTx: l.line_amount_tx,
    })),
  };

  return {
    taxDocumentId: loaded.td.id,
    docNumber: loaded.td.doc_number,
    cachedSha256: loaded.td.pdf_attachment_sha256,
    packId: loaded.doc.pack_id,
    docKind,
    spec,
    data,
  };
}
