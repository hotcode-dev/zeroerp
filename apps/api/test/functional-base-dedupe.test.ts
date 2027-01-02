import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Source-inspection regression guards for the functional-currency base math +
// issuer-snapshot JSONB parse-guard dedupe (Ponytail Rung 2/3). The identical
// 4-line Decimal chain (grandTotalTx × fxRate, HALF_UP to the entity's
// functional-currency scale) was inlined 3x — the approve-draft and Edit &
// Correct replacement writes in packages/runtime/src/posting.orchestrator.ts
// and the credit-note route in apps/api/src/routes/documents.ts — and the
// inline `typeof X.issuer_snapshot_jsonb === "string" ? JSON.parse(X) : X`
// guard 3x across the same two files. Both now delegate to the single
// sources: computeFunctionalBase (packages/core/src/decimal-utils.ts) and
// parseJsonObject (packages/runtime/src/json-utils.ts, already used on the
// same NOT NULL app-written column by statutory-pdf.service.ts). These pins
// lock the deduped shape so the inline duplicates cannot silently creep back,
// and guard the out-of-scope stringify site in documents.service.ts.
const DOC_SRC = readFileSync(new URL("../src/routes/documents.ts", import.meta.url), "utf8");
const ORCH_SRC = readFileSync(
  new URL("../../../packages/runtime/src/posting.orchestrator.ts", import.meta.url),
  "utf8",
);
const DOC_SVC_SRC = readFileSync(
  new URL("../../../packages/core/src/documents.service.ts", import.meta.url),
  "utf8",
);

const countOf = (src: string, needle: string): number => src.split(needle).length - 1;

describe("functional-base + issuer-snapshot dedupe guards (single source)", () => {
  test("the inline 4-line Decimal chain is gone from both refactored files", () => {
    expect(countOf(DOC_SRC, "const grandBase = new Decimal")).toBe(0);
    expect(countOf(ORCH_SRC, "const grandBase = new Decimal")).toBe(0);
  });

  test("computeFunctionalBase is the single source: 1 credit-note site + 2 orchestrator sites", () => {
    expect(countOf(DOC_SRC, "const grandBase = computeFunctionalBase(")).toBe(1);
    expect(countOf(ORCH_SRC, "const grandBase = computeFunctionalBase(")).toBe(2);
  });

  test("both refactored files import the helper from @zeroerp/core", () => {
    const coreImport = /import\s*{[^}]*\bcomputeFunctionalBase\b[^}]*}\s*from\s*"@zeroerp\/core"/;
    expect(coreImport.test(DOC_SRC)).toBe(true);
    expect(coreImport.test(ORCH_SRC)).toBe(true);
  });

  test("the inline issuer-snapshot parse guards are gone; parseJsonObject is the single source", () => {
    expect(countOf(DOC_SRC, 'issuer_snapshot_jsonb === "string"')).toBe(0);
    expect(countOf(ORCH_SRC, 'issuer_snapshot_jsonb === "string"')).toBe(0);
    // Credit-note route: createPostedDocument write + issueTaxDocument write.
    expect(countOf(DOC_SRC, "parseJsonObject(parent.issuer_snapshot_jsonb)")).toBe(2);
    // Edit & Correct replacement write.
    expect(countOf(ORCH_SRC, "parseJsonObject(origDoc.issuer_snapshot_jsonb)")).toBe(1);
    expect(
      /import\s*{[^}]*\bparseJsonObject\b[^}]*}\s*from\s*"@zeroerp\/runtime"/.test(DOC_SRC),
    ).toBe(true);
    expect(
      /import\s*{[^}]*\bparseJsonObject\b[^}]*}\s*from\s*"\.\/json-utils\.ts"/.test(ORCH_SRC),
    ).toBe(true);
  });

  test("out-of-scope: documents.service.ts keeps its stringify guard for the tax_documents INSERT", () => {
    // attachVendorTaxInvoice re-serializes the column for the
    // ops.tax_documents INSERT (object-or-string -> string) — a different
    // shape from the parse guards; an over-broad dedupe must fail the suite.
    expect(countOf(DOC_SVC_SRC, 'typeof doc.issuer_snapshot_jsonb === "string"')).toBe(1);
  });
});
