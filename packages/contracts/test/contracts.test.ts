import { describe, expect, setSystemTime, test } from "bun:test";
import { buildCsv, csvCell } from "../src/csv.ts";
import * as rootContracts from "../src/index.ts";
import {
  ActorTypeSchema,
  addDaysToFiscalDate,
  CONNECTOR_ENV_VAR_PATTERN,
  ConnectorEnvVarNameSchema,
  CurrencyCodeSchema,
  DecimalStringSchema,
  DraftKindSchema,
  DraftStatusSchema,
  DraftWarningCodeSchema,
  FiscalDateSchema,
  FxRateTypeSchema,
  fiscalPeriodEnd,
  fiscalYearRange,
  LedgerErrorCodeSchema,
  lastDayOfMonth,
  ModuleSlugSchema,
  newUuidV7,
  nextMonthDate,
  OpsEventTypeSchema,
  SystemAccountRoleSchema,
  todayFiscalDate,
} from "../src/index.ts";

describe("@zeroerp/contracts root (browser-safe) schemas", () => {
  test("validates DecimalString, CurrencyCode, FiscalDate and UUIDv7", () => {
    expect(DecimalStringSchema.safeParse("12345.678900").success).toBe(true);
    expect(DecimalStringSchema.safeParse("-0.01").success).toBe(true);
    expect(DecimalStringSchema.safeParse("1e5").success).toBe(false);

    expect(CurrencyCodeSchema.safeParse("THB").success).toBe(true);
    expect(CurrencyCodeSchema.safeParse("thb").success).toBe(false);

    expect(FiscalDateSchema.safeParse("2026-12-08").success).toBe(true);
    expect(FiscalDateSchema.safeParse("2026-02-30").success).toBe(false);

    const id = newUuidV7();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("nextMonthDate returns the day-of for the following calendar month (zero-padded)", () => {
    // Mid-year: month increments within the same year.
    expect(nextMonthDate("2026-03", 15)).toBe("2026-04-15");
    // December rolls over to January of the next year.
    expect(nextMonthDate("2026-12", 20)).toBe("2027-01-20");
    // Single-digit month and day are zero-padded.
    expect(nextMonthDate("2026-01", 5)).toBe("2026-02-05");
    // The exact due-date days used by the localization packs.
    expect(nextMonthDate("2026-12", 20)).toBe("2027-01-20"); // pack-global sales tax
    expect(nextMonthDate("2026-12", 15)).toBe("2027-01-15"); // pack-th PP 36 / WHT
    expect(nextMonthDate("2026-12", 23)).toBe("2027-01-23"); // pack-th PP 30
    // Every produced value satisfies the FiscalDate schema.
    for (const [month, day] of [
      ["2026-11", 1],
      ["2026-12", 31],
      ["2027-01", 28],
    ] as const) {
      expect(FiscalDateSchema.safeParse(nextMonthDate(month, day)).success).toBe(true);
    }
  });

  test("addDaysToFiscalDate shifts a fiscal date by N days across month/year/leap boundaries", () => {
    // Same-month shift — the net-30 due-date default used by the orchestrators.
    expect(addDaysToFiscalDate("2026-03-15", 30)).toBe("2026-04-14");
    // Zero days is identity.
    expect(addDaysToFiscalDate("2026-03-15", 0)).toBe("2026-03-15");
    // Month rollover: Jan 31 + 1 day = Feb 1.
    expect(addDaysToFiscalDate("2026-01-31", 1)).toBe("2026-02-01");
    // Year rollover: Dec 20 + 30 days = Jan 19 of the next year.
    expect(addDaysToFiscalDate("2026-12-20", 30)).toBe("2027-01-19");
    // Leap-year February: 2024-02-28 + 1 = 2024-02-29, then 2024-03-01.
    expect(addDaysToFiscalDate("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDaysToFiscalDate("2024-02-29", 1)).toBe("2024-03-01");
    // Non-leap year: 2026-02-28 + 1 = 2026-03-01.
    expect(addDaysToFiscalDate("2026-02-28", 1)).toBe("2026-03-01");
    // Every produced value satisfies the FiscalDate schema.
    for (const [date, days] of [
      ["2026-11-01", 30],
      ["2026-12-31", 1],
      ["2027-01-31", 30],
    ] as const) {
      expect(FiscalDateSchema.safeParse(addDaysToFiscalDate(date, days)).success).toBe(true);
    }
  });

  test("lastDayOfMonth returns the true 28–31 day count (leap-year safe)", () => {
    // 31-day months.
    expect(lastDayOfMonth(2026, 1)).toBe(31);
    expect(lastDayOfMonth(2026, 12)).toBe(31);
    // 30-day months.
    expect(lastDayOfMonth(2026, 4)).toBe(30);
    expect(lastDayOfMonth(2026, 9)).toBe(30);
    // February: leap vs non-leap (and the 400-year/100-year rules).
    expect(lastDayOfMonth(2024, 2)).toBe(29);
    expect(lastDayOfMonth(2026, 2)).toBe(28);
    expect(lastDayOfMonth(2000, 2)).toBe(29); // divisible by 400 → leap
    expect(lastDayOfMonth(2100, 2)).toBe(28); // divisible by 100, not 400 → non-leap
  });

  test("fiscalPeriodEnd returns the true last-day fiscal date of a YYYY-MM month key", () => {
    // The dialog/regression case: 31-day month must NOT default to -28.
    expect(fiscalPeriodEnd("2026-01")).toBe("2026-01-31");
    // 30-day month.
    expect(fiscalPeriodEnd("2026-04")).toBe("2026-04-30");
    // February in a leap year and a non-leap year.
    expect(fiscalPeriodEnd("2024-02")).toBe("2024-02-29");
    expect(fiscalPeriodEnd("2026-02")).toBe("2026-02-28");
    // December stays within the same year.
    expect(fiscalPeriodEnd("2026-12")).toBe("2026-12-31");
    // Unpadded month keys are normalized to zero-padded canonical form.
    expect(fiscalPeriodEnd("2026-3")).toBe("2026-03-31");
    // Every produced value satisfies the FiscalDate schema.
    for (const ym of ["2026-01", "2026-04", "2024-02", "2026-02", "2026-12", "2026-3"]) {
      expect(FiscalDateSchema.safeParse(fiscalPeriodEnd(ym)).success).toBe(true);
    }
  });

  test("enforces URL-safe single-segment ModuleSlug (rejects scoped npm slash)", () => {
    expect(ModuleSlugSchema.safeParse("pack.th").success).toBe(true);
    expect(ModuleSlugSchema.safeParse("core.invoicing").success).toBe(true);
    expect(ModuleSlugSchema.safeParse("@zeroerp/pack-th").success).toBe(false);
    expect(ModuleSlugSchema.safeParse("a/b").success).toBe(false);
  });

  test("ConnectorEnvVarNameSchema + CONNECTOR_ENV_VAR_PATTERN enforce the ZEROERP_CONN_* allowlist", () => {
    // Canonical pattern source — single source of truth for error messages.
    // (Regex .source excludes the /.../ delimiters; runtime + secret-resolver
    // interpolate it raw, so the messages never carried slashes.)
    expect(CONNECTOR_ENV_VAR_PATTERN.source).toBe("^ZEROERP_CONN_[A-Z0-9_]+$");
    // Accepts well-formed connector env-var names.
    expect(ConnectorEnvVarNameSchema.safeParse("ZEROERP_CONN_STRIPE_API_KEY").success).toBe(true);
    expect(ConnectorEnvVarNameSchema.safeParse("ZEROERP_CONN_WISE_2").success).toBe(true);
    // Rejects arbitrary env names (exfiltration guard) and malformed shapes.
    expect(ConnectorEnvVarNameSchema.safeParse("DATABASE_URL").success).toBe(false);
    expect(ConnectorEnvVarNameSchema.safeParse("zeroerp_conn_stripe").success).toBe(false);
    expect(ConnectorEnvVarNameSchema.safeParse("ZEROERP_CONN_").success).toBe(false);
    expect(ConnectorEnvVarNameSchema.safeParse("").success).toBe(false);
    // zod error stays byte-identical to the former inline regex (no custom message).
    expect(ConnectorEnvVarNameSchema.safeParse("DATABASE_URL").error?.issues[0]?.message).toBe(
      "Invalid string: must match pattern /^ZEROERP_CONN_[A-Z0-9_]+$/",
    );
  });

  test("uses country-agnostic FxRateType and canonical ActorType", () => {
    expect(FxRateTypeSchema.options).toEqual([
      "identity",
      "central_bank_buy",
      "central_bank_sell",
      "mid",
      "execution",
    ]);
    expect(ActorTypeSchema.options).toEqual(["human", "agent_mcp", "system_worker"]);
  });

  test("contains all 22 SystemAccountRoles, 12 OpsEventTypes, and extensible DraftKind", () => {
    expect(SystemAccountRoleSchema.options).toHaveLength(22);
    expect(SystemAccountRoleSchema.options).toContain("PAYOUT_CLEARING");
    expect(OpsEventTypeSchema.options).toHaveLength(12);
    expect(OpsEventTypeSchema.options).toContain("TaxInvoiceAttached");
    expect(OpsEventTypeSchema.options).toContain("BankTransactionPosted");
    expect(DraftStatusSchema.options).toEqual([
      "pending",
      "posted",
      "rejected",
      "superseded",
      "module_disabled",
    ]);
    expect(LedgerErrorCodeSchema.options).toContain("BANK_GL_CURRENCY_MISMATCH");
    expect(LedgerErrorCodeSchema.options).toContain("FX_MANUAL_OVERRIDE_PROTECTED");
    expect(LedgerErrorCodeSchema.options).toContain("RECONCILIATION_LOCKED");
    expect(LedgerErrorCodeSchema.options).toContain("CLOSE_GATE_FAILED");
    expect(DraftKindSchema.safeParse("core.expense").success).toBe(true);
    expect(DraftKindSchema.safeParse("ext.crm.deal_invoice").success).toBe(true);
    expect(DraftKindSchema.safeParse("expense_draft").success).toBe(false);
    expect(DraftWarningCodeSchema.options).toContain("UNVERIFIED_QR_FALLBACK");
  });

  test("root entrypoint exports zero server-only symbols", () => {
    expect("ZeroErpModule" in rootContracts).toBe(false);
  });
});

describe("@zeroerp/contracts/server CSV helpers", () => {
  test("csvCell neutralizes formula injection for =, +, -, @ prefixes", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("+CMD")).toBe("'+CMD");
    expect(csvCell("-100")).toBe("-100"); // signed numeric exempt
    expect(csvCell("@SUM")).toBe("'@SUM");
  });

  test("csvCell handles numeric, null, undefined inputs", () => {
    expect(csvCell(42)).toBe("42");
    expect(csvCell(-3.14)).toBe("-3.14");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  test("buildCsv accepts widened row types (string | number | null | undefined)", () => {
    const headers = ["a", "b", "c"];
    const rows: Array<Array<string | number | null | undefined>> = [
      ["x", 1, null],
      ["y", undefined, "z"],
      [42, "-5.00", "=SUM()"],
    ];
    const result = buildCsv(headers, rows);
    // Should contain BOM, CRLF, and neutralized formula
    expect(result).toContain("\uFEFF");
    expect(result).toContain("x,1,");
    expect(result).toContain("y,,z");
    expect(result).toContain("42,-5.00,'=SUM()");
    expect(result).toMatch(/\r\n/);
  });

  test("buildCsv escapes RFC 4180 special characters", () => {
    const headers = ["col"];
    const rows = [['has"quote'], ["has,comma"], ["has\nnewline"]];
    const result = buildCsv(headers, rows);
    expect(result).toContain('"has""quote"');
    expect(result).toContain('"has,comma"');
    expect(result).toContain('"has\nnewline"');
  });
});

describe("todayFiscalDate (canonical Asia/Bangkok fiscal today)", () => {
  test("rolls to the next Bangkok day across the UTC 17:00 day boundary", () => {
    // UTC 2026-12-30T16:59:59 = Bangkok 2026-12-30T23:59:59 — still the same day.
    expect(todayFiscalDate(Date.UTC(2026, 11, 30, 16, 59, 59))).toBe("2026-12-30");
    // UTC 2026-12-30T17:00:00 = Bangkok 2026-12-31T00:00 — raw UTC would say
    // 12-30 here; this is the start of the Bangkok 00:00–06:59 divergence window.
    expect(todayFiscalDate(Date.UTC(2026, 11, 30, 17, 0, 0))).toBe("2026-12-31");
    // UTC 2026-12-30T23:59:59 = Bangkok 2026-12-31T06:59:59 — end of the window.
    expect(todayFiscalDate(Date.UTC(2026, 11, 30, 23, 59, 59))).toBe("2026-12-31");
    // UTC 2026-12-31T16:00:00 = Bangkok 2026-12-31T23:00 — back in sync.
    expect(todayFiscalDate(Date.UTC(2026, 11, 31, 16, 0, 0))).toBe("2026-12-31");
  });

  test("year/month boundary: Bangkok new year lands ahead of raw UTC", () => {
    // UTC 2026-12-31T17:00:00 = Bangkok 2027-01-01T00:00:00.
    expect(todayFiscalDate(Date.UTC(2026, 11, 31, 17, 0, 0))).toBe("2027-01-01");
    // Usage-quota periodMonth variant (YYYY-MM) rolls with the fiscal day:
    // raw UTC would report 2026-12 for this instant.
    expect(todayFiscalDate(Date.UTC(2026, 11, 31, 17, 30, 0)).slice(0, 7)).toBe("2027-01");
  });

  test("defaults to the system clock evaluated in Bangkok time", () => {
    // UTC 2026-12-30T18:00 = Bangkok 2026-12-31T01:00.
    setSystemTime(new Date(Date.UTC(2026, 11, 30, 18, 0, 0)));
    expect(todayFiscalDate()).toBe("2026-12-31");
    // UTC 2026-12-30T12:00 = Bangkok 2026-12-30T19:00.
    setSystemTime(new Date(Date.UTC(2026, 11, 30, 12, 0, 0)));
    expect(todayFiscalDate()).toBe("2026-12-30");
    setSystemTime(); // restore the real clock for subsequent tests
  });

  test("every produced value satisfies the FiscalDate schema", () => {
    const parsed = FiscalDateSchema.safeParse(todayFiscalDate(Date.UTC(2026, 11, 30, 17, 0, 0)));
    expect(parsed.success).toBe(true);
  });
});

describe("fiscalYearRange (canonical fiscal-year report range defaults)", () => {
  test("defaults to the current UTC year's Jan 1 – Dec 31 when neither bound is given", () => {
    setSystemTime(new Date(Date.UTC(2026, 5, 15, 12, 0, 0)));
    const range = fiscalYearRange();
    expect(range).toEqual({ fromDate: "2026-01-01", toDate: "2026-12-31" });
    expect(FiscalDateSchema.safeParse(range.fromDate).success).toBe(true);
    expect(FiscalDateSchema.safeParse(range.toDate).success).toBe(true);
    setSystemTime(); // restore the real clock for subsequent tests
  });

  test("honours caller-supplied bounds, including one-sided overrides", () => {
    setSystemTime(new Date(Date.UTC(2026, 5, 15, 12, 0, 0)));
    expect(fiscalYearRange("2026-03-01", "2026-05-31")).toEqual({
      fromDate: "2026-03-01",
      toDate: "2026-05-31",
    });
    // One-sided: the missing bound still falls back to the year boundary.
    expect(fiscalYearRange("2026-03-01")).toEqual({ fromDate: "2026-03-01", toDate: "2026-12-31" });
    expect(fiscalYearRange(undefined, "2026-09-30")).toEqual({
      fromDate: "2026-01-01",
      toDate: "2026-09-30",
    });
    setSystemTime();
  });

  test("the default year follows the UTC calendar (leap year ends Dec 31 too)", () => {
    // Last UTC instant of a leap year — the year rolling boundary.
    setSystemTime(new Date(Date.UTC(2024, 11, 31, 23, 59, 59)));
    expect(fiscalYearRange()).toEqual({ fromDate: "2024-01-01", toDate: "2024-12-31" });
    setSystemTime(new Date(Date.UTC(2025, 0, 1, 0, 0, 0)));
    expect(fiscalYearRange()).toEqual({ fromDate: "2025-01-01", toDate: "2025-12-31" });
    setSystemTime();
  });
});
