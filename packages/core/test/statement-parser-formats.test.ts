import { describe, expect, test } from "bun:test";
import {
  detectStatementFormat,
  parseCamt053Statement,
  parseOfxStatement,
  StatementParseError,
} from "../src/statement-parser-xml.ts";

const SAMPLE_OFX_V1 = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
CHARSET:1252

<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<CURDEF>USD
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261205120000
<TRNAMT>1250.50
<FITID>FIT-001
<NAME>Acme Corp &amp; Co
<MEMO>Invoice #42
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261206
<TRNAMT>-49.99
<FITID>FIT-002
<NAME>Cloud Host
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL>
<BALAMT>5200.51
</LEDGERBAL>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

const SAMPLE_CAMT053 = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <Stmt>
      <Acct><Ccy>EUR</Ccy></Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">8400.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
      </Bal>
      <Ntry>
        <NtryRef>CAMT-001</NtryRef>
        <Amt Ccy="EUR">1500.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><Dt>2026-12-03</Dt></BookgDt>
        <ValDt><Dt>2026-12-03</Dt></ValDt>
        <AddtlNtryInf>SEPA Client Wire</AddtlNtryInf>
        <NtryDtls><TxDtls><Amt Ccy="EUR">1500.00</Amt></TxDtls></NtryDtls>
      </Ntry>
      <Ntry>
        <NtryRef>CAMT-002</NtryRef>
        <Amt Ccy="EUR">200.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><DtTm>2026-12-04T09:15:00Z</DtTm></BookgDt>
        <AddtlNtryInf>Software Vendor</AddtlNtryInf>
      </Ntry>
      <Ntry>
        <NtryRef>CAMT-PENDING</NtryRef>
        <Amt Ccy="EUR">999.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts>PDNG</Sts>
        <BookgDt><Dt>2026-12-05</Dt></BookgDt>
        <AddtlNtryInf>Pending Hold</AddtlNtryInf>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>`;

describe("OFX & ISO 20022 camt.053 XML statement parsers", () => {
  test("detectStatementFormat distinguishes OFX, camt.053, and CSV", () => {
    expect(detectStatementFormat(SAMPLE_OFX_V1)).toBe("ofx");
    expect(detectStatementFormat(SAMPLE_CAMT053)).toBe("camt053");
    expect(detectStatementFormat("Date,Description,Amount\n2026-12-01,Test,10.00")).toBe("csv");
  });

  test("parses OFX v1 SGML with unclosed tags, entities, and closing balance", () => {
    const res = parseOfxStatement(SAMPLE_OFX_V1, {
      bankAccountId: "acct-1",
      expectedCurrency: "USD",
    });
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0]?.txnDate).toBe("2026-12-05");
    expect(res.rows[0]?.signedAmountTx).toBe("1250.50");
    expect(res.rows[0]?.reference).toBe("FIT-001");
    expect(res.rows[0]?.description).toBe("Acme Corp & Co — Invoice #42");
    expect(res.rows[1]?.signedAmountTx).toBe("-49.99");
    expect(res.detectedClosingBalanceTx).toBe("5200.51");
  });

  test("rejects OFX currency mismatch", () => {
    expect(() =>
      parseOfxStatement(SAMPLE_OFX_V1, { bankAccountId: "acct-1", expectedCurrency: "EUR" }),
    ).toThrow(StatementParseError);
  });

  test("parses ISO 20022 camt.053 booked entries only, ignores PDNG with warning, avoids TxDtls double count", () => {
    const res = parseCamt053Statement(SAMPLE_CAMT053, {
      bankAccountId: "acct-2",
      expectedCurrency: "EUR",
    });
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0]?.signedAmountTx).toBe("1500.00");
    expect(res.rows[0]?.reference).toBe("CAMT-001");
    expect(res.rows[1]?.signedAmountTx).toBe("-200.00");
    expect(res.rows[1]?.txnDate).toBe("2026-12-04");
    expect(res.detectedClosingBalanceTx).toBe("8400.00");
    expect(res.warnings.some((w) => w.includes("Skipped 1 non-booked"))).toBe(true);
  });

  test("rejects XXE <!DOCTYPE> and <!ENTITY> payloads with STATEMENT_XXE_REJECTED", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><Document/>`;
    try {
      parseCamt053Statement(xxe, { bankAccountId: "acct-2", expectedCurrency: "EUR" });
      expect.unreachable("Should have rejected XXE");
    } catch (err) {
      expect(err).toBeInstanceOf(StatementParseError);
      expect((err as StatementParseError).code).toBe("STATEMENT_XXE_REJECTED");
    }
  });
});

// Regression guards for the shared row builder (buildStatementRows) used by BOTH
// parsers: a future divergence in valueDate sourcing, occurrence fingerprinting,
// or row numbering would silently corrupt bank reconciliation for one format.
describe("shared statement row construction", () => {
  const SAMPLE_OFX_DUPES = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
CHARSET:1252

<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<CURDEF>USD
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261205
<TRNAMT>10.00
<FITID>DUP-1
<NAME>Duplicate Payee
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261205
<TRNAMT>10.00
<FITID>DUP-1
<NAME>Duplicate Payee
</STMTTRN>
</BANKTRANLIST>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

  const SAMPLE_CAMT_DUPES = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <Stmt>
      <Acct><Ccy>EUR</Ccy></Acct>
      <Ntry>
        <NtryRef>DUP-1</NtryRef>
        <Amt Ccy="EUR">10.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><Dt>2026-12-05</Dt></BookgDt>
        <AddtlNtryInf>First wire</AddtlNtryInf>
      </Ntry>
      <Ntry>
        <NtryRef>DUP-1</NtryRef>
        <Amt Ccy="EUR">10.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><Dt>2026-12-05</Dt></BookgDt>
        <AddtlNtryInf>Second wire</AddtlNtryInf>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>`;

  test("OFX rows never carry a valueDate (format has none)", () => {
    const res = parseOfxStatement(SAMPLE_OFX_V1, {
      bankAccountId: "acct-1",
      expectedCurrency: "USD",
    });
    expect(res.rows.map((r) => r.valueDate)).toEqual([null, null]);
    expect(res.rows.map((r) => r.rowNo)).toEqual([1, 2]);
  });

  test("camt.053 rows carry valueDate from ValDt, null when the element is absent", () => {
    const res = parseCamt053Statement(SAMPLE_CAMT053, {
      bankAccountId: "acct-2",
      expectedCurrency: "EUR",
    });
    // CAMT-001 has <ValDt><Dt>2026-12-03</Dt></ValDt>; CAMT-002 has none (txnDate falls back to BookgDt).
    expect(res.rows[0]?.valueDate).toBe("2026-12-03");
    expect(res.rows[1]?.valueDate).toBeNull();
    expect(res.rows.map((r) => r.rowNo)).toEqual([1, 2]);
  });

  test("identical OFX transactions get distinct fingerprints via the shared occurrence counter", () => {
    const res = parseOfxStatement(SAMPLE_OFX_DUPES, {
      bankAccountId: "acct-1",
      expectedCurrency: "USD",
    });
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0]!.lineFingerprint).not.toBe(res.rows[1]!.lineFingerprint);
    expect(res.rows[0]!.lineFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  test("identical camt.053 entries get distinct fingerprints; key prefers reference over description", () => {
    const res = parseCamt053Statement(SAMPLE_CAMT_DUPES, {
      bankAccountId: "acct-2",
      expectedCurrency: "EUR",
    });
    expect(res.rows).toHaveLength(2);
    // Same NtryRef/Amt/BookgDt (identical fingerprint key) but different AddtlNtryInf descriptions.
    expect(res.rows[0]!.reference).toBe(res.rows[1]!.reference);
    expect(res.rows[0]!.description).not.toBe(res.rows[1]!.description);
    expect(res.rows[0]!.lineFingerprint).not.toBe(res.rows[1]!.lineFingerprint);
  });
});
