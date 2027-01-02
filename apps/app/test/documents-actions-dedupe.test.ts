import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StructuredLedgerApiError } from "../src/lib/api/client.ts";
import DocumentActionsDialogs from "../src/lib/components/DocumentActionsDialogs.svelte";

const { toastErrorMock, toastSuccessMock } = vi.hoisted(() => ({
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}));

vi.mock("svelte-sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastErrorMock(...args),
    success: (...args: unknown[]) => toastSuccessMock(...args),
  },
}));

// Row shape returned by GET /api/v1/documents — the documents page now types
// its rows with the component's exported DocSummaryRow instead of a local
// byte-identical duplicate interface.
const DOC = {
  id: "01950000-0000-7000-8000-000000007001",
  doc_type: "invoice",
  doc_number: "INV-202601-0001",
  status: "posted",
  issue_date: "2026-01-15",
  currency: "THB",
  grand_total_tx: "100.00",
  open_balance_tx: "100.00",
};

const STRUCTURED_ERROR = new StructuredLedgerApiError({
  code: "LEDGER_PERIOD_LOCKED",
  userMessage: "This fiscal period is locked.",
  technicalDetail: "Period 2026-12 is locked",
  recoveryHint: "Open a new period or post an adjustment.",
  fixTarget: "open_period_picker",
});

function stubRejectingFetch(err: unknown) {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(err));
}

function renderDialogs(mode: "void" | "attach_tax" | "credit_note") {
  render(DocumentActionsDialogs, {
    props: { mode, doc: DOC, onClose: () => {}, onSuccess: () => {} },
  });
}

// Dialog content renders through a portal into document.body; scope forms and
// inputs by their stable ids instead of the render container.
async function fillInput(id: string, value: string) {
  const el = document.querySelector(`#${id}`);
  expect(el).toBeTruthy();
  await fireEvent.input(el!, { target: { value } });
}

async function submitFormContaining(id: string) {
  const anchor = document.querySelector(`#${id}`);
  expect(anchor).toBeTruthy();
  const form = anchor!.closest("form");
  expect(form).toBeTruthy();
  await fireEvent.submit(form!);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DocumentActionsDialogs: structuredApiErrorMessage delegation keeps error strings byte-identical", () => {
  it("renders 'userMessage recoveryHint' for a StructuredLedgerApiError (void)", async () => {
    stubRejectingFetch(STRUCTURED_ERROR);
    renderDialogs("void");
    await fillInput("void-reason", "duplicate billing entry");
    await submitFormContaining("void-reason");
    expect(
      await screen.findByText(
        "This fiscal period is locked. Open a new period or post an adjustment.",
      ),
    ).toBeTruthy();
  });

  it("renders the Error message for a generic Error (void)", async () => {
    stubRejectingFetch(new Error("network down"));
    renderDialogs("void");
    await fillInput("void-reason", "duplicate billing entry");
    await submitFormContaining("void-reason");
    expect(await screen.findByText("network down")).toBeTruthy();
  });

  it("renders the void fallback for a non-Error throw (void)", async () => {
    stubRejectingFetch("boom");
    renderDialogs("void");
    await fillInput("void-reason", "duplicate billing entry");
    await submitFormContaining("void-reason");
    expect(await screen.findByText("Void failed.")).toBeTruthy();
  });

  it("keeps the attach-tax fallback byte-identical for a non-Error throw", async () => {
    stubRejectingFetch("boom");
    renderDialogs("attach_tax");
    await fillInput("tax-inv-no", "TIV-2026-0001");
    await fillInput("tax-input-vat", "7.00");
    await submitFormContaining("tax-inv-no");
    expect(await screen.findByText("Failed to attach tax invoice.")).toBeTruthy();
  });

  it("keeps the credit-note fallback byte-identical for a non-Error throw", async () => {
    stubRejectingFetch("boom");
    renderDialogs("credit_note");
    // cnAmountTx and cnReasonCode are auto-populated by the mode's $effect.
    await submitFormContaining("cn-date");
    expect(await screen.findByText("Failed to issue credit note.")).toBeTruthy();
  });
});

describe("documents page: local DocRow deduped onto the component's exported DocSummaryRow", () => {
  it("has no local DocRow interface and imports + uses DocSummaryRow at all 5 former sites", () => {
    const src = readFileSync(join(process.cwd(), "src/routes/documents/+page.svelte"), "utf8");
    // The duplicate interface is gone; the token must not appear anywhere.
    expect(src).not.toContain("interface DocRow");
    expect(src).not.toMatch(/\bDocRow\b/);
    // The type comes from the existing component import...
    expect(src).toContain("type DocSummaryRow,");
    expect(src).toContain('} from "$lib/components/DocumentActionsDialogs.svelte";');
    // ...and is used at exactly the 5 former DocRow sites (docs state,
    // printDoc, editingDoc, actionDoc, apiFetch items) — 1 import + 5 uses.
    expect((src.match(/\bDocSummaryRow\b/g) ?? []).length).toBe(6);
  });
});

describe("DocumentActionsDialogs: 3x StructuredLedgerApiError catch chains delegate to the shared util", () => {
  it("has no local helper and no inline structured-error branch", () => {
    const src = readFileSync(
      join(process.cwd(), "src/lib/components/DocumentActionsDialogs.svelte"),
      "utf8",
    );
    // The local actionErrorMessage helper is gone; the "userMessage recoveryHint"
    // rendering is single-sourced in utils.ts (structuredApiErrorMessage), so
    // this file must neither define nor re-implement it.
    expect(src).not.toContain("actionErrorMessage");
    expect((src.match(/err instanceof StructuredLedgerApiError/g) ?? []).length).toBe(0);
    // All three catch sites delegate with the byte-identical fallback strings.
    expect(src).toContain('actionError = structuredApiErrorMessage(err, "Void failed.");');
    expect(src).toContain(
      'actionError = structuredApiErrorMessage(err, "Failed to attach tax invoice.");',
    );
    expect(src).toContain(
      'actionError = structuredApiErrorMessage(err, "Failed to issue credit note.");',
    );
    // No leftover inline instanceof-Error ternaries in this file.
    expect(src).not.toContain("err instanceof Error");
  });

  it("single-sources the rendering contract in the shared utils.ts", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/utils.ts"), "utf8");
    expect((src.match(/export function structuredApiErrorMessage\(/g) ?? []).length).toBe(1);
    // The structured-error branch and the errMessage delegation live exactly once.
    expect((src.match(/err instanceof StructuredLedgerApiError/g) ?? []).length).toBe(1);
    expect(src).toContain("errMessage(err, fallback)");
    // errMessage itself is untouched.
    expect(src).toContain("err instanceof Error ? err.message : fallback");
  });
});
