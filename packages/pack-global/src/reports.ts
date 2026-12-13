import {
  buildCsv,
  type PersistedTaxLineSnapshot,
  type StatutoryReportDefinition,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import ExcelJS from "exceljs";

async function buildXlsx(
  sheetName: string,
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>,
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  ws.addRow([...headers]);
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    ws.addRow([...r]);
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf);
}

const SUMMARY_HEADERS = [
  "seq",
  "tax_date",
  "doc_number",
  "tax_type",
  "tax_rate_pct",
  "counterparty_name",
  "taxable_base",
  "tax_amount",
  "notes",
] as const;

function mapSummaryRows(rows: readonly PersistedTaxLineSnapshot[]): string[][] {
  return rows.map((r, idx) => [
    String(idx + 1),
    r.taxPointDate,
    r.taxDocumentNo ?? r.docNumber,
    r.taxType,
    new Decimal(r.taxRate).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    r.counterpartyName,
    r.taxableBaseBaseCcy,
    r.taxAmountBaseCcy,
    r.taxReportingAction === "prior_period_amendment" ? "AMENDMENT" : "",
  ]);
}

const AMENDMENT_HEADERS = [
  "seq",
  "tax_month",
  "tax_point_date",
  "doc_number",
  "tax_type",
  "counterparty_name",
  "taxable_base",
  "tax_amount",
] as const;

function mapAmendmentRows(rows: readonly PersistedTaxLineSnapshot[]): string[][] {
  return rows
    .filter((r) => r.taxReportingAction === "prior_period_amendment")
    .map((r, idx) => [
      String(idx + 1),
      r.taxMonth,
      r.taxPointDate,
      r.docNumber,
      r.taxType,
      r.counterpartyName,
      r.taxableBaseBaseCcy,
      r.taxAmountBaseCcy,
    ]);
}

export const GLOBAL_STATUTORY_REPORTS: readonly StatutoryReportDefinition[] = [
  {
    id: "global_tax_summary",
    titleEn: "Global Sales Tax & VAT Summary",
    formatCsv: (rows) => buildCsv(SUMMARY_HEADERS, mapSummaryRows(rows)),
    formatXlsx: (rows) => buildXlsx("TaxSummary", SUMMARY_HEADERS, mapSummaryRows(rows)),
  },
  {
    id: "amendments",
    titleEn: "Prior-Period Tax Amendment Diff",
    formatCsv: (rows) => buildCsv(AMENDMENT_HEADERS, mapAmendmentRows(rows)),
    formatXlsx: (rows) => buildXlsx("Amendments", AMENDMENT_HEADERS, mapAmendmentRows(rows)),
  },
];
