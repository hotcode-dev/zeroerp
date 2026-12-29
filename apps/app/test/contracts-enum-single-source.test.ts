import type { CounterpartyLegalType, ItemType, MatchMode, TaxPoint } from "@zeroerp/contracts";
import {
  CounterpartyLegalTypeSchema,
  ItemTypeSchema,
  MatchModeSchema,
  TaxPointSchema,
} from "@zeroerp/contracts";
import { describe, expect, test } from "vitest";
import type { NewDocumentSubmitInput } from "../src/lib/api/documents.ts";
import type {
  QuotationDetail,
  QuotationItemOption,
  QuotationSavePayload,
} from "../src/lib/components/quotations/types.ts";

// Exact type equality via the conditional-type identity trick (same convention
// as packages/runtime/test/mcp-master-data-input-contracts.test.ts). The app
// used to hand-write these four enum unions at 21 sites; when contracts adds or
// removes a member, hand-written copies drift silently. The app annotations are
// now the canonical types, and the guards below fail `typecheck` (TS2344) the
// moment either side re-inlines or drifts.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails with TS2344 ("Type 'false'
// does not satisfy the constraint 'true'").
type Assert<T extends true> = T;

// Canonical-side pins: each canonical type must be exactly the literal union the
// app used to hand-write. A contracts-side enum change breaks typecheck here
// until the app annotations are consciously revisited.
type _GuardTaxPoint = Assert<Equals<TaxPoint, "accrual" | "cash">>;
type _GuardCounterpartyLegalType = Assert<
  Equals<CounterpartyLegalType, "corporate" | "individual" | "foreign_corporate">
>;
type _GuardItemType = Assert<Equals<ItemType, "goods" | "service">>;
type _GuardMatchMode = Assert<Equals<MatchMode, "two_way" | "three_way">>;

// App-side pins: the annotations that were single-sourced onto the canonical
// types must stay them — re-inlining a hand-written union (or widening/narrowing
// one) breaks typecheck here.
type _GuardSubmitTaxPoint = Assert<
  Equals<NonNullable<NewDocumentSubmitInput["payload"]["taxPoint"]>, TaxPoint>
>;
type _GuardQuotationSaveLineTaxPoint = Assert<
  Equals<QuotationSavePayload["lines"][number]["taxPoint"], TaxPoint>
>;
type _GuardQuotationDetailLineTaxPoint = Assert<
  Equals<QuotationDetail["lines"][number]["tax_point"], TaxPoint>
>;
type _GuardQuotationItemTaxPoint = Assert<
  Equals<QuotationItemOption["default_tax_point"], TaxPoint>
>;

describe("canonical enum schemas — single source of truth", () => {
  test("CounterpartyLegalTypeSchema accepts exactly the three canonical legal types", () => {
    for (const value of ["corporate", "individual", "foreign_corporate"]) {
      expect(CounterpartyLegalTypeSchema.safeParse(value).success).toBe(true);
    }
  });

  test("CounterpartyLegalTypeSchema rejects everything else (guard semantics preserved)", () => {
    // The two Select onValueChange guards used to enumerate the same literals;
    // safeParse must keep the identical accept/reject boundary.
    const invalid = [
      "customer",
      "vendor",
      "both",
      "",
      "Corporate",
      "corporate ",
      null,
      undefined,
      42,
    ];
    for (const value of invalid) {
      expect(CounterpartyLegalTypeSchema.safeParse(value).success).toBe(false);
    }
  });

  test("TaxPoint/ItemType/MatchMode schemas expose exactly the canonical members", () => {
    expect(TaxPointSchema.options).toEqual(["accrual", "cash"]);
    expect(ItemTypeSchema.options).toEqual(["goods", "service"]);
    expect(MatchModeSchema.options).toEqual(["two_way", "three_way"]);
  });
});
