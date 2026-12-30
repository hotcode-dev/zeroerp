import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addDaysToFiscalDate, FiscalDateSchema, todayFiscalDate } from "@zeroerp/contracts";
import { describe, expect, test } from "vitest";

// The SPA used to fabricate fiscal "today" as raw-UTC
// `new Date().toISOString().slice(0, 10)` at ~33 sites (date-input defaults and
// two one-click submits that override the server's canonical default). Between
// Bangkok 00:00–06:59 (UTC 17:00–23:59) raw UTC lands one day early, shifting
// tax-effective, bill, price-validity, reconciliation and balance-sheet dates.
// Every site now imports `todayFiscalDate()` from @zeroerp/contracts — the
// guards below mirror the server-side tests added in 36b6f80
// (packages/contracts/test/contracts.test.ts) and fail the moment raw-UTC date
// fabrication re-enters apps/app/src.

describe("todayFiscalDate (canonical Asia/Bangkok fiscal today used by the SPA)", () => {
  test("Bangkok 00:00–06:59 window returns the next fiscal day vs raw UTC", () => {
    // UTC 2026-12-30T16:59:59 = Bangkok 2026-12-30T23:59:59 — still the same day.
    expect(todayFiscalDate(Date.UTC(2026, 11, 30, 16, 59, 59))).toBe("2026-12-30");
    // UTC 2026-12-30T17:00:00 = Bangkok 2026-12-31T00:00 — start of the
    // divergence window; raw UTC would say 12-30 here (the off-by-one bug).
    expect(todayFiscalDate(Date.UTC(2026, 11, 30, 17, 0, 0))).toBe("2026-12-31");
    expect(new Date(Date.UTC(2026, 11, 30, 17, 0, 0)).toISOString().slice(0, 10)).toBe(
      "2026-12-30",
    );
    // UTC 2026-12-30T23:59:59 = Bangkok 2026-12-31T06:59:59 — end of the window.
    expect(todayFiscalDate(Date.UTC(2026, 11, 30, 23, 59, 59))).toBe("2026-12-31");
    // UTC 2026-12-31T16:00:00 = Bangkok 2026-12-31T23:00 — back in sync.
    expect(todayFiscalDate(Date.UTC(2026, 11, 31, 16, 0, 0))).toBe("2026-12-31");
  });

  test("year boundary: Bangkok new year lands ahead of raw UTC", () => {
    // UTC 2026-12-31T17:00:00 = Bangkok 2027-01-01T00:00:00.
    expect(todayFiscalDate(Date.UTC(2026, 11, 31, 17, 0, 0))).toBe("2027-01-01");
  });

  test("net-30 due-date default rolls the fiscal day forward one month", () => {
    // NewDocumentDialog defaults dueDate to today + 30 days (net-30 term).
    // UTC 2026-12-31T12:00 = Bangkok 2026-12-31T19:00 → +30d = 2027-01-30.
    expect(addDaysToFiscalDate(todayFiscalDate(Date.UTC(2026, 11, 31, 12, 0, 0)), 30)).toBe(
      "2027-01-30",
    );
  });

  test("every produced value satisfies the FiscalDate schema", () => {
    const parsed = FiscalDateSchema.safeParse(todayFiscalDate(Date.UTC(2026, 11, 30, 17, 0, 0)));
    expect(parsed.success).toBe(true);
  });
});

/** Recursively collect .ts/.svelte source files (Dirent-based; no stat races). */
function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|svelte)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

// Raw-UTC "today" fabrication: `new Date(...)` (with or without an offset)
// serialized through toISOString() and sliced to YYYY-MM-DD. Legitimate
// calendar arithmetic goes through addDaysToFiscalDate/nextMonthDate or a
// named Date variable, so anchoring on `new Date(` keeps this precise.
const RAW_UTC_TODAY_RE = /new Date\(.*\)\.toISOString\(\)\.slice\(0,\s*10\)/;

describe("SPA fiscal-date source guard", () => {
  test("no apps/app source fabricates a YYYY-MM-DD date from raw UTC", () => {
    // Same convention as documents-actions-dedupe/empty-list-state tests:
    // vitest runs with cwd = apps/app.
    const srcDir = join(process.cwd(), "src");
    const violations: string[] = [];
    for (const file of collectSourceFiles(srcDir)) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (RAW_UTC_TODAY_RE.test(line)) {
          violations.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
