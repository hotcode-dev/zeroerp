import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { serializeEtdaCiiXml } from "../src/etda-cii.ts";

describe("Phase 2C.2 — @zeroerp/pack-th ETDA 3-2560 CII XML", () => {
  test("serializes VAT 7% Tax Invoice with 13-digit Tax ID + branch and escapes XML entities", () => {
    const out = serializeEtdaCiiXml({
      documentId: newUuidV7(),
      docNumber: "INV-2026-0001",
      docType: "invoice",
      issueDate: "2026-12-13",
      currency: "THB",
      taxRegime: "vat_registered",
      subtotalTx: "10000.00",
      taxTotalTx: "700.00",
      grandTotalTx: "10700.00",
      seller: {
        legalName: "HotCode & Partners Co., Ltd.",
        taxId: "0105566001234",
        branchCode: "00000",
        countryCode: "TH",
      },
      buyer: {
        legalName: "Acme <Thailand> Co., Ltd.",
        taxId: "0105566009999",
        branchCode: "00001",
        countryCode: "TH",
      },
      lines: [
        {
          lineNo: 1,
          description: "ERP Consulting & Setup",
          quantity: "1.00",
          unitPriceTx: "10000.00",
          lineAmountTx: "10000.00",
        },
      ],
      taxLines: [
        {
          taxType: "vat_output",
          taxRate: "7.00",
          taxableBaseTx: "10000.00",
          taxAmountTx: "700.00",
        },
      ],
    });

    expect(out.format).toBe("etda_cii_pdfa3");
    expect(out.xmlFilename).toBe("ETDA-invoice.xml");
    expect(out.warnings).toHaveLength(0);
    expect(out.xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(out.xml).toContain("<ram:TypeCode>388</ram:TypeCode>");
    expect(out.xml).toContain("010556600123400000");
    expect(out.xml).toContain("HotCode &amp; Partners Co., Ltd.");
    expect(out.xml).toContain("Acme &lt;Thailand&gt; Co., Ltd.");
    expect(out.xml).toContain(
      '<ram:GrandTotalAmount currencyID="THB">10700.00</ram:GrandTotalAmount>',
    );
  });

  test("handles Non-VAT document with empty taxLines and rejects unsupported docType", () => {
    const out = serializeEtdaCiiXml({
      documentId: newUuidV7(),
      docNumber: "RCP-2026-0001",
      docType: "receipt",
      issueDate: "2026-12-13",
      currency: "THB",
      taxRegime: "non_vat",
      subtotalTx: "5000.00",
      taxTotalTx: "0.00",
      grandTotalTx: "5000.00",
      seller: { legalName: "Founder", taxId: "1100100100101" },
      buyer: { legalName: "Client Co." },
      lines: [
        {
          lineNo: 1,
          description: "Design work",
          quantity: "1",
          unitPriceTx: "5000.00",
          lineAmountTx: "5000.00",
        },
      ],
      taxLines: [],
    });
    expect(out.xml).toContain("<ram:TypeCode>T03</ram:TypeCode>");
    expect(out.xml).toContain("<ram:CalculatedRate>0.00</ram:CalculatedRate>");
    expect(out.warnings.length).toBeGreaterThan(0);

    expect(() =>
      serializeEtdaCiiXml({
        documentId: newUuidV7(),
        docNumber: "BILL-1",
        docType: "bill",
        issueDate: "2026-12-13",
        currency: "THB",
        taxRegime: "non_vat",
        subtotalTx: "100.00",
        taxTotalTx: "0.00",
        grandTotalTx: "100.00",
        seller: { legalName: "A" },
        buyer: { legalName: "B" },
        lines: [],
        taxLines: [],
      }),
    ).toThrow("EINVOICE_NOT_SUPPORTED");
  });

  test("golden-pins full ETDA CII XML byte-for-byte — single-source seller/buyer trade-party + tax-reg blocks", () => {
    const out = serializeEtdaCiiXml({
      documentId: newUuidV7(),
      docNumber: "INV-GOLDEN-0001",
      docType: "invoice",
      issueDate: "2026-12-13",
      currency: "THB",
      taxRegime: "vat_registered",
      subtotalTx: "10000.00",
      taxTotalTx: "700.00",
      grandTotalTx: "10700.00",
      notes: "Golden pin <test>",
      seller: {
        legalName: "HotCode & Partners Co., Ltd.",
        taxId: "0105566001234",
        branchCode: "00000",
        countryCode: "TH",
        address: "99 Rama IV Rd, Bangkok 10500",
      },
      buyer: {
        legalName: "Acme <Thailand> Co., Ltd.",
        taxId: "0105566009999",
        branchCode: "00001",
      },
      lines: [
        {
          lineNo: 1,
          description: "ERP Consulting & Setup",
          quantity: "1.00",
          unitPriceTx: "10000.00",
          lineAmountTx: "10000.00",
        },
      ],
      taxLines: [
        {
          taxType: "vat_output",
          taxRate: "7.00",
          taxableBaseTx: "10000.00",
          taxAmountTx: "700.00",
        },
      ],
    });

    // Full-document byte pin: the serializer emits seller and buyer trade-party
    // blocks (and tax-registration blocks) from one shared builder pair. Any
    // future one-sided edit to a statutory block changes this string and fails
    // here instead of producing an invalid ETDA 3-2560 e-invoice.
    expect(out.xml).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<rsm:TaxInvoice_CrossIndustryInvoice xmlns:rsm="urn:etda:teda:data:standard:TaxInvoice_CrossIndustryInvoice:2" xmlns:ram="urn:etda:teda:data:standard:TaxInvoice_ReusableAggregateBusinessInformationEntity:2">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID schemeAgencyID="ETDA" schemeVersionID="v2.0">ER3-2560</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>INV-GOLDEN-0001</ram:ID>
    <ram:Name>ใบกำกับภาษี / Tax Invoice</ram:Name>
    <ram:TypeCode>388</ram:TypeCode>
    <ram:IssueDateTime>2026-12-13T00:00:00</ram:IssueDateTime>
    <ram:IncludedNote><ram:Content>Golden pin &lt;test&gt;</ram:Content></ram:IncludedNote>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty><ram:Name>HotCode &amp; Partners Co., Ltd.</ram:Name><ram:SpecifiedTaxRegistration><ram:ID schemeID="TXID">010556600123400000</ram:ID></ram:SpecifiedTaxRegistration><ram:PostalTradeAddress><ram:CountryID>TH</ram:CountryID><ram:LineOne>99 Rama IV Rd, Bangkok 10500</ram:LineOne></ram:PostalTradeAddress></ram:SellerTradeParty>
      <ram:BuyerTradeParty><ram:Name>Acme &lt;Thailand&gt; Co., Ltd.</ram:Name><ram:SpecifiedTaxRegistration><ram:ID schemeID="TXID">010556600999900001</ram:ID></ram:SpecifiedTaxRegistration><ram:PostalTradeAddress><ram:CountryID>TH</ram:CountryID></ram:PostalTradeAddress></ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>THB</ram:InvoiceCurrencyCode>
      <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CalculatedRate>7.00</ram:CalculatedRate><ram:BasisAmount currencyID="THB">10000.00</ram:BasisAmount><ram:CalculatedAmount currencyID="THB">700.00</ram:CalculatedAmount></ram:ApplicableTradeTax>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount currencyID="THB">10000.00</ram:LineTotalAmount>
        <ram:TaxBasisTotalAmount currencyID="THB">10000.00</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="THB">700.00</ram:TaxTotalAmount>
        <ram:GrandTotalAmount currencyID="THB">10700.00</ram:GrandTotalAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
    <ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>1</ram:LineID></ram:AssociatedDocumentLineDocument><ram:SpecifiedTradeProduct><ram:Name>ERP Consulting &amp; Setup</ram:Name></ram:SpecifiedTradeProduct><ram:SpecifiedLineTradeAgreement><ram:GrossPriceProductTradePrice><ram:ChargeAmount currencyID="THB">10000.00</ram:ChargeAmount></ram:GrossPriceProductTradePrice></ram:SpecifiedLineTradeAgreement><ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">1.00</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery><ram:SpecifiedLineTradeSettlement><ram:SpecifiedTradeSettlementLineMonetarySummation><ram:TaxTotalAmount currencyID="THB">0.00</ram:TaxTotalAmount><ram:NetLineTotalAmount currencyID="THB">10000.00</ram:NetLineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>
  </rsm:SupplyChainTradeTransaction>
</rsm:TaxInvoice_CrossIndustryInvoice>`);

    // Field-level pins on the statutory party blocks (exact emitted lines).
    expect(out.xml).toContain(
      `      <ram:SellerTradeParty><ram:Name>HotCode &amp; Partners Co., Ltd.</ram:Name><ram:SpecifiedTaxRegistration><ram:ID schemeID="TXID">010556600123400000</ram:ID></ram:SpecifiedTaxRegistration><ram:PostalTradeAddress><ram:CountryID>TH</ram:CountryID><ram:LineOne>99 Rama IV Rd, Bangkok 10500</ram:LineOne></ram:PostalTradeAddress></ram:SellerTradeParty>`,
    );
    expect(out.xml).toContain(
      `      <ram:BuyerTradeParty><ram:Name>Acme &lt;Thailand&gt; Co., Ltd.</ram:Name><ram:SpecifiedTaxRegistration><ram:ID schemeID="TXID">010556600999900001</ram:ID></ram:SpecifiedTaxRegistration><ram:PostalTradeAddress><ram:CountryID>TH</ram:CountryID></ram:PostalTradeAddress></ram:BuyerTradeParty>`,
    );
  });

  test("buyer without taxId emits BuyerTradeParty without SpecifiedTaxRegistration (empty tax-reg branch)", () => {
    const out = serializeEtdaCiiXml({
      documentId: newUuidV7(),
      docNumber: "RCP-NOTAXID-0001",
      docType: "receipt",
      issueDate: "2026-12-13",
      currency: "THB",
      taxRegime: "non_vat",
      subtotalTx: "5000.00",
      taxTotalTx: "0.00",
      grandTotalTx: "5000.00",
      seller: { legalName: "Founder", taxId: "1100100100101" },
      buyer: { legalName: "Client Co." },
      lines: [],
      taxLines: [],
    });

    // Seller keeps its registration; buyer (no taxId) omits the block entirely —
    // the empty-string branch of the shared taxRegXml builder, byte-pinned.
    expect(out.xml).toContain(
      `<ram:SpecifiedTaxRegistration><ram:ID schemeID="TXID">110010010010100000</ram:ID></ram:SpecifiedTaxRegistration>`,
    );
    expect(out.xml).toContain(
      `      <ram:BuyerTradeParty><ram:Name>Client Co.</ram:Name><ram:PostalTradeAddress><ram:CountryID>TH</ram:CountryID></ram:PostalTradeAddress></ram:BuyerTradeParty>`,
    );
    const buyerBlock = out.xml.slice(
      out.xml.indexOf("<ram:BuyerTradeParty>"),
      out.xml.indexOf("</ram:BuyerTradeParty>"),
    );
    expect(buyerBlock).not.toContain("SpecifiedTaxRegistration");
  });
});
