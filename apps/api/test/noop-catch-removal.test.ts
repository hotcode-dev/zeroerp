import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

// A bare `catch (err) { throw err; }` only re-throws what it caught — dead
// code (Biome lint/complexity/noUselessCatch). The 6 such wrappers were removed
// from the documents/ledger routes; these guards pin the file state so they
// cannot silently creep back in.
const NOOP_CATCH_RE = /catch \(err\) \{\s*throw err;\s*\}/g;

describe("no-op catch removal — documents/ledger routes carry no bare re-throw wrappers", () => {
  const routeFiles = ["routes/documents.ts", "routes/ledger.ts"] as const;

  test("no bare catch(err){throw err} wrappers remain in either route file", () => {
    // WHY: the 6 no-op wrappers were deleted as dead code; this locks the
    // removal against silent reintroduction (drift hazard).
    for (const rel of routeFiles) {
      expect((src(rel).match(NOOP_CATCH_RE) ?? []).length).toBe(0);
    }
  });

  test("the mapped-error catches that legitimately re-throw are kept", () => {
    // WHY: out-of-scope guard — these catches perform real `err instanceof`
    // mapping before re-throwing; an over-broad delete must fail the suite.
    // Count is 2 (not 3) since the einvoice xml/pdfa3 download handlers were
    // deduped onto the shared sendEinvoiceFile helper (zf-hdz-138c186a), which
    // carries one mapping for both routes; the POST /:id/einvoice route keeps
    // its own.
    expect(
      (src("routes/documents.ts").match(/err instanceof EInvoiceServiceError/g) ?? []).length,
    ).toBe(2);
    expect((src("routes/ledger.ts").match(/err instanceof LedgerDomainError/g) ?? []).length).toBe(
      3,
    );
  });

  test("the unwrapped handlers are still wired to their orchestrator/service calls", () => {
    // WHY: unwrapping must not drop the handler body — the calls that were
    // inside the removed try blocks must still be present and reachable.
    const docs = src("routes/documents.ts");
    expect(docs).toContain("runtime.orchestrator.editAndCorrectDocument(");
    expect(docs).toContain("runtime.orchestrator.voidDocument(");
    expect(docs).toContain("runtime.documents.attachVendorTaxInvoice(");
    expect((docs.match(/app\.post\("\/:id\/credit-note"/g) ?? []).length).toBe(1);

    const ledger = src("routes/ledger.ts");
    expect(ledger).toContain("app.openapi(fxQuoteRoute");
    expect(ledger).toContain('sourceType: "ManualJournalPosted"');
  });
});
