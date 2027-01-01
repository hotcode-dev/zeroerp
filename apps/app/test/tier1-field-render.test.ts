import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import type { Tier1UiSchema } from "@zeroerp/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Tier1ScreenRenderer from "../src/lib/components/Tier1ScreenRenderer.svelte";
import { workspace } from "../src/lib/state/workspace.svelte.ts";

// The singleton form loop and the create-dialog loop were deduped onto one
// shared {#snippet} (Ponytail Rung 2). These tests pin the e2e id/testid
// contract that apps/app/e2e/modules/*.spec.ts assert on, plus the intentional
// divergences the snippet must preserve: the singleton form honors
// field.readOnly (disabled inputs, no asterisk, no clear button, textarea
// spans the two-column grid) while the create dialog ignores it.
const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));

// happy-dom's HTMLInputElement.value getter throws for file inputs whose
// internal FileList was never initialized (Svelte creates the element before
// setting type="file", and Input binds value/files). Real browsers are
// unaffected — the file_attachment branch renders identically before and after
// the snippet dedupe — so shim the getter here to let the component tests
// exercise that branch.
{
  const proto = window.HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  if (desc?.get) {
    const originalGet = desc.get;
    Object.defineProperty(proto, "value", {
      configurable: true,
      enumerable: true,
      get(this: HTMLInputElement) {
        try {
          return originalGet.call(this);
        } catch {
          return this.type === "file" ? "" : originalGet.call(this);
        }
      },
      ...(desc.set ? { set: desc.set } : {}),
    });
  }
}

vi.mock("#lib/api/client.ts", () => ({
  apiFetch: h.apiFetch,
  apiDownload: vi.fn(),
  getActiveEntityId: vi.fn(() => ""),
  setActiveEntityId: vi.fn(),
}));
vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const PROFILE_DATA = {
  displayName: "Ada",
  notes: "Founder notes",
  status: "a",
  active: true,
  receipt: "abcdef0123456789abcd",
  lockedText: "read-only value",
  lockedFile: "1111222233334444",
};

const BLOCK_PATHS: Record<string, unknown> = {
  "/api/v1/m/ext.test/profile": PROFILE_DATA,
  "/api/v1/m/ext.test/rows": { items: [] },
};

const SCHEMA: Tier1UiSchema = {
  schemaVersion: 1,
  id: "ext.test",
  titleEn: "Test Screen",
  blocks: [
    {
      type: "form",
      id: "profile",
      titleEn: "Profile",
      sourcePath: "/profile",
      submitPath: "/profile",
      method: "PUT",
      fields: [
        { name: "displayName", labelEn: "Display Name", type: "text", required: true },
        { name: "notes", labelEn: "Notes", type: "textarea" },
        {
          name: "status",
          labelEn: "Status",
          type: "select",
          options: [{ value: "a", labelEn: "Alpha" }],
        },
        { name: "active", labelEn: "Active", type: "boolean" },
        { name: "receipt", labelEn: "Receipt", type: "file_attachment" },
        {
          name: "lockedText",
          labelEn: "Locked Text",
          type: "text",
          readOnly: true,
          required: true,
        },
        { name: "lockedFile", labelEn: "Locked File", type: "file_attachment", readOnly: true },
      ],
    },
    {
      type: "table",
      id: "rows",
      titleEn: "Rows",
      sourcePath: "/rows",
      columns: [{ key: "name", labelEn: "Name" }],
      createForm: {
        buttonLabelEn: "Add Row",
        titleEn: "Add Row",
        submitPath: "/rows",
        fields: [
          { name: "name", labelEn: "Name", type: "text", required: true },
          { name: "desc", labelEn: "Description", type: "textarea" },
          {
            name: "status",
            labelEn: "Status",
            type: "select",
            options: [{ value: "a", labelEn: "Alpha" }],
          },
          { name: "flag", labelEn: "Flag", type: "boolean" },
          {
            name: "receipt",
            labelEn: "Receipt",
            type: "file_attachment",
            defaultValue: "0123456789abcdef",
          },
          { name: "roName", labelEn: "RO Name", type: "text", readOnly: true, required: true },
        ],
      },
    },
  ],
};

async function renderScreen() {
  render(Tier1ScreenRenderer, { props: { moduleId: "ext.test", schema: SCHEMA } });
  await waitFor(() => {
    expect(document.getElementById("tier1-form-profile-displayName")).toBeTruthy();
  });
}

async function openCreateDialog() {
  await renderScreen();
  fireEvent.click(screen.getByTestId("tier1-table-rows-create-btn"));
  await waitFor(() => {
    expect(document.getElementById("tier1-name")).toBeTruthy();
  });
}

function labelForField(id: string): string {
  const label = document.querySelector(`label[for="${id}"]`);
  expect(label, `label for #${id}`).toBeTruthy();
  return label!.textContent ?? "";
}

function inputValue(id: string): string {
  const el = document.getElementById(id);
  expect(el, `#${id}`).toBeTruthy();
  return (el as HTMLInputElement | HTMLTextAreaElement).value;
}

describe("Tier1ScreenRenderer singleton form loop (shared snippet)", () => {
  beforeEach(() => {
    workspace.reset();
    h.apiFetch.mockReset();
    h.apiFetch.mockImplementation(async (path: string) => {
      if (!(path in BLOCK_PATHS)) throw new Error(`unexpected apiFetch call: ${path}`);
      return BLOCK_PATHS[path];
    });
  });

  afterEach(() => {
    cleanup();
    workspace.reset();
    vi.restoreAllMocks();
  });

  it("renders every field type under tier1-form-<block>-<field> ids byte-for-byte", async () => {
    await renderScreen();
    for (const name of [
      "displayName",
      "notes",
      "status",
      "active",
      "receipt",
      "lockedText",
      "lockedFile",
    ]) {
      expect(document.getElementById(`tier1-form-profile-${name}`), `#${name}`).toBeTruthy();
    }
    expect(screen.getByTestId("tier1-form-profile-submit")).toBeTruthy();
  });

  it("honors field.readOnly: disabled inputs, no asterisk, no clear button", async () => {
    await renderScreen();
    const lockedText = document.getElementById("tier1-form-profile-lockedText")!;
    expect(lockedText.hasAttribute("disabled")).toBe(true);
    expect(labelForField("tier1-form-profile-lockedText")).not.toContain("*");

    const lockedFile = document.getElementById("tier1-form-profile-lockedFile")!;
    expect(lockedFile.hasAttribute("disabled")).toBe(true);
    expect(document.getElementById("tier1-form-profile-lockedFile-clear")).toBeNull();

    // Non-readOnly file field with a stored sha: clear button id + testid.
    const receiptClear = document.getElementById("tier1-form-profile-receipt-clear");
    expect(receiptClear).toBeTruthy();
    expect(receiptClear!.getAttribute("data-testid")).toBe("tier1-form-profile-receipt-clear");

    // Required + editable: asterisk shown, not disabled.
    const displayName = document.getElementById("tier1-form-profile-displayName")!;
    expect(displayName.hasAttribute("disabled")).toBe(false);
    expect(labelForField("tier1-form-profile-displayName")).toContain("*");
  });

  it("spans only the singleton textarea across the two-column grid", async () => {
    await renderScreen();
    const notesWrapper = document.getElementById("tier1-form-profile-notes")!.parentElement;
    expect(notesWrapper!.className).toContain("sm:col-span-2");
    const textWrapper = document.getElementById("tier1-form-profile-displayName")!.parentElement;
    expect(textWrapper!.className).not.toContain("sm:col-span-2");
  });

  it("keeps disabled:opacity-60 on the singleton select", async () => {
    await renderScreen();
    const status = document.getElementById("tier1-form-profile-status")!;
    expect(status.className).toContain("disabled:opacity-60");
  });

  it("writes typed values and boolean toggles through the immutable-spread writer", async () => {
    await renderScreen();
    const displayName = document.getElementById("tier1-form-profile-displayName")!;
    await fireEvent.input(displayName, { target: { value: "Grace" } });
    await waitFor(() => {
      expect(inputValue("tier1-form-profile-displayName")).toBe("Grace");
    });
    // The keyed-record spread must not clobber sibling fields.
    expect(inputValue("tier1-form-profile-notes")).toBe("Founder notes");

    const active = document.getElementById("tier1-form-profile-active")!;
    expect((active as HTMLInputElement).checked).toBe(true);
    await fireEvent.change(active, { target: { checked: false } });
    await waitFor(() => {
      expect((active as HTMLInputElement).checked).toBe(false);
    });
  });
});

describe("Tier1ScreenRenderer create-dialog loop (shared snippet)", () => {
  beforeEach(() => {
    workspace.reset();
    h.apiFetch.mockReset();
    h.apiFetch.mockImplementation(async (path: string) => {
      if (!(path in BLOCK_PATHS)) throw new Error(`unexpected apiFetch call: ${path}`);
      return BLOCK_PATHS[path];
    });
  });

  afterEach(() => {
    cleanup();
    workspace.reset();
    vi.restoreAllMocks();
  });

  it("renders every field under tier1-<field> ids and keeps the create/submit buttons", async () => {
    await openCreateDialog();
    for (const name of ["name", "desc", "status", "flag", "receipt", "roName"]) {
      expect(document.getElementById(`tier1-${name}`), `#tier1-${name}`).toBeTruthy();
    }
    expect(screen.getByTestId("tier1-create-submit-btn")).toBeTruthy();
  });

  it("preserves the divergence: field.readOnly is ignored (never disabled)", async () => {
    await openCreateDialog();
    const roName = document.getElementById("tier1-roName")!;
    expect(roName.hasAttribute("disabled")).toBe(false);
    // Asterisk is NOT gated by readOnly in the create dialog.
    expect(labelForField("tier1-roName")).toContain("*");

    const flag = document.getElementById("tier1-flag")!;
    expect(flag.hasAttribute("disabled")).toBe(false);

    // defaultValue sha renders the clear button with the tier1- prefix.
    const receiptClear = document.getElementById("tier1-receipt-clear");
    expect(receiptClear).toBeTruthy();
    expect(receiptClear!.getAttribute("data-testid")).toBe("tier1-receipt-clear");
    expect(document.getElementById("tier1-receipt")!.hasAttribute("disabled")).toBe(false);
  });

  it("keeps create-dialog wrapper/select classes free of singleton-only styles", async () => {
    await openCreateDialog();
    const descWrapper = document.getElementById("tier1-desc")!.parentElement;
    expect(descWrapper!.className).not.toContain("sm:col-span-2");
    const status = document.getElementById("tier1-status")!;
    expect(status.className).not.toContain("disabled:opacity-60");
  });

  it("writes typed values and boolean toggles through the flat-mutation writer", async () => {
    await openCreateDialog();
    const name = document.getElementById("tier1-name")!;
    await fireEvent.input(name, { target: { value: "Row One" } });
    await waitFor(() => {
      expect(inputValue("tier1-name")).toBe("Row One");
    });
    // Flat mutation must not clobber sibling fields.
    expect(inputValue("tier1-desc")).toBe("");

    const flag = document.getElementById("tier1-flag")!;
    await fireEvent.change(flag, { target: { checked: true } });
    await waitFor(() => {
      expect((flag as HTMLInputElement).checked).toBe(true);
    });
  });
});
