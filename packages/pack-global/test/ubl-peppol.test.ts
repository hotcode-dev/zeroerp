import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { serializeUblPeppolXml } from "../src/ubl-peppol.ts";

describe("Phase 2C.3 — @zeroerp/pack-global UBL 2.1 / PEPPOL BIS 3.0", () => {
  test("serializes EN 16931 / PEPPOL BIS 3.0 Invoice with EndpointID and tax subtotals", () => {
    const out = serializeUblPeppolXml({
      documentId: newUuidV7(),
      docNumber: "INV-EU-2026-0042",
      docType: "invoice",
      issueDate: "2026-12-13",
      dueDate: "2027-01-12",
      currency: "EUR",
      taxRegime: "vat_registered",
      subtotalTx: "2500.00",
      taxTotalTx: "500.00",
      grandTotalTx: "3000.00",
      seller: {
        legalName: "ZeroERP GmbH",
        taxId: "DE123456789",
        countryCode: "DE",
        peppolSchemeId: "9930",
        peppolEndpointId: "DE123456789",
      },
      buyer: {
        legalName: "Nordic Cloud AB",
        taxId: "SE556677889901",
        countryCode: "SE",
        peppolSchemeId: "0007",
        peppolEndpointId: "5566778899",
      },
      lines: [
        {
          lineNo: 1,
          description: "Enterprise Support Plan",
          quantity: "1",
          unitPriceTx: "2500.00",
          lineAmountTx: "2500.00",
          taxRate: "20.00",
          taxCategoryCode: "S",
        },
      ],
      taxLines: [
        {
          taxType: "vat_output",
          taxRate: "20.00",
          taxableBaseTx: "2500.00",
          taxAmountTx: "500.00",
          categoryCode: "S",
        },
      ],
    });

    expect(out.format).toBe("ubl21_peppol");
    expect(out.warnings).toHaveLength(0);
    expect(out.xml).toContain(
      "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0",
    );
    expect(out.xml).toContain("<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>");
    expect(out.xml).toContain('schemeID="0007">5566778899</cbc:EndpointID>');
    expect(out.xml).toContain('<cbc:PayableAmount currencyID="EUR">3000.00</cbc:PayableAmount>');
  });

  test("serializes CreditNote with type code 381 and rejects bills", () => {
    const cn = serializeUblPeppolXml({
      documentId: newUuidV7(),
      docNumber: "CN-2026-0001",
      docType: "credit_note",
      issueDate: "2026-12-13",
      currency: "USD",
      taxRegime: "sales_tax",
      subtotalTx: "100.00",
      taxTotalTx: "0.00",
      grandTotalTx: "100.00",
      seller: { legalName: "Acme Inc.", taxId: "US123456789", countryCode: "US" },
      buyer: { legalName: "Buyer LLC", taxId: "US987654321", countryCode: "US" },
      lines: [
        {
          lineNo: 1,
          description: "Refund",
          quantity: "1",
          unitPriceTx: "100.00",
          lineAmountTx: "100.00",
        },
      ],
      taxLines: [],
    });
    expect(cn.xml).toContain("<CreditNote ");
    expect(cn.xml).toContain("<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>");

    expect(() =>
      serializeUblPeppolXml({
        documentId: newUuidV7(),
        docNumber: "BILL-1",
        docType: "bill",
        issueDate: "2026-12-13",
        currency: "USD",
        taxRegime: "non_vat",
        subtotalTx: "10.00",
        taxTotalTx: "0.00",
        grandTotalTx: "10.00",
        seller: { legalName: "A" },
        buyer: { legalName: "B" },
        lines: [],
        taxLines: [],
      }),
    ).toThrow("EINVOICE_NOT_SUPPORTED");
  });
});
