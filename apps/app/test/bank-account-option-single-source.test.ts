import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { BankAccountOption } from "../src/lib/api/bank-accounts.ts";

// The GET /api/v1/bank-accounts row projection was hand-declared as a
// byte-identical interface in two route files (settlements/+page.svelte and
// drafts/[id]/+page.svelte). Both now import the canonical `BankAccountOption`
// from lib/api/bank-accounts.ts. These guards mirror
// account-option-single-source.test.ts: the type-level pin fails
// `bun run typecheck` the moment the canonical shape drifts, and the source
// scans fail `bun run test:app` the moment a hand-maintained copy re-enters
// apps/app/src or a consumer route drops the canonical import.

type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T
// to satisfy `extends true`, so a `false` result fails with TS2344.
type Assert<T extends true> = T;

type CanonicalRow = {
  id: string;
  name: string;
  currency: string;
  glAccountId: string;
  glAccountCode: string;
  isActive: boolean;
};

// Canonical-side pin: the shared row type must stay exactly the API row
// projection — a field rename/addition/removal breaks typecheck here.
type _GuardCanonicalRow = Assert<Equals<BankAccountOption, CanonicalRow>>;

/** Recursively collect .ts/.svelte source files (same convention as fiscal-today.test.ts). */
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

describe("BankAccountOption single-source guards", () => {
  test("the bank-account row interface is declared exactly once, in lib/api/bank-accounts.ts", () => {
    const canonicalFile = join(process.cwd(), "src", "lib", "api", "bank-accounts.ts");
    // Same convention as the account-option guard: only bare
    // `interface BankAccountOption {` declarations outside the canonical file
    // count as drift.
    const srcDir = join(process.cwd(), "src");
    const violations: string[] = [];
    for (const file of collectSourceFiles(srcDir)) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (/\binterface\s+BankAccountOption\s*\{/.test(line) && file !== canonicalFile) {
          violations.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  test("settlements and drafts routes consume the canonical import", () => {
    const importLine = 'import type { BankAccountOption } from "#lib/api/bank-accounts.ts";';
    const routes = [
      join("src", "routes", "settlements", "+page.svelte"),
      join("src", "routes", "drafts", "[id]", "+page.svelte"),
    ];
    for (const route of routes) {
      const source = readFileSync(join(process.cwd(), route), "utf8");
      expect(source).toContain(importLine);
    }
  });
});
