import {
  type EInvoiceDocumentInput,
  type EInvoiceSerializedOutput,
  type EInvoiceSerializerPort,
  escapeXml,
} from "@zeroerp/contracts/server";

function resolveEtdaDocType(docType: EInvoiceDocumentInput["docType"]): {
  rootTag: string;
  typeCode: string;
  typeName: string;
} {
  switch (docType) {
    case "invoice":
      return {
        rootTag: "rsm:TaxInvoice_CrossIndustryInvoice",
        typeCode: "388",
        typeName: "ใบกำกับภาษี / Tax Invoice",
      };
    case "receipt":
      return {
        rootTag: "rsm:Receipt_CrossIndustryInvoice",
        typeCode: "T03",
        typeName: "ใบเสร็จรับเงิน/ใบกำกับภาษี / Receipt",
      };
    case "credit_note":
      return {
        rootTag: "rsm:DebitCreditNote_CrossIndustryInvoice",
        typeCode: "81",
        typeName: "ใบลดหนี้ / Credit Note",
      };
    case "debit_note":
      return {
        rootTag: "rsm:DebitCreditNote_CrossIndustryInvoice",
        typeCode: "80",
        typeName: "ใบเพิ่มหนี้ / Debit Note",
      };
    default:
      throw new Error(
        `EINVOICE_NOT_SUPPORTED: ETDA CII XML does not support docType '${docType}'.`,
      );
  }
}

/**
 * Thailand ETDA CII trade-party XML block builders (single source for seller & buyer).
 * Statutory format: both parties must always serialize identically — see test/etda-cii.test.ts golden pin.
 */
function taxRegXml(taxId: string, branch: string): string {
  return taxId
    ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="TXID">${escapeXml(`${taxId}${branch}`)}</ram:ID></ram:SpecifiedTaxRegistration>`
    : "";
}

function tradePartyXml(
  tag: "SellerTradeParty" | "BuyerTradeParty",
  party: { legalName: string; countryCode?: string; address?: string },
  taxReg: string,
): string {
  return (
    `<ram:${tag}><ram:Name>${escapeXml(party.legalName)}</ram:Name>${taxReg}` +
    `<ram:PostalTradeAddress><ram:CountryID>${escapeXml(party.countryCode ?? "TH")}</ram:CountryID>` +
    `${party.address ? `<ram:LineOne>${escapeXml(party.address)}</ram:LineOne>` : ""}` +
    `</ram:PostalTradeAddress></ram:${tag}>`
  );
}

/**
 * Thailand ETDA Standard 3-2560 (v2.0) UN/CEFACT Cross-Industry Invoice (CII) XML serializer.
 * Pure, synchronous, zero floating-point math; handles both VAT 7% and Non-VAT (empty taxLines).
 */
export function serializeEtdaCiiXml(input: EInvoiceDocumentInput): EInvoiceSerializedOutput {
  const { rootTag, typeCode, typeName } = resolveEtdaDocType(input.docType);
  const warnings: string[] = [];

  const sellerTaxId = (input.seller.taxId ?? "").replace(/\D/g, "");
  const sellerBranch = (input.seller.branchCode ?? "00000").padStart(5, "0").slice(0, 5);
  if (sellerTaxId.length !== 13) {
    warnings.push("Seller 13-digit Thai Tax ID is missing or invalid.");
  }

  const buyerTaxId = (input.buyer.taxId ?? "").replace(/\D/g, "");
  const buyerBranch = (input.buyer.branchCode ?? "00000").padStart(5, "0").slice(0, 5);
  if (!buyerTaxId) {
    warnings.push("Buyer Tax ID is missing; emitted without SpecifiedTaxRegistration.");
  }

  const issueDateTime = `${input.issueDate}T00:00:00`;
  const linesXml = input.lines
    .map(
      (line) =>
        `    <ram:IncludedSupplyChainTradeLineItem>` +
        `<ram:AssociatedDocumentLineDocument><ram:LineID>${line.lineNo}</ram:LineID></ram:AssociatedDocumentLineDocument>` +
        `<ram:SpecifiedTradeProduct><ram:Name>${escapeXml(line.description)}</ram:Name></ram:SpecifiedTradeProduct>` +
        `<ram:SpecifiedLineTradeAgreement><ram:GrossPriceProductTradePrice><ram:ChargeAmount currencyID="${escapeXml(input.currency)}">${escapeXml(line.unitPriceTx)}</ram:ChargeAmount></ram:GrossPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>` +
        `<ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">${escapeXml(line.quantity)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>` +
        `<ram:SpecifiedLineTradeSettlement><ram:SpecifiedTradeSettlementLineMonetarySummation><ram:TaxTotalAmount currencyID="${escapeXml(input.currency)}">0.00</ram:TaxTotalAmount><ram:NetLineTotalAmount currencyID="${escapeXml(input.currency)}">${escapeXml(line.lineAmountTx)}</ram:NetLineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement>` +
        `</ram:IncludedSupplyChainTradeLineItem>`,
    )
    .join("\n");

  const taxBlocks =
    input.taxLines.length > 0
      ? input.taxLines
          .map(
            (t) =>
              `      <ram:ApplicableTradeTax>` +
              `<ram:TypeCode>VAT</ram:TypeCode>` +
              `<ram:CalculatedRate>${escapeXml(t.taxRate)}</ram:CalculatedRate>` +
              `<ram:BasisAmount currencyID="${escapeXml(input.currency)}">${escapeXml(t.taxableBaseTx)}</ram:BasisAmount>` +
              `<ram:CalculatedAmount currencyID="${escapeXml(input.currency)}">${escapeXml(t.taxAmountTx)}</ram:CalculatedAmount>` +
              `</ram:ApplicableTradeTax>`,
          )
          .join("\n")
      : `      <ram:ApplicableTradeTax>` +
        `<ram:TypeCode>VAT</ram:TypeCode>` +
        `<ram:CalculatedRate>0.00</ram:CalculatedRate>` +
        `<ram:BasisAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.subtotalTx)}</ram:BasisAmount>` +
        `<ram:CalculatedAmount currencyID="${escapeXml(input.currency)}">0.00</ram:CalculatedAmount>` +
        `</ram:ApplicableTradeTax>`;

  const sellerTaxRegXml = taxRegXml(sellerTaxId, sellerBranch);
  const buyerTaxRegXml = taxRegXml(buyerTaxId, buyerBranch);

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<${rootTag} xmlns:rsm="urn:etda:teda:data:standard:TaxInvoice_CrossIndustryInvoice:2" xmlns:ram="urn:etda:teda:data:standard:TaxInvoice_ReusableAggregateBusinessInformationEntity:2">\n` +
    `  <rsm:ExchangedDocumentContext>\n` +
    `    <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID schemeAgencyID="ETDA" schemeVersionID="v2.0">ER3-2560</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>\n` +
    `  </rsm:ExchangedDocumentContext>\n` +
    `  <rsm:ExchangedDocument>\n` +
    `    <ram:ID>${escapeXml(input.docNumber)}</ram:ID>\n` +
    `    <ram:Name>${escapeXml(typeName)}</ram:Name>\n` +
    `    <ram:TypeCode>${typeCode}</ram:TypeCode>\n` +
    `    <ram:IssueDateTime>${escapeXml(issueDateTime)}</ram:IssueDateTime>\n` +
    (input.notes
      ? `    <ram:IncludedNote><ram:Content>${escapeXml(input.notes)}</ram:Content></ram:IncludedNote>\n`
      : "") +
    `  </rsm:ExchangedDocument>\n` +
    `  <rsm:SupplyChainTradeTransaction>\n` +
    `    <ram:ApplicableHeaderTradeAgreement>\n` +
    `      ${tradePartyXml("SellerTradeParty", input.seller, sellerTaxRegXml)}\n` +
    `      ${tradePartyXml("BuyerTradeParty", input.buyer, buyerTaxRegXml)}\n` +
    `    </ram:ApplicableHeaderTradeAgreement>\n` +
    `    <ram:ApplicableHeaderTradeSettlement>\n` +
    `      <ram:InvoiceCurrencyCode>${escapeXml(input.currency)}</ram:InvoiceCurrencyCode>\n` +
    `${taxBlocks}\n` +
    `      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>\n` +
    `        <ram:LineTotalAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.subtotalTx)}</ram:LineTotalAmount>\n` +
    `        <ram:TaxBasisTotalAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.subtotalTx)}</ram:TaxBasisTotalAmount>\n` +
    `        <ram:TaxTotalAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.taxTotalTx)}</ram:TaxTotalAmount>\n` +
    `        <ram:GrandTotalAmount currencyID="${escapeXml(input.currency)}">${escapeXml(input.grandTotalTx)}</ram:GrandTotalAmount>\n` +
    `      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>\n` +
    `    </ram:ApplicableHeaderTradeSettlement>\n` +
    `${linesXml}\n` +
    `  </rsm:SupplyChainTradeTransaction>\n` +
    `</${rootTag}>`;

  return {
    format: "etda_cii_pdfa3",
    xmlFilename: "ETDA-invoice.xml",
    xml,
    warnings,
  };
}

export const thaiEtdaCiiSerializer: EInvoiceSerializerPort = {
  format: "etda_cii_pdfa3",
  xmlFilename: "ETDA-invoice.xml",
  serialize: serializeEtdaCiiXml,
};
