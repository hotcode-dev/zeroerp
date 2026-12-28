import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspace } from "../src/lib/state/workspace.svelte.ts";
import ReportsPage from "../src/routes/reports/+page.svelte";

const CURRENT_YEAR = new Date().getUTCFullYear();

const TB_ROW = {
  code: "1200",
  nameEn: "Accounts Receivable",
  accountType: "asset",
  periodDebit: "0.00",
  periodCredit: "0.00",
  closingDebit: "1000.00",
  closingCredit: "0.00",
};

const PNL_PAYLOAD = {
  revenue: [
    {
      code: "4100",
      nameEn: "Sales Revenue",
      accountType: "revenue",
      periodDebit: "0.00",
      periodCredit: "3500.50",
    },
  ],
  expenses: [
    {
      code: "5110",
      nameEn: "Office Expense",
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
      nameEn: "Accounts Payable",
      accountType: "liability",
      closingDebit: "0.00",
      closingCredit: "300.00",
    },
  ],
  equity: [
    {
      code: "3100",
      nameEn: "Owner Equity",
      accountType: "equity",
      closingDebit: "0.00",
      closingCredit: "3580.25",
    },
  ],
  totalAssets: "3880.25",
  totalLiabilities: "300.00",
  totalEquity: "3580.25",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockReportEndpoints() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/ledger/trial-balance")) {
      return jsonResponse({ rows: [TB_ROW], sha256Digest: "b7".repeat(32) });
    }
    if (url.includes("/ledger/pnl")) return jsonResponse(PNL_PAYLOAD);
    if (url.includes("/ledger/balance-sheet")) return jsonResponse(BS_PAYLOAD);
    if (url.includes("/ledger/periods")) return jsonResponse({ items: [] });
    if (url.includes("/reports/integrity")) {
      return jsonResponse({
        ok: true,
        arVariance: "0.00",
        apVariance: "0.00",
        sequenceGaps: [],
        missingBlobs: [],
      });
    }
    if (url.includes("/reports/statutory")) return jsonResponse({ items: [] });
    return jsonResponse({ code: "NOT_FOUND", message: "unexpected fetch" }, 404);
  });
}

describe("Reports page (/reports)", () => {
  beforeEach(() => {
    workspace.reset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    workspace.reset();
  });

  it("renders the trial balance tab and the P&L / Balance Sheet tabs through the shared statement components", async () => {
    mockReportEndpoints();
    render(ReportsPage);

    // Trial balance tab (active on arrival) still renders its own rows
    await waitFor(() => {
      expect(screen.getByText("Accounts Receivable")).toBeTruthy();
    });

    // P&L tab renders the shared PnlStatementCard
    await fireEvent.click(screen.getByRole("tab", { name: /Profit & Loss/ }));
    await waitFor(() => {
      expect(
        screen.getByText(`Profit & Loss (${CURRENT_YEAR}-01-01 – ${CURRENT_YEAR}-12-31)`),
      ).toBeTruthy();
      expect(screen.getByText("Sales Revenue")).toBeTruthy();
      expect(screen.getByText("Office Expense")).toBeTruthy();
    });

    // Balance Sheet tab renders the shared BalanceSheetCard
    await fireEvent.click(screen.getByRole("tab", { name: /Balance Sheet/ }));
    await waitFor(() => {
      expect(screen.getByText("Balance Sheet (as of 2026-12-31)")).toBeTruthy();
      expect(screen.getByText("Cash")).toBeTruthy();
      expect(screen.getByText("Accounts Payable")).toBeTruthy();
      expect(screen.getByText("Owner Equity")).toBeTruthy();
    });
  });
});
