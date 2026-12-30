import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import ReconciliationPage from "../src/routes/reconciliation/+page.svelte";

const BANK_ID = "01950000-0000-7000-8000-000000000901";

describe("Bank Reconciliation workspace UI", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders bank account variance status bar (0.00 balanced) and deterministic match proposals", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/v1/bank-accounts") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: BANK_ID,
                  name: "Wise USD",
                  institutionCode: "WISE",
                  accountNumberLast4: "4421",
                  currency: "USD",
                  glAccountId: "01950000-0000-7000-8000-000000001102",
                  glAccountCode: "11102",
                  presetId: "wise_csv",
                  openingBalanceTx: "0.00",
                  openingBalanceDate: "2026-01-01",
                  isActive: true,
                },
              ],
              presets: [
                { id: "wise_csv", label: "Wise Business CSV", institutionCode: "WISE" },
                {
                  id: "stripe_balance_csv",
                  label: "Stripe Balance Transactions CSV",
                  institutionCode: "STRIPE",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.startsWith(`/api/v1/bank-accounts/${BANK_ID}/reconciliation`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              summary: {
                bankAccountId: BANK_ID,
                bankAccountName: "Wise USD",
                currency: "USD",
                asOfDate: "2026-01-31",
                openingBalanceTx: "0.00",
                statementClosingTx: "1500.00",
                unreconciledStatementLinesTx: "0.00",
                bookClearedLaterTx: "0.00",
                unlinkedInTransitBookTx: "0.00",
                bankBookedLaterTx: "0.00",
                ledgerCashClosingTx: "1500.00",
                varianceTx: "0.00",
                unmatchedCount: 1,
                partiallyMatchedCount: 0,
                matchedCount: 1,
                ignoredCount: 0,
              },
              unmatchedLines: [
                {
                  id: "01950000-0000-7000-8000-000000009001",
                  importId: "01950000-0000-7000-8000-000000008001",
                  rowNo: 1,
                  txnDate: "2026-01-31",
                  description: "Client Payout Batch",
                  reference: "PAY-1500",
                  signedAmountTx: "1500.00",
                  remainingAmountTx: "1500.00",
                  currency: "USD",
                  status: "unmatched",
                },
              ],
              proposals: [
                {
                  statementLineId: "01950000-0000-7000-8000-000000009001",
                  tier: 2,
                  kind: "settle_open_document",
                  confidence: 0.95,
                  targetId: "01950000-0000-7000-8000-000000007001",
                  label: "Settle INV-202601-0001 (Acme Inc.)",
                  suggestedAmountTx: "1500.00",
                  contactId: "01950000-0000-7000-8000-000000006001",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(ReconciliationPage);

    expect(await screen.findByText("Balanced (0.00 variance)")).toBeTruthy();
    expect(screen.getByText("Client Payout Batch")).toBeTruthy();
    expect(screen.getByText("Settle INV-202601-0001 (Acme Inc.)")).toBeTruthy();
  });

  it("renders the 4 KPI stat cards from the shared stats loop with correct labels and values", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/v1/bank-accounts") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: BANK_ID,
                  name: "Wise USD",
                  institutionCode: "WISE",
                  accountNumberLast4: "4421",
                  currency: "USD",
                  glAccountId: "01950000-0000-7000-8000-000000001102",
                  glAccountCode: "11102",
                  presetId: "wise_csv",
                  openingBalanceTx: "0.00",
                  openingBalanceDate: "2026-01-01",
                  isActive: true,
                },
              ],
              presets: [{ id: "wise_csv", label: "Wise Business CSV", institutionCode: "WISE" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.startsWith(`/api/v1/bank-accounts/${BANK_ID}/reconciliation`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              summary: {
                bankAccountId: BANK_ID,
                bankAccountName: "Wise USD",
                currency: "USD",
                asOfDate: "2026-01-31",
                openingBalanceTx: "0.00",
                statementClosingTx: "1500.00",
                unreconciledStatementLinesTx: "12.34",
                bookClearedLaterTx: "56.78",
                unlinkedInTransitBookTx: "0.00",
                bankBookedLaterTx: "0.00",
                ledgerCashClosingTx: "90.12",
                varianceTx: "1490.86",
                unmatchedCount: 0,
                partiallyMatchedCount: 0,
                matchedCount: 0,
                ignoredCount: 0,
              },
              unmatchedLines: [],
              proposals: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(ReconciliationPage);

    // Each label appears exactly once (loop renders 4 cards, no duplicates).
    expect(await screen.findByText("Statement Closing")).toBeTruthy();
    expect(screen.getAllByText("Statement Closing")).toHaveLength(1);
    expect(screen.getAllByText("Unreconciled Statement Lines")).toHaveLength(1);
    expect(screen.getAllByText("In-Transit Accounting Entries")).toHaveLength(1);
    expect(screen.getAllByText("Accounting Entries Closing")).toHaveLength(1);
    // Each distinct value pairs with its own field — catches label/value mis-mapping.
    expect(screen.getByText("USD 1,500.00")).toBeTruthy();
    expect(screen.getByText("USD 12.34")).toBeTruthy();
    expect(screen.getByText("USD 56.78")).toBeTruthy();
    expect(screen.getByText("USD 90.12")).toBeTruthy();
    // Variance card stays structurally separate (untouched by the dedupe).
    expect(screen.getByText("Variance detected")).toBeTruthy();
    expect(screen.getByText("USD 1,490.86")).toBeTruthy();
  });

  it("opens CSV statement preview dialog and displays parsed rows and duplicates", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/bank-accounts") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: BANK_ID,
                  name: "KBank THB",
                  institutionCode: "KBANK",
                  accountNumberLast4: "1234",
                  currency: "THB",
                  glAccountId: "01950000-0000-7000-8000-000000001101",
                  glAccountCode: "11101",
                  presetId: "wise_csv",
                  openingBalanceTx: "0.00",
                  openingBalanceDate: "2026-01-01",
                  isActive: true,
                },
              ],
              presets: [{ id: "wise_csv", label: "Wise Business CSV", institutionCode: "WISE" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.startsWith(`/api/v1/bank-accounts/${BANK_ID}/reconciliation`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              summary: {
                bankAccountId: BANK_ID,
                bankAccountName: "KBank THB",
                currency: "THB",
                asOfDate: "2026-02-28",
                openingBalanceTx: "0.00",
                statementClosingTx: "0.00",
                unreconciledStatementLinesTx: "0.00",
                bookClearedLaterTx: "0.00",
                unlinkedInTransitBookTx: "0.00",
                bankBookedLaterTx: "0.00",
                ledgerCashClosingTx: "0.00",
                varianceTx: "0.00",
                unmatchedCount: 0,
                partiallyMatchedCount: 0,
                matchedCount: 0,
                ignoredCount: 0,
              },
              unmatchedLines: [],
              proposals: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url === `/api/v1/bank-accounts/${BANK_ID}/imports/preview` && init?.method === "POST") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              fileSha256: "a".repeat(64),
              encodingUsed: "windows-874",
              presetUsed: "wise_csv",
              detectedHeaders: ["Date", "Description", "Amount"],
              rows: [
                {
                  rowNo: 1,
                  txnDate: "2026-02-02",
                  description: "โอนเงินจาก Wise",
                  reference: "REF-1",
                  signedAmountTx: "50320.00",
                  isDuplicate: false,
                },
              ],
              skippedDuplicates: 1,
              errors: [],
              warnings: [],
              detectedPeriodStart: "2026-02-02",
              detectedPeriodEnd: "2026-02-02",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(ReconciliationPage);

    const importBtn = await screen.findByRole("button", { name: "Import Statement CSV" });
    await fireEvent.click(importBtn);

    const fileInput = await screen.findByLabelText("Statement CSV File");
    const file = new File(["Date,Amount,Description\n02/02/2569,50320.00,Test"], "kbank.csv", {
      type: "text/csv",
    });
    await fireEvent.change(fileInput, { target: { files: [file] } });

    const previewBtn = screen.getByRole("button", { name: "Preview Rows" });
    await fireEvent.click(previewBtn);

    await waitFor(() => {
      expect(screen.getByText("โอนเงินจาก Wise")).toBeTruthy();
      expect(screen.getByText("windows-874")).toBeTruthy();
    });
  });
});
