import { cleanup, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";
import BalanceSheetCard from "../src/lib/components/BalanceSheetCard.svelte";
import PnlStatementCard from "../src/lib/components/PnlStatementCard.svelte";

const REVENUE_ROWS = [
  {
    code: "4100",
    nameEn: "Sales Revenue",
    accountType: "revenue",
    periodDebit: "0.00",
    periodCredit: "3500.50",
  },
];

const EXPENSE_ROWS = [
  { code: "5110", nameEn: "Office Expense", accountType: "expense", periodDebit: "120.25" },
];

const ASSET_ROWS = [
  {
    code: "1110",
    nameEn: "Cash",
    accountType: "asset",
    closingDebit: "3880.25",
    closingCredit: "0.00",
  },
];

const LIABILITY_ROWS = [
  {
    code: "2100",
    nameEn: "Accounts Payable",
    accountType: "liability",
    closingDebit: "0.00",
    closingCredit: "300.00",
  },
];

const EQUITY_ROWS = [
  {
    code: "3100",
    nameEn: "Owner Equity",
    accountType: "equity",
    closingDebit: "0.00",
    closingCredit: "200.00",
  },
];

describe("PnlStatementCard (shared by /reports and /consolidation)", () => {
  afterEach(cleanup);

  it("renders the period title, summary totals, and combined revenue + expense rows", () => {
    render(PnlStatementCard, {
      props: {
        statement: {
          revenue: REVENUE_ROWS,
          expenses: EXPENSE_ROWS,
          totalRevenue: "3500.50",
          totalExpenses: "120.25",
          netIncome: "3380.25",
        },
        fromDate: "2026-01-01",
        toDate: "2026-12-31",
      },
    });

    // Heading + summary line (i18n strings identical to the route markup)
    expect(screen.getByText("Profit & Loss (2026-01-01 – 2026-12-31)")).toBeTruthy();
    expect(screen.getByText("3,380.25")).toBeTruthy(); // net income, unique to the summary
    // Revenue credit appears in both the summary and the row
    expect(screen.getAllByText("3,500.50")).toHaveLength(2);

    // Row content: code, name, translated class badge, period amounts
    expect(screen.getByText("4100")).toBeTruthy();
    expect(screen.getByText("Sales Revenue")).toBeTruthy();
    expect(screen.getByText("Revenue")).toBeTruthy();
    expect(screen.getByText("5110")).toBeTruthy();
    expect(screen.getByText("Office Expense")).toBeTruthy();
    expect(screen.getByText("Expense")).toBeTruthy();

    // Column headers
    expect(screen.getByText("Period DR")).toBeTruthy();
    expect(screen.getByText("Period CR")).toBeTruthy();
    expect(screen.getByText("Class")).toBeTruthy();
  });

  it("falls back to 0.00 for missing period amounts and an em-dash badge for a missing class", () => {
    render(PnlStatementCard, {
      props: {
        statement: {
          revenue: [{ code: "4999", nameEn: "Other Income" }],
          expenses: [],
          totalRevenue: "0.00",
          totalExpenses: "0.00",
          netIncome: "0.00",
        },
        fromDate: "2026-01-01",
        toDate: "2026-06-30",
      },
    });

    expect(screen.getByText("4999")).toBeTruthy();
    expect(screen.getByText("Other Income")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy(); // no accountType → em-dash badge
    // Both period cells fall back to the formatted zero
    expect(screen.getAllByText("0.00").length).toBeGreaterThanOrEqual(2);
  });

  it("recomputes rows when the statement prop changes", async () => {
    const { rerender } = render(PnlStatementCard, {
      props: {
        statement: {
          revenue: REVENUE_ROWS,
          expenses: EXPENSE_ROWS,
          totalRevenue: "3500.50",
          totalExpenses: "120.25",
          netIncome: "3380.25",
        },
        fromDate: "2026-01-01",
        toDate: "2026-12-31",
      },
    });
    expect(screen.getByText("4100")).toBeTruthy();

    void rerender({
      statement: {
        revenue: [],
        expenses: [],
        totalRevenue: "0.00",
        totalExpenses: "0.00",
        netIncome: "0.00",
      },
      fromDate: "2026-01-01",
      toDate: "2026-12-31",
    });

    await waitFor(() => {
      expect(screen.queryByText("4100")).toBeNull();
      expect(screen.queryByText("5110")).toBeNull();
    });
  });
});

describe("BalanceSheetCard (shared by /reports and /consolidation)", () => {
  afterEach(cleanup);

  it("renders the as-of title, summary totals, and assets + liabilities + equity rows in order", () => {
    render(BalanceSheetCard, {
      props: {
        statement: {
          asOfDate: "2026-12-31",
          assets: ASSET_ROWS,
          liabilities: LIABILITY_ROWS,
          equity: EQUITY_ROWS,
          totalAssets: "3880.25",
          totalLiabilities: "300.00",
          totalEquity: "3580.25",
        },
      },
    });

    // Heading + summary line
    expect(screen.getByText("Balance Sheet (as of 2026-12-31)")).toBeTruthy();
    expect(screen.getByText("3,580.25")).toBeTruthy(); // equity total, unique to the summary
    expect(screen.getAllByText("3,880.25")).toHaveLength(2); // summary + asset row
    expect(screen.getAllByText("300.00")).toHaveLength(2); // summary + liability row

    // Row content with translated class badges
    expect(screen.getByText("1110")).toBeTruthy();
    expect(screen.getByText("Cash")).toBeTruthy();
    expect(screen.getByText("Asset")).toBeTruthy();
    expect(screen.getByText("2100")).toBeTruthy();
    expect(screen.getByText("Accounts Payable")).toBeTruthy();
    expect(screen.getByText("Liability")).toBeTruthy();
    expect(screen.getByText("3100")).toBeTruthy();
    expect(screen.getByText("Owner Equity")).toBeTruthy();
    expect(screen.getByText("Equity")).toBeTruthy();

    // Column headers
    expect(screen.getByText("Closing DR")).toBeTruthy();
    expect(screen.getByText("Closing CR")).toBeTruthy();

    // Section order: assets → liabilities → equity
    const cash = screen.getByText("1110");
    const ap = screen.getByText("2100");
    const eq = screen.getByText("3100");
    expect(cash.compareDocumentPosition(ap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ap.compareDocumentPosition(eq) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders headers and summary without rows when all sections are empty", () => {
    render(BalanceSheetCard, {
      props: {
        statement: {
          asOfDate: "2026-06-30",
          assets: [],
          liabilities: [],
          equity: [],
          totalAssets: "0.00",
          totalLiabilities: "0.00",
          totalEquity: "0.00",
        },
      },
    });

    expect(screen.getByText("Balance Sheet (as of 2026-06-30)")).toBeTruthy();
    expect(screen.getByText("Closing DR")).toBeTruthy();
    expect(screen.queryByText("1110")).toBeNull();
  });
});
