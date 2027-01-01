import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import NewDocumentDialog from "../src/lib/components/NewDocumentDialog.svelte";
import { en } from "../src/lib/i18n/en.ts";
import { th } from "../src/lib/i18n/th.ts";
import { workspace } from "../src/lib/state/workspace.svelte.ts";

const ACCOUNTS = [
  {
    id: "01950000-0000-7000-8000-000000005210",
    code: "5210",
    name_en: "Cloud Hosting Expense",
    account_type: "expense",
    is_active: true,
  },
];

const CONTACTS = [
  {
    id: "01950000-0000-7000-8000-000000009001",
    name: "Acme Cloud Co.",
    contact_type: "vendor",
    legal_type: "company",
  },
];

function renderDialog(withQuickAdd: boolean) {
  return render(NewDocumentDialog, {
    props: {
      open: true,
      contacts: withQuickAdd ? [] : CONTACTS,
      accounts: ACCOUNTS,
      defaultCurrency: "THB",
      onClose: vi.fn(),
      onSubmit: vi.fn(),
      ...(withQuickAdd ? { onCreateContact: vi.fn() } : {}),
    },
  });
}

// bits-ui selects open on pointerdown/click and commit options on pointerup/click
// (same interaction pattern as manual-entry.test.ts and tax-borne-by-select.test.ts).
async function openSelect(trigger: HTMLElement) {
  await fireEvent.pointerDown(trigger);
  await fireEvent.click(trigger);
}

async function pickOption(name: string) {
  const option = await screen.findByRole("option", { name });
  await fireEvent.pointerUp(option);
  await fireEvent.click(option);
}

afterEach(() => {
  cleanup();
  workspace.setLocale("en");
});

describe("NewDocumentDialog — WHT income-type options single source of truth", () => {
  it("renders all 8 shared options and keeps the trigger label in sync (en)", async () => {
    renderDialog(false);
    const trigger = document.getElementById("doc-wht-type")!;

    // Default state "none" → trigger shows the shared None label.
    expect(trigger.textContent).toContain(en.documents.whtNone);

    await openSelect(trigger);
    // The {#each} over whtIncomeTypeOptions renders every option with its label.
    for (const label of [
      en.documents.whtNone,
      en.documents.whtTransport,
      en.documents.whtAdvertising,
      en.documents.whtService,
      en.documents.whtContractor,
      en.documents.whtRent,
      en.documents.whtPrize,
      en.documents.whtForeignPnd54,
    ]) {
      expect(screen.getByRole("option", { name: label })).toBeTruthy();
    }

    await pickOption(en.documents.whtTransport);
    expect(trigger.textContent).toContain(en.documents.whtTransport);

    await openSelect(trigger);
    await pickOption(en.documents.whtForeignPnd54);
    expect(trigger.textContent).toContain(en.documents.whtForeignPnd54);
  });

  it("stays locale-reactive: Thai labels on the trigger and options (th)", async () => {
    workspace.setLocale("th");
    renderDialog(false);
    const trigger = document.getElementById("doc-wht-type")!;

    expect(trigger.textContent).toContain(th.documents.whtNone);

    await openSelect(trigger);
    for (const label of [
      th.documents.whtNone,
      th.documents.whtTransport,
      th.documents.whtAdvertising,
      th.documents.whtService,
      th.documents.whtContractor,
      th.documents.whtRent,
      th.documents.whtPrize,
      th.documents.whtForeignPnd54,
    ]) {
      expect(screen.getByRole("option", { name: label })).toBeTruthy();
    }

    await pickOption(th.documents.whtTransport);
    expect(trigger.textContent).toContain(th.documents.whtTransport);
  });
});

describe("NewDocumentDialog — quick-add legal-type trigger via translateCode", () => {
  it("maps every legal type code to its status label (en)", async () => {
    renderDialog(true);
    const trigger = screen.getByLabelText(en.contacts.legalTypeLabel) as HTMLElement;

    // Default newContactLegalType is "corporate".
    expect(trigger.textContent).toContain(en.statuses.corporate);

    await openSelect(trigger);
    await pickOption(en.statuses.individual);
    expect(trigger.textContent).toContain(en.statuses.individual);

    await openSelect(trigger);
    await pickOption(en.statuses.foreign_corporate);
    expect(trigger.textContent).toContain(en.statuses.foreign_corporate);
  });

  it("maps every legal type code to its Thai status label (th)", async () => {
    workspace.setLocale("th");
    renderDialog(true);
    const trigger = screen.getByLabelText(th.contacts.legalTypeLabel) as HTMLElement;

    expect(trigger.textContent).toContain(th.statuses.corporate);

    await openSelect(trigger);
    await pickOption(th.statuses.individual);
    expect(trigger.textContent).toContain(th.statuses.individual);

    await openSelect(trigger);
    await pickOption(th.statuses.foreign_corporate);
    expect(trigger.textContent).toContain(th.statuses.foreign_corporate);
  });
});
