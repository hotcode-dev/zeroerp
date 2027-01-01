import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const TX_SOURCE = join(REPO_ROOT, "packages", "db", "src", "tx.ts");
const PROCUREMENT_ORCHESTRATOR = join(
  REPO_ROOT,
  "packages",
  "runtime",
  "src",
  "procurement.orchestrator.ts",
);
const POSTING_ORCHESTRATOR = join(
  REPO_ROOT,
  "packages",
  "runtime",
  "src",
  "posting.orchestrator.ts",
);
const EINVOICE_SERVICE = join(REPO_ROOT, "packages", "runtime", "src", "einvoice.service.ts");
const CUTOVER_SERVICE = join(REPO_ROOT, "packages", "core", "src", "cutover.service.ts");
const PDF_CONTEXT = join(REPO_ROOT, "apps", "api", "src", "services", "pdf-context.ts");
const PROCUREMENT_PDF = join(
  REPO_ROOT,
  "apps",
  "api",
  "src",
  "services",
  "procurement-pdf.service.ts",
);
const QUOTATION_PDF = join(REPO_ROOT, "apps", "api", "src", "services", "quotation-pdf.service.ts");
const STATUTORY_PDF = join(REPO_ROOT, "apps", "api", "src", "services", "statutory-pdf.service.ts");
const ENTITIES_ROUTE = join(REPO_ROOT, "apps", "api", "src", "routes", "entities.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-c402c373: the 5-line "fetch sys.entities row by PK,
 * throw if missing" block was repeated 7x across runtime/core/api (plus two
 * unshared local helpers: getEntityOrThrow and fetchEntity). All sites now
 * route through the single @zeroerp/db fetchEntityRowById helper (Ponytail
 * Rung 2: codebase reuse).
 *
 * Re-inlining the block at any former site, or reviving a local helper, would
 * silently drift the fetch-or-throw semantics apart again. The shared helper
 * must own the query shape exactly once, every former site must delegate to
 * it, and the intentionally out-of-scope nullable executeTakeFirst branch in
 * the entities update route must keep its own semantics.
 */
describe("fetchEntityRowById single source of truth (zf-hdz-c402c373)", () => {
  test("shared helper declared exactly once in @zeroerp/db and owns the query shape", () => {
    const src = readSource(TX_SOURCE);
    expect(countLiteral(src, "export async function fetchEntityRowById(")).toBe(1);
    expect(countLiteral(src, '.selectFrom("sys.entities")')).toBe(1);
    expect(src).toContain(".selectAll()");
    expect(src).toContain('.where("id", "=", entityId)');
    expect(src).toContain(".executeTakeFirstOrThrow()");
  });

  test("runtime orchestrators delegate; no re-inlined blocks or local helpers", () => {
    const procurement = readSource(PROCUREMENT_ORCHESTRATOR);
    // Local helper deleted; 4 former call sites delegate (declaration-free count).
    expect(countLiteral(procurement, "getEntityOrThrow")).toBe(0);
    expect(countLiteral(procurement, "fetchEntityRowById(")).toBe(4);
    expect(countLiteral(procurement, '.selectFrom("sys.entities")')).toBe(0);

    const posting = readSource(POSTING_ORCHESTRATOR);
    // 2 former inline sites delegate; the out-of-scope column-selecting
    // resolveEntityAndFxPreTx select (different shape) stays inline.
    expect(countLiteral(posting, "fetchEntityRowById(")).toBe(2);
    expect(countLiteral(posting, '.selectFrom("sys.entities")')).toBe(1);

    const einvoice = readSource(EINVOICE_SERVICE);
    expect(countLiteral(einvoice, "fetchEntityRowById(")).toBe(1);
    expect(countLiteral(einvoice, '.selectFrom("sys.entities")')).toBe(0);
  });

  test("core cutover delegates; no re-inlined block", () => {
    const cutover = readSource(CUTOVER_SERVICE);
    expect(countLiteral(cutover, "fetchEntityRowById(")).toBe(1);
    expect(countLiteral(cutover, '.selectFrom("sys.entities")')).toBe(0);
  });

  test("api PDF services delegate; local fetchEntity helper deleted", () => {
    const pdfContext = readSource(PDF_CONTEXT);
    // "fetchEntity(" matches only the deleted local helper, never the
    // fetchEntityRowById( delegation form.
    expect(countLiteral(pdfContext, "fetchEntity(")).toBe(0);
    expect(countLiteral(pdfContext, '.selectFrom("sys.entities")')).toBe(0);

    const procurementPdf = readSource(PROCUREMENT_PDF);
    expect(countLiteral(procurementPdf, "fetchEntity(")).toBe(0);
    expect(countLiteral(procurementPdf, "fetchEntityRowById(")).toBe(2);
    expect(procurementPdf).toContain(
      'import { fetchEntityRowById, runInOrgTx } from "@zeroerp/db"',
    );
    expect(countLiteral(procurementPdf, '.selectFrom("sys.entities")')).toBe(0);

    const quotationPdf = readSource(QUOTATION_PDF);
    expect(countLiteral(quotationPdf, "fetchEntity(")).toBe(0);
    expect(countLiteral(quotationPdf, "fetchEntityRowById(")).toBe(1);
    expect(quotationPdf).toContain('import { fetchEntityRowById, runInOrgTx } from "@zeroerp/db"');
    expect(countLiteral(quotationPdf, '.selectFrom("sys.entities")')).toBe(0);

    const statutoryPdf = readSource(STATUTORY_PDF);
    expect(countLiteral(statutoryPdf, "fetchEntity(")).toBe(0);
    expect(countLiteral(statutoryPdf, "fetchEntityRowById(")).toBe(1);
    expect(statutoryPdf).toContain(
      'import { fetchEntityRowById, runInOrgTx, type ZeroErpKysely } from "@zeroerp/db"',
    );
    expect(countLiteral(statutoryPdf, '.selectFrom("sys.entities")')).toBe(0);
  });

  test("entities route keeps its intentionally out-of-scope nullable fetch", () => {
    const route = readSource(ENTITIES_ROUTE);
    // The update-or-fetch branch uses nullable executeTakeFirst() + its own 404;
    // it must NOT be rewired to the throw-on-missing helper.
    expect(countLiteral(route, "fetchEntityRowById")).toBe(0);
    expect(route).toContain('.selectFrom("sys.entities")');
    expect(route).toContain(".executeTakeFirst()");
  });
});
