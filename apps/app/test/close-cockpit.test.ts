import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import CloseCockpitPage from "../src/routes/+page.svelte";

const PERIOD_DEC = {
  id: "01950000-0000-7000-8000-000000000012",
  name: "2026-12",
  startDate: "2026-12-01",
  endDate: "2026-12-31",
  status: "open" as const,
};

function makeSummary(overrides: Record<string, unknown> = {}) {
  return {
    mode: "active",
    entityId: "01950000-0000-7000-8000-000000000001",
    legalName: "HotCode (Thailand) Co., Ltd.",
    functionalCurrency: "THB",
    taxRegime: "non_vat",
    activePeriod: PERIOD_DEC,
    periods: [PERIOD_DEC],
    bankAccounts: [
      {
        bankAccountId: "01950000-0000-7000-8000-00000000b001",
        name: "KBank Operating THB",
        institutionCode: "KBANK",
        currency: "THB",
        glAccountId: "01950000-0000-7000-8000-00000000a001",
        glAccountCode: "11101",
        ledgerBalanceTx: "250000.00",
        statementClosingTx: "250000.00",
        unmatchedCount: 0,
        inTransitBookCount: 0,
        inTransitBookTx: "0.00",
        varianceTx: "0.00",
      },
    ],
    arAging: {
      current: "15000.00",
      days1To30: "0.00",
      days31To60: "0.00",
      days61To90: "0.00",
      days90Plus: "0.00",
      totalBase: "15000.00",
      openCount: 1,
    },
    apAging: {
      current: "8000.00",
      days1To30: "0.00",
      days31To60: "0.00",
      days61To90: "0.00",
      days90Plus: "0.00",
      totalBase: "8000.00",
      openCount: 1,
    },
    taxReminders: [
      {
        id: "pp36",
        code: "PP36",
        titleEn: "PP 36 Foreign Service Reverse-Charge VAT",
        titleLocal: "ภ.พ. 36 ภาษีมูลค่าเพิ่มบริการต่างประเทศ",
        dueDate: "2027-01-15",
        amountBase: "2450.00",
        itemCount: 2,
        severity: "action_required",
      },
      {
        id: "pnd53",
        code: "PND53",
        titleEn: "PND 53 Corporate Withholding Tax",
        titleLocal: "ภ.ง.ด. 53 ภาษีหัก ณ ที่จ่ายนิติบุคคล",
        dueDate: "2027-01-15",
        amountBase: "1500.00",
        itemCount: 3,
        severity: "action_required",
      },
    ],
    readiness: {
      pendingDraftsCount: 0,
      unmatchedStatementLinesCount: 0,
      maxBankVarianceTx: "0.00",
      watchdogOk: true,
      periodSnapshotToken: "14:01950000-0000-7000-8000-000000009999",
      isNilMonth: false,
      canSoftClose: true,
      canLock: false,
      lastBackupVerifiedAt: "2026-12-31T10:00:00Z",
    },
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Close Cockpit (/)", () => {
  it("renders Day-0 setup guidance and advisory backup banner when workspace has no bank accounts", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify(
          makeSummary({
            mode: "day0",
            bankAccounts: [],
            readiness: {
              pendingDraftsCount: 0,
              unmatchedStatementLinesCount: 0,
              maxBankVarianceTx: "0.00",
              watchdogOk: true,
              periodSnapshotToken: "0:",
              isNilMonth: true,
              canSoftClose: true,
              canLock: false,
              lastBackupVerifiedAt: null,
            },
          }),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(CloseCockpitPage);

    await waitFor(() => {
      expect(screen.getByText("Day-0 Workspace Setup")).toBeTruthy();
      expect(screen.getByText(/Advisory: No verified restore recorded yet/)).toBeTruthy();
      expect(screen.getByText("Add Bank Account")).toBeTruthy();
    });
  });

  it("enforces Nil-Month confirmation checkbox before soft-closing an empty month", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/v1/ledger/periods/") && init?.method === "POST") {
        return new Response(
          JSON.stringify({ ok: true, status: "soft_closed", periodSnapshotToken: "0:" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify(
          makeSummary({
            readiness: {
              pendingDraftsCount: 0,
              unmatchedStatementLinesCount: 0,
              maxBankVarianceTx: "0.00",
              watchdogOk: true,
              periodSnapshotToken: "0:",
              isNilMonth: true,
              canSoftClose: true,
              canLock: false,
              lastBackupVerifiedAt: "2026-12-31T10:00:00Z",
            },
          }),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    render(CloseCockpitPage);

    await waitFor(() => {
      expect(screen.getByText("Nil Month (0 transactions)")).toBeTruthy();
    });

    const softCloseBtn = screen.getByRole("button", {
      name: "Soft Close (Ready for CPA)",
    }) as HTMLButtonElement;
    expect(softCloseBtn.disabled).toBe(true);

    const checkbox = screen.getByLabelText(/I confirm this period has zero business activity/);
    await fireEvent.click(checkbox);
    expect(softCloseBtn.disabled).toBe(false);

    await fireEvent.click(softCloseBtn);

    await waitFor(() => {
      const postCall = fetchSpy.mock.calls.find(
        ([u, i]) => String(u).includes("/status") && i?.method === "POST",
      );
      expect(postCall).toBeTruthy();
      expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
        status: "soft_closed",
        nilMonthConfirmed: true,
      });
    });
  });

  it("renders Non-VAT PP36 + WHT reminders (hiding PP30) and submits periodSnapshotToken on soft_closed -> locked", async () => {
    const softClosedPeriod = { ...PERIOD_DEC, status: "soft_closed" as const };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/v1/ledger/periods/") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            status: "locked",
            periodSnapshotToken: "14:01950000-0000-7000-8000-000000009999",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify(
          makeSummary({
            activePeriod: softClosedPeriod,
            periods: [softClosedPeriod],
            readiness: {
              pendingDraftsCount: 0,
              unmatchedStatementLinesCount: 0,
              maxBankVarianceTx: "0.00",
              watchdogOk: true,
              periodSnapshotToken: "14:01950000-0000-7000-8000-000000009999",
              isNilMonth: false,
              canSoftClose: false,
              canLock: true,
              lastBackupVerifiedAt: "2026-12-31T10:00:00Z",
            },
          }),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    render(CloseCockpitPage);

    await waitFor(() => {
      expect(screen.getByText("PP36")).toBeTruthy();
      expect(screen.getByText("PND53")).toBeTruthy();
      expect(screen.queryByText("PP30")).toBeNull();
      expect(screen.getByText(/Last backup verified:/)).toBeTruthy();
    });

    await fireEvent.click(screen.getByRole("button", { name: "Finalize & Lock" }));
    await waitFor(() => {
      expect(screen.getByText("Finalize & Permanently Lock Period")).toBeTruthy();
    });

    await fireEvent.click(screen.getByRole("button", { name: "Confirm Permanent Lock" }));

    await waitFor(() => {
      const postCall = fetchSpy.mock.calls.find(
        ([u, i]) => String(u).includes("/status") && i?.method === "POST",
      );
      expect(postCall).toBeTruthy();
      expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({
        status: "locked",
        expectedPeriodSnapshotToken: "14:01950000-0000-7000-8000-000000009999",
      });
    });
  });
});
