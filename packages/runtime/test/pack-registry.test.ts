import { describe, expect, test } from "bun:test";
import type { LocalizationPack } from "@zeroerp/contracts/server";
import { LocalizationPackRegistry } from "../src/pack-registry.ts";

function makePack(overrides: Partial<LocalizationPack> & { id: string }): LocalizationPack {
  return {
    version: "1.0.0",
    kind: "localization",
    packApiVersion: 1,
    moduleApiVersion: 1,
    builtin: false,
    countryCode: "XX",
    coaTemplate: () => ({ accounts: [] }),
    computeDocumentTaxes: () => ({
      subtotalTx: "0.00",
      taxTotalTx: "0.00",
      grandTotalTx: "0.00",
      taxLines: [],
    }),
    computeSettlementDeductions: () => ({
      whtRate: "0",
      assessableIncomeTx: "0.00",
      assessableIncomeBase: "0.00",
      whtAmountTx: "0.00",
      whtAmountBase: "0.00",
      whtAbsorbedBase: "0.00",
    }),
    buildPostingPlan: () => {
      throw new Error("not implemented");
    },
    formatters: {
      formatLegalDate: (d) => d,
      formatAmountInWords: (a, c) => `${c} ${a}`,
    },
    statutoryReports: [],
    ...overrides,
  };
}

describe("LocalizationPackRegistry", () => {
  test("registers, resolves, and lists LocalizationPacks statically", () => {
    const th = makePack({ id: "pack.th", version: "0.1.0", countryCode: "TH" });
    const minimal = makePack({ id: "pack.minimal", version: "0.2.0", countryCode: "XX" });
    const registry = new LocalizationPackRegistry([th, minimal]);

    expect(registry.has("pack.th")).toBe(true);
    expect(registry.has("pack.minimal")).toBe(true);
    expect(registry.has("pack.unknown")).toBe(false);
    expect(registry.get("pack.th")).toBe(th);
    expect(registry.get("pack.minimal")).toBe(minimal);
    expect(registry.list().map((p) => p.id)).toEqual(["pack.th", "pack.minimal"]);
  });

  test("throws on unknown pack lookup, duplicate IDs, or invalid packApiVersion", () => {
    const p1 = makePack({ id: "pack.th" });
    const registry = new LocalizationPackRegistry([p1]);

    expect(() => registry.get("pack.missing")).toThrow(/Unknown LocalizationPack/);
    expect(() => new LocalizationPackRegistry([p1, makePack({ id: "pack.th" })])).toThrow(
      /Duplicate LocalizationPack/,
    );
    expect(
      () =>
        new LocalizationPackRegistry([
          makePack({ id: "pack.bad", packApiVersion: 2 as unknown as 1 }),
        ]),
    ).toThrow(/Unsupported packApiVersion/);
  });
});
