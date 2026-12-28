import { describe, expect, test } from "bun:test";
import { StatementCustomMapperSchema } from "@zeroerp/core";
import { createApiApp } from "../src/app.ts";

// Regression guard for the StatementCustomMapper dedup: the API route derives its
// OpenAPI request/response schema from the canonical @zeroerp/core schema instead
// of re-declaring the fields. These tests pin (a) the registered refId, (b) that
// the advertised component mirrors the core schema shape exactly (drift guard),
// and (c) that .openapi() cloning does not mutate the schema used for runtime
// .parse() validation.
describe("StatementCustomMapper OpenAPI schema dedup", () => {
  const { app } = createApiApp({ runtime: null });
  const doc = app.getOpenAPIDocument({
    openapi: "3.1.0",
    info: { title: "ZeroERP API", version: "1.0.0" },
  });
  const schemas = (doc.components?.schemas ?? {}) as Record<
    string,
    { properties?: Record<string, unknown> }
  >;
  const component = schemas.StatementCustomMapper;

  test("registers the StatementCustomMapper component (refId preserved)", () => {
    expect(component).toBeDefined();
    expect(component?.properties).toBeDefined();
  });

  test("component properties mirror the core schema shape exactly (no drift)", () => {
    const coreKeys = Object.keys(StatementCustomMapperSchema.shape).sort();
    const specKeys = Object.keys(component?.properties ?? {}).sort();
    expect(specKeys).toEqual(coreKeys);
    expect(specKeys).toEqual([
      "amountColumn",
      "amountMode",
      "balanceColumn",
      "creditColumn",
      "currencyColumn",
      "dateColumn",
      "dateFormat",
      "debitColumn",
      "descriptionColumn",
      "fallbackEncoding",
      "headerRowIndex",
      "referenceColumn",
      "valueDateColumn",
      "yearOffset",
    ]);
  });

  test("core schema is unmutated by .openapi() and still validates at runtime", () => {
    const parsed = StatementCustomMapperSchema.parse({
      dateColumn: "Date",
      descriptionColumn: "Description",
    });
    expect(parsed.headerRowIndex).toBe(0);
    expect(parsed.dateFormat).toBe("ISO");
    expect(parsed.fallbackEncoding).toBe("utf-8");
    expect(parsed.amountMode).toBe("signed");
    expect(() => StatementCustomMapperSchema.parse({ descriptionColumn: "Description" })).toThrow();
  });
});
