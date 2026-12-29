import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const ITEMS_SOURCE = join(REPO_ROOT, "packages", "core", "src", "items.service.ts");
const QUOTATIONS_SOURCE = join(REPO_ROOT, "packages", "core", "src", "quotations.service.ts");
const ORCHESTRATOR_SOURCE = join(
  REPO_ROOT,
  "packages",
  "runtime",
  "src",
  "procurement.orchestrator.ts",
);

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-90fc3586: the byte-identical itemAccountMap build
 * pattern (extract unique item ids, query ops.items for default_account_id,
 * populate a Map) existed in quotations.service.ts and
 * procurement.orchestrator.ts; both now route through the single exported
 * buildItemAccountMap helper in items.service.ts (Ponytail Rung 2: code
 * reuse).
 *
 * Re-inlining the query block at either site would silently drift the two
 * default-account resolution paths apart again. Both sites must keep calling
 * the shared helper, and the fallback consumption (itemAccountMap.get) must
 * survive so an over-broad delete fails the suite.
 */
describe("buildItemAccountMap single source of truth (zf-hdz-90fc3586)", () => {
  test("items.service.ts exports the shared helper exactly once", () => {
    const src = readSource(ITEMS_SOURCE);
    expect(src).toContain("export async function buildItemAccountMap(");
    expect(src).toContain('.selectFrom("ops.items")');
    expect(src).toContain('.select(["id", "default_account_id"])');
    // Exactly one declaration repo-wide in this file — no silent re-add.
    expect(countLiteral(src, "buildItemAccountMap")).toBe(1);
  });

  test("quotations.service.ts routes through the helper, no inline block", () => {
    const src = readSource(QUOTATIONS_SOURCE);
    // Removed content is absent: the inline ops.items account query.
    expect(src, "the inline block was deleted; do not reintroduce it").not.toContain(
      '.selectFrom("ops.items")',
    );
    expect(src).not.toContain("const itemAccountMap = new Map<string, string>();");
    // The shared helper is imported and called with the entity scope.
    expect(src).toContain('import { buildItemAccountMap } from "./items.service.ts";');
    expect(src).toContain("await buildItemAccountMap(tx, input.entityId, itemIds)");
    expect(countLiteral(src, "buildItemAccountMap")).toBe(2);
    // Kept adjacent structure: the fallback consumption survives.
    expect(src).toContain("itemAccountMap.get(l.item_id)");
  });

  test("procurement.orchestrator.ts routes through the helper, no inline block", () => {
    const src = readSource(ORCHESTRATOR_SOURCE);
    // Removed content is absent: the inline ops.items account query.
    expect(src, "the inline block was deleted; do not reintroduce it").not.toContain(
      '.selectFrom("ops.items")',
    );
    expect(src).not.toContain("const itemAccountMap = new Map<string, string>();");
    // The shared helper is imported from core and called with the entity scope.
    expect(src).toContain("buildItemAccountMap,");
    expect(src).toContain("await buildItemAccountMap(tx, input.entityId, itemIds)");
    expect(countLiteral(src, "buildItemAccountMap")).toBe(2);
    // Kept adjacent structure: the fallback consumption survives.
    expect(src).toContain("pre.itemAccountMap.get(rfqLine.item_id)");
  });
});
