import type { Tier1Field } from "@zeroerp/contracts";

// Shared Tier1 descriptor for currency input fields, reused byte-identically by
// the payroll, budgets and reimbursements module screens.
export const CURRENCY_FIELD: Tier1Field = {
  name: "currency",
  labelEn: "Currency",
  labelLocal: "สกุลเงิน",
  type: "currency",
  required: true,
  defaultValue: "THB",
};
