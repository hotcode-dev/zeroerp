import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SERVICE_SOURCE = join(
  REPO_ROOT,
  "packages",
  "runtime",
  "src",
  "bank-reconciliation.service.ts",
);

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

// Slice one class member (method) out of the source: from its signature up to
// the next member declaration / docblock / class close, all of which start at
// exactly 2-space indentation. Bodies are indented deeper, so this is exact.
function memberBody(src: string, marker: string): string {
  const start = src.indexOf(marker);
  if (start === -1) throw new Error(`marker not found in source: ${marker}`);
  const rest = src.slice(start);
  const endMarkers = ["\n  async ", "\n  private ", "\n  /**", "\n}"];
  let end = rest.length;
  for (const m of endMarkers) {
    const i = rest.indexOf(m, 1);
    if (i !== -1 && i < end) end = i;
  }
  return rest.slice(0, end);
}

/**
 * Guard for task zf-hdz-75777056: the ~20-line statement-import preamble
 * (bank-account 404 guard, entity active-pack select, parseBytes call, and the
 * sha256 duplicate-file lookup) was byte-identical between
 * previewStatementImport and commitStatementImport; both now route through the
 * single file-local prepareStatementImportContext helper (Ponytail Rung 2:
 * code reuse).
 *
 * Re-inlining any preamble step at either call site would silently drift the
 * preview and commit paths apart again. Both sites must keep calling the
 * shared helper, the helper must own every preamble step exactly once, and
 * each method's divergent behavior (preview "already imported" warning vs
 * commit 422/409 throws) must survive so an over-broad delete fails the suite.
 */
describe("prepareStatementImportContext single source of truth (zf-hdz-75777056)", () => {
  test("helper declared exactly once and owns every preamble step", () => {
    const src = readSource(SERVICE_SOURCE);
    expect(countLiteral(src, "private async prepareStatementImportContext(")).toBe(1);
    // Declaration + exactly two call sites (preview, commit).
    expect(countLiteral(src, "prepareStatementImportContext")).toBe(3);
    // The four deduped steps live on the helper, each exactly once file-wide.
    expect(countLiteral(src, "this.parseBytes({")).toBe(1);
    expect(countLiteral(src, "findActiveImportBySha256")).toBe(1);
    expect(countLiteral(src, '.where("id", "=", input.entityId)')).toBe(1);
    // getReconciliationView keeps its own out-of-scope entity select.
    expect(countLiteral(src, '.selectFrom("sys.entities")')).toBe(2);

    const helper = memberBody(src, "private async prepareStatementImportContext(");
    expect(helper).toContain(
      "this.requireBankAccountInTx(tx, input.entityId, input.bankAccountId)",
    );
    expect(helper).toContain('.selectFrom("sys.entities")');
    expect(helper).toContain('.select(["active_pack_id"])');
    expect(helper).toContain("this.parseBytes({");
    expect(helper).toContain("findActiveImportBySha256");
  });

  test("previewStatementImport delegates; inline preamble absent; warning kept", () => {
    const body = memberBody(readSource(SERVICE_SOURCE), "async previewStatementImport(input: {");
    // The shared helper is called with the tx + full input.
    expect(body).toContain("await this.prepareStatementImportContext(tx, input)");
    // Removed content is absent: no re-inlined preamble step.
    expect(body, "the inline preamble was deleted; do not reintroduce it").not.toContain(
      "this.parseBytes(",
    );
    expect(body).not.toContain('.selectFrom("sys.entities")');
    expect(body).not.toContain("this.requireBankAccountInTx");
    expect(body).not.toContain("findActiveImportBySha256");
    // Kept adjacent structure: the divergent warning push survives.
    expect(body).toContain(
      'warnings.push("This exact file (SHA-256) was already imported for this bank account.");',
    );
  });

  test("commitStatementImport delegates; inline preamble absent; 422/409 throws kept", () => {
    const body = memberBody(readSource(SERVICE_SOURCE), "async commitStatementImport(input: {");
    // The shared helper is called with the tx + full input.
    expect(body).toContain("await this.prepareStatementImportContext(tx, input)");
    // Removed content is absent: no re-inlined preamble step.
    expect(body, "the inline preamble was deleted; do not reintroduce it").not.toContain(
      "this.parseBytes(",
    );
    expect(body).not.toContain('.selectFrom("sys.entities")');
    expect(body).not.toContain("this.requireBankAccountInTx");
    expect(body).not.toContain("findActiveImportBySha256");
    // Kept adjacent structure: the divergent 422 parse-error and 409
    // duplicate-file throws survive with their exact codes/messages.
    expect(body).toContain('"STATEMENT_PARSE_ERROR"');
    expect(body).toMatch(
      /Statement CSV has \$\{parsed\.errors\.length\} row validation error\(s\)/,
    );
    expect(body).toContain('"STATEMENT_IMPORT_DUPLICATE_FILE"');
    expect(body).toContain("This statement file has already been imported for this bank account.");
    expect(body).toContain("{ existingImportId: existingFile.id }");
  });
});
