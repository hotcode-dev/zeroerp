import { describe, expect, test } from "bun:test";
import * as rootContracts from "../src/index.ts";
import {
  ActorTypeSchema,
  CurrencyCodeSchema,
  DecimalStringSchema,
  DraftKindSchema,
  DraftStatusSchema,
  DraftWarningCodeSchema,
  FiscalDateSchema,
  FxRateTypeSchema,
  LedgerErrorCodeSchema,
  ModuleSlugSchema,
  newUuidV7,
  OpsEventTypeSchema,
  SystemAccountRoleSchema,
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

  test("enforces URL-safe single-segment ModuleSlug (rejects scoped npm slash)", () => {
    expect(ModuleSlugSchema.safeParse("pack.th").success).toBe(true);
    expect(ModuleSlugSchema.safeParse("core.invoicing").success).toBe(true);
    expect(ModuleSlugSchema.safeParse("@zeroerp/pack-th").success).toBe(false);
    expect(ModuleSlugSchema.safeParse("a/b").success).toBe(false);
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
