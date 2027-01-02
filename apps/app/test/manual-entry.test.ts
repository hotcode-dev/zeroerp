import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import LedgerAdminDialogs from "../src/lib/components/LedgerAdminDialogs.svelte";
import ManualJournalDialog from "../src/lib/components/ManualJournalDialog.svelte";
import NewDocumentDialog from "../src/lib/components/NewDocumentDialog.svelte";
import { formatDecimalUnits, parseDecimalUnits } from "../src/lib/utils.ts";

const ACCOUNTS = [
  {
    id: "01950000-0000-7000-8000-000000001010",
    code: "1010",
    name_en: "Cash",
    account_type: "asset",
    is_active: true,
  },
  {
    id: "01950000-0000-7000-8000-000000004010",
    code: "4010",
    name_en: "Consulting Revenue",
    account_type: "revenue",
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

const CONTACTS = [
  {
    id: "01950000-0000-7000-8000-000000009001",
    name: "Acme Cloud Co.",
    contact_type: "vendor",
    legal_type: "company",
  },
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("decimal micro-unit helpers", () => {
  it("computes exact decimal sums without floating-point drift", () => {
    const a = parseDecimalUnits("0.1");
    const b = parseDecimalUnits("0.2");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(formatDecimalUnits((a ?? 0n) + (b ?? 0n))).toBe("0.30");
    expect(parseDecimalUnits("abc")).toBeNull();
  });
});

describe("ManualJournalDialog", () => {
  it("validates debit/credit balance and submits balanced manual journal payload", async () => {
    const onSubmit = vi.fn();
    render(ManualJournalDialog, {
      props: {
        open: true,
        accounts: ACCOUNTS,
        defaultCurrency: "THB",
        onClose: vi.fn(),
        onSubmit,
      },
    });

    const submitBtn = screen.getByRole("button", { name: "Post Journal Entry" });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    // Select Line 1 account (5210 Cloud Hosting Expense)
    const line1Trigger = screen.getByLabelText("Line 1 account");
    await fireEvent.pointerDown(line1Trigger);
    await fireEvent.click(line1Trigger);
    const expenseOption = await screen.findByRole("option", { name: /Cloud Hosting Expense/ });
    await fireEvent.pointerUp(expenseOption);
    await fireEvent.click(expenseOption);
    expect(line1Trigger.textContent).toContain("5210");

    // Select Line 2 account (1010 Cash)
    const line2Trigger = screen.getByLabelText("Line 2 account");
    await fireEvent.pointerDown(line2Trigger);
    await fireEvent.click(line2Trigger);
    const cashOption = await screen.findByRole("option", { name: /Cash/ });
    await fireEvent.pointerUp(cashOption);
    await fireEvent.click(cashOption);
    expect(line2Trigger.textContent).toContain("1010");

    const line1Debit = screen.getByLabelText("Line 1 debit");
    const line2Credit = screen.getByLabelText("Line 2 credit");

    await fireEvent.input(line1Debit, { target: { value: "1250.50" } });
    await fireEvent.input(line2Credit, { target: { value: "1000.00" } });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Off by THB 250\.50/)).toBeTruthy();

    await fireEvent.input(line2Credit, { target: { value: "1250.50" } });
    expect(screen.getByText("Balanced")).toBeTruthy();
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);

    await fireEvent.click(submitBtn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0]?.[0];
    expect(payload.entryType).toBe("standard");
    expect(payload.lines).toHaveLength(2);
    expect(payload.lines[0]).toMatchObject({
      accountId: ACCOUNTS[2]?.id,
      txCurrency: "THB",
      txDebit: "1250.50",
      txCredit: "0",
      baseDebit: "1250.50",
      baseCredit: "0",
    });
    expect(payload.lines[1]).toMatchObject({
      accountId: ACCOUNTS[0]?.id,
      txCurrency: "THB",
      txDebit: "0",
      txCredit: "1250.50",
      baseDebit: "0",
      baseCredit: "1250.50",
    });
  });
});

describe("NewDocumentDialog", () => {
  it("submits expense draft via Save as Draft and sales invoice via Create & Post", async () => {
    const onSubmit = vi.fn();
    render(NewDocumentDialog, {
      props: {
        open: true,
        contacts: CONTACTS,
        accounts: ACCOUNTS,
        defaultCurrency: "THB",
        onClose: vi.fn(),
        onSubmit,
      },
    });

    await fireEvent.input(screen.getByLabelText("Amount"), { target: { value: "500" } });
    await fireEvent.input(screen.getByLabelText("Description"), {
      target: { value: "Monthly server invoice" },
    });

    // Toggle PP 36 reverse charge & continuous contract before saving expense draft
    await fireEvent.click(screen.getByLabelText("Foreign Service Reverse Charge (PP 36 / 7%)"));
    await fireEvent.click(
      screen.getByLabelText("Continuous contract (apply WHT even under 1,000 THB)"),
    );

    const draftBtn = screen.getByRole("button", { name: "Save as Draft" });
    expect((draftBtn as HTMLButtonElement).disabled).toBe(false);
    await fireEvent.click(draftBtn);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      moduleId: "core.expenses",
      kind: "core.expense",
      postImmediately: false,
      payload: {
        contactId: CONTACTS[0]?.id,
        contactName: "Acme Cloud Co.",
        vendorName: "Acme Cloud Co.",
        accountId: ACCOUNTS[2]?.id,
        currency: "THB",
        amount: "500.00",
        description: "Monthly server invoice",
        taxPoint: "accrual",
        taxDeductibility: "deductible",
        isReverseCharge: true,
        taxBorneBy: "payee",
        isContinuousContract: true,
      },
    });

    // Switch to Sales Invoice (resets taxPoint to cash & clears expense-only reverse charge) and click Create & Post
    await fireEvent.click(screen.getByRole("radio", { name: "Sales Invoice" }));
    await fireEvent.click(screen.getByRole("button", { name: "Create & Post" }));

    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit.mock.calls[1]?.[0]).toMatchObject({
      moduleId: "core.invoicing",
      kind: "core.invoice",
      postImmediately: true,
      payload: {
        contactId: CONTACTS[0]?.id,
        accountId: ACCOUNTS[1]?.id,
        amount: "500.00",
        taxPoint: "cash",
        isReverseCharge: false,
      },
    });
  });

  it("displays auto-quoted BOT rate with staleness warning and accepts 10-decimal normalized FX rates", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          rate: "0.2315000000",
          rateType: "central_bank_sell",
          rateDate: "2026-12-10",
          source: "bot_carry_forward",
          lagWeekdays: 5,
          staleWarning: true,
          botFetchDegraded: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const onSubmit = vi.fn();
    render(NewDocumentDialog, {
      props: {
        open: true,
        contacts: CONTACTS,
        accounts: ACCOUNTS,
        defaultCurrency: "THB",
        onClose: vi.fn(),
        onSubmit,
      },
    });

    await fireEvent.input(screen.getByLabelText("Currency"), { target: { value: "JPY" } });
    await fireEvent.input(screen.getByLabelText("Amount"), { target: { value: "10000" } });
    await fireEvent.input(screen.getByLabelText("Description"), {
      target: { value: "Tokyo cloud hosting" },
    });

    await waitFor(() => {
      expect(screen.getByText(/Auto-quoted BOT rate: 0\.2315000000/)).toBeTruthy();
      expect(screen.getByText(/FX rate is 4–7 weekdays old/)).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/ledger/fx-rates/quote?currency=JPY"),
      expect.any(Object),
    );

    // 11 fractional digits should be rejected
    const fxInput = screen.getByLabelText("FX Rate (optional)");
    const postBtn = screen.getByRole("button", { name: "Create & Post" }) as HTMLButtonElement;
    await fireEvent.input(fxInput, { target: { value: "0.22451234567" } });
    expect(postBtn.disabled).toBe(true);

    // 10 fractional digits (normalized JPY/IDR/KRW/VND rate) must be accepted
    await fireEvent.input(fxInput, { target: { value: "0.2245123456" } });
    expect(postBtn.disabled).toBe(false);

    await fireEvent.click(postBtn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      payload: {
        currency: "JPY",
        fxRate: "0.2245123456",
      },
    });
  });
});

describe("LedgerAdminDialogs — manual FX override", () => {
  it("defaults FX rate entry source to manual_override on submit", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true, applied: true }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );

    const onClose = vi.fn();
    const onSuccess = vi.fn();
    render(LedgerAdminDialogs, {
      props: {
        mode: "fx",
        defaultCurrency: "THB",
        onClose,
        onSuccess,
      },
    });

    const sourceInput = screen.getByLabelText("Source") as HTMLInputElement;
    expect(sourceInput.value).toBe("manual_override");

    await fireEvent.input(screen.getByLabelText("Rate"), { target: { value: "35.1250" } });
    await fireEvent.click(screen.getByRole("button", { name: "Record Rate" }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe("/api/v1/ledger/fx-rates");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      baseCurrency: "USD",
      quoteCurrency: "THB",
      rate: "35.1250",
      source: "manual_override",
    });
  });
});

describe("LedgerAdminDialogs — new fiscal period end-date default", () => {
  it("pre-fills the true last day of the month (31-day, leap Feb, non-leap Feb)", () => {
    vi.useFakeTimers();
    try {
      const renderPeriod = () =>
        render(LedgerAdminDialogs, {
          props: { mode: "period", defaultCurrency: "THB", onClose: vi.fn(), onSuccess: vi.fn() },
        });

      // 31-day month — the original `-28` hardcode left days 29–31 outside
      // any fiscal period (corrupting period close/lock + FX period-end).
      vi.setSystemTime(new Date(Date.UTC(2026, 0, 15)));
      renderPeriod();
      expect((screen.getByLabelText("End Date") as HTMLInputElement).value).toBe("2026-01-31");
      expect((screen.getByLabelText("Start Date") as HTMLInputElement).value).toBe("2026-01-01");
      cleanup();

      // Leap-year February: the 29th must be inside the default period.
      vi.setSystemTime(new Date(Date.UTC(2024, 1, 10)));
      renderPeriod();
      expect((screen.getByLabelText("End Date") as HTMLInputElement).value).toBe("2024-02-29");
      cleanup();

      // Non-leap February: the 28th is correct.
      vi.setSystemTime(new Date(Date.UTC(2026, 1, 10)));
      renderPeriod();
      expect((screen.getByLabelText("End Date") as HTMLInputElement).value).toBe("2026-02-28");
    } finally {
      vi.useRealTimers();
    }
  });
});
