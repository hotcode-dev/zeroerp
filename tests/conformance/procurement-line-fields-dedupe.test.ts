import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SERVICE_SOURCE = join(REPO_ROOT, "packages", "core", "src", "procurement.service.ts");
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
 * Guard for task zf-hdz-1300fdd0: the 14 byte-identical PO-line field
 * mappings in createPurchaseOrder and updateOrRevisePurchaseOrder were
 * collapsed onto the file-local helper poLineCommonFields (Ponytail Rung 2).
 * No behavior change: same fields, same defaults, same computed decimals.
 *
 * Re-inlining a block at either call site would silently drift the two write
 * paths apart again (the original bug class: one path edits a field the other
 * doesn't). Both call sites must keep routing through the single helper, the
 * helper must keep the exact 14-field set, each path's unique fields must
 * survive around the spread, and the out-of-scope runtime orchestrator
 * tax-compute block (different structure: quantity/taxBorneBy/conditional
 * spreads) must stay untouched.
 */
describe("PO-line common fields single source of truth (zf-hdz-1300fdd0)", () => {
  test("one file-local helper, both PO write paths spread it", () => {
    const src = readSource(SERVICE_SOURCE);
    // Exactly one helper definition in this file.
    expect(countLiteral(src, "function poLineCommonFields(")).toBe(1);
    // createPurchaseOrder and updateOrRevisePurchaseOrder each spread it.
    expect(
      countLiteral(src, "...poLineCommonFields(line, matchMode, qty, price, lineAmount),"),
    ).toBe(2);
  });

  test("the 14 shared field literals live in the helper only (inline duplicates gone)", () => {
    const src = readSource(SERVICE_SOURCE);
    // Each was duplicated 2x (once per write path); now helper-only.
    const fieldLiterals = [
      "itemId: line.itemId ?? null,",
      "vendorSku: line.vendorSku ?? null,",
      "description: line.description,",
      "accountId: line.accountId ?? null,",
      "    matchMode,",
      "qtyOrdered: toDec6(qty),",
      "unitPriceTx: toDec6(price),",
      "lineAmountTx: toDec2(lineAmount),",
      'taxPoint: line.taxPoint ?? "accrual",',
      'taxDeductibility: line.taxDeductibility ?? "deductible",',
      "isReverseCharge: line.isReverseCharge ?? false,",
      "explicitTaxRate: line.explicitTaxRate ?? null,",
      "whtIncomeType: line.whtIncomeType ?? null,",
      "budgetCategory: line.budgetCategory ?? null,",
    ];
    for (const needle of fieldLiterals) {
      expect(countLiteral(src, needle), `helper field drifted or duplicated: ${needle}`).toBe(1);
    }
  });

  test("path-specific fields survive around the spread", () => {
    const src = readSource(SERVICE_SOURCE);
    // Create path: fresh id + plain null fallbacks, spread between lineNo and
    // the trailing requisitionLineId/rfqQuoteLineId.
    expect(
      countLiteral(
        src,
        "id: newUuidV7(),\n        lineNo: idx + 1, // financial-math-ok\n        ...poLineCommonFields(",
      ),
    ).toBe(1);
    expect(countLiteral(src, "requisitionLineId: line.requisitionLineId ?? null,")).toBe(1);
    expect(countLiteral(src, "rfqQuoteLineId: line.rfqQuoteLineId ?? null,")).toBe(1);
    // Update path: old-line id reuse, isExisting, zeroed carry-overs, and the
    // old-line fallbacks for requisitionLineId/rfqQuoteLineId.
    expect(
      countLiteral(
        src,
        "id: oldLine?.id ?? newUuidV7(),\n        isExisting: Boolean(oldLine),\n        lineNo: idx + 1, // financial-math-ok\n        ...poLineCommonFields(",
      ),
    ).toBe(1);
    expect(countLiteral(src, 'qtyReceivedNet: oldLine?.qty_received_net ?? "0.000000",')).toBe(1);
    expect(countLiteral(src, 'qtyBilled: oldLine?.qty_billed ?? "0.000000",')).toBe(1);
    expect(
      countLiteral(
        src,
        "requisitionLineId: line.requisitionLineId ?? oldLine?.requisition_line_id ?? null,",
      ),
    ).toBe(1);
    expect(
      countLiteral(
        src,
        "rfqQuoteLineId: line.rfqQuoteLineId ?? oldLine?.rfq_quote_line_id ?? null,",
      ),
    ).toBe(1);
    // Both paths keep their own line numbering.
    expect(countLiteral(src, "lineNo: idx + 1, // financial-math-ok")).toBe(2);
  });

  test("out-of-scope runtime orchestrator tax-compute block untouched (different structure)", () => {
    const src = readSource(ORCHESTRATOR_SOURCE);
    // The orchestrator's tax-compute input is NOT the PO-line mapping: it
    // keeps quantity/taxBorneBy/isContinuousContract + conditional spreads.
    expect(src).not.toContain("poLineCommonFields");
    expect(countLiteral(src, 'taxBorneBy: "payee",')).toBe(1);
    expect(countLiteral(src, "isContinuousContract: false,")).toBe(1);
  });
});
