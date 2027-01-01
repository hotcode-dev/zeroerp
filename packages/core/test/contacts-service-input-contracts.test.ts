import { describe, expect, test } from "bun:test";
import type { ContactType } from "@zeroerp/contracts";
import { ContactService } from "../src/contacts.service.ts";

// Exact type equality via the conditional-type identity trick (same convention
// as packages/ledger/test/account-service-input-contracts.test.ts).
// ContactService's method parameters are checked bivariantly at call sites, so
// an inline shape re-declared on the implementation could silently drift
// WIDER than the canonical @zeroerp/contracts types with no error — a
// data-integrity hazard on the contacts master-data surface.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails `bun run typecheck` with
// TS2344 ("Type 'false' does not satisfy the constraint 'true'").
type Assert<T extends true> = T;

// Implementation-side guard: createContact's accepted contactType field must be
// exactly the canonical named type. The alias breaks typecheck (TS2344) the
// moment the service re-inlines, widens, or narrows the shape.
type _GuardCreateContactContactType = Assert<
  Equals<ContactType, Parameters<ContactService["createContact"]>[1]["contactType"]>
>;

describe("ContactService.createContact input — single source of truth", () => {
  test("createContact still accepts the contact input after the type-level dedupe", () => {
    // ContactService has no constructor dependencies, so plain construction is
    // safe here — no transaction is opened until a method is invoked.
    const service = new ContactService();
    expect(typeof service.createContact).toBe("function");
  });
});
