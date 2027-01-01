import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Source-inspection regression guards for the orig-doc/entry-lines load dedupe
// in posting.orchestrator.ts: the byte-identical "load original commercial
// document with row lock" block (editAndCorrectDocument, voidDocument) and the
// 4x "load all journal lines for an entry" block (editAndCorrectDocument,
// voidDocument, reversePayment, reverseBankTransaction) were inline duplicates.
// These pins lock the deduped shape — one source of truth per query — keep the
// row-lock + throw semantics inside the shared helpers, and prevent the inline
// duplicates from silently creeping back.
const SRC = readFileSync(new URL("../src/posting.orchestrator.ts", import.meta.url), "utf8");

const countOf = (needle: string): number => SRC.split(needle).length - 1;

describe("orig-doc/entry-lines load dedupe guards (posting.orchestrator.ts)", () => {
  test("each shared loader is defined exactly once and stays module-private (not exported)", () => {
    expect(countOf("async function loadOriginalDocumentForUpdate(")).toBe(1);
    expect(countOf("async function loadEntryLines(")).toBe(1);
    expect(SRC).not.toContain("export async function loadOriginalDocumentForUpdate");
    expect(SRC).not.toContain("export async function loadEntryLines");
  });

  test("the doc loader keeps FOR UPDATE + executeTakeFirstOrThrow; the lines loader keeps plain execute", () => {
    const docLoader = SRC.slice(
      SRC.indexOf("async function loadOriginalDocumentForUpdate("),
      SRC.indexOf("async function loadEntryLines("),
    );
    expect(docLoader).toContain('.selectFrom("ops.commercial_documents")');
    expect(docLoader).toContain(".selectAll()");
    expect(docLoader).toContain(".forUpdate()");
    expect(docLoader).toContain(".executeTakeFirstOrThrow()");

    const linesLoader = SRC.slice(
      SRC.indexOf("async function loadEntryLines("),
      SRC.indexOf("export interface PostBankTransactionInput"),
    );
    expect(linesLoader).toContain('.selectFrom("ledger.journal_lines")');
    expect(linesLoader).toContain(".selectAll()");
    expect(linesLoader).toContain(".execute();");
    expect(linesLoader).not.toContain(".forUpdate()");
    expect(linesLoader).not.toContain("executeTakeFirstOrThrow");
  });

  test("call sites: 2 locked doc loads + 4 entry-lines loads, each with the flow-correct id argument", () => {
    // "await" pins call sites; the definition lines are "async function ...".
    expect(countOf("await loadOriginalDocumentForUpdate(")).toBe(2);
    expect(countOf("await loadEntryLines(")).toBe(4);
    // voidDocument locks by input.documentId (fits one line).
    expect(countOf("loadOriginalDocumentForUpdate(tx, input.entityId, input.documentId)")).toBe(1);
    // editAndCorrectDocument locks by input.originalDocumentId (biome-wrapped call).
    expect(
      SRC.match(
        /loadOriginalDocumentForUpdate\(\s*tx,\s*input\.entityId,\s*input\.originalDocumentId,\s*\)/,
      )?.length ?? 0,
    ).toBe(1);
    // Entry-lines loads keep their per-flow entry-id source.
    expect(countOf("loadEntryLines(tx, input.entityId, origDoc.journal_entry_id)")).toBe(2);
    expect(countOf("loadEntryLines(tx, input.entityId, payment.journal_entry_id)")).toBe(1);
    expect(countOf("loadEntryLines(tx, input.entityId, origEntry.id)")).toBe(1);
  });

  test("the inline duplicate query blocks are gone (single source of truth)", () => {
    // Old inline shape: 8-space-indented chain inside a runInOrgTx callback.
    // Now only the 4-space-indented helper chains remain.
    expect(countOf('.selectFrom("ops.commercial_documents")\n        .selectAll()')).toBe(0);
    expect(countOf('.selectFrom("ledger.journal_lines")\n        .selectAll()')).toBe(0);
    // Remaining selects on both tables are the helpers + out-of-scope
    // specific-column queries (settlement doc batch, clearsJournalLineId line).
    expect(countOf('.selectFrom("ops.commercial_documents")')).toBe(3);
    expect(countOf('.selectFrom("ledger.journal_lines")')).toBe(2);
    // Row locks: 1 in the doc loader + 4 unrelated forUpdate() locks elsewhere.
    expect(countOf(".forUpdate()")).toBe(5);
  });

  test("editAndCorrectDocument check order is unchanged: locked doc load -> entry lines -> document lines", () => {
    const editStart = SRC.indexOf("async editAndCorrectDocument(");
    const voidStart = SRC.indexOf("async voidDocument(");
    expect(editStart).toBeGreaterThan(-1);
    const editSlice = SRC.slice(editStart, voidStart);
    const docIdx = editSlice.indexOf("loadOriginalDocumentForUpdate(");
    const linesIdx = editSlice.indexOf("loadEntryLines(");
    const docLinesIdx = editSlice.indexOf("const origDocLines = await tx");
    expect(docIdx).toBeGreaterThan(-1);
    expect(linesIdx).toBeGreaterThan(docIdx);
    expect(docLinesIdx).toBeGreaterThan(linesIdx);
  });

  test("voidDocument check order is unchanged: locked doc load -> already-voided guard -> entry lines", () => {
    const voidStart = SRC.indexOf("async voidDocument(");
    const slice = SRC.slice(voidStart, voidStart + 3000);
    const docIdx = slice.indexOf("loadOriginalDocumentForUpdate(");
    const guardIdx = slice.indexOf("DOCUMENT_ALREADY_");
    const linesIdx = slice.indexOf("loadEntryLines(");
    expect(docIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeGreaterThan(docIdx);
    expect(linesIdx).toBeGreaterThan(guardIdx);
  });

  test("reversePayment check order is unchanged: effective date -> entry lines -> reversal post", () => {
    const paymentStart = SRC.indexOf("async reversePayment(");
    const bankStart = SRC.indexOf("async reverseBankTransaction(");
    expect(paymentStart).toBeGreaterThan(-1);
    const slice = SRC.slice(paymentStart, bankStart);
    const effIdx = slice.indexOf("this.resolveReversalEffectiveDate(");
    const linesIdx = slice.indexOf("loadEntryLines(");
    const postIdx = slice.indexOf("this.postReversalEntry(");
    expect(effIdx).toBeGreaterThan(-1);
    expect(linesIdx).toBeGreaterThan(effIdx);
    expect(postIdx).toBeGreaterThan(linesIdx);
  });

  test("reverseBankTransaction check order is unchanged: already-reversed guard -> entry lines -> lineIds", () => {
    const bankStart = SRC.indexOf("async reverseBankTransaction(");
    expect(bankStart).toBeGreaterThan(-1);
    const slice = SRC.slice(bankStart);
    const guardIdx = slice.indexOf("BANK_TRANSACTION_ALREADY_REVERSED");
    const linesIdx = slice.indexOf("loadEntryLines(");
    const lineIdsIdx = slice.indexOf("const lineIds = origLines.map");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(linesIdx).toBeGreaterThan(guardIdx);
    expect(lineIdsIdx).toBeGreaterThan(linesIdx);
  });
});
