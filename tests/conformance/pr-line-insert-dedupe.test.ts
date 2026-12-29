import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SOURCING_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "procurement-sourcing.service.ts",
);
const GATEWAY_SOURCE = join(REPO_ROOT, "packages", "runtime", "src", "mcp-gateway.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-3a96c473: the two byte-identical purchase-requisition
 * line insert loops in createRequisition/updateRequisition were collapsed onto
 * one file-local helper `insertPrLines` (Ponytail Rung 2: code reuse). No
 * behavior change: same 15-field insert, same column order, same per-line
 * sequential `await ... .execute()`.
 *
 * Re-inlining a loop at either call site would silently drift the two write
 * paths apart again (the original bug class: one path edits a field the other
 * doesn't). Both call sites must keep routing through the single helper, the
 * helper must keep the exact field set, and the out-of-scope mcp-gateway.ts
 * loop (different field set, cross-package) must stay untouched.
 */
describe("PR-line insert single source of truth (zf-hdz-3a96c473)", () => {
  test("one file-local helper, both call sites route through it", () => {
    const src = readSource(SOURCING_SOURCE);
    // Exactly one helper definition in this file.
    expect(countLiteral(src, "async function insertPrLines(")).toBe(1);
    // Both createRequisition and updateRequisition invoke it.
    expect(countLiteral(src, "await insertPrLines(tx, {")).toBe(2);
    // Each call site binds its own requisition id next to the prepared lines
    // (adjacent-pair needles stay precise when another helper also takes
    // `lines: prepared,` — e.g. the applyBudgetImpact delegation from
    // task zf-hdz-23fff967).
    expect(countLiteral(src, "requisitionId: prId,\n      lines: prepared,")).toBe(1);
    expect(countLiteral(src, "requisitionId: input.prId,\n      lines: prepared,")).toBe(1);
    // The only semantic difference between the old loops was the requisition
    // id source; each call site must keep its own (prId vs input.prId).
    expect(countLiteral(src, "requisitionId: prId,")).toBe(1);
    expect(countLiteral(src, "requisitionId: input.prId,")).toBe(1);
  });

  test("inline loops are gone and the helper keeps the exact 15-field insert", () => {
    const src = readSource(SOURCING_SOURCE);
    // Removed content is absent: the old per-call-site column bindings.
    expect(src, "inline insert loops were deduped; do not reintroduce them").not.toContain(
      "requisition_id: prId",
    );
    expect(src).not.toContain("requisition_id: input.prId");
    // The single insert into the lines table lives in the helper only.
    expect(countLiteral(src, 'insertInto("ops.purchase_requisition_lines")')).toBe(1);
    // Field-set pin: every helper-bound column literal occurs exactly once.
    const fieldLiterals = [
      "id: l.id,",
      "org_id: opts.orgId,",
      "entity_id: opts.entityId,",
      "requisition_id: opts.requisitionId,",
      "line_no: l.lineNo,",
      "item_id: l.itemId,",
      "preferred_vendor_id: l.preferredVendorId,",
      "account_id: l.accountId,",
      "qty_requested: l.qtyRequested,",
      'qty_ordered: "0.000000",',
      "estimated_unit_price_tx: l.estimatedUnitPriceTx,",
      "estimated_line_amount_tx: l.estimatedLineAmountTx,",
      "budget_category: l.budgetCategory,",
      "needed_by_date: l.neededByDate,",
    ];
    for (const needle of fieldLiterals) {
      expect(countLiteral(src, needle), `helper field drifted or duplicated: ${needle}`).toBe(1);
    }
    // description binds in two places: the preparePrLines builder and the
    // helper — nowhere else (the old loops are gone).
    expect(countLiteral(src, "description: l.description,")).toBe(2);
  });

  test("kept adjacent structure survives (guards against over-broad delete)", () => {
    const src = readSource(SOURCING_SOURCE);
    // The PR header insert and the pre-insert line delete in updateRequisition
    // must survive the dedupe.
    expect(countLiteral(src, 'insertInto("ops.purchase_requisitions")')).toBe(1);
    expect(countLiteral(src, 'deleteFrom("ops.purchase_requisition_lines")')).toBe(1);
    // Both write paths still prepare lines through the shared validator.
    expect(countLiteral(src, "const { prepared, totalTx } = preparePrLines(input.lines);")).toBe(2);
  });

  test("out-of-scope mcp-gateway.ts loop untouched (cross-package, different field set)", () => {
    const src = readSource(GATEWAY_SOURCE);
    // The gateway keeps its own insert loop (nullable item/vendor/budget, no
    // account_id/needed_by_date) — explicitly carved out of this task.
    expect(countLiteral(src, 'insertInto("ops.purchase_requisition_lines")')).toBe(1);
    expect(src).toContain("item_id: l.itemId ?? null,");
    expect(src).toContain("budget_category: l.budgetCategory ?? null,");
    // The helper is file-local to the core service: no cross-package reuse.
    expect(src).not.toContain("insertPrLines");
  });
});
