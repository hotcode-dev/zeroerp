import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { AccountOption } from "../src/lib/api/accounts.ts";

// The /api/v1/ledger/accounts row shape used to be hand-declared at 8 sites
// (api/documents.ts, ManualJournalDialog, quotations/types.ts, purchase-orders,
// drafts/[id], items, reconciliation, AccountSelectOptions) plus the ledger
// page's AccountRow variant. All of them now import the canonical
// `AccountOption` from lib/api/accounts.ts. These guards mirror the
// fiscal-today source-guard convention: the type-level pins fail
// `bun run typecheck` the moment the canonical shape drifts, and the source
// scans fail `bun run test:app` the moment a hand-maintained copy or a
// legacy-named declaration re-enters apps/app/src.

type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T
// to satisfy `extends true`, so a `false` result fails with TS2344.
type Assert<T extends true> = T;

type CanonicalRow = {
  id: string;
  code: string;
  name_en: string;
  account_type: string;
  is_active: boolean;
};

type LoadDocumentFormRefs = Awaited<
  ReturnType<typeof import("../src/lib/api/documents.ts").loadDocumentFormRefs>
>;

// Canonical-side pin: the shared row type must stay exactly the API row
// projection — a field rename/addition/removal breaks typecheck here.
type _GuardCanonicalRow = Assert<Equals<AccountOption, CanonicalRow>>;

// Consumer-side pin: the documents bootstrap must hand back canonical rows,
// not a re-declared look-alike with a drifted shape.
type _GuardDocsBootstrap = Assert<Equals<LoadDocumentFormRefs["accounts"], AccountOption[]>>;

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

function sourceViolations(match: (line: string, file: string) => boolean): string[] {
  // Same convention as the fiscal-today guard: vitest runs with cwd = apps/app.
  const srcDir = join(process.cwd(), "src");
  const violations: string[] = [];
  for (const file of collectSourceFiles(srcDir)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (match(line, file)) {
        violations.push(`${file}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  return violations;
}

describe("AccountOption single-source guards", () => {
  test("the account-row interface is declared exactly once, in lib/api/accounts.ts", () => {
    const canonicalFile = join(process.cwd(), "src", "lib", "api", "accounts.ts");
    // `interface AccountRow extends AccountOption` on the ledger page is the
    // sanctioned extension point (it adds name_local), so only bare
    // `interface AccountOption {` declarations outside the canonical file
    // count as drift.
    const violations = sourceViolations(
      (line, file) => /\binterface\s+AccountOption\s*\{/.test(line) && file !== canonicalFile,
    );
    expect(violations).toEqual([]);
  });

  test("no legacy per-site account-row declarations re-enter the app source", () => {
    const violations = sourceViolations((line) =>
      /\binterface\s+(DocumentAccountOption|JournalAccountOption|QuotationAccountOption)\b/.test(
        line,
      ),
    );
    expect(violations).toEqual([]);
  });
});
