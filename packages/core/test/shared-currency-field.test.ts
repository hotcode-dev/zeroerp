import { describe, expect, test } from "bun:test";
import type { Tier1Field } from "@zeroerp/contracts";
import type { ZeroErpModule } from "@zeroerp/contracts/server";
import { budgetsModule } from "../src/modules/budgets-module.ts";
import { payrollModule } from "../src/modules/payroll-module.ts";
import { reimbursementsModule } from "../src/modules/reimbursements-module.ts";
import { CURRENCY_FIELD } from "../src/modules/shared-fields.ts";

// The currency Tier1Field descriptor is shared by the payroll, budgets and
// reimbursements module screens via CURRENCY_FIELD. These tests pin the exact
// descriptor values and assert every module still wires it into its Tier1
// create-form fields, so a re-inlined (and possibly drifted) copy fails here.

const EXPECTED_CURRENCY_FIELD: Tier1Field = {
  name: "currency",
  labelEn: "Currency",
  labelLocal: "สกุลเงิน",
  type: "currency",
  required: true,
  defaultValue: "THB",
};

function collectCurrencyFields(mod: ZeroErpModule): Tier1Field[] {
  const found: Tier1Field[] = [];
  for (const screen of mod.ui?.tier1Schemas ?? []) {
    for (const block of screen.blocks) {
      if (block.type === "table") {
        for (const field of block.createForm?.fields ?? []) {
          if (field.name === "currency") found.push(field);
        }
      } else if (block.type === "form") {
        for (const field of block.fields) {
          if (field.name === "currency") found.push(field);
        }
      }
    }
  }
  return found;
}

describe("CURRENCY_FIELD shared descriptor", () => {
  test("matches the canonical currency descriptor byte-for-byte", () => {
    expect(CURRENCY_FIELD).toEqual(EXPECTED_CURRENCY_FIELD);
  });

  test("payroll module wires the shared currency field into its create form", () => {
    const currencyFields = collectCurrencyFields(payrollModule);
    expect(currencyFields.length).toBeGreaterThan(0);
    for (const field of currencyFields) {
      expect(field).toEqual(CURRENCY_FIELD);
    }
  });

  test("budgets module wires the shared currency field into its create form", () => {
    const currencyFields = collectCurrencyFields(budgetsModule);
    expect(currencyFields.length).toBeGreaterThan(0);
    for (const field of currencyFields) {
      expect(field).toEqual(CURRENCY_FIELD);
    }
  });

  test("reimbursements module wires the shared currency field into its create form", () => {
    const currencyFields = collectCurrencyFields(reimbursementsModule);
    expect(currencyFields.length).toBeGreaterThan(0);
    for (const field of currencyFields) {
      expect(field).toEqual(CURRENCY_FIELD);
    }
  });
});
