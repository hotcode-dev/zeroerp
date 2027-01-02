import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inlinePdfResponse, safeFilename } from "../src/middleware/pdf-response.ts";

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

function countMatches(haystack: string, re: RegExp): number {
  return (haystack.match(re) ?? []).length;
}

// The inline-PDF delivery Response + the [A-Za-z0-9._-] filename-sanitization
// regex were duplicated across procurement.ts (4x), quotations.ts and
// reports.ts; they were consolidated onto the shared helpers `safeFilename` +
// `inlinePdfResponse` in middleware/pdf-response.ts (Ponytail Rung 2). The
// unit suite below pins the helper contract; the source pins lock the deduped
// shape so the inlined blocks cannot silently creep back into the routes.
describe("pdf-response helper — unit contract", () => {
  test("safeFilename keeps [A-Za-z0-9._-] and maps every other character to _", () => {
    // System-generated document numbers are already in the safe set.
    expect(safeFilename("PO-202612.0001_rev2.pdf")).toBe("PO-202612.0001_rev2.pdf");
    expect(safeFilename("QT-AI-AB12CD34.pdf")).toBe("QT-AI-AB12CD34.pdf");
    // Unsafe characters (spaces, separators, quotes, control chars) -> "_".
    expect(safeFilename('a b"c\\d\te.pdf')).toBe("a_b_c_d_e.pdf");
    expect(safeFilename("/")).toBe("_");
    expect(safeFilename("")).toBe("");
  });

  test("safeFilename strips non-ASCII (e.g. Thai) characters and is idempotent", () => {
    const once = safeFilename("ใบวางบิล.pdf");
    // WHY: the sanitizer's output must itself be safe — re-sanitizing is a
    // no-op, so double application at any call site cannot drift.
    expect(once).toMatch(/^[A-Za-z0-9._-]+\.pdf$/);
    expect(safeFilename(once)).toBe(once);
  });

  test("inlinePdfResponse builds the canonical 200 inline PDF response", async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]); // "%PDF-1.7"
    const res = inlinePdfResponse(bytes, "PO-202612 0001/rev 2.pdf");
    expect(res.status).toBe(200);
    // WHY: HTTP header names are case-insensitive — the helper's canonical
    // mixed-case keys are wire-equivalent to reports.ts' old lowercase keys.
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe(
      'inline; filename="PO-202612_0001_rev_2.pdf"',
    );
    expect(res.headers.get("Cache-Control")).toBeNull();
    // Body bytes round-trip unchanged (the %PDF magic survives delivery).
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body).toEqual(bytes);
    expect(Buffer.from(body.subarray(0, 5)).toString("ascii")).toBe("%PDF-");
  });

  test("inlinePdfResponse sanitizes the filename internally (single source)", () => {
    // WHY: callers pass raw document numbers; sanitization must not be
    // forgettable at any call site.
    const res = inlinePdfResponse(new Uint8Array(), 'a b"c\\d.pdf');
    expect(res.headers.get("content-disposition")).toBe('inline; filename="a_b_c_d.pdf"');
  });

  test("inlinePdfResponse adds Cache-Control only when requested (quotations no-store)", () => {
    const withNoStore = inlinePdfResponse(new Uint8Array(), "Q-1.pdf", {
      cacheControl: "no-store",
    });
    expect(withNoStore.headers.get("cache-control")).toBe("no-store");
    expect(inlinePdfResponse(new Uint8Array(), "Q-1.pdf").headers.get("cache-control")).toBeNull();
    expect(
      inlinePdfResponse(new Uint8Array(), "Q-1.pdf", {}).headers.get("cache-control"),
    ).toBeNull();
  });
});

describe("inline-PDF delivery dedupe — route source shape", () => {
  test("the helper module is the single source of the sanitization regex", () => {
    const helper = src("middleware/pdf-response.ts");
    expect(countMatches(helper, /\[\^a-zA-Z0-9\._-\]/g)).toBe(1);
    expect(countMatches(helper, /"Cache-Control"/g)).toBe(1);
    expect(countMatches(helper, /new Response\(/g)).toBe(1);
  });

  test("procurement.ts: both PDF routes + both email routes use the shared helpers", () => {
    const source = src("routes/procurement.ts");
    // WHY: the four inlined sanitize/Response blocks must stay gone; the two
    // GET .../pdf routes answer through inlinePdfResponse, the two POST
    // .../email routes sanitize attachment filenames through safeFilename.
    expect(countMatches(source, /replace\(\/\[\^a-zA-Z0-9\._-\]\/g/g)).toBe(0);
    expect(countMatches(source, /new Response\(pdfBytes\.buffer/g)).toBe(0);
    expect(countMatches(source, /\binlinePdfResponse\(pdfBytes,/g)).toBe(2);
    expect(countMatches(source, /\bsafeFilename\(/g)).toBe(2);
    expect(countMatches(source, /attachments: \[\{ filename, content: pdfBytes/g)).toBe(2);
    expect(source).toContain('from "../middleware/pdf-response.ts"');
  });

  test("quotations.ts: the PDF route delegates with its no-store cache contract", () => {
    const source = src("routes/quotations.ts");
    // WHY: the route keeps Cache-Control: no-store — it must survive as the
    // helper option, not as a re-inlined header literal.
    expect(countMatches(source, /\binlinePdfResponse\(/g)).toBe(1);
    expect(source).toContain('{ cacheControl: "no-store" }');
    expect(countMatches(source, /new Response\(Buffer\.from\(pdfBytes\)/g)).toBe(0);
    expect(countMatches(source, /"Cache-Control"/g)).toBe(0);
    expect(source).toContain('from "../middleware/pdf-response.ts"');
  });

  test("reports.ts: the render-path response delegates; the cached-stream branch stays separate", () => {
    const source = src("routes/reports.ts");
    // WHY: the on-demand render path answers through the helper; the cached
    // blob-stream branch (ReadableStream body, different shape) is deliberately
    // out of scope and keeps its own lowercase-key inline Response, and the
    // four `attachment;` download routes keep their own contract entirely.
    expect(
      countMatches(source, /inlinePdfResponse\(pdfBytes, `\$\{loaded\.docNumber\}\.pdf`\)/g),
    ).toBe(1);
    expect(countMatches(source, /new Response\(Buffer\.from\(pdfBytes\)/g)).toBe(0);
    expect(countMatches(source, /"content-disposition": `inline; filename=/g)).toBe(1);
    expect(countMatches(source, /"content-disposition": `attachment; filename=/g)).toBe(4);
    expect(source).toContain('from "../middleware/pdf-response.ts"');
  });
});
