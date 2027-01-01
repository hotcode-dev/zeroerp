import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVICE_DIR = join(REPO_ROOT, "packages", "runtime", "src");

const COCKPIT_SOURCE = join(SERVICE_DIR, "close-cockpit.service.ts");
const EINVOICE_SOURCE = join(SERVICE_DIR, "einvoice.service.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

// Slice the text following a start marker up to (not including) the first
// occurrence of the end marker. Used to pin a declaration's exact body.
function sliceAfter(src: string, startMarker: string, endMarker: string): string {
  const start = src.indexOf(startMarker);
  if (start === -1) throw new Error(`start marker not found: ${startMarker}`);
  const rest = src.slice(start + startMarker.length);
  const end = rest.indexOf(endMarker);
  if (end === -1) throw new Error(`end marker not found: ${endMarker}`);
  return rest.slice(0, end);
}

/**
 * Guard for task zf-hdz-ffb684a5 (Ponytail Rung 2: code reuse), two sites:
 *
 * 1. close-cockpit.service.ts — the byte-identical 8-line zero-initialized
 *    aging-bucket accumulator literals (arAcc/apAcc) were extracted onto the
 *    file-local newAgingBuckets() factory next to daysOverdue.
 * 2. einvoice.service.ts — the identical 8-column submission field set shared
 *    by the regenerate update .set() and the create insert .values() was
 *    extracted onto the submissionColumns const, so the update and insert
 *    paths cannot drift apart on the submission column set.
 *
 * Re-inlining either literal/column set at a call site would silently drift
 * the paths apart again; the counts below fail the suite if that happens.
 */
describe("close-cockpit aging-bucket accumulator factory (zf-hdz-ffb684a5)", () => {
  const src = readSource(COCKPIT_SOURCE);

  test("newAgingBuckets declared once; both AR/AP accumulators built from it", () => {
    expect(countLiteral(src, "function newAgingBuckets(")).toBe(1);
    expect(countLiteral(src, "const arAcc = newAgingBuckets();")).toBe(1);
    expect(countLiteral(src, "const apAcc = newAgingBuckets();")).toBe(1);
  });

  test("factory owns every zero-initialized field exactly once (drift guard)", () => {
    // Each field literal used to appear twice (arAcc + apAcc); after the
    // extraction exactly one copy survives, inside the factory.
    expect(countLiteral(src, "current: new Decimal(0)")).toBe(1);
    expect(countLiteral(src, "days1To30: new Decimal(0)")).toBe(1);
    expect(countLiteral(src, "days31To60: new Decimal(0)")).toBe(1);
    expect(countLiteral(src, "days61To90: new Decimal(0)")).toBe(1);
    expect(countLiteral(src, "days90Plus: new Decimal(0)")).toBe(1);
    expect(countLiteral(src, "totalBase: new Decimal(0)")).toBe(1);
    const factory = sliceAfter(src, "function newAgingBuckets() {", "\n}");
    expect(factory).toContain("openCount: 0,");
  });
});

describe("einvoice submissionColumns single source of truth (zf-hdz-ffb684a5)", () => {
  const src = readSource(EINVOICE_SOURCE);

  test("shared const declared once; update and insert both reference it", () => {
    expect(countLiteral(src, "const submissionColumns = {")).toBe(1);
    expect(countLiteral(src, ".set(submissionColumns)")).toBe(1);
    expect(countLiteral(src, "...submissionColumns,")).toBe(1);
  });

  test("const owns all 8 submission columns (drift guard)", () => {
    // Before the dedupe each assignment appeared twice (update .set + insert
    // .values); exactly one copy now lives in the shared const. Re-inlining
    // any column at a call site would double its count and fail here.
    expect(countLiteral(src, "xml_blob_key: xmlPut.blobKey")).toBe(1);
    expect(countLiteral(src, "pdfa3_blob_key: pdfa3BlobKey")).toBe(1);
    expect(countLiteral(src, "xml_sha256: xmlPut.sha256")).toBe(1);
    expect(countLiteral(src, "signature_fingerprint: signatureFingerprint")).toBe(1);
    expect(countLiteral(src, "idempotency_key: idempotencyKey")).toBe(1);
    expect(countLiteral(src, "warnings_jsonb: JSON.stringify(serialized.warnings)")).toBe(1);
    expect(countLiteral(src, "validation_report_jsonb: JSON.stringify(validationReport)")).toBe(1);
    const constBlock = sliceAfter(src, "const submissionColumns = {", "\n    };");
    expect(constBlock).toContain("status,");
  });

  test("insert path keeps its own extra identity/scope fields", () => {
    expect(countLiteral(src, "id: newUuidV7()")).toBe(1);
    expect(countLiteral(src, "org_id: input.orgId")).toBe(1);
    expect(countLiteral(src, "entity_id: input.entityId")).toBe(1);
    expect(countLiteral(src, "commercial_document_id: input.documentId")).toBe(1);
    expect(countLiteral(src, "created_by_user_id: input.userId")).toBe(1);
    const valuesBlock = sliceAfter(src, ".values({", ".returningAll()");
    expect(valuesBlock).toContain("...submissionColumns,");
    expect(valuesBlock).toContain("format,");
  });
});
