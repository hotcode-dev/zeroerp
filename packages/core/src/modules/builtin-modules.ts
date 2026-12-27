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

export const coreProcurementModule: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "core.procurement",
  description:
    "End-to-end Procure-to-Pay: vendor catalogs, purchase requisitions, RFQs & vendor quote comparison, purchase orders with revisions, goods receipts/returns, and 2-way/3-way vendor bill matching.",
  translations: {
    th: {
      "module.description":
        "ระบบจัดซื้อจัดจ้างครบวงจร: แคตตาล็อกผู้ขาย ใบขอซื้อ (PR) ใบขอเสนอราคา (RFQ) ใบสั่งซื้อ (PO) รับสินค้า/ส่งคืน (GRN/RTV) และจับคู่ใบแจ้งหนี้ 2-way/3-way",
    },
  },
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "system",
  builtin: true,
  requires: {
    "core.ledger": "^0.1.0",
    "core.parties": "^0.1.0",
    "core.expenses": "^0.1.0",
  },
  skills: [
    {
      id: "procurement-p2p",
      name: "Procure-to-Pay Sourcing & 3-Way Matching",
      description:
        "Inspect open POs, GRNs, vendor catalogs, PRs, and RFQs; draft PRs, POs, vendor quotes, and PO-matched Vendor Bill drafts safely without self-approving.",
      instructionsMarkdown: [
        "### ZeroERP Procurement Agent Guidelines",
        "1. **Discover before drafting:** Call `list_vendor_catalog`, `list_purchase_orders`, `list_purchase_requisitions`, or `list_rfqs` before drafting new documents.",
        "2. **Draft-only boundary:** You may call `draft_purchase_requisition`, `draft_purchase_order`, `draft_rfq_quote`, and `stage_matched_bill_draft`. PostgreSQL triggers enforce that AI agents can never approve, issue, receive, close, or override match variances.",
        "3. **2-Way / 3-Way Bill Matching:** When staging a Vendor Bill against an open Purchase Order, call `get_purchase_order` first to verify `match_mode` (`three_way` requires `qty_received_net > 0`) and line unit prices, then call `stage_matched_bill_draft` so variance checks run automatically and humans can approve in `/inbox`.",
        "4. **Quote Comparison:** Use `get_rfq_comparison` to summarize lowest price and fastest lead time across quoting vendors before recommending an award to a human approver.",
      ].join("\n"),
    },
  ],
};

export const CORE_BUILTIN_MODULES: readonly ZeroErpModule[] = [
  corePartiesModule,
  coreInvoicingModule,
  coreExpensesModule,
  coreSettlementsModule,
  coreProcurementModule,
];
