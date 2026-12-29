import { beforeEach, describe, expect, it, vi } from "vitest";
import { newDocumentFlow } from "../src/lib/state/new-document-flow.svelte.ts";

const { loadDocumentFormRefsMock, quickCreateContactMock, toastSuccessMock } = vi.hoisted(() => ({
  loadDocumentFormRefsMock: vi.fn(),
  quickCreateContactMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}));

vi.mock("#lib/api/documents.ts", () => ({
  loadDocumentFormRefs: (...args: unknown[]) => loadDocumentFormRefsMock(...args),
  quickCreateContact: (...args: unknown[]) => quickCreateContactMock(...args),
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
