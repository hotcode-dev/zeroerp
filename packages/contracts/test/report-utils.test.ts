import { describe, expect, test } from "bun:test";
import ExcelJS from "exceljs";

import { newUuidV7 } from "../src/index.ts";
import type { PersistedTaxLineSnapshot } from "../src/ports.ts";
import { buildXlsx, mapAmendmentRows } from "../src/report-utils.ts";

function snapshot(overrides: Partial<PersistedTaxLineSnapshot> = {}): PersistedTaxLineSnapshot {
  return {
    documentId: newUuidV7(),
    docNumber: "INV-0001",
    taxType: "vat_output",
    taxRate: "0.07",
    taxableBaseBaseCcy: "1000.00",
    taxAmountBaseCcy: "70.00",
    taxPointDate: "2027-08-10",
    taxMonth: "2027-08",
    taxReportingAction: "normal",
    counterpartyName: "Client Co., Ltd.",
    ...overrides,
  };
}

describe("buildXlsx (shared statutory-report XLSX builder)", () => {
  test("returns an OOXML .xlsx zip archive as Uint8Array", async () => {
    const bytes = await buildXlsx("TaxSummary", ["seq", "tax_date"], [["1", "2027-08-10"]]);
    expect(bytes).toBeInstanceOf(Uint8Array);
    // Valid OOXML zip archive header PK\x03\x04
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });

  test("round-trips sheet name, bold header row, and data rows", async () => {
    const bytes = await buildXlsx(
      "TaxSummary",
      ["seq", "tax_date"],
      [
        ["1", "2027-08-10"],
        ["2", "2027-08-11"],
      ],
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes.buffer as ArrayBuffer);
    const ws = wb.getWorksheet("TaxSummary");
    expect(ws).toBeDefined();
    expect(ws?.rowCount).toBe(3);
    const header = ws?.getRow(1);
    expect(header?.getCell(1).value).toBe("seq");
    expect(header?.getCell(2).value).toBe("tax_date");
    expect(header?.font?.bold).toBe(true);
    expect(ws?.getRow(2).getCell(1).value).toBe("1");
    expect(ws?.getRow(2).getCell(2).value).toBe("2027-08-10");
    expect(ws?.getRow(3).getCell(2).value).toBe("2027-08-11");
  });

  test("handles zero data rows (header-only sheet)", async () => {
    const bytes = await buildXlsx("Empty", ["seq"], []);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes.buffer as ArrayBuffer);
    const ws = wb.getWorksheet("Empty");
    expect(ws?.rowCount).toBe(1);
    expect(ws?.getRow(1).getCell(1).value).toBe("seq");
  });
});

describe("mapAmendmentRows (shared amendment row mapper)", () => {
  test("keeps only prior_period_amendment rows and maps fields in report order", () => {
    const rows = [
      snapshot({ docNumber: "N-1", taxReportingAction: "normal" }),
      snapshot({
        docNumber: "A-1",
        taxMonth: "2027-07",
        taxPointDate: "2027-07-15",
        taxType: "vat_output",
        counterpartyName: "Amend Client",
        taxableBaseBaseCcy: "500.00",
        taxAmountBaseCcy: "35.00",
        taxReportingAction: "prior_period_amendment",
      }),
      snapshot({ docNumber: "N-2", taxReportingAction: "normal" }),
    ];
    expect(mapAmendmentRows(rows)).toEqual([
      ["1", "2027-07", "2027-07-15", "A-1", "vat_output", "Amend Client", "500.00", "35.00"],
    ]);
  });

  test("numbers sequence contiguously from 1 across the filtered amendment subset", () => {
    const rows = [
      snapshot({ docNumber: "A-1", taxReportingAction: "prior_period_amendment" }),
      snapshot({ docNumber: "N-1", taxReportingAction: "normal" }),
      snapshot({ docNumber: "A-2", taxReportingAction: "prior_period_amendment" }),
    ];
    const mapped = mapAmendmentRows(rows);
    expect(mapped).toHaveLength(2);
    expect(mapped[0]?.[0]).toBe("1");
    expect(mapped[1]?.[0]).toBe("2");
  });

  test("returns an empty array for no rows or no amendments", () => {
    expect(mapAmendmentRows([])).toEqual([]);
    expect(mapAmendmentRows([snapshot()])).toEqual([]);
  });
});
