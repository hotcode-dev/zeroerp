import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FiscalDateSchema, fiscalYearRange } from "@zeroerp/contracts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const ROUTE_FILES = [
  join(REPO_ROOT, "apps", "api", "src", "routes", "ledger.ts"),
  join(REPO_ROOT, "apps", "api", "src", "routes", "consolidation.ts"),
];

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

// The inlined fiscal-year range defaults: `${new Date().getUTCFullYear()}-01-01`
// and `${new Date().getUTCFullYear()}-12-31` — the pair repeated across the
// ledger and consolidation trial-balance / P&L route handlers.
const INLINE_YEAR_DEFAULT_RE = /getUTCFullYear\(\)\}-(01-01|12-31)/;

/** Recursively collect .ts source files under the API src tree (Dirent-based). */
function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.ts$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Guard for task zf-hdz-80e938b4: the Jan-1/Dec-31 fiscal-year range defaults
 * were inlined at 4 route sites (ledger /trial-balance + /pnl, consolidation
 * trial-balance + pnl). Everything is now single-sourced through
 * @zeroerp/contracts `fiscalYearRange` — Ponytail Rung 2. Re-inlining the
 * year-boundary template literals would silently reintroduce the duplication.
 */
describe("fiscal-year range defaults single source", () => {
  test("fiscalYearRange resolves explicit bounds and year-boundary defaults", () => {
    expect(fiscalYearRange("2026-03-01", "2026-05-31")).toEqual({
      fromDate: "2026-03-01",
      toDate: "2026-05-31",
    });
    const range = fiscalYearRange();
    const year = new Date().getUTCFullYear();
    expect(range.fromDate).toBe(`${year}-01-01`);
    expect(range.toDate).toBe(`${year}-12-31`);
    expect(FiscalDateSchema.safeParse(range.fromDate).success).toBe(true);
    expect(FiscalDateSchema.safeParse(range.toDate).success).toBe(true);
  });

  test("no API source file inlines the year-boundary range defaults anymore", () => {
    const violations: string[] = [];
    for (const file of collectSourceFiles(join(REPO_ROOT, "apps", "api", "src"))) {
      const lines = readSource(file).split("\n");
      lines.forEach((line, index) => {
        if (INLINE_YEAR_DEFAULT_RE.test(line)) {
          violations.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  test("both former inline route files delegate to fiscalYearRange (2 call sites each)", () => {
    for (const file of ROUTE_FILES) {
      const src = readSource(file);
      // One import + two call sites (trial-balance + P&L handlers).
      expect(src.match(/fiscalYearRange/g)?.length ?? 0).toBe(3);
      expect(src).toContain("@zeroerp/contracts");
    }
  });
});
