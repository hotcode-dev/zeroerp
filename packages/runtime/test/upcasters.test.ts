import { describe, expect, test } from "bun:test";
import { UpcasterRegistry } from "../src/upcasters.ts";

describe("UpcasterRegistry", () => {
  test("migrates v1 -> v2 -> v3 payloads and returns re_extract_required on missing step", () => {
    const reg = new UpcasterRegistry();
    reg.register("core.expense", 3, {
      1: (p) => ({ ...p, currency: p.currency ?? "THB" }),
      2: (p) => ({ ...p, taxPoint: p.taxPoint ?? "accrual" }),
    });

    const ok = reg.upcast("core.expense", 1, { amount: "500.00" });
    expect(ok).toEqual({
      status: "ok",
      schemaVersion: 3,
      payload: { amount: "500.00", currency: "THB", taxPoint: "accrual" },
    });

    // Missing step returns explicit re_extract_required instead of crashing
    reg.register("core.invoice", 3, {
      2: (p) => p,
    });
    const missing = reg.upcast("core.invoice", 1, { amount: "100.00" });
    expect(missing.status).toBe("re_extract_required");
  });
});
