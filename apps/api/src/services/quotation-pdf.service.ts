import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { QuotationDomainError } from "@zeroerp/core";
import { runInOrgTx } from "@zeroerp/db";
import { TypstPdfRenderer, type ZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATES_DIR = join(API_ROOT, "templates");
const REPO_ROOT = resolve(API_ROOT, "../..");
const SARABUN_FONT_DIR = join(REPO_ROOT, "packages/pack-th/fonts");

const renderer = new TypstPdfRenderer();

export async function renderQuotationPdf(
  runtime: ZeroErpRuntime,
  input: { orgId: string; entityId: string; quotationId: string },
): Promise<{ quotationNumber: string; pdfBytes: Uint8Array }> {
  const payload = await runInOrgTx(runtime.db.db, input.orgId, async (tx) => {
    const entity = await tx
      .selectFrom("sys.entities")
      .selectAll()
      .where("id", "=", input.entityId)
      .executeTakeFirstOrThrow();

    const detail = await runtime.quotations.getQuotation(tx, input.entityId, input.quotationId);
    if (!detail) {
      throw new QuotationDomainError("QUOTATION_NOT_FOUND", "Quotation not found.", 404);
    }

    const { header, lines } = detail;
    const isThai = entity.active_pack_id === "pack.th";
    const discountDec = new Decimal(header.discount_total_tx);
    const taxRatePct = new Decimal(header.tax_rate).mul(100);
    const taxRateLabel = `${taxRatePct.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString()}%`;

    return {
      quotationNumber: header.quotation_number,
      data: {
        title: isThai ? "QUOTATION / ใบเสนอราคา" : "QUOTATION",
        issuerName: entity.legal_name,
        issuerNameLocal: entity.legal_name_local,
        issuerTaxId: entity.tax_id ?? "-",
        issuerBranch: entity.branch_code ?? "00000",
        quotationNumber: header.quotation_number,
        issueDate: header.issue_date,
        validUntil: header.valid_until,
        reference: header.reference,
        status: header.status,
        customerName: header.customer_name,
        customerNameLocal: header.customer_name_local,
        customerTaxId: header.customer_tax_id ?? "-",
        customerAddress: header.customer_address,
        paymentTerms: header.payment_terms,
        notes: header.notes,
        termsAndConditions: header.terms_and_conditions,
        currency: header.currency,
        subtotalTx: new Decimal(header.subtotal_tx).toFixed(2),
        discountTotalTx: discountDec.toFixed(2),
        hasDiscount: discountDec.gt(0),
        taxRateLabel,
        estimatedTaxTx: new Decimal(header.estimated_tax_tx).toFixed(2),
        grandTotalTx: new Decimal(header.grand_total_tx).toFixed(2),
        lines: lines.map((l) => ({
          lineNo: l.line_no,
          itemSku: l.item_sku ?? "-",
          description: l.description,
          quantity: new Decimal(l.quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
          unitPriceTx: new Decimal(l.unit_price_tx)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2),
          discountTx: new Decimal(l.discount_tx).toFixed(2),
          lineAmountTx: new Decimal(l.line_amount_tx).toFixed(2),
        })),
      },
    };
  });

  const pdfBytes = await renderer.render({
    templatePath: join(TEMPLATES_DIR, "quotation.typ"),
    rootDir: TEMPLATES_DIR,
    fontDirs: [SARABUN_FONT_DIR],
    data: payload.data,
  });

  return {
    quotationNumber: payload.quotationNumber,
    pdfBytes,
  };
}
