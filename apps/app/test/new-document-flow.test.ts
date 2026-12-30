import { beforeEach, describe, expect, it, vi } from "vitest";
import { StructuredLedgerApiError } from "../src/lib/api/client.ts";
import type { NewDocumentSubmitInput } from "../src/lib/api/documents.ts";
import { newDocumentFlow } from "../src/lib/state/new-document-flow.svelte.ts";

const {
  loadDocumentFormRefsMock,
  quickCreateContactMock,
  createDocumentDraftMock,
  toastSuccessMock,
} = vi.hoisted(() => ({
  loadDocumentFormRefsMock: vi.fn(),
  quickCreateContactMock: vi.fn(),
  createDocumentDraftMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}));

vi.mock("#lib/api/documents.ts", () => ({
  loadDocumentFormRefs: (...args: unknown[]) => loadDocumentFormRefsMock(...args),
  quickCreateContact: (...args: unknown[]) => quickCreateContactMock(...args),
  createDocumentDraft: (...args: unknown[]) => createDocumentDraftMock(...args),
}));

vi.mock("svelte-sonner", () => ({
  toast: { success: (...args: unknown[]) => toastSuccessMock(...args) },
}));

const CONTACTS = [
  { id: "c1", name: "Acme Vendor", contact_type: "vendor", legal_type: "corporate" },
];
const ACCOUNTS = [
  { id: "a1", code: "5210", name_en: "Office Expenses", account_type: "expense", is_active: true },
];

// reset() intentionally keeps the refs cache; tests also clear it for isolation.
function hardReset() {
  newDocumentFlow.reset();
  newDocumentFlow.refsLoaded = false;
  newDocumentFlow.contacts = [];
  newDocumentFlow.accounts = [];
}

describe("newDocumentFlow (shared new-document dialog state)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hardReset();
  });

  it("opens the dialog and lazy-loads form refs exactly once", async () => {
    loadDocumentFormRefsMock.mockResolvedValue({ contacts: CONTACTS, accounts: ACCOUNTS });

    await newDocumentFlow.openDialog();
    expect(newDocumentFlow.open).toBe(true);
    expect(newDocumentFlow.error).toBe("");
    expect(newDocumentFlow.refsLoaded).toBe(true);
    expect(newDocumentFlow.contacts).toEqual(CONTACTS);
    expect(newDocumentFlow.accounts).toEqual(ACCOUNTS);
    expect(loadDocumentFormRefsMock).toHaveBeenCalledTimes(1);

    await newDocumentFlow.openDialog();
    expect(loadDocumentFormRefsMock).toHaveBeenCalledTimes(1); // cached, not refetched
    expect(newDocumentFlow.contacts).toEqual(CONTACTS);
  });

  it("clears a stale error when the dialog opens", async () => {
    newDocumentFlow.error = "stale error from a previous attempt";
    loadDocumentFormRefsMock.mockResolvedValue({ contacts: [], accounts: [] });

    await newDocumentFlow.openDialog();
    expect(newDocumentFlow.error).toBe("");
    expect(newDocumentFlow.open).toBe(true);
  });

  it("surfaces a ref-load failure, keeps the dialog open, and allows retry", async () => {
    loadDocumentFormRefsMock.mockRejectedValue(new Error("network down"));

    await newDocumentFlow.openDialog();
    expect(newDocumentFlow.open).toBe(true);
    expect(newDocumentFlow.error).toBe("network down");
    expect(newDocumentFlow.refsLoaded).toBe(false); // not cached: next open retries

    loadDocumentFormRefsMock.mockResolvedValue({ contacts: CONTACTS, accounts: ACCOUNTS });
    await newDocumentFlow.openDialog();
    expect(loadDocumentFormRefsMock).toHaveBeenCalledTimes(2);
    expect(newDocumentFlow.error).toBe("");
    expect(newDocumentFlow.refsLoaded).toBe(true);
  });

  it("falls back when ref loading rejects with a non-Error", async () => {
    loadDocumentFormRefsMock.mockRejectedValue("boom");

    await newDocumentFlow.openDialog();
    expect(newDocumentFlow.error).toBe("Failed to load contacts and accounts.");
  });

  it("quick-creates a contact: appends to the list, toasts, returns the new id", async () => {
    loadDocumentFormRefsMock.mockResolvedValue({ contacts: CONTACTS, accounts: ACCOUNTS });
    await newDocumentFlow.openDialog();
    quickCreateContactMock.mockResolvedValue({
      id: "c2",
      name: "New Vendor",
      contact_type: "vendor",
      legal_type: "individual",
    });

    const id = await newDocumentFlow.createContact({
      name: "New Vendor",
      contactType: "vendor",
      legalType: "individual",
    });

    expect(id).toBe("c2");
    expect(newDocumentFlow.contacts).toHaveLength(2);
    expect(newDocumentFlow.contacts[1]).toEqual({
      id: "c2",
      name: "New Vendor",
      contact_type: "vendor",
      legal_type: "individual",
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Added contact New Vendor");
    expect(newDocumentFlow.error).toBe("");
  });

  it("quick-create failure returns null, records the error, and leaves contacts untouched", async () => {
    loadDocumentFormRefsMock.mockResolvedValue({ contacts: CONTACTS, accounts: ACCOUNTS });
    await newDocumentFlow.openDialog();
    quickCreateContactMock.mockRejectedValue(new Error("duplicate name"));

    const id = await newDocumentFlow.createContact({
      name: "Dup",
      contactType: "vendor",
      legalType: "corporate",
    });

    expect(id).toBeNull();
    expect(newDocumentFlow.error).toBe("duplicate name");
    expect(newDocumentFlow.contacts).toHaveLength(1);
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("falls back on a non-Error quick-create rejection", async () => {
    quickCreateContactMock.mockRejectedValue(undefined);

    const id = await newDocumentFlow.createContact({
      name: "X",
      contactType: "customer",
      legalType: "corporate",
    });

    expect(id).toBeNull();
    expect(newDocumentFlow.error).toBe("Failed to create contact.");
  });

  it("closeDialog closes the dialog", () => {
    newDocumentFlow.open = true;
    newDocumentFlow.closeDialog();
    expect(newDocumentFlow.open).toBe(false);
  });

  it("reset() clears open/submitting/error but keeps the refs cache across navigations", async () => {
    loadDocumentFormRefsMock.mockResolvedValue({ contacts: CONTACTS, accounts: ACCOUNTS });
    await newDocumentFlow.openDialog();
    newDocumentFlow.submitting = true;
    newDocumentFlow.error = "stale";

    newDocumentFlow.reset();

    expect(newDocumentFlow.open).toBe(false);
    expect(newDocumentFlow.submitting).toBe(false);
    expect(newDocumentFlow.error).toBe("");
    expect(newDocumentFlow.refsLoaded).toBe(true);
    expect(newDocumentFlow.contacts).toEqual(CONTACTS);
    expect(newDocumentFlow.accounts).toEqual(ACCOUNTS);
  });
});

const SUBMIT_INPUT: NewDocumentSubmitInput = {
  moduleId: "core.expenses",
  kind: "core.expense",
  postImmediately: true,
  payload: {
    contactId: "c1",
    contactName: "Acme Vendor",
    accountId: "a1",
    docDate: "2026-12-30",
    currency: "THB",
    amount: "100.00",
    description: "Test expense",
  },
};

describe("newDocumentFlow.submit (shared submit flow)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hardReset();
  });

  it("posted: closes the dialog, toasts the doc number, fires onPosted + onSettled(true)", async () => {
    createDocumentDraftMock.mockResolvedValue({ docNumber: "EXP-2026-0001" });
    newDocumentFlow.open = true;
    newDocumentFlow.error = "stale";
    const onPosted = vi.fn();
    const onSettled = vi.fn();

    await newDocumentFlow.submit(SUBMIT_INPUT, {
      fallbackError: "Failed to create draft.",
      onPosted,
      onSettled,
    });

    expect(createDocumentDraftMock).toHaveBeenCalledWith(SUBMIT_INPUT);
    expect(newDocumentFlow.open).toBe(false);
    expect(newDocumentFlow.error).toBe("");
    expect(toastSuccessMock).toHaveBeenCalledWith("Posted EXP-2026-0001");
    expect(onPosted).toHaveBeenCalledWith("EXP-2026-0001");
    expect(onSettled).toHaveBeenCalledWith(true);
    expect(newDocumentFlow.submitting).toBe(false);
  });

  it("draft: fires onDraftSaved, toasts the inbox-saved copy, onSettled(false), never onPosted", async () => {
    createDocumentDraftMock.mockResolvedValue({});
    newDocumentFlow.open = true;
    const onDraftSaved = vi.fn();
    const onPosted = vi.fn();
    const onSettled = vi.fn();

    await newDocumentFlow.submit(SUBMIT_INPUT, {
      fallbackError: "Failed to create document.",
      onDraftSaved,
      onPosted,
      onSettled,
    });

    expect(newDocumentFlow.open).toBe(false);
    expect(onDraftSaved).toHaveBeenCalledTimes(1);
    expect(onPosted).not.toHaveBeenCalled();
    expect(toastSuccessMock).toHaveBeenCalledWith("Saved draft to Approval Inbox.");
    expect(onSettled).toHaveBeenCalledWith(false);
    expect(newDocumentFlow.submitting).toBe(false);
  });

  it("maps StructuredLedgerApiError to 'userMessage recoveryHint' and keeps the dialog open for retry", async () => {
    createDocumentDraftMock.mockRejectedValue(
      new StructuredLedgerApiError({
        code: "LEDGER_PERIOD_LOCKED",
        userMessage: "This fiscal period is locked.",
        technicalDetail: "Period 2026-12 is locked",
        recoveryHint: "Open a new period or post an adjustment.",
        fixTarget: "open_period_picker",
      }),
    );
    newDocumentFlow.open = true;
    const onSettled = vi.fn();

    await newDocumentFlow.submit(SUBMIT_INPUT, {
      fallbackError: "Failed to create draft.",
      onSettled,
    });

    expect(newDocumentFlow.error).toBe(
      "This fiscal period is locked. Open a new period or post an adjustment.",
    );
    expect(newDocumentFlow.open).toBe(true);
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(onSettled).not.toHaveBeenCalled();
    expect(newDocumentFlow.submitting).toBe(false);
  });

  it("uses the Error message for generic rejections and the page fallback copy otherwise", async () => {
    createDocumentDraftMock.mockRejectedValue(new Error("network down"));
    await newDocumentFlow.submit(SUBMIT_INPUT, { fallbackError: "Failed to create document." });
    expect(newDocumentFlow.error).toBe("network down");

    createDocumentDraftMock.mockRejectedValue("boom");
    await newDocumentFlow.submit(SUBMIT_INPUT, { fallbackError: "Failed to create draft." });
    expect(newDocumentFlow.error).toBe("Failed to create draft.");
    expect(newDocumentFlow.submitting).toBe(false);
  });

  it("sets submitting synchronously before the request and clears it after settle", async () => {
    let settleRequest: (value: unknown) => void = () => {};
    createDocumentDraftMock.mockReturnValue(
      new Promise((resolve) => {
        settleRequest = resolve;
      }),
    );
    newDocumentFlow.error = "stale";

    const pending = newDocumentFlow.submit(SUBMIT_INPUT, { fallbackError: "Failed." });

    expect(newDocumentFlow.submitting).toBe(true); // set before any await — dialog disables immediately
    expect(newDocumentFlow.error).toBe(""); // stale error cleared synchronously
    settleRequest({ docNumber: "EXP-1" });
    await pending;
    expect(newDocumentFlow.submitting).toBe(false);
  });
});
