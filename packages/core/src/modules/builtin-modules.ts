import type { ZeroErpModule } from "@zeroerp/contracts/server";

export const corePartiesModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.parties",
  description: "Master directory for customers, vendors, employees, and product/service items.",
  translations: {
    th: {
      "module.description": "ข้อมูลหลักสำหรับลูกค้า ผู้ขาย พนักงาน และรายการสินค้าและบริการ",
    },
  },
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "system",
  builtin: true,
};

export const coreInvoicingModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.invoicing",
  description: "Accounts receivable invoicing, credit notes, tax documents, and e-invoicing.",
  translations: {
    th: {
      "module.description": "ใบแจ้งหนี้ลูกหนี้การค้า ใบลดหนี้ เอกสารภาษี และใบกำกับภาษีอิเล็กทรอนิกส์",
    },
  },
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
  description: "Accounts payable bills, receipt capture, and AI-assisted expense draft staging.",
  translations: {
    th: {
      "module.description": "ใบแจ้งหนี้เจ้าหนี้การค้า การเก็บใบเสร็จ และร่างบันทึกค่าใช้จ่ายด้วย AI",
    },
  },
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
  description: "Payment recording, bank reconciliation, and AR/AP invoice settlement matching.",
  translations: {
    th: {
      "module.description": "บันทึกรับ-จ่ายเงิน กระทบยอดธนาคาร และจับคู่ชำระใบแจ้งหนี้ลูกหนี้/เจ้าหนี้",
    },
  },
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
