import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DRAFTS_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "drafts.ts");
const LEDGER_SOURCE = join(REPO_ROOT, "apps", "api", "src", "routes", "ledger.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

/**
 * Guard for task zf-hdz-e079faf1: two verified cleanups must stay applied.
 *
 * 1. `CoreDraftKinds` was dead code (word-boundary scan over all 587
 *    production + test .ts/.svelte files found the symbol only at its own
 *    definition line; unused since the initial commit). The schema actually
 *    consumed is `DraftKindSchema`. @zeroerp/contracts has zero in-repo
 *    consumers, so removal is safe (Ponytail Rung 1: YAGNI).
 * 2. `isValidIsoCalendarDate` re-implemented the calendar-validity refine of
 *    `FiscalDateSchema` (identical YYYY-MM-DD UTC round-trip). The single
 *    call site (GET /fx-rates/quote) now delegates to
 *    `FiscalDateSchema.safeParse` (Ponytail Rung 2: reuse). The route's query
 *    schema still enforces the YYYY-MM-DD shape via its own regex.
 */
describe("dead CoreDraftKinds export stays removed (zf-hdz-e079faf1)", () => {
  test("drafts.ts does not declare CoreDraftKinds (zero references repo-wide)", () => {
    const src = readSource(DRAFTS_SOURCE);
    expect(src, "the uncalled export was verified dead; do not reintroduce it").not.toContain(
      "CoreDraftKinds",
    );
  });

  test("drafts.ts keeps the consumed DraftKind/DraftStatus exports (no over-broad delete)", () => {
    const src = readSource(DRAFTS_SOURCE);
    expect(src).toContain("export const DraftKindSchema = z");
    expect(src).toContain("export const DraftStatusSchema = z");
  });
});

describe("ledger FX-quote date validation stays deduped onto FiscalDateSchema (zf-hdz-e079faf1)", () => {
  test("ledger.ts neither declares nor calls isValidIsoCalendarDate", () => {
    const src = readSource(LEDGER_SOURCE);
    expect(
      src,
      "the duplicated calendar helper was verified dead; do not reintroduce it",
    ).not.toContain("isValidIsoCalendarDate");
  });

  test("the quote route delegates calendar validity to FiscalDateSchema.safeParse", () => {
    const src = readSource(LEDGER_SOURCE);
    expect(src).toContain("FiscalDateSchema.safeParse(date).success");
    // The canonical schema stays imported from @zeroerp/contracts.
    expect(src).toContain("FiscalDateSchema,");
  });

  test("kept adjacent structure survives (guards against over-broad delete)", () => {
    const src = readSource(LEDGER_SOURCE);
    // The route query schema's shape guard and the bounds helper are untouched.
    expect(src).toContain("/^\\d{4}-\\d{2}-\\d{2}$/");
    expect(src).toContain("function getBangkokDateBounds()");
  });
});
