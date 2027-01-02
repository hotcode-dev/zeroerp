import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Source-inspection regression guards for the reversal + original-marking dedupe
// in posting.orchestrator.ts: the 3-step safety-critical sequence (A resolve the
// effective posting date -> B post the exact offsetting reversal -> C mark the
// original document superseded/voided) was inline-duplicated in
// editAndCorrectDocument and voidDocument, differing only in the userMessage/
// recoveryHint error strings and the per-flow status value. These pins lock the
// single-source shape — one private helper, two call sites — keep the per-flow
// error texts and status values passed through (never unified), and prevent the
// inline duplicates from silently creeping back.
const SRC = readFileSync(new URL("../src/posting.orchestrator.ts", import.meta.url), "utf8");

const countOf = (needle: string): number => SRC.split(needle).length - 1;

describe("reversal+mark dedupe guards (posting.orchestrator.ts)", () => {
  test("reverseAndMarkOriginal is defined exactly once as a class private method", () => {
    expect(countOf("private async reverseAndMarkOriginal(")).toBe(1);
    // It must stay a class method, never a module-level function.
    expect(SRC).not.toContain("function reverseAndMarkOriginal(");
  });

  test("the helper is called from exactly the two flows: editAndCorrectDocument + voidDocument", () => {
    expect(countOf("this.reverseAndMarkOriginal(")).toBe(2);
    const editStart = SRC.indexOf("async editAndCorrectDocument(");
    const helperStart = SRC.indexOf("private async reverseAndMarkOriginal(");
    const voidStart = SRC.indexOf("async voidDocument(");
    expect(editStart).toBeGreaterThan(-1);
    expect(helperStart).toBeGreaterThan(editStart);
    expect(voidStart).toBeGreaterThan(helperStart);
    // One call site inside each flow's body.
    expect(SRC.slice(editStart, helperStart)).toContain("this.reverseAndMarkOriginal(");
    expect(SRC.slice(voidStart)).toContain("this.reverseAndMarkOriginal(");
  });

  test("the inline 3-step duplicates are gone (single source of truth)", () => {
    // Was duplicated 2x (once per flow); now only inside the helper + the
    // payment/bank reversal resolver (resolveReversalEffectiveDate).
    expect(countOf("this.resolveEffectiveDateForPosting(")).toBe(2);
    // Was duplicated 2x as inline reversal posts; now only inside the helper.
    expect(countOf("this.postOffsettingReversal(")).toBe(1);
    // Was duplicated 2x as inline supersede/void marks; now only inside the helper.
    expect(countOf("this.documents.markSupersededOrVoided(")).toBe(1);
  });

  test("behavior-preserving per-flow strings are passed through, never unified", () => {
    const expectedCounts: Array<[string, number]> = [
      ["No open fiscal period is available to post this correction.", 1],
      ["No open fiscal period is available to void this document.", 1],
      ["Create an open fiscal period before running Edit & Correct.", 1],
      ["Create an open fiscal period before voiding.", 1],
      // The byte-identical technicalDetail template now lives once, in the helper.
      ["Original date ${origDoc.tax_date} is locked and no subsequent open period exists", 1],
      // The byte-identical period/tax options now live once, in the helper.
      ["treatSoftClosedAsLocked: true", 1],
      ["applyTaxAction: true", 1],
      // Per-flow status values stay distinct at the call sites (comma-terminated
      // so the helper's `status: "superseded" | "voided"` type annotation never
      // matches the needles).
      ['status: "superseded",', 1],
      ['status: "voided",', 1],
    ];
    for (const [needle, expected] of expectedCounts) {
      expect(countOf(needle)).toBe(expected);
    }
  });

  test("the helper preserves the sequence order: resolve -> reverse -> mark -> return", () => {
    const helperStart = SRC.indexOf("private async reverseAndMarkOriginal(");
    const voidStart = SRC.indexOf("async voidDocument(");
    expect(helperStart).toBeGreaterThan(-1);
    const helper = SRC.slice(helperStart, voidStart);
    const resolveIdx = helper.indexOf("this.resolveEffectiveDateForPosting(");
    const reverseIdx = helper.indexOf("this.postOffsettingReversal(");
    const markIdx = helper.indexOf("this.documents.markSupersededOrVoided(");
    const returnIdx = helper.indexOf(
      "return { reversalEntryId, effectiveDate, taxReportingAction };",
    );
    expect(resolveIdx).toBeGreaterThan(-1);
    expect(reverseIdx).toBeGreaterThan(resolveIdx);
    expect(markIdx).toBeGreaterThan(reverseIdx);
    expect(returnIdx).toBeGreaterThan(markIdx);
    // The mark step forwards the per-flow status and the flow reason as cancelReason.
    expect(helper).toContain("status: opts.status");
    expect(helper).toContain("cancelReason: ctx.reason");
  });

  test("the helper keeps the locked-period + tax-action semantics of both flows", () => {
    const helperStart = SRC.indexOf("private async reverseAndMarkOriginal(");
    const voidStart = SRC.indexOf("async voidDocument(");
    const helper = SRC.slice(helperStart, voidStart);
    // Both flows require an `open` original period (soft_closed also moves) and
    // tag the replacement with tax_reporting_action — neither may drift.
    expect(helper).toContain("treatSoftClosedAsLocked: true");
    expect(helper).toContain("applyTaxAction: true");
    // The default `normal` reporting action stays inside the helper (one source).
    expect(helper).toContain('taxReportingAction = "normal"');
  });
});
