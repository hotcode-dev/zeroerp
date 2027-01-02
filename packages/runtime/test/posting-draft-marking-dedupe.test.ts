import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Source-inspection regression guards for the draft-marking + violation-metric
// dedupe in posting.orchestrator.ts: the byte-identical "mark draft posted"
// sys.drafts UPDATE block (payment / manual-journal / invoice-bill branches of
// approveAndPostDraft, differing only in the committed_ref value) and the
// ledger constraint-violation catch wrapper around postEntry (manual-journal
// and invoice/bill branches) were inline duplicates. These pins lock the
// deduped shape — one source of truth per block — keep the stamped field set
// and the count-then-rethrow metric semantics intact, and prevent the inline
// duplicates from silently creeping back.
const SRC = readFileSync(new URL("../src/posting.orchestrator.ts", import.meta.url), "utf8");

const countOf = (needle: string): number => SRC.split(needle).length - 1;

describe("draft-marking + violation-metric dedupe guards (posting.orchestrator.ts)", () => {
  test("markDraftPosted is defined exactly once as a class private method", () => {
    expect(countOf("private async markDraftPosted(")).toBe(1);
    // It must stay a class method, never a module-level export.
    expect(SRC).not.toContain("function markDraftPosted(");
  });

  test("postEntryCountingViolations is defined exactly once as a class private method", () => {
    expect(countOf("private async postEntryCountingViolations(")).toBe(1);
    expect(SRC).not.toContain("function postEntryCountingViolations(");
  });

  test("all three approve branches mark posted through the helper with their branch-specific committed_ref", () => {
    expect(countOf("this.markDraftPosted(")).toBe(3);
    expect(
      countOf("this.markDraftPosted(tx, draft, settled.paymentId, input.idempotencyKey)"),
    ).toBe(1);
    expect(countOf("this.markDraftPosted(tx, draft, entryId, input.idempotencyKey)")).toBe(1);
    expect(countOf("this.markDraftPosted(tx, draft, documentId, input.idempotencyKey)")).toBe(1);
  });

  test("only the two wrapped branches count violations; the other five postEntry sites stay bare", () => {
    expect(countOf("this.postEntryCountingViolations(")).toBe(2);
    // 1 inside the wrapper + 5 unwrapped call sites (reversal post, offsetting
    // reversal, settlement, bank transaction, bank reversal) — none of them may
    // gain the metric wrapper; that would be a behavior change.
    expect(countOf("this.ledgerPosting.postEntry(")).toBe(6);
    expect(countOf("zeroerpMetrics.ledgerConstraintViolations.add(1)")).toBe(1);
  });

  test("the inline mark-posted UPDATE blocks are gone (single source of truth)", () => {
    expect(countOf('.updateTable("sys.drafts")')).toBe(1);
    expect(countOf('status: "posted"')).toBe(1);
  });

  test("markDraftPosted preserves the exact stamped field set and row semantics", () => {
    const start = SRC.indexOf("private async markDraftPosted(");
    const end = SRC.indexOf("private async postEntryCountingViolations(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const helper = SRC.slice(start, end);
    expect(helper).toContain('status: "posted"');
    expect(helper).toContain("version: draft.version + 1");
    expect(helper).toContain("committed_ref: committedRef");
    expect(helper).toContain("approval_idempotency_key: idempotencyKey ?? null");
    expect(helper).toContain("updated_at: new Date()");
    expect(helper).toContain('.where("id", "=", draft.id)');
    expect(helper).not.toContain(".forUpdate()");
  });

  test("postEntryCountingViolations preserves count-then-rethrow semantics around postEntry", () => {
    const start = SRC.indexOf("private async postEntryCountingViolations(");
    const end = SRC.indexOf("async approveAndPostDraft(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const wrapper = SRC.slice(start, end);
    expect(wrapper).toContain("this.ledgerPosting.postEntry(tx, plan)");
    expect(wrapper).toContain("zeroerpMetrics.ledgerConstraintViolations.add(1)");
    expect(wrapper).toContain("throw err");
  });

  test("branch order is unchanged: settlement/postEntry precedes the draft marking in each branch", () => {
    const settleIdx = SRC.indexOf("const settled = await this.postSettlementInTx(");
    const firstWrapIdx = SRC.indexOf("this.postEntryCountingViolations(");
    const secondWrapIdx = SRC.indexOf("this.postEntryCountingViolations(", firstWrapIdx + 1);
    const payMarkIdx = SRC.indexOf("this.markDraftPosted(tx, draft, settled.paymentId");
    const journalMarkIdx = SRC.indexOf("this.markDraftPosted(tx, draft, entryId");
    const docMarkIdx = SRC.indexOf("this.markDraftPosted(tx, draft, documentId");
    expect(settleIdx).toBeGreaterThan(-1);
    expect(payMarkIdx).toBeGreaterThan(settleIdx);
    // Journal branch: wrapper call, then the entryId marking, before the doc branch.
    expect(firstWrapIdx).toBeGreaterThan(-1);
    expect(journalMarkIdx).toBeGreaterThan(firstWrapIdx);
    expect(journalMarkIdx).toBeLessThan(secondWrapIdx);
    // Invoice/bill branch: wrapper call, then the documentId marking.
    expect(secondWrapIdx).toBeGreaterThan(-1);
    expect(docMarkIdx).toBeGreaterThan(secondWrapIdx);
  });
});
