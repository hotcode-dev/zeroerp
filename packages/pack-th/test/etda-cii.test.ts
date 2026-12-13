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
});
