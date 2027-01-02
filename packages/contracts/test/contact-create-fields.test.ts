import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { ContactCreateFieldsSchema } from "../src/index.ts";
import type { ContactCreateFields, ContactType, CounterpartyLegalType } from "../src/primitives.ts";

// Type-level guards (enforced by `bun run typecheck`): the inferred base
// fields must stay exactly the canonical named types. Re-inlining, widening
// or narrowing any field breaks TS2344 here.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

type _GuardContactType = Assert<Equals<ContactCreateFields["contactType"], ContactType>>;
type _GuardLegalType = Assert<Equals<ContactCreateFields["legalType"], CounterpartyLegalType>>;
type _GuardName = Assert<Equals<ContactCreateFields["name"], string>>;
type _GuardNameLocal = Assert<Equals<ContactCreateFields["nameLocal"], string | undefined>>;

describe("ContactCreateFieldsSchema — single source for the contact-create base field set", () => {
  test("shape is exactly the base eight fields, in declaration order", () => {
    expect(Object.keys(ContactCreateFieldsSchema.shape)).toEqual([
      "contactType",
      "legalType",
      "name",
      "nameLocal",
      "taxId",
      "subUnitCode",
      "bankCode",
      "bankAccountNo",
    ]);
  });

  test("minimal valid payload parses; optional fields stay absent (not undefined-injected)", () => {
    const input = { contactType: "vendor", legalType: "corporate", name: "Acme Thai Co" } as const;
    const parsed = ContactCreateFieldsSchema.parse(input);
    expect(parsed).toEqual(input);
    expect(Object.keys(parsed).sort()).toEqual(["contactType", "legalType", "name"]);
  });

  test("full payload parses round-trip", () => {
    const input = {
      contactType: "both",
      legalType: "foreign_corporate",
      name: "Global Supply PTE",
      nameLocal: "全球供應商",
      taxId: "0105560000001",
      subUnitCode: "HEAD",
      bankCode: "BBL",
      bankAccountNo: "123-4-56789-0",
    } as const;
    expect(ContactCreateFieldsSchema.parse(input)).toEqual(input);
  });

  test("validation semantics frozen: name requires min(1), enums reject drift values", () => {
    expect(
      ContactCreateFieldsSchema.safeParse({
        contactType: "customer",
        legalType: "individual",
        name: "",
      }).success,
    ).toBe(false);
    expect(
      ContactCreateFieldsSchema.safeParse({ contactType: "customer", legalType: "individual" })
        .success,
    ).toBe(false);
    expect(
      ContactCreateFieldsSchema.safeParse({
        contactType: "supplier",
        legalType: "individual",
        name: "X",
      }).success,
    ).toBe(false);
    expect(
      ContactCreateFieldsSchema.safeParse({
        contactType: "customer",
        legalType: "sole_proprietor",
        name: "X",
      }).success,
    ).toBe(false);
  });

  test("optional string fields reject non-strings but accept omission", () => {
    const base = { contactType: "customer", legalType: "individual", name: "X" };
    expect(ContactCreateFieldsSchema.safeParse({ ...base, taxId: 123 }).success).toBe(false);
    expect(ContactCreateFieldsSchema.safeParse({ ...base, bankCode: 42 }).success).toBe(false);
    expect(ContactCreateFieldsSchema.safeParse({ ...base, taxId: "0105560000001" }).success).toBe(
      true,
    );
  });

  test("API-side composition: extend() keeps base semantics and adds the route-only extras", () => {
    // Mirrors apps/api/src/routes/contacts.ts POST /contacts body schema.
    const bodySchema = ContactCreateFieldsSchema.extend({
      paymentTermsDays: z.number().int().min(0).max(365).optional(),
      paymentTermsLabel: z.string().max(120).optional(),
      ext: z.record(z.string(), z.unknown()).optional(),
    });
    const minimal = { contactType: "customer", legalType: "individual", name: "X" } as const;
    expect(bodySchema.parse(minimal)).toEqual(minimal);
    expect(
      bodySchema.parse({
        ...minimal,
        paymentTermsDays: 30,
        paymentTermsLabel: "Net 30",
        ext: { a: 1 },
      }),
    ).toEqual({ ...minimal, paymentTermsDays: 30, paymentTermsLabel: "Net 30", ext: { a: 1 } });
    // Base fields stay enforced through the extension...
    expect(bodySchema.safeParse({ ...minimal, name: "" }).success).toBe(false);
    expect(bodySchema.safeParse({ ...minimal, contactType: "supplier" }).success).toBe(false);
    // ...and the extras validate with the same bounds as the pre-refactor route.
    expect(bodySchema.safeParse({ ...minimal, paymentTermsDays: -1 }).success).toBe(false);
    expect(bodySchema.safeParse({ ...minimal, paymentTermsDays: 366 }).success).toBe(false);
    expect(bodySchema.safeParse({ ...minimal, paymentTermsDays: 1.5 }).success).toBe(false);
    expect(bodySchema.safeParse({ ...minimal, paymentTermsLabel: "x".repeat(121) }).success).toBe(
      false,
    );
  });
});
