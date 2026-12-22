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

/**
 * Builds an RFC 4180 UTF-8 BOM CSV string with CRLF line endings.
 */
export function buildCsv(
  headers: readonly string[],
  rows: ReadonlyArray<readonly (string | number | null | undefined)[]>,
): string {
  const lines = [headers.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}
