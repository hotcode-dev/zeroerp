import { createHash } from "node:crypto";
import type { CurrencyCode, DecimalString, FiscalDate } from "@zeroerp/contracts";
import Decimal from "decimal.js";
import { XMLParser } from "fast-xml-parser";
import {
  MAX_STATEMENT_BYTES,
  MAX_STATEMENT_ROWS,
  type ParsedStatementResult,
  type ParsedStatementRow,
} from "./statement-parser.ts";

export class StatementParseError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "StatementParseError";
    this.code = code;
  }
}

export function assertNoXxe(text: string): void {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(text)) {
    throw new StatementParseError(
      "STATEMENT_XXE_REJECTED",
      "XML statements containing <!DOCTYPE> or <!ENTITY> declarations are forbidden.",
    );
  }
}

export function detectStatementFormat(text: string): "csv" | "ofx" | "camt053" {
  const head = text.slice(0, 4096);
  if (/OFXHEADER\s*:/i.test(head) || /<\s*OFX\b/i.test(head)) {
    return "ofx";
  }
  if (/<\s*BkToCstmrStmt\b/i.test(head) || /camt\.053/i.test(head)) {
    return "camt053";
  }
  return "csv";
}

function decodeXmlOrOfxBytes(bytes: Uint8Array): {
  text: string;
  encodingUsed: "utf-8" | "windows-1252";
} {
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const payload = hasBom ? bytes.subarray(3) : bytes;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    return { text, encodingUsed: "utf-8" };
  } catch {
    const text = new TextDecoder("windows-1252").decode(payload);
    return { text, encodingUsed: "windows-1252" };
  }
}

function decodeBasicXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Converts OFX v1 SGML leaf tags (`<TAG>value\n`) into well-formed XML (`<TAG>value</TAG>\n`)
 * and strips the OFX v1 key:value header block before `<OFX>`.
 */
export function normalizeOfxSgmlToXml(raw: string): string {
  const ofxIdx = raw.search(/<\s*OFX\b/i);
  if (ofxIdx < 0) {
    throw new StatementParseError("STATEMENT_INVALID_OFX", "Missing <OFX> root element.");
  }
  const body = raw.slice(ofxIdx).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  // Close unclosed SGML leaf tags: <TAG>text (where text has no '<' and isn't already closed by </TAG>)
  return body.replace(
    /<([A-Za-z0-9._-]+)>([^<\n]+)(?=\s*\n|\s*<)/g,
    (match, tag: string, val: string) => {
      const trimmed = val.trim();
      if (!trimmed) return match;
      // Escape bare '&' that isn't already an XML entity
      const safeVal = trimmed.replace(
        /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g,
        "&amp;",
      );
      return `<${tag}>${safeVal}</${tag}>`;
    },
  );
}

function parseOfxDate(raw: unknown): FiscalDate | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const m = String(raw)
    .trim()
    .match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}` as FiscalDate;
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function textValue(node: unknown): string {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
    return decodeBasicXmlEntities(String(node).trim());
  }
  if (typeof node === "object" && "#text" in (node as Record<string, unknown>)) {
    return decodeBasicXmlEntities(String((node as Record<string, unknown>)["#text"] ?? "").trim());
  }
  return "";
}

function buildXmlParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseTagValue: false,
    parseAttributeValue: false,
    processEntities: false,
    allowBooleanAttributes: true,
    trimValues: true,
  });
}

function computeLineFingerprint(
  bankAccountId: string,
  txnDate: FiscalDate,
  signedAmountDec: Decimal,
  refOrDesc: string,
  occurrence: number,
): string {
  const amtKey = signedAmountDec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
  const norm = refOrDesc.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 128);
  return createHash("sha256")
    .update(`${bankAccountId}|${txnDate}|${amtKey}|${norm}||${occurrence}`)
    .digest("hex");
}

export function parseOfxStatement(
  rawInput: Uint8Array | string,
  config: { bankAccountId: string; expectedCurrency: CurrencyCode; todayIso?: FiscalDate },
): ParsedStatementResult {
  const bytes = typeof rawInput === "string" ? new TextEncoder().encode(rawInput) : rawInput;
  if (bytes.byteLength > MAX_STATEMENT_BYTES) {
    throw new StatementParseError(
      "STATEMENT_TOO_LARGE",
      `Statement exceeds maximum allowed size of ${MAX_STATEMENT_BYTES} bytes.`,
    );
  }
  const fileSha256 = createHash("sha256").update(bytes).digest("hex");
  const { text, encodingUsed } = decodeXmlOrOfxBytes(bytes);
  assertNoXxe(text);

  const xmlText = normalizeOfxSgmlToXml(text);
  const parser = buildXmlParser();
  const doc = parser.parse(xmlText) as Record<string, unknown>;

  const ofx = (doc.OFX ?? doc.ofx) as Record<string, unknown> | undefined;
  if (!ofx) {
    throw new StatementParseError("STATEMENT_INVALID_OFX", "Unable to parse <OFX> root.");
  }

  // Locate BANKMSGSRSV1.STMTTRNRS.STMTRS or CREDITCARDMSGSRSV1.CCSTMTTRNRS.CCSTMTRS
  const bankMsg = (ofx.BANKMSGSRSV1 ?? ofx.CREDITCARDMSGSRSV1) as
    | Record<string, unknown>
    | undefined;
  const trnRs = (bankMsg?.STMTTRNRS ?? bankMsg?.CCSTMTTRNRS) as Record<string, unknown> | undefined;
  const stmtRs = (trnRs?.STMTRS ?? trnRs?.CCSTMTRS) as Record<string, unknown> | undefined;
  if (!stmtRs) {
    throw new StatementParseError("STATEMENT_INVALID_OFX", "Missing STMTRS/CCSTMTRS section.");
  }

  const curdef = textValue(stmtRs.CURDEF).toUpperCase();
  if (curdef && curdef !== config.expectedCurrency) {
    throw new StatementParseError(
      "STATEMENT_CURRENCY_MISMATCH",
      `OFX statement currency '${curdef}' does not match bank account currency '${config.expectedCurrency}'.`,
    );
  }

  const tranList = stmtRs.BANKTRANLIST as Record<string, unknown> | undefined;
  const rawTxns = asArray(
    tranList?.STMTTRN as Record<string, unknown> | Array<Record<string, unknown>>,
  );
  if (rawTxns.length > MAX_STATEMENT_ROWS) {
    throw new StatementParseError(
      "STATEMENT_TOO_MANY_ROWS",
      `Statement contains ${rawTxns.length} rows, exceeding limit of ${MAX_STATEMENT_ROWS}.`,
    );
  }

  const parsedItems: Array<{
    txnDate: FiscalDate;
    description: string;
    reference: string | null;
    signedAmountDec: Decimal;
    rawRow: Record<string, string>;
  }> = [];

  for (const t of rawTxns) {
    const txnDate = parseOfxDate(t.DTPOSTED);
    const amtStr = textValue(t.TRNAMT);
    if (!txnDate || !amtStr) continue;
    const dec = new Decimal(amtStr).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const name = textValue(t.NAME);
    const memo = textValue(t.MEMO);
    const description = [name, memo].filter(Boolean).join(" — ") || "OFX Transaction";
    const fitid = textValue(t.FITID) || null;
    parsedItems.push({
      txnDate,
      description,
      reference: fitid,
      signedAmountDec: dec,
      rawRow: {
        DTPOSTED: textValue(t.DTPOSTED),
        TRNAMT: amtStr,
        FITID: fitid ?? "",
        NAME: name,
        MEMO: memo,
      },
    });
  }

  parsedItems.sort((a, b) => (a.txnDate < b.txnDate ? -1 : a.txnDate > b.txnDate ? 1 : 0));

  const occurrenceCounters = new Map<string, number>();
  const rows: ParsedStatementRow[] = [];
  for (let i = 0; i < parsedItems.length; i++) {
    const item = parsedItems[i]!;
    const refOrDesc = item.reference ?? item.description;
    const key = `${item.txnDate}|${item.signedAmountDec.toFixed(2)}|${refOrDesc}`;
    const occ = occurrenceCounters.get(key) ?? 0;
    occurrenceCounters.set(key, occ + 1); // financial-math-ok

    rows.push({
      rowNo: i + 1, // financial-math-ok
      txnDate: item.txnDate,
      valueDate: null,
      description: item.description,
      reference: item.reference,
      signedAmountTx: item.signedAmountDec.toFixed(2) as DecimalString,
      runningBalanceTx: null,
      currency: config.expectedCurrency,
      lineFingerprint: computeLineFingerprint(
        config.bankAccountId,
        item.txnDate,
        item.signedAmountDec,
        refOrDesc,
        occ,
      ),
      rawRow: item.rawRow,
    });
  }

  const ledgerBal = stmtRs.LEDGERBAL as Record<string, unknown> | undefined;
  const balAmtStr = textValue(ledgerBal?.BALAMT);
  const detectedClosingBalanceTx = balAmtStr
    ? (new Decimal(balAmtStr).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2) as DecimalString)
    : null;

  return {
    fileSha256,
    encodingUsed,
    detectedHeaders: ["DTPOSTED", "TRNAMT", "FITID", "NAME", "MEMO"],
    rows,
    errors: [],
    warnings: [],
    detectedPeriodStart: rows.length > 0 ? rows[0]!.txnDate : null,
    detectedPeriodEnd: rows.length > 0 ? rows[rows.length - 1]!.txnDate : null, // financial-math-ok
    detectedClosingBalanceTx,
  };
}

function parseCamtDate(node: unknown): FiscalDate | null {
  if (!node || typeof node !== "object") return null;
  const rec = node as Record<string, unknown>;
  const dt = textValue(rec.Dt);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dt)) return dt as FiscalDate;
  const dtTm = textValue(rec.DtTm);
  const m = dtTm.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? (m[1] as FiscalDate) : null;
}

export function parseCamt053Statement(
  rawInput: Uint8Array | string,
  config: { bankAccountId: string; expectedCurrency: CurrencyCode; todayIso?: FiscalDate },
): ParsedStatementResult {
  const bytes = typeof rawInput === "string" ? new TextEncoder().encode(rawInput) : rawInput;
  if (bytes.byteLength > MAX_STATEMENT_BYTES) {
    throw new StatementParseError(
      "STATEMENT_TOO_LARGE",
      `Statement exceeds maximum allowed size of ${MAX_STATEMENT_BYTES} bytes.`,
    );
  }
  const fileSha256 = createHash("sha256").update(bytes).digest("hex");
  const { text, encodingUsed } = decodeXmlOrOfxBytes(bytes);
  assertNoXxe(text);

  const parser = buildXmlParser();
  const parsed = parser.parse(text) as Record<string, unknown>;
  const root = (parsed.Document ?? parsed) as Record<string, unknown>;
  const bkToCstmr = root.BkToCstmrStmt as Record<string, unknown> | undefined;
  const stmts = asArray(
    bkToCstmr?.Stmt as Record<string, unknown> | Array<Record<string, unknown>>,
  );
  if (stmts.length === 0) {
    throw new StatementParseError("STATEMENT_INVALID_CAMT053", "Missing <BkToCstmrStmt><Stmt>.");
  }

  const warnings: string[] = [];
  const parsedItems: Array<{
    txnDate: FiscalDate;
    valueDate: FiscalDate | null;
    description: string;
    reference: string | null;
    signedAmountDec: Decimal;
    rawRow: Record<string, string>;
  }> = [];

  let detectedClosingBalanceTx: DecimalString | null = null;
  let skippedNonBooked = 0;

  for (const stmt of stmts) {
    // Check account currency if present
    const acct = stmt.Acct as Record<string, unknown> | undefined;
    const acctCcy = textValue(acct?.Ccy).toUpperCase();
    if (acctCcy && acctCcy !== config.expectedCurrency) {
      throw new StatementParseError(
        "STATEMENT_CURRENCY_MISMATCH",
        `camt.053 account currency '${acctCcy}' does not match bank account currency '${config.expectedCurrency}'.`,
      );
    }

    // Closing balance (CLBD)
    for (const bal of asArray(
      stmt.Bal as Record<string, unknown> | Array<Record<string, unknown>>,
    )) {
      const tp = bal.Tp as Record<string, unknown> | undefined;
      const cdOrPrtry = tp?.CdOrPrtry as Record<string, unknown> | undefined;
      if (textValue(cdOrPrtry?.Cd) === "CLBD") {
        const amtNode = bal.Amt as Record<string, unknown> | string | undefined;
        const amtStr = textValue(amtNode);
        if (amtStr) {
          const ind = textValue(bal.CdtDbtInd).toUpperCase();
          const d = new Decimal(amtStr).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          detectedClosingBalanceTx = (ind === "DBIT" ? d.neg() : d).toFixed(2) as DecimalString;
        }
      }
    }

    const entries = asArray(stmt.Ntry as Record<string, unknown> | Array<Record<string, unknown>>);
    for (const ntry of entries) {
      if (parsedItems.length >= MAX_STATEMENT_ROWS) {
        throw new StatementParseError(
          "STATEMENT_TOO_MANY_ROWS",
          `camt.053 statement exceeded maximum limit of ${MAX_STATEMENT_ROWS} booked entries.`,
        );
      }

      // Strictly book only BOOK entries (skip PDNG / INFO)
      const sts =
        typeof ntry.Sts === "object" && ntry.Sts !== null
          ? textValue((ntry.Sts as Record<string, unknown>).Cd)
          : textValue(ntry.Sts);
      if (sts && sts.toUpperCase() !== "BOOK") {
        skippedNonBooked += 1; // financial-math-ok
        continue;
      }

      // Direct child <Amt Ccy="..."> — never double-count nested TxDtls/Chrgs
      const amtNode = ntry.Amt as Record<string, unknown> | string | undefined;
      const amtStr = textValue(amtNode);
      const ccy =
        typeof amtNode === "object" && amtNode !== null
          ? String((amtNode as Record<string, unknown>)["@_Ccy"] ?? "").toUpperCase()
          : acctCcy;
      if (ccy && ccy !== config.expectedCurrency) {
        throw new StatementParseError(
          "STATEMENT_CURRENCY_MISMATCH",
          `camt.053 entry currency '${ccy}' does not match bank account currency '${config.expectedCurrency}'.`,
        );
      }
      const txnDate = parseCamtDate(ntry.BookgDt) ?? parseCamtDate(ntry.ValDt);
      if (!txnDate || !amtStr) continue;

      const valueDate = parseCamtDate(ntry.ValDt);
      const ind = textValue(ntry.CdtDbtInd).toUpperCase();
      const absAmt = new Decimal(amtStr).abs().toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const signedAmountDec = ind === "DBIT" ? absAmt.neg() : absAmt;

      const addtlInfo = textValue(ntry.AddtlNtryInf);
      const ntryRef = textValue(ntry.NtryRef) || textValue(ntry.AcctSvcrRef) || null;
      const description = addtlInfo || ntryRef || "ISO 20022 Entry";

      parsedItems.push({
        txnDate,
        valueDate,
        description,
        reference: ntryRef,
        signedAmountDec,
        rawRow: {
          BookgDt: txnDate,
          Amt: amtStr,
          Ccy: ccy || config.expectedCurrency,
          CdtDbtInd: ind || "CRDT",
          NtryRef: ntryRef ?? "",
          AddtlNtryInf: addtlInfo,
        },
      });
    }
  }

  if (skippedNonBooked > 0) {
    warnings.push(`Skipped ${skippedNonBooked} non-booked (PDNG/INFO) camt.053 entries.`);
  }

  parsedItems.sort((a, b) => (a.txnDate < b.txnDate ? -1 : a.txnDate > b.txnDate ? 1 : 0));

  const occurrenceCounters = new Map<string, number>();
  const rows: ParsedStatementRow[] = [];
  for (let i = 0; i < parsedItems.length; i++) {
    const item = parsedItems[i]!;
    const refOrDesc = item.reference ?? item.description;
    const key = `${item.txnDate}|${item.signedAmountDec.toFixed(2)}|${refOrDesc}`;
    const occ = occurrenceCounters.get(key) ?? 0;
    occurrenceCounters.set(key, occ + 1); // financial-math-ok

    rows.push({
      rowNo: i + 1, // financial-math-ok
      txnDate: item.txnDate,
      valueDate: item.valueDate,
      description: item.description,
      reference: item.reference,
      signedAmountTx: item.signedAmountDec.toFixed(2) as DecimalString,
      runningBalanceTx: null,
      currency: config.expectedCurrency,
      lineFingerprint: computeLineFingerprint(
        config.bankAccountId,
        item.txnDate,
        item.signedAmountDec,
        refOrDesc,
        occ,
      ),
      rawRow: item.rawRow,
    });
  }

  return {
    fileSha256,
    encodingUsed,
    detectedHeaders: ["BookgDt", "Amt", "CdtDbtInd", "NtryRef", "AddtlNtryInf"],
    rows,
    errors: [],
    warnings,
    detectedPeriodStart: rows.length > 0 ? rows[0]!.txnDate : null,
    detectedPeriodEnd: rows.length > 0 ? rows[rows.length - 1]!.txnDate : null, // financial-math-ok
    detectedClosingBalanceTx,
  };
}
