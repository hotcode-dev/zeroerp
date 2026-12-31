import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePaymentTerms } from "../src/quotations.service.ts";

interface CustomerTerms {
  payment_terms_label: string | null;
  payment_terms_days: number | null;
}

const customer = (label: string | null, days: number | null): CustomerTerms => ({
  payment_terms_label: label,
  payment_terms_days: days,
});

describe("resolvePaymentTerms — shared quotation payment-terms resolver", () => {
  test("explicit input override wins over the customer's stored label and days", () => {
    expect(resolvePaymentTerms("Net 45 (custom)", customer("Net 30", 30))).toBe("Net 45 (custom)");
  });

  test("stored label is used when no explicit override is given", () => {
    expect(resolvePaymentTerms(undefined, customer("50% down payment", 15))).toBe(
      "50% down payment",
    );
  });

  test("payment_terms_days = 0 resolves to Due on Receipt when no label is stored", () => {
    expect(resolvePaymentTerms(undefined, customer(null, 0))).toBe("Due on Receipt");
  });

  test("positive payment_terms_days resolves to Net N days when no label is stored", () => {
    expect(resolvePaymentTerms(undefined, customer(null, 30))).toBe("Net 30 days");
    expect(resolvePaymentTerms(undefined, customer(null, 7))).toBe("Net 7 days");
  });

  test("null days with null label resolve to null", () => {
    expect(resolvePaymentTerms(undefined, customer(null, null))).toBeNull();
  });

  test("stored label still wins over derived days when both are present", () => {
    expect(resolvePaymentTerms(undefined, customer("COD", 60))).toBe("COD");
  });

  test("empty-string override passes through (?? only skips null/undefined)", () => {
    expect(resolvePaymentTerms("", customer("Net 30", 30))).toBe("");
  });
});

describe("both former duplicate sites delegate to the shared helper", () => {
  const callSite = "resolvePaymentTerms(input.paymentTerms, customer)";

  test("quotations.service create-estimate path calls the helper, not an inlined ternary", () => {
    const src = readFileSync(join(import.meta.dir, "../src/quotations.service.ts"), "utf8");
    expect(src).toContain(callSite);
    // The only ternary producing "Due on Receipt" must live inside the shared helper.
    expect(src.split('? "Due on Receipt"').length - 1).toBe(1);
  });

  test("mcp-gateway draftQuotation delegates to SalesQuotationService, no inlined copy", () => {
    const src = readFileSync(join(import.meta.dir, "../../runtime/src/mcp-gateway.ts"), "utf8");
    // The gateway routes through the single service implementation; the shared
    // helper (and any payment-terms logic) must never be re-inlined there.
    expect(src).toContain("this.quotationsSvc.createQuotation(");
    expect(src).not.toContain("resolvePaymentTerms");
    expect(src).not.toContain("payment_terms_days === 0");
  });
});
