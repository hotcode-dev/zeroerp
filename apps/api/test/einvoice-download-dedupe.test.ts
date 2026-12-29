import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

// The e-invoice XML and PDF/A-3 download handlers were byte-identical except
// for the Content-Type header and the runtime fetch method; they were deduped
// onto one file-local helper, `sendEinvoiceFile` (zf-hdz-138c186a). These
// guards pin the deduped shape so the duplicated handler bodies cannot
// silently creep back in, and so the preserved security headers + error
// mapping stay inside the single shared helper.
describe("einvoice download dedupe — xml/pdfa3 routes share sendEinvoiceFile", () => {
  const docs = src("routes/documents.ts");

  test("both download routes stay registered with documents:read and delegate to the helper", () => {
    // WHY: the routes must not be dropped or downgraded to a weaker permission
    // while delegating; each registration passes its Content-Type + fetch method.
    expect(
      (docs.match(/app\.get\("\/:id\/einvoice\/xml", requirePermission\("documents:read"\)/g) ?? [])
        .length,
    ).toBe(1);
    expect(
      (
        docs.match(/app\.get\("\/:id\/einvoice\/pdfa3", requirePermission\("documents:read"\)/g) ??
        []
      ).length,
    ).toBe(1);
    expect(docs).toContain('sendEinvoiceFile(c, "application/xml; charset=utf-8"');
    expect(docs).toContain('sendEinvoiceFile(c, "application/pdf"');
  });

  test("the attachment Response + security headers are constructed exactly once", () => {
    // WHY: the whole point of the dedupe — one Response construction with the
    // nosniff/sandbox/Content-Disposition headers, shared by both routes.
    expect((docs.match(/new Response\(Buffer\.from\(bytes\)/g) ?? []).length).toBe(1);
    expect((docs.match(/"X-Content-Type-Options": "nosniff"/g) ?? []).length).toBe(1);
    expect((docs.match(/"Content-Security-Policy": "sandbox"/g) ?? []).length).toBe(1);
    expect((docs.match(/Content-Disposition/g) ?? []).length).toBe(1);
  });

  test("the runtime fetch methods are still wired through the helper thunks", () => {
    // WHY: dedupe must not drop either runtime call — each route keeps its own
    // getXmlBytes/getPdfA3Bytes invocation, passed as the fetchBytes thunk.
    expect((docs.match(/runtime\.einvoice\.getXmlBytes\(/g) ?? []).length).toBe(1);
    expect((docs.match(/runtime\.einvoice\.getPdfA3Bytes\(/g) ?? []).length).toBe(1);
  });

  test("the helper keeps the single mapped-error catch (no bare re-throw)", () => {
    // WHY: the EInvoiceServiceError -> c.json(code, message, httpStatus)
    // mapping lives once in the helper; a bare `catch (err) { throw err; }`
    // regression would fail the sibling noop-catch-removal guards.
    const helper = docs.slice(
      docs.indexOf("async function sendEinvoiceFile("),
      docs.indexOf("export function createDocumentRoutes("),
    );
    expect((helper.match(/err instanceof EInvoiceServiceError/g) ?? []).length).toBe(1);
    expect(/catch \(err\) \{\s*throw err;\s*\}/.test(helper)).toBe(false);
  });
});
