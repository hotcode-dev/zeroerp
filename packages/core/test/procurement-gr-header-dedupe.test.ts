import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Source-inspection regression guards for the goods-receipt header query
// dedupe in procurement.service.ts: the two innerJoins + shared select list
// were duplicated (token-identical, modulo one extra column) between
// listGoodsReceipts and getGoodsReceipt. These pins lock the deduped shape —
// one helper, one select list — so the inline duplicates cannot silently
// creep back, and the behavior-preserving list/detail clauses stay exactly
// as they were (filters, orderBy, limit default, detail where/execute).
const SRC = readFileSync(new URL("../src/procurement.service.ts", import.meta.url), "utf8");

const countOf = (needle: string): number => SRC.split(needle).length - 1;

describe("GR header dedupe guards (procurement.service.ts)", () => {
  test("the shared header query helper is defined once and called from both readers", () => {
    expect(SRC).toContain("private goodsReceiptHeaderQuery(tx: DbTx, entityId: string)");
    expect(countOf("this.goodsReceiptHeaderQuery(tx, entityId)")).toBe(2);

    const listStart = SRC.indexOf("async listGoodsReceipts(");
    const getStart = SRC.indexOf("async getGoodsReceipt(");
    expect(listStart).toBeGreaterThan(-1);
    expect(getStart).toBeGreaterThan(listStart);
    const listCall = SRC.indexOf("this.goodsReceiptHeaderQuery(tx, entityId)");
    const getCall = SRC.lastIndexOf("this.goodsReceiptHeaderQuery(tx, entityId)");
    expect(listCall).toBeGreaterThan(listStart);
    expect(listCall).toBeLessThan(getStart);
    expect(getCall).toBeGreaterThan(getStart);

    // The list default limit survives inside listGoodsReceipts (the other
    // occurrence of this needle belongs to listPurchaseOrders).
    const limitIdx = SRC.indexOf(".limit(opts?.limit ?? 100)", listStart);
    expect(limitIdx).toBeGreaterThan(listStart);
    expect(limitIdx).toBeLessThan(getStart);
  });

  test("the inline join/select duplicates are gone (single source of truth)", () => {
    // Was duplicated 2x (once per reader); now only inside the helper.
    expect(countOf('.selectFrom("ops.goods_receipts as gr")')).toBe(1);
    expect(countOf('join.onRef("po.id", "=", "gr.purchase_order_id")')).toBe(1);
    expect(countOf('join.onRef("v.id", "=", "gr.vendor_id")')).toBe(1);
    expect(countOf('"gr.receipt_number"')).toBe(1);
    expect(countOf('"gr.original_receipt_id"')).toBe(1);
    expect(countOf('"gr.received_by_user_id"')).toBe(1);
  });

  test("behavior-preserving list/detail clauses are intact", () => {
    const expectedCounts: Array<[string, number]> = [
      // Optional list filters (unchanged).
      ['q.where("gr.purchase_order_id", "=", opts.purchaseOrderId)', 1],
      ['q.where("gr.receipt_type", "=", opts.receiptType)', 1],
      // List ordering (unchanged); the default limit is pinned by region above.
      ['.orderBy("gr.receipt_date", "desc")', 1],
      ['.orderBy("gr.created_at", "desc")', 1],
      // Detail single-row lookup (unchanged).
      ['.where("gr.id", "=", receiptId)', 1],
      // The additive shared column lives once, in the helper's select list.
      ['"gr.attachment_sha256"', 1],
    ];
    for (const [needle, expected] of expectedCounts) {
      expect(countOf(needle)).toBe(expected);
    }
  });
});
