import type { ZeroErpModule } from "@zeroerp/contracts/server";

export * from "./posting.service.ts";
export * from "./accounts.service.ts";
export * from "./query.service.ts";
export * from "./periods.service.ts";
export * from "./fx.service.ts";
export * from "./auditor.service.ts";

export const coreLedgerModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.ledger",
  packageName: "@zeroerp/ledger",
  version: "0.1.0",
  kind: "system",
  builtin: true,
};
