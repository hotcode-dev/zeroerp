import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Source-inspection regression guards for the reversal-tail dedupe in
// posting.orchestrator.ts: the token-identical EntryReversed domain-event +
// reversal postEntry block, the soft-closed period guard, the effective-date
// options, and the auto-unreconcile SQL were shared (modulo parameterized
// strings) between reversePayment and reverseBankTransaction. These pins lock
// the deduped shape — one source of truth per block — and the
// behavior-preserving strings, so the inline duplicates cannot silently creep
// back and the per-flow error texts stay exactly as they were.
const SRC = readFileSync(new URL("../src/posting.orchestrator.ts", import.meta.url), "utf8");

const countOf = (needle: string): number => SRC.split(needle).length - 1;

describe("reversal dedupe guards (posting.orchestrator.ts)", () => {
  test("each shared reversal helper is defined once and called from both reversal flows", () => {
    expect(SRC).toContain("private async postReversalEntry(");
    expect(SRC).toContain("private assertPeriodReversible(");
    expect(SRC).toContain("private async resolveReversalEffectiveDate(");
    expect(SRC).toContain("private async unreconcileActiveLinks(");
    // Exactly two call sites each: reversePayment + reverseBankTransaction.
    expect(countOf("this.postReversalEntry(")).toBe(2);
    expect(countOf("this.assertPeriodReversible(")).toBe(2);
    expect(countOf("this.resolveReversalEffectiveDate(")).toBe(2);
    expect(countOf("this.unreconcileActiveLinks(")).toBe(2);
  });

  test("the inline reversal-tail duplicates are gone (single source of truth)", () => {
    // Was duplicated 2x (once per reversal flow); now only inside postReversalEntry.
    expect(countOf('eventType: "EntryReversed"')).toBe(1);
    // Was duplicated 2x as inline UPDATEs; now only inside unreconcileActiveLinks.
    expect(countOf('link_status: "unreconciled"')).toBe(1);
  });

  test("behavior-preserving reversal strings and parameters are intact", () => {
    const expectedCounts: Array<[string, number]> = [
      // Soft-closed guard messages (payment keeps its "this payment." recovery hint).
      ["Cannot reverse a payment in a Ready for CPA Review (soft_closed) period.", 1],
      ["Cannot reverse a bank transaction in a Ready for CPA Review (soft_closed) period.", 1],
      ["Reopen the period to 'open' before reversing this payment.", 1],
      ["Reopen the period to 'open' before reversing.", 1],
      // Effective-date resolution options (identical otherwise). The
      // noun-templated message is regex-counted below to keep the literal
      // `${noun}` text out of a string-literal placeholder.
      ["Create an open fiscal period before reversing.", 1],
      // Per-flow reversal parameters (idempotency prefixes, source modules).
      ["payment-reverse:", 1],
      ["bank-txn-reverse:", 1],
      ["core.settlements", 1],
      ["core.banking", 1],
      // Auto-unreconcile reason strings.
      ["Auto-unreconciled on payment reversal: ", 1],
      ["Auto-unreconciled on bank transaction reversal: ", 1],
    ];
    for (const [needle, expected] of expectedCounts) {
      expect(countOf(needle)).toBe(expected);
    }
    // The noun-templated effective-date message lives once, in the shared helper.
    const nounTpl = /No open fiscal period is available to reverse this \$\{noun\}\./g;
    expect(SRC.match(nounTpl)?.length ?? 0).toBe(1);
  });

  test("reversePayment keeps its bankAccounts delegation branch; reverseBankTransaction stays inline-only", () => {
    const paymentStart = SRC.indexOf("async reversePayment(");
    const bankStart = SRC.indexOf("async reverseBankTransaction(");
    expect(paymentStart).toBeGreaterThan(-1);
    expect(bankStart).toBeGreaterThan(paymentStart);

    // The BankAccountsService delegation survives exactly once, inside
    // reversePayment (its port-wired branch); the bank flow must not gain one.
    expect(countOf("this.bankAccounts.unreconcileLinksByJournalLineIds(")).toBe(1);
    const delegateIdx = SRC.indexOf("this.bankAccounts.unreconcileLinksByJournalLineIds(");
    expect(delegateIdx).toBeGreaterThan(paymentStart);
    expect(delegateIdx).toBeLessThan(bankStart);

    // The bank flow's helper call sits inside reverseBankTransaction.
    expect(SRC.lastIndexOf("this.unreconcileActiveLinks(")).toBeGreaterThan(bankStart);
  });

  test("reversePayment check order is unchanged: soft-closed guard -> tax-doc check -> effective date -> reversal post", () => {
    const guardIdx = SRC.indexOf("this.assertPeriodReversible(");
    const taxDocsIdx = SRC.indexOf("const linkedTaxDocs =");
    const effDateIdx = SRC.indexOf("this.resolveReversalEffectiveDate(");
    const postIdx = SRC.indexOf("this.postReversalEntry(");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(taxDocsIdx).toBeGreaterThan(guardIdx);
    expect(effDateIdx).toBeGreaterThan(taxDocsIdx);
    expect(postIdx).toBeGreaterThan(effDateIdx);
  });
});
