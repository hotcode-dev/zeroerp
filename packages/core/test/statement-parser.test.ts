import { describe, expect, it } from "bun:test";
import {
  MAX_STATEMENT_BYTES,
  MAX_STATEMENT_ROWS,
  parseStatementRows,
  STRIPE_BALANCE_CSV_PRESET,
  type StatementCustomMapper,
  WISE_CSV_PRESET,
} from "../src/statement-parser.ts";

const BANK_ID = "01950000-0000-7000-8000-000000000101";

describe("RFC 4180 CSV Statement Parser", () => {
  it("parses Wise CSV preset with quoted commas, escaped quotes, and UTF-8 BOM", () => {
    const csv = [
      `Date,Amount,Currency,Description,Payment Reference,Running Balance`,
      `31-01-2026,"1,500.00",USD,"Client ""Acme, Inc."" Invoice",INV-001,"2,500.00"`,
      `31-01-2026,"(20.00)",USD,"Wise Transfer Fee",FEE-001,"2,480.00"`,
    ].join("\r\n");

    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    const body = new TextEncoder().encode(csv);
    const bytes = new Uint8Array(bom.length + body.length);
    bytes.set(bom, 0);
    bytes.set(body, bom.length);

    const res = parseStatementRows(bytes, "csv", {
      bankAccountId: BANK_ID,
      expectedCurrency: "USD",
      mapper: WISE_CSV_PRESET,
      todayIso: "2026-02-15",
    });

    expect(res.errors).toEqual([]);
    expect(res.encodingUsed).toBe("utf-8");
    expect(res.rows.length).toBe(2);
    expect(res.rows[0]!.txnDate).toBe("2026-01-31");
    expect(res.rows[0]!.signedAmountTx).toBe("-20.00");
    expect(res.rows[1]!.signedAmountTx).toBe("1500.00");
    expect(res.rows[1]!.description).toBe('Client "Acme, Inc." Invoice');
    expect(res.rows[1]!.reference).toBe("INV-001");
    expect(res.detectedPeriodStart).toBe("2026-01-31");
    expect(res.detectedPeriodEnd).toBe("2026-01-31");
  });

  it("parses Stripe Balance CSV preset", () => {
    const csv = [
      `id,Created (UTC),Net,Currency,Description`,
      `txn_1001,2026-02-01 09:15:00,"485.50",USD,Charge for SaaS Pro`,
      `txn_1002,2026-02-02 12:00:00,-485.50,USD,Stripe Payout to Wise`,
    ].join("\n");

    const res = parseStatementRows(new TextEncoder().encode(csv), "csv", {
      bankAccountId: BANK_ID,
      expectedCurrency: "USD",
      mapper: STRIPE_BALANCE_CSV_PRESET,
      todayIso: "2026-02-15",
    });

    expect(res.errors).toEqual([]);
    expect(res.rows.length).toBe(2);
    expect(res.rows[0]!.reference).toBe("txn_1001");
    expect(res.rows[0]!.signedAmountTx).toBe("485.50");
    expect(res.rows[1]!.txnDate).toBe("2026-02-02");
    expect(res.rows[1]!.signedAmountTx).toBe("-485.50");
  });

  it("decodes Windows-874 Thai bytes, Buddhist Era dates (DD/MM/2569), and split Debit/Credit", () => {
    const customMapper: StatementCustomMapper = {
      headerRowIndex: 0,
      dateColumn: "Date",
      dateFormat: "DMY",
      yearOffset: -543,
      fallbackEncoding: "windows-874",
      descriptionColumn: "Details",
      amountMode: "split_debit_credit",
      debitColumn: "Withdrawal",
      creditColumn: "Deposit",
      balanceColumn: "Balance",
    };

    // Windows-874 bytes for Thai "โอนเงิน" = [0xe2, 0xcd, 0xb9, 0xe0, 0xa7, 0xd4, 0xb9]
    const prefix = new TextEncoder().encode(`Date,Details,Withdrawal,Deposit,Balance\n02/02/2569,`);
    const thaiBytes = new Uint8Array([0xe2, 0xcd, 0xb9, 0xe0, 0xa7, 0xd4, 0xb9]);
    const suffix = new TextEncoder().encode(
      `,,"50,320.00","150,320.00"\n03/02/2569,Fee,"25.00",,"150,295.00"\n`,
    );

    const combined = new Uint8Array(prefix.length + thaiBytes.length + suffix.length);
    combined.set(prefix, 0);
    combined.set(thaiBytes, prefix.length);
    combined.set(suffix, prefix.length + thaiBytes.length);

    const res = parseStatementRows(combined, "csv", {
      bankAccountId: BANK_ID,
      expectedCurrency: "THB",
      mapper: customMapper,
      todayIso: "2026-02-15",
    });

    expect(res.errors).toEqual([]);
    expect(res.encodingUsed).toBe("windows-874");
    expect(res.rows.length).toBe(2);
    expect(res.rows[0]!.txnDate).toBe("2026-02-02");
    expect(res.rows[0]!.description).toBe("โอนเงิน");
    expect(res.rows[0]!.signedAmountTx).toBe("50320.00");
    expect(res.rows[0]!.runningBalanceTx).toBe("150320.00");
    expect(res.rows[1]!.txnDate).toBe("2026-02-03");
    expect(res.rows[1]!.signedAmountTx).toBe("-25.00");
  });

  it("produces deterministic canonical fingerprints across overlapping & reversed exports and distinguishes same-day duplicates", () => {
    const csvChrono = [
      `Date,Amount,Currency,Description,Payment Reference,Running Balance`,
      `2026-01-10,-20.00,USD,Wire Fee,,`,
      `2026-01-10,-20.00,USD,Wire Fee,,`,
      `2026-01-11,500.00,USD,Client Payment,REF-9,`,
    ].join("\n");

    const csvReverseOverlap = [
      `Date,Amount,Currency,Description,Payment Reference,Running Balance`,
      `2026-01-12,100.00,USD,Interest,INT-1,`,
      `2026-01-11,500.00,USD,Client Payment,REF-9,`,
      `2026-01-10,-20.00,USD,Wire Fee,,`,
      `2026-01-10,-20.00,USD,Wire Fee,,`,
    ].join("\n");

    const a = parseStatementRows(new TextEncoder().encode(csvChrono), "csv", {
      bankAccountId: BANK_ID,
      expectedCurrency: "USD",
      mapper: WISE_CSV_PRESET,
      todayIso: "2026-02-01",
    });
    const b = parseStatementRows(new TextEncoder().encode(csvReverseOverlap), "csv", {
      bankAccountId: BANK_ID,
      expectedCurrency: "USD",
      mapper: WISE_CSV_PRESET,
      todayIso: "2026-02-01",
    });

    // Two identical same-day fees get distinct occurrence-indexed fingerprints
    expect(a.rows[0]!.lineFingerprint).not.toBe(a.rows[1]!.lineFingerprint);

    // Overlapping reversed export produces identical fingerprints for all 3 overlapping rows
    const fpsA = new Set(a.rows.map((r) => r.lineFingerprint));
    const overlapCount = b.rows.filter((r) => fpsA.has(r.lineFingerprint)).length;
    expect(overlapCount).toBe(3);
  });

  it("enforces 10 MB size cap, 10,000-row cap, and warns on mid-day partial exports", () => {
    // 10 MB byte cap
    const oversized = new Uint8Array(MAX_STATEMENT_BYTES + 1);
    expect(() =>
      parseStatementRows(oversized, "csv", {
        bankAccountId: BANK_ID,
        expectedCurrency: "USD",
        mapper: WISE_CSV_PRESET,
      }),
    ).toThrow(/10 MB/);

    // 10,000-row cap
    const header = `Date,Amount,Currency,Description,Payment Reference,Running Balance`;
    const manyRows = [header];
    for (let i = 0; i <= MAX_STATEMENT_ROWS; i++) {
      manyRows.push(`2026-01-01,1.00,USD,Row ${i},R${i},`);
    }
    expect(() =>
      parseStatementRows(new TextEncoder().encode(manyRows.join("\n")), "csv", {
        bankAccountId: BANK_ID,
        expectedCurrency: "USD",
        mapper: WISE_CSV_PRESET,
      }),
    ).toThrow(/10000/);

    // Mid-day partial export warning
    const todayCsv = `${header}\n2026-02-15,100.00,USD,Same day,R1,`;
    const res = parseStatementRows(new TextEncoder().encode(todayCsv), "csv", {
      bankAccountId: BANK_ID,
      expectedCurrency: "USD",
      mapper: WISE_CSV_PRESET,
      todayIso: "2026-02-15",
    });
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});
