import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FiscalDateSchema, fiscalPeriodEnd, lastDayOfMonth } from "@zeroerp/contracts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PRIMITIVES_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "primitives.ts");
const DIALOG_SOURCE = join(
  REPO_ROOT,
  "apps",
  "app",
  "src",
  "lib",
  "components",
  "LedgerAdminDialogs.svelte",
);

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

// Inline last-day-of-month fabrication: `Date.UTC(<args>, 0)).getUTCDate()` —
// the exact expression that was repeated in db/runtime/core/api and (as a
// hardcoded `-28`) in the SPA New Period dialog.
const INLINE_LAST_DAY_RE = /Date\.UTC\([^()]*,\s*0\)\)\.getUTCDate\(\)/;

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

// All packages + apps src trees (missing dirs skipped).
function collectSrcFiles(): string[] {
  const out: string[] = [];
  for (const top of ["packages", "apps"]) {
    const base = join(REPO_ROOT, top);
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const srcDir = join(base, entry.name, "src");
      try {
        out.push(...collectSourceFiles(srcDir));
      } catch {
        // No src/ under this workspace package — skip.
      }
    }
  }
  return out;
}

/**
 * Guard for task zf-hdz-2dc9bdeb: the last-day-of-month math
 * (`new Date(Date.UTC(year, month, 0)).getUTCDate()`) was duplicated in
 * packages/db bootstrap, packages/runtime fx-resolver, packages/core
 * procurement and apps/api ledger — while the SPA New Period dialog hardcoded
 * `-28`, leaving days 29–31 of 30/31-day months (and Feb 29 in leap years)
 * outside any fiscal period and corrupting period close/lock + FX period-end
 * resolution. Everything is now single-sourced through @zeroerp/contracts
 * (`lastDayOfMonth` / `fiscalPeriodEnd`) — Ponytail Rung 2. Re-inlining the
 * math or the `-28` default would silently reintroduce the divergence.
 */
describe("fiscal period end-date single source", () => {
  test("fiscalPeriodEnd returns the true last day (31-day, 30-day, leap/non-leap Feb)", () => {
    expect(fiscalPeriodEnd("2026-01")).toBe("2026-01-31"); // 31-day month
    expect(fiscalPeriodEnd("2026-04")).toBe("2026-04-30"); // 30-day month
    expect(fiscalPeriodEnd("2024-02")).toBe("2024-02-29"); // leap February
    expect(fiscalPeriodEnd("2026-02")).toBe("2026-02-28"); // non-leap February
    expect(lastDayOfMonth(2000, 2)).toBe(29); // 400-year rule
    expect(lastDayOfMonth(2100, 2)).toBe(28); // 100-year rule
    for (const ym of ["2026-01", "2026-04", "2024-02", "2026-02", "2026-12"]) {
      expect(FiscalDateSchema.safeParse(fiscalPeriodEnd(ym)).success).toBe(true);
    }
  });

  test("no src file outside the canonical helper inlines last-day-of-month math", () => {
    const violations: string[] = [];
    for (const file of collectSrcFiles()) {
      if (file === PRIMITIVES_SOURCE) continue; // canonical helper lives here
      const lines = readSource(file).split("\n");
      lines.forEach((line, index) => {
        if (INLINE_LAST_DAY_RE.test(line)) {
          violations.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  test("the New Period dialog defaults endDate via fiscalPeriodEnd (no -28 hardcode)", () => {
    const src = readSource(DIALOG_SOURCE);
    expect(src).toContain("endDate = fiscalPeriodEnd(ym);");
    // The old hardcode `endDate = `${ym}-28`;` left 29–31 unperioded; the
    // substring "-28" must never reappear in this component.
    expect(src).not.toContain("-28");
  });

  test("every former inline last-day site imports the canonical helper", () => {
    const sites: Array<[string, string]> = [
      [join(REPO_ROOT, "packages", "db", "src", "bootstrap.ts"), "fiscalPeriodEnd"],
      [join(REPO_ROOT, "packages", "runtime", "src", "fx-resolver.service.ts"), "fiscalPeriodEnd"],
      [join(REPO_ROOT, "packages", "core", "src", "procurement.service.ts"), "fiscalPeriodEnd"],
      [join(REPO_ROOT, "apps", "api", "src", "routes", "ledger.ts"), "lastDayOfMonth"],
      [DIALOG_SOURCE, "fiscalPeriodEnd"],
    ];
    for (const [file, helper] of sites) {
      const src = readSource(file);
      expect(src).toContain(helper);
      expect(src).toContain("@zeroerp/contracts");
    }
  });
});
