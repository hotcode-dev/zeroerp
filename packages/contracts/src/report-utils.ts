import ExcelJS from "exceljs";

import type { PersistedTaxLineSnapshot } from "./ports.ts";

/**
 * Builds a single-sheet XLSX workbook with a bold header row.
 * Shared by localization packs for statutory report export (server-only).
 */
export async function buildXlsx(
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

/**
 * Maps persisted tax snapshots to prior-period amendment report rows.
 * Shared by localization packs (pack-global, pack-th) for the amendments report.
 */
export function mapAmendmentRows(rows: readonly PersistedTaxLineSnapshot[]): string[][] {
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
