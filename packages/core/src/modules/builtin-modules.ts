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
  description:
    "Accounts receivable sales quotations, invoicing, credit notes, tax documents, and e-invoicing.",
  translations: {
    th: {
      "module.description": "ใบเสนอราคา ใบแจ้งหนี้ลูกหนี้การค้า ใบลดหนี้ เอกสารภาษี และใบกำกับภาษีอิเล็กทรอนิกส์",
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
  skills: [
    {
      id: "sales-quotations-invoicing",
      name: "Sales Quotations & AR Invoicing",
      description:
        "Draft customer Sales Quotations (ใบเสนอราคา), inspect existing quotations, and stage AR invoices, credit notes, and advance deposits safely for human review.",
      instructionsMarkdown: [
        "### ZeroERP Sales Quotations & Invoicing Guidelines",
        "1. **Discover before drafting:** Call `get_entity` (currency & localization pack), `search_contacts` (or `create_contact` with `contactType: 'customer'` if absent), `list_items`, and `list_accounts` (pick a revenue account UUID such as 4100/4200 — never guess UUIDs).",
        "2. **Sales Quotations (ใบเสนอราคา):** Use `draft_quotation` for multi-line customer quotes (`customerId`, `issueDate`, `currency`, `lines[{description, quantity, unitPriceTx, discountTx?, itemId?, accountId?, taxPoint?}]`, optional `validUntil`, `taxRate` e.g. `'0.07'` for 7% VAT, `reference`, `paymentTerms`, `notes`, `termsAndConditions`). Use `list_quotations` and `get_quotation` to inspect existing quotes. Quotations are non-posting drafts (`QT-AI-...`) reviewed in `/quotations`, where humans can download/email official Typst PDFs and convert accepted quotes to Invoice drafts.",
        "3. **AR Invoices, Credit Notes & Deposits:** Use `stage_invoice_draft`, `stage_credit_note_draft`, or `stage_advance_deposit_draft`. All staged drafts land in `pending` status in `/inbox` awaiting human approval; never claim a document is posted or sent.",
        "4. **Editing staged drafts:** Call `get_draft` first to fetch current `version` and full payload, then call `update_draft` with `expectedVersion` and the complete updated payload.",
        "5. **2-step human approval & PDF:** When the user asks to approve/send a draft quotation, post an invoice draft, or download the PDF, call `request_human_confirmation` to generate a 15-minute 1-click ZeroERP confirmation link (`/approve/<id>`). Once the human clicks Confirm in ZeroERP, their acceptance is audit-logged and the PDF download is immediately available on the confirmation screen. Check completion with `get_confirmation_status`.",
        "6. **Formats:** Pass decimal strings for amounts/quantities (`'5000.00'`), `YYYY-MM-DD` for dates, and always surface the returned review/confirmation URL (`/approve/<id>`, `/quotations`, or `/drafts/<id>`).",
      ].join("\n"),
    },
  ],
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
        "Inspect open POs, GRNs, vendor catalogs, PRs, and RFQs; draft PRs, RFQs, vendor quotes, POs, and PO-matched Vendor Bill drafts safely without self-approving.",
      instructionsMarkdown: [
        "### ZeroERP Procurement Agent Guidelines",
        "1. **Discover before drafting:** Call `list_vendor_catalog`, `list_purchase_orders`, `list_purchase_requisitions`, or `list_rfqs` before drafting new documents.",
        "2. **Draft-only boundary:** You may call `draft_purchase_requisition`, `draft_rfq`, `draft_rfq_quote`, `draft_purchase_order`, and `stage_matched_bill_draft`. PostgreSQL triggers enforce that AI agents can never approve, issue, send, receive, close, or override match variances.",
        "3. **RFQs & Vendor Quote Comparison:** Use `draft_rfq` to stage a new Request for Quotation with lines and optionally invited `vendorIds`, `draft_rfq_quote` to record vendor quote responses on an existing RFQ, and `get_rfq_comparison` to compare lowest price and fastest lead time before recommending an award to a human approver.",
        "4. **2-Way / 3-Way Bill Matching:** When staging a Vendor Bill against an open Purchase Order, call `get_purchase_order` first to verify `match_mode` (`three_way` requires `qty_received_net > 0`) and line unit prices, then call `stage_matched_bill_draft` so variance checks run automatically and humans can approve in `/inbox`.",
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
