import { createHash } from "node:crypto";
import type { CurrencyCode, DecimalString, FiscalDate } from "@zeroerp/contracts";
import type { StatementImportPreset } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import { z } from "zod";

export const MAX_STATEMENT_BYTES = 10 * 1024 * 1024; // financial-math-ok
export const MAX_STATEMENT_ROWS = 10_000;

export type StatementFileFormat = "csv";

export const StatementCustomMapperSchema = z.object({
  headerRowIndex: z.number().int().min(0).default(0),
  dateColumn: z.string().min(1),
  valueDateColumn: z.string().min(1).optional(),
  dateFormat: z.enum(["ISO", "DMY", "MDY", "D_MMM_Y"]).default("ISO"),
  yearOffset: z.number().int().optional(),
  fallbackEncoding: z.enum(["utf-8", "windows-874", "windows-1252"]).default("utf-8"),
  descriptionColumn: z.string().min(1),
  referenceColumn: z.string().min(1).optional(),
  amountMode: z.enum(["signed", "split_debit_credit"]).default("signed"),
  amountColumn: z.string().min(1).optional(),
  debitColumn: z.string().min(1).optional(),
  creditColumn: z.string().min(1).optional(),
  balanceColumn: z.string().min(1).optional(),
  currencyColumn: z.string().min(1).optional(),
});
export type StatementCustomMapper = z.infer<typeof StatementCustomMapperSchema>;

export interface StatementParseConfig {
  bankAccountId: string;
  expectedCurrency: CurrencyCode;
  mapper: StatementCustomMapper | StatementImportPreset;
  todayIso?: FiscalDate;
}

export interface ParsedStatementRow {
  rowNo: number;
  txnDate: FiscalDate;
  valueDate: FiscalDate | null;
  description: string;
  reference: string | null;
  signedAmountTx: DecimalString;
  runningBalanceTx: DecimalString | null;
  currency: CurrencyCode;
  lineFingerprint: string;
  rawRow: Record<string, string>;
}

export interface StatementRowError {
  rowNo: number;
  field: string;
  message: string;
}

export interface ParsedStatementResult {
  fileSha256: string;
  encodingUsed: "utf-8" | "windows-874" | "windows-1252";
  detectedHeaders: string[];
  rows: ParsedStatementRow[];
  errors: StatementRowError[];
  warnings: string[];
  detectedPeriodStart: FiscalDate | null;
  detectedPeriodEnd: FiscalDate | null;
  detectedClosingBalanceTx: DecimalString | null;
}

export const WISE_CSV_PRESET: StatementImportPreset = {
  id: "wise_csv",
  label: "Wise Business CSV",
  institutionCode: "WISE",
  headerRowIndex: 0,
  dateColumn: "Date",
  dateFormat: "DMY",
  fallbackEncoding: "utf-8",
  descriptionColumn: "Description",
  referenceColumn: "Payment Reference",
  amountMode: "signed",
  amountColumn: "Amount",
  balanceColumn: "Running Balance",
};

export const STRIPE_BALANCE_CSV_PRESET: StatementImportPreset = {
  id: "stripe_balance_csv",
  label: "Stripe Balance Transactions CSV",
  institutionCode: "STRIPE",
  headerRowIndex: 0,
  dateColumn: "Created (UTC)",
  dateFormat: "ISO",
  fallbackEncoding: "utf-8",
  descriptionColumn: "Description",
  referenceColumn: "id",
  amountMode: "signed",
  amountColumn: "Net",
};

export const BUILTIN_STATEMENT_PRESETS: readonly StatementImportPreset[] = [
  WISE_CSV_PRESET,
  STRIPE_BALANCE_CSV_PRESET,
];

const MONTHS_EN: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function decodeStatementBytes(
  bytes: Uint8Array,
  fallbackEncoding: "utf-8" | "windows-874" | "windows-1252",
): { text: string; encodingUsed: "utf-8" | "windows-874" | "windows-1252" } {
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const payload = hasBom ? bytes.subarray(3) : bytes;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    return { text, encodingUsed: "utf-8" };
  } catch {
    if (fallbackEncoding === "utf-8") {
      throw new Error(
        "File is not valid UTF-8 and no fallback encoding (windows-874 or windows-1252) is configured",
      );
    }
    const text = new TextDecoder(fallbackEncoding).decode(payload);
    return { text, encodingUsed: fallbackEncoding };
  }
}

/**
 * RFC 4180 stateful CSV parser supporting quoted commas, escaped quotes (""),
 * embedded newlines inside quoted cells, and both CRLF and LF line endings.
 */
export function parseRfc4180Csv(text: string): {
  records: string[][];
  unclosedQuoteLine: number | null;
} {
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let lineNo = 1;
  let quoteOpenLine = 1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        const nextIdx = i + 1; // financial-math-ok
        if (nextIdx < text.length && text[nextIdx] === '"') {
          field += '"';
          i = nextIdx;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\n") {
          lineNo = lineNo + 1; // financial-math-ok
        }
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
        quoteOpenLine = lineNo;
      } else {
        field += ch;
      }
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      const nextIdx = i + 1; // financial-math-ok
      if (nextIdx < text.length && text[nextIdx] === "\n") {
        i = nextIdx;
      }
      row.push(field);
      if (row.some((c) => c.trim().length > 0)) {
        records.push(row);
      }
      row = [];
      field = "";
      lineNo = lineNo + 1; // financial-math-ok
    } else if (ch === "\n") {
      row.push(field);
      if (row.some((c) => c.trim().length > 0)) {
        records.push(row);
      }
      row = [];
      field = "";
      lineNo = lineNo + 1; // financial-math-ok
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    return { records, unclosedQuoteLine: quoteOpenLine };
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((c) => c.trim().length > 0)) {
      records.push(row);
    }
  }

  return { records, unclosedQuoteLine: null };
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const monthIdx = month - 1; // financial-math-ok
  const dt = new Date(Date.UTC(year, monthIdx, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === monthIdx && dt.getUTCDate() === day;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function parseStatementDate(
  raw: string,
  dateFormat: "ISO" | "DMY" | "MDY" | "D_MMM_Y",
  yearOffset?: number,
): FiscalDate | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const applyYearOffset = (y: number): number => {
    if (yearOffset !== undefined && y >= 2400) {
      return y + yearOffset; // financial-math-ok
    }
    return y;
  };

  // Unambiguous ISO prefix (YYYY-MM-DD or YYYY/MM/DD with optional time)
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/.exec(trimmed);
  if (isoMatch) {
    const year = applyYearOffset(Number.parseInt(isoMatch[1]!, 10));
    const month = Number.parseInt(isoMatch[2]!, 10);
    const day = Number.parseInt(isoMatch[3]!, 10);
    if (!isValidCalendarDate(year, month, day)) return null;
    return `${year}-${pad2(month)}-${pad2(day)}` as FiscalDate;
  }

  if (dateFormat === "DMY" || dateFormat === "MDY") {
    const slashMatch = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[\sT].*)?$/.exec(trimmed);
    if (!slashMatch) return null;
    const first = Number.parseInt(slashMatch[1]!, 10);
    const second = Number.parseInt(slashMatch[2]!, 10);
    const year = applyYearOffset(Number.parseInt(slashMatch[3]!, 10));
    const day = dateFormat === "DMY" ? first : second;
    const month = dateFormat === "DMY" ? second : first;
    if (!isValidCalendarDate(year, month, day)) return null;
    return `${year}-${pad2(month)}-${pad2(day)}` as FiscalDate;
  }

  if (dateFormat === "D_MMM_Y") {
    const textMatch = /^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s,-]+(\d{4})(?:[\sT].*)?$/.exec(
      trimmed,
    );
    if (!textMatch) return null;
    const day = Number.parseInt(textMatch[1]!, 10);
    const month = MONTHS_EN[textMatch[2]!.toLowerCase()];
    const year = applyYearOffset(Number.parseInt(textMatch[3]!, 10));
    if (!month || !isValidCalendarDate(year, month, day)) return null;
    return `${year}-${pad2(month)}-${pad2(day)}` as FiscalDate;
  }

  return null;
}

export function parseStatementAmount(raw: string): Decimal | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "-") return null;

  let negative = false;
  let cleaned = trimmed;
  if (cleaned.startsWith("(") && cleaned.endsWith(")")) {
    negative = true;
    cleaned = cleaned.slice(1, cleaned.length - 1).trim(); // financial-math-ok
  }

  // Strip common currency symbols/codes and thousands separators
  cleaned = cleaned
    .replace(/^(?:THB|USD|EUR|GBP|SGD|JPY|฿|\$|€|£|¥)\s*/i, "")
    .replace(/\s*(?:THB|USD|EUR|GBP|SGD|JPY|฿|\$|€|£|¥)$/i, "")
    .replace(/,/g, "")
    .trim();

  if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
    return null;
  }

  try {
    let val = new Decimal(cleaned);
    if (negative && val.gt(0)) {
      val = val.negated();
    }
    return val;
  } catch {
    return null;
  }
}

function formatNormalizedAmount(val: Decimal): DecimalString {
  const rounded = val.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  return (rounded.decimalPlaces() <= 2 ? rounded.toFixed(2) : rounded.toFixed()) as DecimalString;
}

function canonicalAmountForFingerprint(val: Decimal): string {
  return val.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6);
}

function normalizeRefOrDesc(reference: string | null, description: string): string {
  return (reference && reference.trim().length > 0 ? reference : description)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function findColumnIndex(headers: readonly string[], columnName: string | undefined): number {
  if (!columnName) return -1;
  const target = columnName.trim().toLowerCase();
  const exact = headers.findIndex((h) => h.trim().toLowerCase() === target);
  return exact;
}

/**
 * Format-extensible statement parser. Currently supports RFC 4180 CSV with
 * explicit encoding, Buddhist Era date normalization, signed or split Debit/Credit,
 * and canonical chronological fingerprinting.
 */
export function parseStatementRows(
  bytes: Uint8Array,
  format: StatementFileFormat,
  config: StatementParseConfig,
): ParsedStatementResult {
  if (format !== "csv") {
    throw new Error(`Unsupported statement format: ${String(format)}`);
  }
  if (bytes.byteLength > MAX_STATEMENT_BYTES) {
    throw new Error(`Statement file exceeds maximum size of ${MAX_STATEMENT_BYTES} bytes (10 MB)`);
  }

  const fileSha256 = createHash("sha256").update(bytes).digest("hex");
  const { text, encodingUsed } = decodeStatementBytes(bytes, config.mapper.fallbackEncoding);
  const { records, unclosedQuoteLine } = parseRfc4180Csv(text);

  if (unclosedQuoteLine !== null) {
    return {
      fileSha256,
      encodingUsed,
      detectedHeaders: [],
      rows: [],
      errors: [
        {
          rowNo: unclosedQuoteLine,
          field: "csv",
          message: `Unclosed quoted field starting at line ${unclosedQuoteLine}`,
        },
      ],
      warnings: [],
      detectedPeriodStart: null,
      detectedPeriodEnd: null,
      detectedClosingBalanceTx: null,
    };
  }

  const headerIdx = config.mapper.headerRowIndex ?? 0;
  if (records.length <= headerIdx) {
    return {
      fileSha256,
      encodingUsed,
      detectedHeaders: [],
      rows: [],
      errors: [
        {
          rowNo: 1,
          field: "header",
          message: `CSV has fewer rows than headerRowIndex (${headerIdx})`,
        },
      ],
      warnings: [],
      detectedPeriodStart: null,
      detectedPeriodEnd: null,
      detectedClosingBalanceTx: null,
    };
  }

  const detectedHeaders = records[headerIdx]!.map((h) => h.trim());
  const dataRecords = records.slice(headerIdx + 1); // financial-math-ok

  if (dataRecords.length > MAX_STATEMENT_ROWS) {
    throw new Error(
      `Statement exceeds maximum row count of ${MAX_STATEMENT_ROWS} rows (got ${dataRecords.length})`,
    );
  }

  const dateIdx = findColumnIndex(detectedHeaders, config.mapper.dateColumn);
  const descIdx = findColumnIndex(detectedHeaders, config.mapper.descriptionColumn);
  const refIdx = findColumnIndex(detectedHeaders, config.mapper.referenceColumn);
  const valueDateIdx = findColumnIndex(
    detectedHeaders,
    "valueDateColumn" in config.mapper ? config.mapper.valueDateColumn : undefined,
  );
  const balanceIdx = findColumnIndex(detectedHeaders, config.mapper.balanceColumn);
  const currencyIdx = findColumnIndex(
    detectedHeaders,
    "currencyColumn" in config.mapper
      ? config.mapper.currencyColumn
      : detectedHeaders.some((h) => h.toLowerCase() === "currency")
        ? "Currency"
        : undefined,
  );

  const amountIdx = findColumnIndex(detectedHeaders, config.mapper.amountColumn);
  const debitIdx = findColumnIndex(detectedHeaders, config.mapper.debitColumn);
  const creditIdx = findColumnIndex(detectedHeaders, config.mapper.creditColumn);

  const errors: StatementRowError[] = [];
  if (dateIdx < 0) {
    errors.push({
      rowNo: headerIdx + 1, // financial-math-ok
      field: "dateColumn",
      message: `Required date column "${config.mapper.dateColumn}" not found in CSV headers`,
    });
  }
  if (descIdx < 0) {
    errors.push({
      rowNo: headerIdx + 1, // financial-math-ok
      field: "descriptionColumn",
      message: `Required description column "${config.mapper.descriptionColumn}" not found in CSV headers`,
    });
  }
  if (config.mapper.amountMode === "signed" && amountIdx < 0) {
    errors.push({
      rowNo: headerIdx + 1, // financial-math-ok
      field: "amountColumn",
      message: `Required amount column "${config.mapper.amountColumn ?? ""}" not found in CSV headers`,
    });
  }
  if (config.mapper.amountMode === "split_debit_credit" && (debitIdx < 0 || creditIdx < 0)) {
    errors.push({
      rowNo: headerIdx + 1, // financial-math-ok
      field: "amountMode",
      message: `Required debit/credit columns "${config.mapper.debitColumn ?? ""}" / "${config.mapper.creditColumn ?? ""}" not found in CSV headers`,
    });
  }

  if (errors.length > 0) {
    return {
      fileSha256,
      encodingUsed,
      detectedHeaders,
      rows: [],
      errors,
      warnings: [],
      detectedPeriodStart: null,
      detectedPeriodEnd: null,
      detectedClosingBalanceTx: null,
    };
  }

  interface IntermediateRow {
    sourceRowNo: number;
    txnDate: FiscalDate;
    valueDate: FiscalDate | null;
    description: string;
    reference: string | null;
    signedAmountDec: Decimal;
    runningBalanceDec: Decimal | null;
    currency: CurrencyCode;
    rawRow: Record<string, string>;
  }

  const parsed: IntermediateRow[] = [];

  for (let i = 0; i < dataRecords.length; i++) {
    const cols = dataRecords[i]!;
    const rowNo = i + 1; // financial-math-ok
    const rawRow: Record<string, string> = {};
    for (let c = 0; c < detectedHeaders.length; c++) {
      rawRow[detectedHeaders[c]!] = (cols[c] ?? "").trim();
    }

    const rawDate = (cols[dateIdx] ?? "").trim();
    const txnDate = parseStatementDate(rawDate, config.mapper.dateFormat, config.mapper.yearOffset);
    if (!txnDate) {
      errors.push({
        rowNo,
        field: config.mapper.dateColumn,
        message: `Invalid date "${rawDate}" for format ${config.mapper.dateFormat}`,
      });
      continue;
    }

    let valueDate: FiscalDate | null = null;
    if (valueDateIdx >= 0) {
      const rawValDate = (cols[valueDateIdx] ?? "").trim();
      if (rawValDate.length > 0) {
        valueDate = parseStatementDate(
          rawValDate,
          config.mapper.dateFormat,
          config.mapper.yearOffset,
        );
        if (!valueDate) {
          errors.push({
            rowNo,
            field: "valueDate",
            message: `Invalid value date "${rawValDate}"`,
          });
          continue;
        }
      }
    }

    let signedAmountDec: Decimal | null = null;
    if (config.mapper.amountMode === "signed") {
      const rawAmt = (cols[amountIdx] ?? "").trim();
      signedAmountDec = parseStatementAmount(rawAmt);
      if (signedAmountDec === null) {
        errors.push({
          rowNo,
          field: config.mapper.amountColumn ?? "amount",
          message: `Invalid numeric amount "${rawAmt}"`,
        });
        continue;
      }
    } else {
      const rawDebit = (cols[debitIdx] ?? "").trim();
      const rawCredit = (cols[creditIdx] ?? "").trim();
      const hasDebit = rawDebit.length > 0 && rawDebit !== "-";
      const hasCredit = rawCredit.length > 0 && rawCredit !== "-";
      const debitDec = hasDebit ? parseStatementAmount(rawDebit) : new Decimal(0);
      const creditDec = hasCredit ? parseStatementAmount(rawCredit) : new Decimal(0);
      if (debitDec === null || creditDec === null) {
        errors.push({
          rowNo,
          field:
            debitDec === null
              ? (config.mapper.debitColumn ?? "debit")
              : (config.mapper.creditColumn ?? "credit"),
          message: `Invalid split debit/credit values "${rawDebit}" / "${rawCredit}"`,
        });
        continue;
      }
      signedAmountDec = creditDec.abs().minus(debitDec.abs());
    }

    if (signedAmountDec.eq(0)) {
      errors.push({
        rowNo,
        field: "amount",
        message: "Statement row amount must be non-zero",
      });
      continue;
    }

    let runningBalanceDec: Decimal | null = null;
    if (balanceIdx >= 0) {
      const rawBal = (cols[balanceIdx] ?? "").trim();
      if (rawBal.length > 0 && rawBal !== "-") {
        runningBalanceDec = parseStatementAmount(rawBal);
        if (runningBalanceDec === null) {
          errors.push({
            rowNo,
            field: config.mapper.balanceColumn ?? "balance",
            message: `Invalid running balance "${rawBal}"`,
          });
          continue;
        }
      }
    }

    let currency = config.expectedCurrency;
    if (currencyIdx >= 0) {
      const rawCcy = (cols[currencyIdx] ?? "").trim().toUpperCase();
      if (rawCcy.length > 0) {
        if (rawCcy !== config.expectedCurrency) {
          errors.push({
            rowNo,
            field: "currency",
            message: `Row currency "${rawCcy}" does not match bank account currency "${config.expectedCurrency}"`,
          });
          continue;
        }
        currency = rawCcy as CurrencyCode;
      }
    }

    const description = (cols[descIdx] ?? "").trim() || "Bank Statement Entry";
    const referenceRaw = refIdx >= 0 ? (cols[refIdx] ?? "").trim() : "";
    const reference = referenceRaw.length > 0 ? referenceRaw : null;

    parsed.push({
      sourceRowNo: rowNo,
      txnDate,
      valueDate,
      description,
      reference,
      signedAmountDec,
      runningBalanceDec,
      currency,
      rawRow,
    });
  }

  // Canonical chronological sort so overlapping exports produce identical dayOccurrenceIndex values.
  parsed.sort((a, b) => {
    if (a.txnDate !== b.txnDate) return a.txnDate < b.txnDate ? -1 : 1;
    const aAmt = canonicalAmountForFingerprint(a.signedAmountDec);
    const bAmt = canonicalAmountForFingerprint(b.signedAmountDec);
    if (aAmt !== bAmt) return aAmt < bAmt ? -1 : 1;
    const aRef = normalizeRefOrDesc(a.reference, a.description);
    const bRef = normalizeRefOrDesc(b.reference, b.description);
    if (aRef !== bRef) return aRef < bRef ? -1 : 1;
    const aBal = a.runningBalanceDec ? canonicalAmountForFingerprint(a.runningBalanceDec) : "";
    const bBal = b.runningBalanceDec ? canonicalAmountForFingerprint(b.runningBalanceDec) : "";
    if (aBal !== bBal) return aBal < bBal ? -1 : 1;
    return a.sourceRowNo - b.sourceRowNo; // financial-math-ok
  });

  const occurrenceCounters = new Map<string, number>();
  const rows: ParsedStatementRow[] = [];

  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i]!;
    const amtKey = canonicalAmountForFingerprint(item.signedAmountDec);
    const refKey = normalizeRefOrDesc(item.reference, item.description);
    const balKey = item.runningBalanceDec
      ? canonicalAmountForFingerprint(item.runningBalanceDec)
      : "";
    const baseKey = `${config.bankAccountId}|${item.txnDate}|${amtKey}|${refKey}|${balKey}`;
    const dayOccurrenceIndex = occurrenceCounters.get(baseKey) ?? 0;
    occurrenceCounters.set(baseKey, dayOccurrenceIndex + 1); // financial-math-ok

    const lineFingerprint = createHash("sha256")
      .update(`${baseKey}|${dayOccurrenceIndex}`)
      .digest("hex");

    rows.push({
      rowNo: i + 1, // financial-math-ok
      txnDate: item.txnDate,
      valueDate: item.valueDate,
      description: item.description,
      reference: item.reference,
      signedAmountTx: formatNormalizedAmount(item.signedAmountDec),
      runningBalanceTx: item.runningBalanceDec
        ? formatNormalizedAmount(item.runningBalanceDec)
        : null,
      currency: item.currency,
      lineFingerprint,
      rawRow: item.rawRow,
    });
  }

  const detectedPeriodStart = rows.length > 0 ? rows[0]!.txnDate : null;
  const detectedPeriodEnd = rows.length > 0 ? rows[rows.length - 1]!.txnDate : null; // financial-math-ok

  let detectedClosingBalanceTx: DecimalString | null = null;
  const lastRowIdx = rows.length - 1; // financial-math-ok
  for (let i = lastRowIdx; i >= 0; i--) {
    if (rows[i]!.runningBalanceTx !== null) {
      detectedClosingBalanceTx = rows[i]!.runningBalanceTx;
      break;
    }
  }

  const warnings: string[] = [];
  const todayIso = (config.todayIso ?? new Date().toISOString().slice(0, 10)) as FiscalDate;
  if (detectedPeriodEnd && detectedPeriodEnd >= todayIso) {
    warnings.push(
      `Statement end date (${detectedPeriodEnd}) is on or after today (${todayIso}); mid-day partial exports may miss later transactions.`,
    );
  }

  return {
    fileSha256,
    encodingUsed,
    detectedHeaders,
    rows,
    errors,
    warnings,
    detectedPeriodStart,
    detectedPeriodEnd,
    detectedClosingBalanceTx,
  };
}
