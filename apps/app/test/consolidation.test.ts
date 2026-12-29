import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspace } from "../src/lib/state/workspace.svelte.ts";
import ConsolidationPage from "../src/routes/consolidation/+page.svelte";

const ENTITY_A = "01950000-0000-7000-8000-0000000000a1";
const ENTITY_B = "01950000-0000-7000-8000-0000000000b1";
const ENTITY_D = "01950000-0000-7000-8000-0000000000d1";
const ENTITY_G = "01950000-0000-7000-8000-0000000000e1"; // THB, pack.global (cross-pack eligible, Increment 3)

const TB_PAYLOAD = {
  fromDate: "2026-01-01",
  toDate: "2026-12-31",
  functionalCurrency: "THB",
  activePackId: "pack.th",
  entities: [
    {
      entityId: ENTITY_A,
      legalName: "Entity A Co.",
      functionalCurrency: "THB",
      activePackId: "pack.th",
    },
    {
      entityId: ENTITY_B,
      legalName: "Entity B Co.",
      functionalCurrency: "THB",
      activePackId: "pack.th",
    },
    {
      entityId: ENTITY_G,
      legalName: "Entity G Co.",
      functionalCurrency: "THB",
      activePackId: "pack.global",
    },
  ],
  rows: [
    {
      accountId: "01950000-0000-7000-8000-0000000000c1",
      code: "1010",
      nameEn: "Cash & Bank (Default)",
      accountType: "asset",
      openingDebit: "0.00",
      openingCredit: "0.00",
      periodDebit: "4000.50",
      periodCredit: "120.25",
      closingDebit: "3880.25",
      closingCredit: "0.00",
      contributions: [
        {
          entityId: ENTITY_A,
          sourcePackId: "pack.th",
          mappedFromCode: "1110",
          openingDebit: "0.00",
          openingCredit: "0.00",
          periodDebit: "1500.00",
          periodCredit: "0.00",
          closingDebit: "1500.00",
          closingCredit: "0.00",
        },
        {
          entityId: ENTITY_B,
          sourcePackId: "pack.th",
          mappedFromCode: "1110",
          openingDebit: "0.00",
          openingCredit: "0.00",
          periodDebit: "2500.50",
          periodCredit: "120.25",
          closingDebit: "2380.25",
          closingCredit: "0.00",
        },
        {
          entityId: ENTITY_G,
          sourcePackId: "pack.global",
          mappedFromCode: "1010",
          openingDebit: "0.00",
          openingCredit: "0.00",
          periodDebit: "1000.00",
          periodCredit: "0.00",
          closingDebit: "1000.00",
          closingCredit: "0.00",
        },
      ],
    },
  ],
  sha256Digest: "a3".repeat(32),
};

const PNL_PAYLOAD = {
  revenue: [
    {
      code: "4100",
      nameEn: "Revenue",
      accountType: "revenue",
      periodDebit: "0.00",
      periodCredit: "3500.50",
    },
  ],
  expenses: [
    {
      code: "5110",
      nameEn: "Expense",
      accountType: "expense",
      periodDebit: "120.25",
      periodCredit: "0.00",
    },
  ],
  totalRevenue: "3500.50",
  totalExpenses: "120.25",
  netIncome: "3380.25",
};

const BS_PAYLOAD = {
  asOfDate: "2026-12-31",
  assets: [
    {
      code: "1110",
      nameEn: "Cash",
      accountType: "asset",
      closingDebit: "3880.25",
      closingCredit: "0.00",
    },
  ],
  liabilities: [
    {
      code: "2100",
      nameEn: "AP",
      accountType: "liability",
      closingDebit: "0.00",
      closingCredit: "300.00",
    },
  ],
  equity: [
    {
      code: "3100",
      nameEn: "Equity",
      accountType: "equity",
      closingDebit: "0.00",
      closingCredit: "200.00",
    },
  ],
  totalAssets: "3880.25",
  totalLiabilities: "300.00",
  totalEquity: "3580.25",
  currentEarnings: "3380.25",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockConsolidatedEndpoints(options: { scopeMismatch?: boolean } = {}) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (options.scopeMismatch) {
      return jsonResponse(
        {
          code: "CONSOLIDATION_SCOPE_MISMATCH",
          userMessage:
            "Every selected entity must belong to your organization and share one functional currency and localization pack.",
          technicalDetail:
            "Reference scope THB/pack.th; mismatched: foreign entity (CURRENCY_MISMATCH).",
          recoveryHint: "Deselect the excluded entities.",
          fixTarget: "none",
          context: {
            exclusions: [
              { entityId: ENTITY_D, legalName: "Entity D Co.", reason: "CURRENCY_MISMATCH" },
            ],
          },
        },
        409,
      );
    }
    if (url.includes("/consolidation/trial-balance")) return jsonResponse(TB_PAYLOAD);
    if (url.includes("/consolidation/pnl")) return jsonResponse(PNL_PAYLOAD);
    if (url.includes("/consolidation/balance-sheet")) return jsonResponse(BS_PAYLOAD);
    return jsonResponse({ code: "NOT_FOUND", message: "unexpected fetch" }, 404);
  });
}

describe("Group Reports (/consolidation)", () => {
  beforeEach(() => {
    workspace.reset();
    workspace.entities = [
      {
        id: ENTITY_A,
        legalName: "Entity A Co.",
        functionalCurrency: "THB",
        activePackId: "pack.th",
      },
      {
        id: ENTITY_B,
        legalName: "Entity B Co.",
        functionalCurrency: "THB",
        activePackId: "pack.th",
      },
      {
        id: ENTITY_D,
        legalName: "Entity D Co.",
        functionalCurrency: "USD",
        activePackId: "pack.th",
      },
      {
        id: ENTITY_G,
        legalName: "Entity G Co.",
        functionalCurrency: "THB",
        activePackId: "pack.global",
      },
    ];
    workspace.selectedEntityId = ENTITY_A;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    workspace.reset();
  });

  it("lists eligible entities (incl. cross-pack), excludes currency-mismatched entities with a reason — no pack-mismatch exclusion — and renders consolidated rows with per-entity columns + source-pack badges", async () => {
    mockConsolidatedEndpoints();
    render(ConsolidationPage);

    // Eligible multi-select + exclusion list (never silently dropped).
    // Increment 3: a different localization pack no longer excludes — only the
    // functional currency does (the page consolidates without reportingCurrency).
    await waitFor(() => {
      expect(screen.getByLabelText("Entity A Co.")).toBeTruthy();
      expect(screen.getByLabelText("Entity B Co.")).toBeTruthy();
      expect(screen.getByLabelText("Entity G Co.")).toBeTruthy();
      expect(screen.getByText("Entity D Co.")).toBeTruthy();
      expect(screen.getByText("Different functional currency")).toBeTruthy();
      expect(screen.queryByText("Different localization pack")).toBeNull();
    });

    // Load consolidated statements (reference entity preselected on mount)
    await fireEvent.click(screen.getByTestId("consolidation-load-btn"));

    await waitFor(() => {
      // Consolidated cash row: period DR 4,000.50 / closing DR 3,880.25
      expect(screen.getAllByText("4,000.50").length).toBeGreaterThan(0);
      expect(screen.getAllByText("3,880.25").length).toBeGreaterThan(0);
      // Per-entity closing columns: A 1,500.00 / B 2,380.25
      expect(screen.getAllByText("1,500.00").length).toBeGreaterThan(0);
      expect(screen.getAllByText("2,380.25").length).toBeGreaterThan(0);
      // Integrity digest of the consolidated TB
      expect(screen.getByText(TB_PAYLOAD.sha256Digest)).toBeTruthy();
      // Increment 3: per-contribution source-pack badges (DR cell only — once
      // per entity per row), title = the sourcePackTitle i18n string (en).
      expect(screen.getAllByText("pack.th").length).toBe(2);
      expect(screen.getByText("pack.global")).toBeTruthy();
      expect(screen.getAllByTitle("Source pack").length).toBe(3);
    });

    // P&L tab renders the consolidated net income
    await fireEvent.click(screen.getByRole("tab", { name: /Profit & Loss/ }));
    await waitFor(() => {
      expect(screen.getAllByText("3,380.25").length).toBeGreaterThan(0);
    });
  });

  it("renders the server-side 409 exclusion banner when the API rejects the scope (CONSOLIDATION_SCOPE_MISMATCH backstop)", async () => {
    // All client-side entities are eligible; the SERVER rejects the scope anyway.
    workspace.entities = workspace.entities.filter((e) => e.id !== ENTITY_D);
    mockConsolidatedEndpoints({ scopeMismatch: true });
    render(ConsolidationPage);

    await fireEvent.click(screen.getByTestId("consolidation-load-btn"));

    await waitFor(() => {
      expect(screen.getAllByText("Excluded entities").length).toBe(1);
      expect(screen.getByText("Entity D Co.")).toBeTruthy();
      expect(screen.getByText("Different functional currency")).toBeTruthy();
    });
  });
});
