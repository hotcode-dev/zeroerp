import { describe, expect, it } from "bun:test";
import { SystemAccountRoleSchema } from "@zeroerp/contracts";
import { normalizePackId, validateBootstrapInput } from "../src/bootstrap.ts";
import { getDefaultCoaPlan } from "../src/coa-seed.ts";
import { DEMO_OWNER_PASSWORD } from "../src/seed.ts";

describe("production workspace bootstrap validation", () => {
  it("normalizes supported pack identifiers and rejects unknown packs", () => {
    expect(normalizePackId("th")).toBe("pack.th");
    expect(normalizePackId("pack.th")).toBe("pack.th");
    expect(normalizePackId("global")).toBe("pack.global");
    expect(normalizePackId("pack.global")).toBe("pack.global");
    expect(() => normalizePackId("pack.unknown")).toThrow(/Unsupported pack/);
  });

  it("derives sensible defaults for pack.th and pack.global", () => {
    const th = validateBootstrapInput({
      orgSlug: "Acme-TH",
      orgName: "Acme Thailand Co., Ltd.",
      ownerEmail: "Owner@Acme.TH",
      ownerPassword: "VeryStrongPassword!2026",
      packId: "pack.th",
    });
    expect(th.orgSlug).toBe("acme-th");
    expect(th.ownerEmailNormalized).toBe("owner@acme.th");
    expect(th.functionalCurrency).toBe("THB");
    expect(th.timezone).toBe("Asia/Bangkok");
    expect(th.legalType).toBe("thai_co_ltd");

    const global = validateBootstrapInput({
      orgSlug: "acme-us",
      orgName: "Acme Inc.",
      ownerEmail: "founder@acme.io",
      ownerPassword: "VeryStrongPassword!2026",
      packId: "pack.global",
    });
    expect(global.functionalCurrency).toBe("USD");
    expect(global.timezone).toBe("UTC");
    expect(global.legalType).toBe("other_corporate");
  });

  it("rejects weak passwords, the hardcoded demo password, invalid slugs, and invalid emails", () => {
    expect(() =>
      validateBootstrapInput({
        orgSlug: "bad slug!",
        orgName: "Acme",
        ownerEmail: "a@b.com",
        ownerPassword: "VeryStrongPassword!2026",
      }),
    ).toThrow(/orgSlug/);

    expect(() =>
      validateBootstrapInput({
        orgSlug: "acme",
        orgName: "Acme",
        ownerEmail: "not-an-email",
        ownerPassword: "VeryStrongPassword!2026",
      }),
    ).toThrow(/ownerEmail/);

    expect(() =>
      validateBootstrapInput({
        orgSlug: "acme",
        orgName: "Acme",
        ownerEmail: "a@b.com",
        ownerPassword: "short",
      }),
    ).toThrow(/at least 12/);

    expect(() =>
      validateBootstrapInput({
        orgSlug: "acme",
        orgName: "Acme",
        ownerEmail: "a@b.com",
        ownerPassword: DEMO_OWNER_PASSWORD,
      }),
    ).toThrow(/demo password/);
  });

  it("provides default CoA templates covering every SystemAccountRole for both packs", () => {
    const requiredRoles = new Set(SystemAccountRoleSchema.options);
    for (const packId of ["pack.th", "pack.global"] as const) {
      const plan = getDefaultCoaPlan(packId);
      const presentRoles = new Set(
        plan.accounts.flatMap((acct) => (acct.systemRole ? [acct.systemRole] : [])),
      );
      expect(presentRoles).toEqual(requiredRoles);
    }
  });
});
