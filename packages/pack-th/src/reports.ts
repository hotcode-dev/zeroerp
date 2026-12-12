import type {
  PersistedTaxLineSnapshot,
  StatutoryReportDefinition,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import ExcelJS from "exceljs";

const UTF8_BOM = "\uFEFF";
const SIGNED_NUMERIC_RE = /^[+-]?\d+(?:\.\d+)?$/;

/**
 * RFC 4180 CSV cell formatter with spreadsheet formula-injection neutralization.
 * Prefixes non-numeric strings starting with `=`, `+`, `-`, or `@` with a leading `'`,
 * explicitly exempting signed numeric values (e.g., `-100.00`).
 */
export function csvCell(val: string | number | undefined | null): string {
  const raw = String(val ?? "");
  const safe = /^[=+\-@]/.test(raw) && !SIGNED_NUMERIC_RE.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function buildCsv(headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const lines = [headers.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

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

const PP30_HEADERS = [
  "seq",
  "tax_date",
  "tax_invoice_no",
  "status",
  "counterparty_name",
  "counterparty_tax_id",
  "counterparty_branch",
  "taxable_base_thb",
  "vat_amount_thb",
  "notes",
] as const;

function mapPp30Rows(rows: readonly PersistedTaxLineSnapshot[]): string[][] {
  return rows
    .filter((r) => r.taxType === "vat_output" || r.taxType === "vat_input")
    .map((r, idx) => {
      const isCancelled = r.taxDocumentStatus === "cancelled";
      return [
        String(idx + 1),
        r.taxPointDate,
        r.taxDocumentNo ?? r.docNumber,
        isCancelled ? "CANCELLED" : "ISSUED",
        r.counterpartyName,
        r.counterpartyTaxId ?? "",
        r.counterpartyBranch ?? "00000",
        // Thai Revenue Code §86/4: cancelled Tax Invoices MUST appear in chronological sequence with 0.00 amounts.
        isCancelled ? "0.00" : r.taxableBaseBaseCcy,
        isCancelled ? "0.00" : r.taxAmountBaseCcy,
        r.taxReportingAction === "prior_period_amendment" ? "AMENDMENT" : "",
      ];
    });
}

const PND_HEADERS = [
  "seq",
  "payment_date",
  "wht_cert_no",
  "counterparty_tax_id",
  "counterparty_branch",
  "counterparty_name",
  "income_type",
  "wht_rate_pct",
  "paid_base_thb",
  "wht_amount_thb",
  "tax_borne_by_code",
] as const;

function mapTaxBorneByCode(taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring"): string {
  if (taxBorneBy === "payer_recurring") return "2";
  if (taxBorneBy === "payer_one_time") return "3";
  return "1";
}

function mapPndRows(
  rows: readonly PersistedTaxLineSnapshot[],
  form: "pnd3" | "pnd53" | "pnd54",
): string[][] {
  return rows
    .filter((r) => r.taxType === "wht_payable" && r.pndForm === form)
    .map((r, idx) => [
      String(idx + 1),
      r.taxPointDate,
      r.taxDocumentNo ?? r.docNumber,
      r.counterpartyTaxId ?? "",
      r.counterpartyBranch ?? "00000",
      r.counterpartyName,
      r.whtIncomeType ?? "service_professional",
      new Decimal(r.taxRate).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      r.taxableBaseBaseCcy,
      r.taxAmountBaseCcy,
      mapTaxBorneByCode(r.taxBorneBy),
    ]);
}

const PP36_HEADERS = [
  "seq",
  "payment_date",
  "document_no",
  "vendor_name",
  "country_code",
  "currency",
  "tx_amount",
  "fx_rate",
  "base_thb",
  "reverse_charge_vat_thb",
] as const;

function mapPp36Rows(rows: readonly PersistedTaxLineSnapshot[]): string[][] {
  return rows
    .filter((r) => r.taxType === "vat_reverse_charge")
    .map((r, idx) => [
      String(idx + 1),
      r.taxPointDate,
      r.docNumber,
      r.counterpartyName,
      "FOREIGN",
      r.currency ?? "THB",
      r.taxableBaseTx ?? r.taxableBaseBaseCcy,
      r.fxRate ?? "1.0000",
      r.taxableBaseBaseCcy,
      r.taxAmountBaseCcy,
    ]);
}

const AMENDMENT_HEADERS = [
  "seq",
  "tax_month",
  "tax_point_date",
  "doc_number",
  "tax_type",
  "counterparty_name",
  "taxable_base_thb",
  "tax_amount_thb",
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

export const THAI_STATUTORY_REPORTS: readonly StatutoryReportDefinition[] = [
  {
    id: "pp30",
    titleEn: "PP30 Sales & Purchase VAT Report",
    titleLocal: "รายงานภาษีขาย / ภาษีซื้อ (ภ.พ. 30)",
    formatCsv: (rows) => buildCsv(PP30_HEADERS, mapPp30Rows(rows)),
    formatXlsx: (rows) => buildXlsx("PP30", PP30_HEADERS, mapPp30Rows(rows)),
  },
  {
    id: "pnd3",
    titleEn: "PND 3 Individual WHT Filing",
    titleLocal: "แบบแสดงรายการภาษีหัก ณ ที่จ่าย บุคคลธรรมดา (ภ.ง.ด. 3)",
    formatCsv: (rows) => buildCsv(PND_HEADERS, mapPndRows(rows, "pnd3")),
    formatXlsx: (rows) => buildXlsx("PND3", PND_HEADERS, mapPndRows(rows, "pnd3")),
  },
  {
    id: "pnd53",
    titleEn: "PND 53 Corporate WHT Filing",
    titleLocal: "แบบแสดงรายการภาษีหัก ณ ที่จ่าย นิติบุคคล (ภ.ง.ด. 53)",
    formatCsv: (rows) => buildCsv(PND_HEADERS, mapPndRows(rows, "pnd53")),
    formatXlsx: (rows) => buildXlsx("PND53", PND_HEADERS, mapPndRows(rows, "pnd53")),
  },
  {
    id: "pnd54",
    titleEn: "PND 54 Foreign Corporate WHT Filing",
    titleLocal: "แบบแสดงรายการภาษีหัก ณ ที่จ่าย บริษัทต่างประเทศ (ภ.ง.ด. 54)",
    formatCsv: (rows) => buildCsv(PND_HEADERS, mapPndRows(rows, "pnd54")),
    formatXlsx: (rows) => buildXlsx("PND54", PND_HEADERS, mapPndRows(rows, "pnd54")),
  },
  {
    id: "pp36",
    titleEn: "PP36 Reverse-Charge Foreign Services VAT Summary",
    titleLocal: "สรุปภาษีมูลค่าเพิ่มบริการต่างประเทศ (ภ.พ. 36)",
    formatCsv: (rows) => buildCsv(PP36_HEADERS, mapPp36Rows(rows)),
    formatXlsx: (rows) => buildXlsx("PP36", PP36_HEADERS, mapPp36Rows(rows)),
  },
  {
    id: "amendments",
    titleEn: "Prior-Period Tax Amendment Diff",
    titleLocal: "รายงานปรับปรุงภาษีย้อนหลัง",
    formatCsv: (rows) => buildCsv(AMENDMENT_HEADERS, mapAmendmentRows(rows)),
    formatXlsx: (rows) => buildXlsx("Amendments", AMENDMENT_HEADERS, mapAmendmentRows(rows)),
  },
];
