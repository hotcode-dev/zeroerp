import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ProcurementDomainError } from "@zeroerp/core";
import { runInOrgTx } from "@zeroerp/db";
import { TypstPdfRenderer, type ZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATES_DIR = join(API_ROOT, "templates");
const REPO_ROOT = resolve(API_ROOT, "../..");
const SARABUN_FONT_DIR = join(REPO_ROOT, "packages/pack-th/fonts");

const renderer = new TypstPdfRenderer();

export async function renderPurchaseOrderPdf(
  runtime: ZeroErpRuntime,
  input: { orgId: string; entityId: string; poId: string },
): Promise<{ poNumber: string; revisionNo: number; pdfBytes: Uint8Array }> {
  const payload = await runInOrgTx(runtime.db.db, input.orgId, async (tx) => {
    const entity = await tx
      .selectFrom("sys.entities")
      .selectAll()
      .where("id", "=", input.entityId)
      .executeTakeFirstOrThrow();

    const po = await runtime.procurement.getPurchaseOrder(tx, input.entityId, input.poId);
    if (!po) {
      throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
    }

    const isThai = entity.active_pack_id === "pack.th";
    const paymentTerms =
      po.header.payment_terms_label ??
      (po.header.payment_terms_days !== null
        ? po.header.payment_terms_days === 0
          ? "Due on Receipt"
          : `Net ${po.header.payment_terms_days} days`
        : null);

    return {
      poNumber: po.header.po_number,
      revisionNo: po.header.revision_no,
      data: {
        title: isThai ? "PURCHASE ORDER / ใบสั่งซื้อ" : "PURCHASE ORDER",
        issuerName: entity.legal_name,
        issuerNameLocal: entity.legal_name_local,
        issuerTaxId: entity.tax_id ?? "-",
        issuerBranch: entity.branch_code ?? "00000",
        poNumber: po.header.po_number,
        revisionNo: po.header.revision_no,
        orderDate: po.header.order_date,
        expectedDeliveryDate: po.header.expected_delivery_date,
        status: po.header.status,
        vendorName: po.header.vendor_name,
        vendorNameLocal: po.header.vendor_name_local,
        vendorTaxId: po.header.vendor_tax_id ?? "-",
        paymentTerms,
        shippingAddress: po.header.shipping_address ?? entity.legal_name,
        notes: po.header.notes,
        currency: po.header.currency,
        subtotalTx: new Decimal(po.header.subtotal_tx).toFixed(2),
        estimatedTaxTx: new Decimal(po.header.estimated_tax_tx).toFixed(2),
        grandTotalTx: new Decimal(po.header.grand_total_tx).toFixed(2),
        lines: po.lines.map((l) => ({
          lineNo: l.line_no,
          vendorSku: l.vendor_sku ?? "-",
          description: l.description,
          qtyOrdered: new Decimal(l.qty_ordered)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2),
          unitPriceTx: new Decimal(l.unit_price_tx)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2),
          lineAmountTx: new Decimal(l.line_amount_tx).toFixed(2),
        })),
      },
    };
  });

  const pdfBytes = await renderer.render({
    templatePath: join(TEMPLATES_DIR, "purchase-order.typ"),
    rootDir: TEMPLATES_DIR,
    fontDirs: [SARABUN_FONT_DIR],
    data: payload.data,
  });

  return {
    poNumber: payload.poNumber,
    revisionNo: payload.revisionNo,
    pdfBytes,
  };
}

export async function renderRfqPdf(
  runtime: ZeroErpRuntime,
  input: { orgId: string; entityId: string; rfqId: string; vendorId?: string },
): Promise<{ rfqNumber: string; pdfBytes: Uint8Array }> {
  const payload = await runInOrgTx(runtime.db.db, input.orgId, async (tx) => {
    const entity = await tx
      .selectFrom("sys.entities")
      .selectAll()
      .where("id", "=", input.entityId)
      .executeTakeFirstOrThrow();

    const rfq = await runtime.procurementSourcing.getRfq(tx, input.entityId, input.rfqId);
    if (!rfq) {
      throw new ProcurementDomainError("RFQ_NOT_FOUND", "RFQ not found.", 404);
    }

    const isThai = entity.active_pack_id === "pack.th";
    const vendor = input.vendorId
      ? rfq.vendors.find((v) => v.vendor_id === input.vendorId)
      : undefined;

    return {
      rfqNumber: rfq.header.rfq_number,
      data: {
        title: isThai ? "REQUEST FOR QUOTATION / ใบขอเสนอราคา" : "REQUEST FOR QUOTATION",
        issuerName: entity.legal_name,
        issuerNameLocal: entity.legal_name_local,
        issuerTaxId: entity.tax_id ?? "-",
        issuerBranch: entity.branch_code ?? "00000",
        rfqNumber: rfq.header.rfq_number,
        subject: rfq.header.title,
        issueDate: rfq.header.issue_date,
        dueDate: rfq.header.due_date,
        currency: rfq.header.currency,
        vendorName: vendor?.vendor_name ?? null,
        notes: rfq.header.notes,
        lines: rfq.lines.map((l) => ({
          lineNo: l.line_no,
          description: l.description,
          qtyRequested: new Decimal(l.qty_requested)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2),
        })),
      },
    };
  });

  const pdfBytes = await renderer.render({
    templatePath: join(TEMPLATES_DIR, "rfq.typ"),
    rootDir: TEMPLATES_DIR,
    fontDirs: [SARABUN_FONT_DIR],
    data: payload.data,
  });

  return {
    rfqNumber: payload.rfqNumber,
    pdfBytes,
  };
}
