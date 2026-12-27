# ZeroERP Phase 3 Design Specification: End-to-End Procure-to-Pay (Procurement)

* **Author:** ZeroERP Engineering
* **Status:** Approved & Ready for Implementation (Milestones 1–3)
* **Date:** 2026-12-27
* **Baseline:** [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) (Phase 1) + [zeroerp_v2_operational_close.md](./zeroerp_v2_operational_close.md) (Phase 2) + [zeroerp_v2a_global_launch_and_plugins.md](./zeroerp_v2a_global_launch_and_plugins.md) (Phase 2A)

---

## 1. Overview

ZeroERP currently supports operational accounting (contacts, items, customer invoices, vendor bills via `sys.drafts`, settlements, bank reconciliation, statutory packs, and optional feature plugins like `ext.budgets`), but lacks upstream procurement controls before a vendor bill arrives.

This specification introduces **first-class Core Procurement (Procure-to-Pay)** across ZeroERP using a single unified forward-only schema (`0011_procurement.sql`) delivered in three clean milestones:

1. **Milestone 1 — Core P2P Engine:** Unified schema & RLS/MCP triggers (`0011_procurement.sql`), `ops.items.item_type` & `PostingOrchestrator` `itemId` passthrough fix, Vendor Catalog & Price Lists, Purchase Orders (lifecycle, versioned revisions, pack-aware tax/FX estimates, bilingual Typst PDF), Goods Receipts (GRN) & Return-to-Vendor (RTV), and M:N 2-Way / 3-Way Matching into `sys.drafts` Vendor Bills + SvelteKit UI pages.
2. **Milestone 2 — Upstream Sourcing:** Purchase Requisitions (PR), Requests for Quotation (RFQ) & Vendor Quote Comparison, bilingual Typst RFQ PDF, and M:N split/consolidate PR → RFQ → PO conversions + SvelteKit UI pages.
3. **Milestone 3 — Governance & AI Parity:** Tiered RBAC Approval Rules + Separation of Duties (with solo-owner fallback), soft-linked `ext.budgets` spend/commitment checks, `Settings → Procurement` UI, Procurement Overview/Queue dashboard, and full MCP tools + CLI commands + Agent Skills.

---

## 2. Core Architectural Decisions

| Area | Decision | Rationale |
| :--- | :--- | :--- |
| **Architectural Home** | Core ERP domain (`ops.*` tables, `@zeroerp/core`, `@zeroerp/runtime`, `apps/api`, `apps/app`) | Multi-line POs, M:N receiving/matching, FK enforcement to `ops.contacts`/`ops.items`/`ops.commercial_documents`, and rich line-item workflows exceed Tier-1 plugin JSONB constraints. |
| **Ledger & Inventory Boundary** | Pure Procure-to-Pay (no GR/IR clearing accruals, no warehouse stock/COGS valuation) | Keeps the immutable double-entry ledger clean and auditable: PR/RFQ/PO/GRN/RTV are operational documents; GL entries post exclusively when Vendor Bills (`doc_type = 'bill'`) are approved via `sys.drafts` → `PostingOrchestrator`. |
| **Traceability Cardinality** | Full M:N line-level traceability | 1 PR can split across multiple vendors/RFQs/POs; N PRs can consolidate into 1 RFQ/PO; partial RFQ line awards generate multiple POs; 1 PO can be billed across multiple partial bills; 1 consolidated Vendor Bill can cover multiple POs/GRNs. |
| **2-Way vs. 3-Way Match** | Per-PO-line `match_mode` (`two_way \| three_way`), defaulting from `ops.items.item_type` (`goods → three_way`, `service → two_way`) | Supports mixed goods & services POs cleanly. |
| **Variance Enforcement** | Configurable entity tolerances with soft-block + override | Within tolerance → `matched`. Outside tolerance → `variance_hold` + `PROCUREMENT_VARIANCE` warning on bill draft (`risk_tier = 'needs_attention'`, blocking bulk-approve and requiring `admin`/`owner` override with mandatory reason). |
| **PO Amendments** | Versioned revisions (`revision_no` + immutable JSONB snapshots) | Preserves audit history, forbids shrinking `qty_ordered` below `max(qty_received_net, qty_billed)`, and re-triggers approval if total increases. Explicit **Short-Close** releases unreceived budget commitments. |
| **Approvals & SoD** | Entity-level functional-currency brackets mapped to RBAC roles (`accountant`, `admin`, `owner`) + no self-approval (solo-owner fallback) | Zero maintenance when staff change; aligns with ZeroERP's 4-role RBAC model without deadlocking 1-person entities. |
| **Budget Checks (`ext.budgets`)** | Soft-link when `ext.budgets` is enabled | PR/PO lines carry optional `budget_category`. Committed (open approved/sent POs) + billed spend in `YYYY-MM` is compared against `ext.budgets` limits; overrun either warns or escalates approval role per entity setting. Graceful no-op when `ext.budgets` is disabled. |
| **Vendor Sharing & PDFs** | Bilingual EN/TH Typst PDFs + `ops.attachments` + internal quote capture | Uses ZeroERP's existing sandboxed `TypstPdfRenderer` & Sarabun fonts; avoids SMTP credential setup or public vendor portals in v1. |
| **AI / MCP Security Boundary** | DB trigger-guarded draft-only writes for `zeroerp_mcp_ro_draft` on PR/PO/RFQ quotes + matched Vendor Bills staged in `sys.drafts` (`/inbox`) | AI-drafted PRs/POs/quotes appear directly in Procurement UI as `draft` without double-approval friction, while PostgreSQL triggers enforce that MCP can never approve, issue, receive, close, override variances, or mutate non-draft records. |

---

## 3. Unified Database Schema (`packages/db/migrations/0011_procurement.sql`)

All new tables live in `ops.*`, follow composite entity foreign keys `(entity_id, id)` referencing `sys.entities (org_id, id)`, use `NUMERIC(20, 6)` for financial quantities/amounts and `NUMERIC(20, 10)` for FX rates, and enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with both `p_org_isolation` and `p_mcp_entity`.

### 3.1 Master Data Extensions
* **`ops.items`**:
  * `ADD COLUMN item_type TEXT NOT NULL DEFAULT 'goods' CHECK (item_type IN ('goods', 'service'))`
* **`ops.contacts`**:
  * `ADD COLUMN payment_terms_days INTEGER CHECK (payment_terms_days IS NULL OR (payment_terms_days >= 0 AND payment_terms_days <= 365))`
  * `ADD COLUMN payment_terms_label TEXT`
* **`ops.vendor_catalog_items`**:
  * `id UUID PRIMARY KEY`, `org_id`, `entity_id`, `vendor_id UUID NOT NULL` → `ops.contacts`, `item_id UUID NOT NULL` → `ops.items`
  * `vendor_sku TEXT`, `currency CHAR(3) NOT NULL`, `unit_price NUMERIC(20, 6) NOT NULL CHECK (unit_price >= 0)`
  * `moq NUMERIC(20, 6) NOT NULL DEFAULT 1 CHECK (moq > 0)`, `lead_time_days INTEGER NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0)`
  * `effective_from DATE`, `effective_to DATE` (`CHECK effective_to IS NULL OR effective_from IS NULL OR effective_from <= effective_to`)
  * `is_preferred BOOLEAN NOT NULL DEFAULT false`, `price_tiers_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ minQty, unitPrice }`)
  * `notes TEXT`, `is_active BOOLEAN NOT NULL DEFAULT true`, `created_at`, `updated_at`

### 3.2 Procurement Configuration & Approval Rules
* **`ops.procurement_settings`** (1 row per entity, PK `entity_id`):
  * `org_id`, `entity_id`
  * `price_variance_pct NUMERIC(10, 4) NOT NULL DEFAULT 0` (e.g., `2.0000` = 2%)
  * `price_variance_abs_base NUMERIC(20, 6) NOT NULL DEFAULT 0` (absolute functional-currency tolerance)
  * `qty_variance_pct NUMERIC(10, 4) NOT NULL DEFAULT 0`
  * `max_over_receipt_pct NUMERIC(10, 4) NOT NULL DEFAULT 0`
  * `require_sod BOOLEAN NOT NULL DEFAULT true`
  * `budget_overrun_policy TEXT NOT NULL DEFAULT 'warn' CHECK (budget_overrun_policy IN ('warn', 'escalate'))`
  * `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
* **`ops.procurement_approval_rules`**:
  * `id UUID PRIMARY KEY`, `org_id`, `entity_id`
  * `doc_type TEXT NOT NULL CHECK (doc_type IN ('purchase_requisition', 'purchase_order'))`
  * `min_amount_base NUMERIC(20, 6) NOT NULL CHECK (min_amount_base >= 0)`
  * `max_amount_base NUMERIC(20, 6)` (`NULL` = unbounded)
  * `required_role TEXT NOT NULL CHECK (required_role IN ('accountant', 'admin', 'owner'))`
  * `is_active BOOLEAN NOT NULL DEFAULT true`, `created_at`, `updated_at`

### 3.3 Purchase Requisitions (PR)
* **`ops.purchase_requisitions`**:
  * `id`, `org_id`, `entity_id`, `pr_number TEXT NOT NULL` (`UNIQUE (entity_id, pr_number)`)
  * `status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'partially_ordered', 'ordered', 'rejected', 'cancelled'))`
  * `requester_user_id UUID`, `created_by_actor TEXT NOT NULL`
  * `request_date DATE NOT NULL`, `needed_by_date DATE`, `currency CHAR(3) NOT NULL`
  * `fx_rate NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0)`
  * `estimated_total_tx NUMERIC(20, 6) NOT NULL DEFAULT 0`, `estimated_total_base NUMERIC(20, 6) NOT NULL DEFAULT 0`
  * `department TEXT`, `notes TEXT`
  * `required_approval_role TEXT`, `approved_by_user_id UUID`, `approved_at TIMESTAMPTZ`, `rejected_reason TEXT`
  * `created_at`, `updated_at`
* **`ops.purchase_requisition_lines`**:
  * `id`, `org_id`, `entity_id`, `requisition_id`, `line_no SMALLINT`
  * `item_id UUID` (optional), `preferred_vendor_id UUID` (optional), `account_id UUID` (optional)
  * `description TEXT NOT NULL`, `qty_requested NUMERIC(20, 6) NOT NULL CHECK (qty_requested > 0)`
  * `qty_ordered NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_ordered >= 0)`
  * `estimated_unit_price_tx NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (estimated_unit_price_tx >= 0)`
  * `estimated_line_amount_tx NUMERIC(20, 6) NOT NULL DEFAULT 0`
  * `budget_category TEXT`, `needed_by_date DATE`

### 3.4 RFQs & Vendor Quotes
* **`ops.rfqs`**:
  * `id`, `org_id`, `entity_id`, `rfq_number TEXT NOT NULL` (`UNIQUE (entity_id, rfq_number)`)
  * `status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'evaluating', 'awarded', 'closed', 'cancelled'))`
  * `title TEXT NOT NULL`, `issue_date DATE NOT NULL`, `due_date DATE`, `currency CHAR(3) NOT NULL`
  * `notes TEXT`, `created_by_user_id UUID`, `created_by_actor TEXT NOT NULL`, `created_at`, `updated_at`
* **`ops.rfq_lines`**:
  * `id`, `org_id`, `entity_id`, `rfq_id`, `line_no SMALLINT`, `requisition_line_id UUID` (nullable FK), `item_id UUID`, `description TEXT NOT NULL`, `qty_requested NUMERIC(20, 6) NOT NULL CHECK (qty_requested > 0)`, `target_unit_price_tx NUMERIC(20, 6)`, `budget_category TEXT`
* **`ops.rfq_vendors`**:
  * `id`, `org_id`, `entity_id`, `rfq_id`, `vendor_id UUID NOT NULL` (`UNIQUE (rfq_id, vendor_id)`), `invited_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `sent_at TIMESTAMPTZ`, `status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'quoted', 'declined', 'awarded'))`
* **`ops.rfq_quotes`**:
  * `id`, `org_id`, `entity_id`, `rfq_id`, `vendor_id UUID NOT NULL`, `quote_reference TEXT`, `quote_date DATE NOT NULL`, `valid_until DATE`, `currency CHAR(3) NOT NULL`, `total_tx NUMERIC(20, 6) NOT NULL DEFAULT 0`, `payment_terms_days INTEGER`, `attachment_sha256 CHAR(64)`, `status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'partially_awarded', 'awarded', 'rejected'))`, `notes TEXT`, `created_by_actor TEXT NOT NULL`, `created_at`, `updated_at`
* **`ops.rfq_quote_lines`**:
  * `id`, `org_id`, `entity_id`, `quote_id`, `rfq_line_id UUID NOT NULL`, `unit_price_tx NUMERIC(20, 6) NOT NULL CHECK (unit_price_tx >= 0)`, `qty_offered NUMERIC(20, 6) NOT NULL CHECK (qty_offered > 0)`, `line_amount_tx NUMERIC(20, 6) NOT NULL`, `lead_time_days INTEGER`, `is_awarded BOOLEAN NOT NULL DEFAULT false`, `awarded_qty NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (awarded_qty >= 0)`, `notes TEXT`

### 3.5 Purchase Orders & Revisions
* **`ops.purchase_orders`**:
  * `id`, `org_id`, `entity_id`, `po_number TEXT NOT NULL` (`UNIQUE (entity_id, po_number)`)
  * `revision_no INTEGER NOT NULL DEFAULT 1 CHECK (revision_no >= 1)`
  * `status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'sent', 'partially_received', 'received', 'closed', 'cancelled'))`
  * `vendor_id UUID NOT NULL` → `ops.contacts`
  * `order_date DATE NOT NULL`, `expected_delivery_date DATE`, `currency CHAR(3) NOT NULL`
  * `fx_rate NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0)`
  * `fx_rate_date DATE NOT NULL`, `fx_rate_source TEXT NOT NULL DEFAULT 'system'`
  * `payment_terms_days INTEGER`, `payment_terms_label TEXT`, `shipping_address TEXT`, `notes TEXT`
  * `subtotal_tx NUMERIC(20, 6) NOT NULL DEFAULT 0`, `estimated_tax_tx NUMERIC(20, 6) NOT NULL DEFAULT 0`, `grand_total_tx NUMERIC(20, 6) NOT NULL DEFAULT 0`
  * `grand_total_base NUMERIC(20, 6) NOT NULL DEFAULT 0`
  * `tax_regime TEXT NOT NULL CHECK (tax_regime IN ('non_vat', 'vat_registered', 'sales_tax'))`
  * `pack_id TEXT NOT NULL`, `pack_version TEXT NOT NULL`
  * `created_by_user_id UUID`, `created_by_actor TEXT NOT NULL`
  * `required_approval_role TEXT`, `approved_by_user_id UUID`, `approved_at TIMESTAMPTZ`
  * `sent_at TIMESTAMPTZ`, `closed_at TIMESTAMPTZ`, `closed_reason TEXT`, `cancelled_at TIMESTAMPTZ`, `cancelled_reason TEXT`
  * `budget_warning_jsonb JSONB`
  * `created_at`, `updated_at`
* **`ops.purchase_order_lines`**:
  * `id`, `org_id`, `entity_id`, `purchase_order_id`, `line_no SMALLINT`
  * `item_id UUID`, `vendor_sku TEXT`, `description TEXT NOT NULL`, `account_id UUID` (optional GL default for bill generation)
  * `match_mode TEXT NOT NULL DEFAULT 'three_way' CHECK (match_mode IN ('two_way', 'three_way'))`
  * `qty_ordered NUMERIC(20, 6) NOT NULL CHECK (qty_ordered > 0)`
  * `qty_received_net NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_received_net >= 0)`
  * `qty_billed NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_billed >= 0)`
  * `unit_price_tx NUMERIC(20, 6) NOT NULL CHECK (unit_price_tx >= 0)`
  * `line_amount_tx NUMERIC(20, 6) NOT NULL`
  * `tax_point TEXT NOT NULL DEFAULT 'accrual' CHECK (tax_point IN ('accrual', 'cash'))`
  * `tax_deductibility TEXT NOT NULL DEFAULT 'deductible' CHECK (tax_deductibility IN ('deductible', 'non_deductible', 'exempt'))`
  * `is_reverse_charge BOOLEAN NOT NULL DEFAULT false`
  * `explicit_tax_rate NUMERIC(10, 6)`, `wht_income_type TEXT`
  * `budget_category TEXT`
  * `requisition_line_id UUID` (nullable FK → `ops.purchase_requisition_lines`)
  * `rfq_quote_line_id UUID` (nullable FK → `ops.rfq_quote_lines`)
* **`ops.purchase_order_revisions`**:
  * `id`, `org_id`, `entity_id`, `purchase_order_id`, `revision_no INTEGER NOT NULL` (`UNIQUE (purchase_order_id, revision_no)`)
  * `reason TEXT`, `changed_by_user_id UUID`, `snapshot_jsonb JSONB NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`

### 3.6 Goods Receipts (GRN) & Returns (RTV)
* **`ops.goods_receipts`**:
  * `id`, `org_id`, `entity_id`, `receipt_number TEXT NOT NULL` (`UNIQUE (entity_id, receipt_number)`)
  * `receipt_type TEXT NOT NULL DEFAULT 'receipt' CHECK (receipt_type IN ('receipt', 'return'))`
  * `purchase_order_id UUID NOT NULL` → `ops.purchase_orders`
  * `original_receipt_id UUID` (nullable self-FK for `return` linked to an earlier `receipt`)
  * `vendor_id UUID NOT NULL` → `ops.contacts`
  * `receipt_date DATE NOT NULL`, `delivery_note_no TEXT`, `attachment_sha256 CHAR(64)`, `notes TEXT`
  * `status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided'))`
  * `received_by_user_id UUID NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
* **`ops.goods_receipt_lines`**:
  * `id`, `org_id`, `entity_id`, `goods_receipt_id`, `line_no SMALLINT`
  * `po_line_id UUID NOT NULL` → `ops.purchase_order_lines`
  * `qty_received NUMERIC(20, 6) NOT NULL CHECK (qty_received >= 0)` (for `return`, represents quantity returned to vendor; must be `> 0` on at least one of `qty_received`/`qty_rejected`)
  * `qty_rejected NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_rejected >= 0)`
  * `rejection_reason TEXT`, `notes TEXT`

### 3.7 M:N Bill Matching Links
* **`ops.procurement_bill_links`**:
  * `id`, `org_id`, `entity_id`
  * `draft_id UUID` (nullable FK → `sys.drafts` via `id` — set when matched at draft time)
  * `commercial_document_id UUID` (nullable FK → `ops.commercial_documents` — populated on bill posting)
  * `document_line_no SMALLINT NOT NULL CHECK (document_line_no >= 1)`
  * `purchase_order_id UUID NOT NULL` → `ops.purchase_orders`
  * `po_line_id UUID NOT NULL` → `ops.purchase_order_lines`
  * `goods_receipt_line_id UUID` (nullable FK → `ops.goods_receipt_lines`)
  * `matched_qty NUMERIC(20, 6) NOT NULL CHECK (matched_qty > 0)`
  * `billed_unit_price_tx NUMERIC(20, 6) NOT NULL CHECK (billed_unit_price_tx >= 0)`
  * `po_unit_price_tx NUMERIC(20, 6) NOT NULL CHECK (po_unit_price_tx >= 0)`
  * `price_variance_tx NUMERIC(20, 6) NOT NULL DEFAULT 0`
  * `qty_variance NUMERIC(20, 6) NOT NULL DEFAULT 0`
  * `match_status TEXT NOT NULL CHECK (match_status IN ('matched', 'variance_hold', 'override_approved'))`
  * `override_by_user_id UUID`, `override_reason TEXT`, `override_at TIMESTAMPTZ`
  * `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released'))`
  * `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`

### 3.8 MCP Least-Privilege DB Triggers (`zeroerp_mcp_ro_draft`)
* `zeroerp_mcp_ro_draft` receives:
  * `SELECT` on all 14 new `ops.*` tables.
  * `INSERT, UPDATE` **only** on `ops.purchase_requisitions`, `ops.purchase_requisition_lines`, `ops.purchase_orders`, `ops.purchase_order_lines`, `ops.rfq_quotes`, `ops.rfq_quote_lines`, `ops.procurement_bill_links`.
* `BEFORE INSERT OR UPDATE` trigger function `ops.guard_procurement_mcp_writes()` checks `current_user = 'zeroerp_mcp_ro_draft'`:
  * On PR/PO/RFQ quote headers: rejects `INSERT` unless `NEW.status = 'draft'` and `NEW.approved_by_user_id IS NULL`; rejects `UPDATE` unless `OLD.status = 'draft'` AND `NEW.status = 'draft'` AND `NEW.approved_by_user_id IS NULL`.
  * On PR/PO/RFQ quote lines: rejects any write if the parent header `status <> 'draft'`.
  * On `ops.procurement_bill_links`: rejects setting `match_status = 'override_approved'` or `commercial_document_id IS NOT NULL` or `override_by_user_id IS NOT NULL`.
* `zeroerp_worker_ro_draft` receives `SELECT` on all procurement tables (no writes needed).

---

## 4. Matching, Variance & Lifecycle Invariants

### 4.1 2-Way & 3-Way Match Evaluation
Given a Vendor Bill draft line linked to a `po_line` (and optional `grn_line`):
1. **Available Qty Ceiling:**
   * `two_way`: `availableQty = poLine.qty_ordered - alreadyBilledQty`
   * `three_way`: `availableQty = poLine.qty_received_net - alreadyBilledQty` (if `qty_received_net == 0`, flags `variance_hold` immediately: "Goods not yet received for 3-way match line").
2. **Quantity Variance:** `qtyVariance = matchedQty - availableQty`. Exceeds tolerance when `qtyVariance > 0` and `(availableQty == 0 || (qtyVariance / availableQty) * 100 > settings.qty_variance_pct)`.
3. **Price Variance:** `priceVariancePerUnit = billedUnitPriceTx - poLine.unit_price_tx`. Exceeds tolerance when `abs(priceVariancePerUnit) > 0` AND BOTH:
   * `abs(priceVariancePerUnit / poLine.unit_price_tx) * 100 > settings.price_variance_pct` (or `poLine.unit_price_tx == 0`)
   * `abs(priceVariancePerUnit * matchedQty * fxRate) > settings.price_variance_abs_base`
4. **Draft Flagging & Override:**
   * If any linked line is `variance_hold`, the `sys.drafts` bill draft automatically receives warning `{ code: "PROCUREMENT_VARIANCE", message: ... }` and `risk_tier = "needs_attention"` (preventing bulk-approve).
   * In `PostingOrchestrator.approveAndPostDraft()`: if active `ops.procurement_bill_links` for `draft_id` contain any `variance_hold` row, posting is **rejected with HTTP 422 `PROCUREMENT_VARIANCE_HOLD`** unless the caller supplies `{ varianceOverrideReason }` AND holds role `admin` or `owner`. When overridden, the link transitions to `override_approved` with `override_by_user_id`, `override_reason`, and `override_at`, the posted `commercial_document_id` is stamped onto the links, and `ops.purchase_order_lines.qty_billed` is atomically incremented!
   * When a posted bill is voided (`voidDocument`), active `ops.procurement_bill_links` are marked `released` and `qty_billed` is decremented accordingly.

### 4.2 Goods Receipts & Returns (GRN / RTV)
* **Over-Receipt Check:** On `receipt`, `newNetReceived = poLine.qty_received_net + line.qtyReceived`. Rejected if `newNetReceived > poLine.qty_ordered * (1 + settings.max_over_receipt_pct / 100)`.
* **Return (RTV) Check:** On `return`, `line.qtyReceived` (quantity returned) must be `<= poLine.qty_received_net`. Atomically subtracts from `poLine.qty_received_net`. If `createCreditNoteDraft: true` and a posted bill is linked, stages a `core.credit_note` draft in `sys.drafts`.
* **Automatic PO Status Rollup:** After every GRN/RTV on an `approved`, `sent`, `partially_received`, or `received` PO:
  * If every `three_way` line has `qty_received_net >= qty_ordered` (and at least one line exists): `received`.
  * Else if any line has `qty_received_net > 0`: `partially_received`.
  * Else: remains `sent` (or `approved` if never sent).

### 4.3 Sequence Prefixes (`SequenceService`)
Extend `DOC_PREFIX` in `packages/core/src/sequences.service.ts`:
* `purchase_requisition → "PR"` (`PR-YYYYMM-0001`)
* `rfq → "RFQ"` (`RFQ-YYYYMM-0001`)
* `purchase_order → "PO"` (`PO-YYYYMM-0001`)
* `goods_receipt → "GRN"` (`GRN-YYYYMM-0001`)
* `goods_return → "RTV"` (`RTV-YYYYMM-0001`)

---

## 5. API Surface (`apps/api/src/routes/procurement.ts`)

Mounted at `/api/v1/procurement/*` (all behind `requireHuman` + `requireEntity`):

### Milestone 1 Endpoints
* **Settings:** `GET /settings`, `PUT /settings` (`admin+`)
* **Vendor Catalog:** `GET /catalog`, `POST /catalog` (`accountant+`), `PATCH /catalog/:id` (`accountant+`), `DELETE /catalog/:id` (`accountant+`), `GET /catalog/lookup?itemId=&vendorId=&qty=`
* **Purchase Orders:**
  * `GET /purchase-orders`, `GET /purchase-orders/:id`, `POST /purchase-orders` (`member+`)
  * `PATCH /purchase-orders/:id` (edit `draft`, or revise `approved`/`sent`/`partially_received` with `revisionReason` → creates `purchase_order_revisions` snapshot)
  * `POST /purchase-orders/:id/submit` (`member+` → `pending_approval`)
  * `POST /purchase-orders/:id/approve` (role-checked against approval rules + SoD → `approved`)
  * `POST /purchase-orders/:id/send` (`accountant+` → `sent`)
  * `POST /purchase-orders/:id/close` (`accountant+` → `closed` short-close with reason)
  * `POST /purchase-orders/:id/cancel` (`accountant+` → `cancelled`, forbidden if net received > 0 or billed > 0)
  * `GET /purchase-orders/:id/pdf` (renders bilingual EN/TH Typst PDF via `TypstPdfRenderer`)
  * `POST /purchase-orders/:id/create-bill-draft` (generates pre-linked `core.expense` bill draft in `sys.drafts` + `ops.procurement_bill_links` and runs 2-way/3-way match check)
* **Goods Receipts & Returns:**
  * `GET /receipts`, `GET /receipts/:id`, `POST /receipts` (`member+` — supports `receipt_type: 'receipt' | 'return'`, updates PO `qty_received_net` & PO status)
* **Bill Matching:**
  * `GET /matching/draft/:draftId` (inspect active links, variances, and status)
  * `POST /matching/draft/:draftId/link` (link/re-evaluate an existing bill draft against PO/GRN lines)
  * `DELETE /matching/draft/:draftId/links` (clear draft links)
  * `POST /api/v1/drafts/:id/approve` extended with optional `varianceOverrideReason?: string`

### Milestone 2 Endpoints
* **Purchase Requisitions:** `GET/POST /requisitions`, `GET/PATCH /requisitions/:id`, `POST /requisitions/:id/{submit,approve,reject,cancel}`, `POST /requisitions/convert-to-po`, `POST /requisitions/convert-to-rfq` (accepting arrays of `{ requisitionLineId, qty }` for M:N split/consolidate!)
* **RFQs & Quotes:** `GET/POST /rfqs`, `GET/PATCH /rfqs/:id`, `POST /rfqs/:id/send`, `GET /rfqs/:id/pdf`, `POST /rfqs/:id/quotes`, `GET /rfqs/:id/comparison`, `POST /rfqs/:id/award` (per-line vendor award generating 1..N draft POs)

### Milestone 3 Endpoints & AI/CLI
* **Approval Rules & Budget Impact:** `GET/PUT /approval-rules` (`admin+`), `GET /budget-check?periodMonth=&category=&amountBase=`, `GET /overview` (dashboard KPIs & pending queues)
* **MCP Tools (`packages/mcp`):** `list_purchase_orders`, `get_purchase_order`, `draft_purchase_order`, `list_goods_receipts`, `list_vendor_catalog`, `check_po_bill_match`, `stage_matched_bill_draft`, `list_purchase_requisitions`, `draft_purchase_requisition`, `list_rfqs`, `draft_rfq_quote`.
* **CLI Commands (`apps/cli`):** `zeroerp procurement {po,grn,pr,rfq,catalog,match}`.

---

## 6. UI Architecture (`apps/app`)

Dedicated **Procurement** group in `AppSidebar.svelte`:
* **Milestone 1:**
  * `/procurement/purchase-orders` — PO list, status filters, create/edit/revise multi-line PO dialog (with Vendor Catalog auto-fill & live tax estimate), approve/send/short-close/cancel actions, PDF preview/download, and "Create Bill Draft" button.
  * `/procurement/receipts` — GRN & RTV list, "Receive Goods" and "Return to Vendor (RTV)" dialogs against open POs.
  * `/procurement/catalog` — Vendor Catalog & Price Lists CRUD (vendor SKU, price, MOQ, lead time, preferred flag, quantity-break tiers).
  * `/items` — add `Goods` / `Service` (`item_type`) badge & selector.
  * `/drafts/[id]` — 2-Way / 3-Way Match panel showing linked PO/GRN lines, variances, and `admin`/`owner` override reason input when `PROCUREMENT_VARIANCE` is flagged.
* **Milestone 2:** `/procurement/requisitions` and `/procurement/rfqs` (with side-by-side vendor quote comparison matrix & split award).
* **Milestone 3:** `/procurement` (Overview & Approval Queue) + `Settings → Procurement` tab (tolerances, over-receipt cap, SoD toggle, approval brackets, budget overrun policy).

---

## 7. Verification & Acceptance Criteria

* **Schema & Security Tests (`packages/db/test`):** Verify migration `0007`, `FORCE RLS` org isolation, `p_mcp_entity` entity isolation, and `guard_procurement_mcp_writes()` blocking MCP from approving/issuing/mutating non-draft PR/PO/quotes or overriding bill variances.
* **Domain & Financial Math Tests (`packages/core`, `packages/runtime`):**
  * Decimal-exact PO totals, pack-aware tax estimates (`pack.th` + `pack.global`), versioned revision snapshots, and shrink-below-received rejection.
  * GRN partial receiving, over-receipt guard, RTV net-received deduction, and automatic PO status rollups.
  * 2-way & 3-way matching within/outside tolerance, `PROCUREMENT_VARIANCE` warning flagging, `422 PROCUREMENT_VARIANCE_HOLD` enforcement, `admin`/`owner` override posting, and bill void link release.
  * Real Typst PDF generation for Purchase Orders (`typst 0.15.1`).
* **Repo Gates:** `bun test`, `bun run test:db`, `bun run test:app`, `bun run typecheck`, `bun run lint`, `bun run lint:deps`, `bun run openapi:generate`, and `bun run build`.
