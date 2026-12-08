import type { ZeroErpModule } from "@zeroerp/contracts/server";

export const corePartiesModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.parties",
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "system",
  builtin: true,
};

export const coreInvoicingModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.invoicing",
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "system",
  builtin: true,
  requires: {
    "core.ledger": "^0.1.0",
    "core.parties": "^0.1.0",
  },
};

export const coreExpensesModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.expenses",
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "system",
  builtin: true,
  requires: {
    "core.ledger": "^0.1.0",
    "core.parties": "^0.1.0",
  },
};

export const coreSettlementsModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.settlements",
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "system",
  builtin: true,
  requires: {
    "core.invoicing": "^0.1.0",
    "core.expenses": "^0.1.0",
  },
};

export const CORE_BUILTIN_MODULES: readonly ZeroErpModule[] = [
  corePartiesModule,
  coreInvoicingModule,
  coreExpensesModule,
  coreSettlementsModule,
];
