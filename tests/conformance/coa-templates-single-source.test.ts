import { describe, expect, test } from "bun:test";
import { SystemAccountRoleSchema } from "@zeroerp/contracts";
import { GLOBAL_COA_TEMPLATE, THAI_COA_TEMPLATE } from "@zeroerp/contracts/server";
import { getDefaultCoaPlan } from "@zeroerp/db";
import { buildGlobalCoaTemplate } from "@zeroerp/pack-global";
import { buildThaiCoaTemplate } from "@zeroerp/pack-th";

/**
 * Guard for task zf-hdz-57401e09: the Thai and global Chart-of-Accounts seed
 * templates must keep a single source of truth
 * (`packages/contracts/src/coa-templates.ts`).
 *
 * The production entity-seeding path (`apps/api` → `runtime.accounts.seedCoa`
 * with `pack.coaTemplate()`) and the bootstrap/demo path (`@zeroerp/db`
 * `seedDefaultCoa` → `getDefaultCoaPlan`) must seed byte-identical
 * `ledger.accounts` / `ledger.entity_system_accounts` rows. Reintroducing a
 * local mirror in any package, or editing a template in only one place, breaks
 * the identity/equality assertions below.
 */
describe("COA templates: single source of truth", () => {
  test("db bootstrap plans ARE the shared contracts constants (reference identity)", () => {
    expect(getDefaultCoaPlan("pack.th")).toBe(THAI_COA_TEMPLATE);
    expect(getDefaultCoaPlan("pack.global")).toBe(GLOBAL_COA_TEMPLATE);
  });

  test("pack templates ARE the shared contracts constants (reference identity)", () => {
    expect(buildThaiCoaTemplate()).toBe(THAI_COA_TEMPLATE);
    expect(buildGlobalCoaTemplate()).toBe(GLOBAL_COA_TEMPLATE);
  });

  test("production (pack) and bootstrap (db) seeding plans stay value-identical", () => {
    expect(getDefaultCoaPlan("pack.th")).toEqual(buildThaiCoaTemplate());
    expect(getDefaultCoaPlan("pack.global")).toEqual(buildGlobalCoaTemplate());
  });

  test("both templates cover every SystemAccountRole and keep unique codes", () => {
    for (const plan of [THAI_COA_TEMPLATE, GLOBAL_COA_TEMPLATE]) {
      const roles = new Set(plan.accounts.map((a) => a.systemRole).filter(Boolean));
      for (const role of SystemAccountRoleSchema.options) {
        expect(roles.has(role)).toBe(true);
      }
      const codes = plan.accounts.map((a) => a.code);
      expect(new Set(codes).size).toBe(codes.length);
    }
  });

  test("account sets are unchanged: counts, Thai bilingual labels, and key role bindings", () => {
    expect(THAI_COA_TEMPLATE.accounts).toHaveLength(32);
    expect(GLOBAL_COA_TEMPLATE.accounts).toHaveLength(25);

    // Every Thai account carries a local-language label; global accounts do not.
    expect(THAI_COA_TEMPLATE.accounts.every((a) => typeof a.nameLocal === "string")).toBe(true);
    expect(GLOBAL_COA_TEMPLATE.accounts.every((a) => a.nameLocal === undefined)).toBe(true);

    // Spot-check the bindings seedDefaultCoa / AccountService.seedCoa depend on.
    const th = THAI_COA_TEMPLATE.accounts;
    expect(th.find((a) => a.code === "1110")?.systemRole).toBe("CASH_DEFAULT");
    expect(th.find((a) => a.code === "1110")?.isControlAccount).toBe(true);
    expect(th.find((a) => a.code === "1151")?.inactiveInNonVat).toBe(true);
    expect(th.find((a) => a.code === "2151")?.systemRole).toBe("VAT_OUTPUT");

    const gl = GLOBAL_COA_TEMPLATE.accounts;
    expect(gl.find((a) => a.code === "2200")?.systemRole).toBe("VAT_OUTPUT");
    expect(gl.find((a) => a.code === "2200")?.inactiveInNonVat).toBe(true);
    expect(gl.find((a) => a.code === "1100")?.isControlAccount).toBe(true);
  });
});
