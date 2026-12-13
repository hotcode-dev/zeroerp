import { describe, expect, it } from "vitest";
import { resolveTier1ModulePath } from "../src/lib/components/tier1-path.ts";

describe("Tier-1 module path confinement", () => {
  it("resolves valid relative paths under /api/v1/m/<moduleId>", () => {
    expect(resolveTier1ModulePath("ext.budgets", "/records")).toBe(
      "/api/v1/m/ext.budgets/records",
    );
    expect(
      resolveTier1ModulePath("ext.budgets", "/records/:id", { id: "abc-123" }),
    ).toBe("/api/v1/m/ext.budgets/records/abc-123");
  });

  it("URL-encodes :id parameters so traversal characters cannot escape module prefix", () => {
    const resolved = resolveTier1ModulePath("ext.budgets", "/records/:id", {
      id: "../other?x=1",
    });
    expect(resolved).toBe("/api/v1/m/ext.budgets/records/..%2Fother%3Fx%3D1");
  });

  it("rejects traversal, percent-encoding, double slashes, and protocol prefixes", () => {
    expect(() => resolveTier1ModulePath("ext.budgets", "/../admin")).toThrow();
    expect(() => resolveTier1ModulePath("ext.budgets", "/%2e%2e/admin")).toThrow();
    expect(() => resolveTier1ModulePath("ext.budgets", "//evil.example/x")).toThrow();
    expect(() => resolveTier1ModulePath("ext.budgets", "https://evil.example/x")).toThrow();
    expect(() => resolveTier1ModulePath("ext.budgets", "/records?foo=bar")).toThrow();
  });
});
