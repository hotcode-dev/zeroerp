import { ProcurementDomainError } from "@zeroerp/core";
import { fetchEntityRowById, runInOrgTx } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import { renderDocPdf } from "./pdf-context.ts";

export async function renderPurchaseOrderPdf(
  runtime: ZeroErpRuntime,
  input: { orgId: string; entityId: string; poId: string },
): Promise<{ poNumber: string; revisionNo: number; pdfBytes: Uint8Array }> {
  const payload = await runInOrgTx(runtime.db.db, input.orgId, async (tx) => {
    const entity = await fetchEntityRowById(tx, input.entityId);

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

  const pdfBytes = await renderDocPdf("purchase-order.typ", payload.data);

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
    const entity = await fetchEntityRowById(tx, input.entityId);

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

  const pdfBytes = await renderDocPdf("rfq.typ", payload.data);

  return {
    rfqNumber: payload.rfqNumber,
    pdfBytes,
  };
}
