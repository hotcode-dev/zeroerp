import type { ZeroErpModule } from "@zeroerp/contracts/server";

export * from "./accounts.service.ts";
export * from "./auditor.service.ts";
export * from "./consolidation.service.ts";
export * from "./fx.service.ts";
export * from "./periods.service.ts";
export * from "./posting.service.ts";
export * from "./query.service.ts";

export const coreLedgerModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.ledger",
  description:
    "Double-entry general ledger, chart of accounts, fiscal periods, FX rates, and integrity auditing.",
  translations: {
    th: {
      "module.description":
        "บัญชีแยกประเภทระบบบัญชีคู่ ผังบัญชี งวดบัญชี อัตราแลกเปลี่ยน และตรวจสอบความถูกต้องของบัญชี",
    },
  },
  packageName: "@zeroerp/ledger",
  version: "0.1.0",
  kind: "system",
  builtin: true,
};
