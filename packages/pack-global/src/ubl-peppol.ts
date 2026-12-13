import type {
  EInvoiceDocumentInput,
  EInvoiceSerializedOutput,
  EInvoiceSerializerPort,
} from "@zeroerp/contracts/server";

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function resolveCategoryCode(
  input: EInvoiceDocumentInput,
  taxRate: string,
  explicit?: "S" | "Z" | "E" | "AE" | "O",
): "S" | "Z" | "E" | "AE" | "O" {
  if (explicit) return explicit;
  if (input.taxRegime === "non_vat") return "O";
  const rateNum = Number.parseFloat(taxRate);
  if (Number.isFinite(rateNum) && rateNum > 0) return "S";
  return "Z";
}

/**
 * International OASIS UBL 2.1 / PEPPOL BIS Billing 3.0 XML serializer (Invoice & CreditNote).
 * Pure, synchronous, zero floating-point math.
 */
export function serializeUblPeppolXml(input: EInvoiceDocumentInput): EInvoiceSerializedOutput {
  if (input.docType !== "invoice" && input.docType !== "credit_note") {
    throw new Error(
      `EINVOICE_NOT_SUPPORTED: UBL 2.1 / PEPPOL BIS 3.0 supports invoice and credit_note, not '${input.docType}'.`,
    );
  }

  const isCreditNote = input.docType === "credit_note";
  const rootTag = isCreditNote ? "CreditNote" : "Invoice";
  const rootNs = isCreditNote
    ? "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"
    : "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";
  const typeCodeTag = isCreditNote ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode";
  const typeCodeVal = isCreditNote ? "381" : "380";
  const lineTag = isCreditNote ? "cac:CreditNoteLine" : "cac:InvoiceLine";
  const qtyTag = isCreditNote ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity";

  const warnings: string[] = [];
  const sellerCountry = input.seller.countryCode ?? "US";
  const buyerCountry = input.buyer.countryCode ?? "US";
  if (!input.seller.taxId) {
    warnings.push("Seller Tax / VAT ID is missing.");
  }
  if (!input.buyer.peppolEndpointId && !input.buyer.taxId) {
    warnings.push("Buyer PEPPOL EndpointID and Tax ID are both missing.");
  }

  const sellerEndpointScheme = input.seller.peppolSchemeId ?? "0088";
  const sellerEndpointId = input.seller.peppolEndpointId ?? input.seller.taxId ?? "UNKNOWN";
  const buyerEndpointScheme = input.buyer.peppolSchemeId ?? "0088";
  const buyerEndpointId = input.buyer.peppolEndpointId ?? input.buyer.taxId ?? "UNKNOWN";

  const taxSubtotalsXml =
    input.taxLines.length > 0
      ? input.taxLines
          .map((t) => {
            const cat = resolveCategoryCode(input, t.taxRate, t.categoryCode);
            return (
              `    <cac:TaxSubtotal>\n` +
              `      <cbc:TaxableAmount currencyID="${escapeXml(input.currency)}">${escapeXml(t.taxableBaseTx)}</cbc:TaxableAmount>\n` +
              `      <cbc:TaxAmount currencyID="${escapeXml(input.currency)}">${escapeXml(t.taxAmountTx)}</cbc:TaxAmount>\n` +
              `      <cac:TaxCategory><cbc:ID>${cat}</cbc:ID><cbc:Percent>${escapeXml(t.taxRate)}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>\n` +
              `    </cac:TaxSubtotal>`
            );
          })
          .join("\n")
      : `    <cac:TaxSubtotal>\n` +
        `      <cbc:TaxableAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.subtotalTx)}</cbc:TaxableAmount>\n` +
        `      <cbc:TaxAmount currencyID="${escapeXml(input.currency)}">0.00</cbc:TaxAmount>\n` +
        `      <cac:TaxCategory><cbc:ID>${resolveCategoryCode(input, "0.00")}</cbc:ID><cbc:Percent>0.00</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>\n` +
        `    </cac:TaxSubtotal>`;

  const linesXml = input.lines
    .map((line) => {
      const rate = line.taxRate ?? input.taxLines[0]?.taxRate ?? "0.00";
      const cat = resolveCategoryCode(input, rate, line.taxCategoryCode);
      return (
        `  <${lineTag}>\n` +
        `    <cbc:ID>${line.lineNo}</cbc:ID>\n` +
        `    <${qtyTag} unitCode="C62">${escapeXml(line.quantity)}</${qtyTag}>\n` +
        `    <cbc:LineExtensionAmount currencyID="${escapeXml(input.currency)}">${escapeXml(line.lineAmountTx)}</cbc:LineExtensionAmount>\n` +
        `    <cac:Item><cbc:Name>${escapeXml(line.description)}</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>${cat}</cbc:ID><cbc:Percent>${escapeXml(rate)}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item>\n` +
        `    <cac:Price><cbc:PriceAmount currencyID="${escapeXml(input.currency)}">${escapeXml(line.unitPriceTx)}</cbc:PriceAmount></cac:Price>\n` +
        `  </${lineTag}>`
      );
    })
    .join("\n");

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<${rootTag} xmlns="${rootNs}" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">\n` +
    `  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>\n` +
    `  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>\n` +
    `  <cbc:ID>${escapeXml(input.docNumber)}</cbc:ID>\n` +
    `  <cbc:IssueDate>${escapeXml(input.issueDate)}</cbc:IssueDate>\n` +
    (input.dueDate && !isCreditNote
      ? `  <cbc:DueDate>${escapeXml(input.dueDate)}</cbc:DueDate>\n`
      : "") +
    `  <${typeCodeTag}>${typeCodeVal}</${typeCodeTag}>\n` +
    `  <cbc:DocumentCurrencyCode>${escapeXml(input.currency)}</cbc:DocumentCurrencyCode>\n` +
    `  <cac:AccountingSupplierParty><cac:Party>` +
    `<cbc:EndpointID schemeID="${escapeXml(sellerEndpointScheme)}">${escapeXml(sellerEndpointId)}</cbc:EndpointID>` +
    `<cac:PostalAddress>${input.seller.address ? `<cbc:StreetName>${escapeXml(input.seller.address)}</cbc:StreetName>` : ""}<cac:Country><cbc:IdentificationCode>${escapeXml(sellerCountry)}</cbc:IdentificationCode></cac:Country></cac:PostalAddress>` +
    (input.seller.taxId
      ? `<cac:PartyTaxScheme><cbc:CompanyID>${escapeXml(input.seller.taxId)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`
      : "") +
    `<cac:PartyLegalEntity><cbc:RegistrationName>${escapeXml(input.seller.legalName)}</cbc:RegistrationName></cac:PartyLegalEntity>` +
    `</cac:Party></cac:AccountingSupplierParty>\n` +
    `  <cac:AccountingCustomerParty><cac:Party>` +
    `<cbc:EndpointID schemeID="${escapeXml(buyerEndpointScheme)}">${escapeXml(buyerEndpointId)}</cbc:EndpointID>` +
    `<cac:PostalAddress>${input.buyer.address ? `<cbc:StreetName>${escapeXml(input.buyer.address)}</cbc:StreetName>` : ""}<cac:Country><cbc:IdentificationCode>${escapeXml(buyerCountry)}</cbc:IdentificationCode></cac:Country></cac:PostalAddress>` +
    (input.buyer.taxId
      ? `<cac:PartyTaxScheme><cbc:CompanyID>${escapeXml(input.buyer.taxId)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`
      : "") +
    `<cac:PartyLegalEntity><cbc:RegistrationName>${escapeXml(input.buyer.legalName)}</cbc:RegistrationName></cac:PartyLegalEntity>` +
    `</cac:Party></cac:AccountingCustomerParty>\n` +
    `  <cac:TaxTotal>\n` +
    `    <cbc:TaxAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.taxTotalTx)}</cbc:TaxAmount>\n` +
    `${taxSubtotalsXml}\n` +
    `  </cac:TaxTotal>\n` +
    `  <cac:LegalMonetaryTotal>\n` +
    `    <cbc:LineExtensionAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.subtotalTx)}</cbc:LineExtensionAmount>\n` +
    `    <cbc:TaxExclusiveAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.subtotalTx)}</cbc:TaxExclusiveAmount>\n` +
    `    <cbc:TaxInclusiveAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.grandTotalTx)}</cbc:TaxInclusiveAmount>\n` +
    `    <cbc:PayableAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.grandTotalTx)}</cbc:PayableAmount>\n` +
    `  </cac:LegalMonetaryTotal>\n` +
    `${linesXml}\n` +
    `</${rootTag}>`;

  return {
    format: "ubl21_peppol",
    xmlFilename: `${input.docNumber.replace(/[^a-zA-Z0-9._-]/g, "_")}-ubl21.xml`,
    xml,
    warnings,
  };
}

export const globalUblPeppolSerializer: EInvoiceSerializerPort = {
  format: "ubl21_peppol",
  xmlFilename: "invoice-ubl21.xml",
  serialize: serializeUblPeppolXml,
};
