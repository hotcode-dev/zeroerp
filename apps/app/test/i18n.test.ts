import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import ManualJournalDialog from "../src/lib/components/ManualJournalDialog.svelte";
import NewDocumentDialog from "../src/lib/components/NewDocumentDialog.svelte";
import { en } from "../src/lib/i18n/en.ts";
import { translateCode } from "../src/lib/i18n/index.ts";
import { th } from "../src/lib/i18n/th.ts";
import { workspace } from "../src/lib/state/workspace.svelte.ts";
import SettingsPage from "../src/routes/settings/+page.svelte";

const ALLOWED_LOANWORD_ONLY_KEYS = new Set([
  "appName",
  "views.cpaShort",
  "settlements.colWht",
  "items.colSku",
  "settings.tabApiKeys",
]);

function flattenEntries(obj: Record<string, unknown>, prefix = ""): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out.push([path, value]);
    } else if (value && typeof value === "object") {
      out.push(...flattenEntries(value as Record<string, unknown>, path));
    }
  }
  return out;
}

describe("Thai i18n dictionary completeness", () => {
  it("keeps 100% key parity between en and th and translates all non-loanword strings into Thai", () => {
    const enEntries = flattenEntries(en);
    const thEntries = flattenEntries(th);
    expect(thEntries.map(([k]) => k)).toEqual(enEntries.map(([k]) => k));

    const missingThai: string[] = [];
    for (const [key, value] of thEntries) {
      expect(value.trim().length, `Empty Thai translation for ${key}`).toBeGreaterThan(0);
      if (ALLOWED_LOANWORD_ONLY_KEYS.has(key)) continue;
      if (!/[\u0E00-\u0E7F]/.test(value)) {
        missingThai.push(`${key}=${JSON.stringify(value)}`);
      }
    }
    expect(missingThai).toEqual([]);
  });

  it("translates dynamic status and enum codes via translateCode", () => {
    expect(translateCode(th, "posted")).toBe("ลงบัญชีแล้ว");
    expect(translateCode(th, "soft_closed")).toBe("ปิดงวดชั่วคราว");
    expect(translateCode(th, "thai_co_ltd")).toBe("บริษัทจำกัด (ไทย)");
    expect(translateCode(th, "central_bank_buy")).toBe("อัตราซื้อธนาคารกลาง");
    expect(translateCode(en, "soft_closed")).toBe("Soft Closed");
  });
});

describe("Thai UI rendering when workspace.locale === 'th'", () => {
  afterEach(() => {
    cleanup();
    workspace.setLocale("en");
    vi.restoreAllMocks();
  });

  it("renders ManualJournalDialog and NewDocumentDialog in Thai", () => {
    workspace.setLocale("th");

    const accounts = [
      {
        id: "01950000-0000-7000-8000-000000001010",
        code: "1010",
        name_en: "Cash",
        account_type: "asset",
        is_active: true,
      },
      {
        id: "01950000-0000-7000-8000-000000005210",
        code: "5210",
        name_en: "Cloud Hosting Expense",
        account_type: "expense",
        is_active: true,
      },
    ];

    render(ManualJournalDialog, {
      props: {
        open: true,
        accounts,
        defaultCurrency: "THB",
        onClose: vi.fn(),
        onSubmit: vi.fn(),
      },
    });

    expect(screen.getByText(th.ledger.manualJournalTitle)).toBeTruthy();
    expect(screen.getByRole("button", { name: th.ledger.postJournalEntry })).toBeTruthy();

    render(NewDocumentDialog, {
      props: {
        open: true,
        contacts: [],
        accounts,
        defaultCurrency: "THB",
        onClose: vi.fn(),
        onSubmit: vi.fn(),
      },
    });

    expect(screen.getByRole("button", { name: th.documents.saveAsDraft })).toBeTruthy();
    expect(screen.getByRole("button", { name: th.documents.createAndPost })).toBeTruthy();
  });

  it("renders SettingsPage tabs and headings in Thai", async () => {
    workspace.setLocale("th");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    render(SettingsPage);

    expect(await screen.findByText(th.settings.title)).toBeTruthy();
    expect(screen.getByRole("tab", { name: th.settings.tabModules })).toBeTruthy();
    expect(screen.getByRole("tab", { name: th.settings.tabEntities })).toBeTruthy();
    expect(screen.getByRole("tab", { name: th.settings.tabPairing })).toBeTruthy();
    expect(screen.getByRole("tab", { name: th.settings.tabTax })).toBeTruthy();
  });
});
