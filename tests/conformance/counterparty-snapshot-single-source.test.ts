import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCounterpartySnapshot } from "@zeroerp/core";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DOCUMENTS_ROUTE_SOURCE = join(REPO_ROOT, "apps", "api", "src", "routes", "documents.ts");
const POSTING_ORCHESTRATOR_SOURCE = join(
  REPO_ROOT,
  "packages",
  "runtime",
  "src",
  "posting.orchestrator.ts",
);
const CORE_DOCUMENTS_SERVICE_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "documents.service.ts",
);

// The inlined conditional-spread shape: `name: contact.name` plus optional
// taxId/branch spreads off contact.tax_id / contact.sub_unit_code — the
// byte-identical block repeated across the three former construction sites.
const INLINE_SNAPSHOT_RE = /taxId: contact\.tax_id/;

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-1190bb38: the 5-line counterpartySnapshot object
 * literal — built from a contact row's name / tax_id / sub_unit_code — was
 * inlined at three sites: the credit-note handler in the documents route,
 * and the posted + reversal/replacement document writes in the posting
 * orchestrator. All three now delegate to the canonical
 * buildCounterpartySnapshot helper in packages/core/documents.service.ts
 * (Ponytail Rung 2). Re-inlining the conditional spreads would silently
 * re-diverge the snapshot semantics from the nullable ops.contacts columns
 * (tax_id / sub_unit_code, both `string | null`).
 */
describe("counterparty snapshot single source (zf-hdz-1190bb38)", () => {
  test("buildCounterpartySnapshot includes taxId/branch when columns are present", () => {
    const snapshot = buildCounterpartySnapshot({
      name: "Acme co., ltd.",
      tax_id: "0107536000123",
      sub_unit_code: "00101",
    });
    expect(snapshot).toEqual({
      name: "Acme co., ltd.",
      taxId: "0107536000123",
      branch: "00101",
    });
  });

  test("buildCounterpartySnapshot omits taxId/branch for null columns", () => {
    const snapshot = buildCounterpartySnapshot({
      name: "Individual contact",
      tax_id: null,
      sub_unit_code: null,
    });
    expect(snapshot).toEqual({ name: "Individual contact" });
    expect(Object.hasOwn(snapshot, "taxId")).toBe(false);
    expect(Object.hasOwn(snapshot, "branch")).toBe(false);
  });

  test("buildCounterpartySnapshot omits empty-string columns (falsy, matching the inline semantics)", () => {
    const snapshot = buildCounterpartySnapshot({
      name: "No-tax contact",
      tax_id: "",
      sub_unit_code: "",
    });
    expect(snapshot).toEqual({ name: "No-tax contact" });
    expect(Object.hasOwn(snapshot, "taxId")).toBe(false);
    expect(Object.hasOwn(snapshot, "branch")).toBe(false);
  });

  test("canonical helper is single-sourced in core documents.service.ts", () => {
    const src = readSource(CORE_DOCUMENTS_SERVICE_SOURCE);
    expect(src).toContain("export function buildCounterpartySnapshot(");
  });

  test("former inline route + orchestrator sites delegate; the inline block is gone", () => {
    const documentsRoute = readSource(DOCUMENTS_ROUTE_SOURCE);
    const orchestrator = readSource(POSTING_ORCHESTRATOR_SOURCE);
    for (const [path, src] of [
      [DOCUMENTS_ROUTE_SOURCE, documentsRoute],
      [POSTING_ORCHESTRATOR_SOURCE, orchestrator],
    ] as const) {
      expect(src, `${path}: inline snapshot block was deleted; do not reintroduce it`).not.toMatch(
        INLINE_SNAPSHOT_RE,
      );
      expect(src, `${path}: do not reintroduce the inline object literal`).not.toContain(
        "counterpartySnapshot: {",
      );
    }
    // One import + one call site in the documents route; one import +
    // two call sites (posted + reversal/replacement) in the orchestrator.
    expect(countLiteral(documentsRoute, "buildCounterpartySnapshot")).toBe(2);
    expect(countLiteral(orchestrator, "buildCounterpartySnapshot")).toBe(3);
  });
});
