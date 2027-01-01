import { describe, expect, test } from "bun:test";
import { ContactTypeSchema } from "../src/index.ts";
import type { McpCreateContactInput } from "../src/ports.ts";
import type { ContactType } from "../src/primitives.ts";

// Exact type equality via the conditional-type identity trick (same convention
// as packages/contracts/test/account-enums-drift.test.ts). The contact-type
// domain used to be hand-written at four app-code sites; when a value is
// added to the DB CHECK constraint (migration 0004, ops.contacts), the
// hand-written copies drift silently. The sites now annotate the canonical
// type, and the guards below fail `typecheck` (TS2344) the moment either
// side re-inlines or drifts.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails with TS2344 ("Type 'false'
// does not satisfy the constraint 'true'").
type Assert<T extends true> = T;

// Canonical-side pin: the canonical type must be exactly the literal union the
// DB CHECK constraint allows. A contracts-side enum change breaks typecheck
// here until the consumers are consciously revisited.
type _GuardContactType = Assert<Equals<ContactType, "customer" | "vendor" | "both">>;

// Consumer-side pin: the port interface that used to hand-write the union must
// keep annotating the canonical type — re-inlining a hand-written union (or
// widening/narrowing it) breaks typecheck here.
type _GuardMcpCreateContactType = Assert<Equals<McpCreateContactInput["contactType"], ContactType>>;

describe("contact type schema — single source of truth", () => {
  test("ContactTypeSchema accepts exactly the three canonical contact types", () => {
    for (const value of ["customer", "vendor", "both"]) {
      expect(ContactTypeSchema.safeParse(value).success).toBe(true);
    }
  });

  test("ContactTypeSchema rejects everything else (DB CHECK boundary preserved)", () => {
    const invalid = [
      "supplier",
      "partner",
      "both_sides",
      "",
      "Customer",
      "customer ",
      " customer",
      null,
      undefined,
      42,
    ];
    for (const value of invalid) {
      expect(ContactTypeSchema.safeParse(value).success).toBe(false);
    }
  });
});
