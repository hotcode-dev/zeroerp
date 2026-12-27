-- Migration 0011: Core End-to-End Procure-to-Pay (Procurement)
-- Unified schema for Milestones 1-3:
--   1. Master data extensions: ops.items.item_type, ops.contacts payment terms, ops.vendor_catalog_items
--   2. Configuration & governance: ops.procurement_settings, ops.procurement_approval_rules
--   3. Upstream sourcing: ops.purchase_requisitions (+lines), ops.rfqs (+lines, vendors, quotes, quote_lines)
--   4. Execution & receiving: ops.purchase_orders (+lines, revisions), ops.goods_receipts (+lines)
--   5. M:N 2-way / 3-way matching: ops.procurement_bill_links
--   6. Fail-closed FORCE RLS (`p_org_isolation` + `p_mcp_entity`) and trigger-guarded draft-only MCP writes.

-- 1. Master data extensions
ALTER TABLE ops.items
  ADD COLUMN item_type TEXT NOT NULL DEFAULT 'goods'
    CHECK (item_type IN ('goods', 'service'));

ALTER TABLE ops.contacts
  ADD COLUMN payment_terms_days INTEGER
    CHECK (payment_terms_days IS NULL OR (payment_terms_days >= 0 AND payment_terms_days <= 365)),
  ADD COLUMN payment_terms_label TEXT;

CREATE TABLE ops.vendor_catalog_items (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL,
  entity_id         UUID NOT NULL,
  vendor_id         UUID NOT NULL,
  item_id           UUID NOT NULL,
  vendor_sku        TEXT,
  currency          CHAR(3) NOT NULL,
  unit_price        NUMERIC(20, 6) NOT NULL CHECK (unit_price >= 0),
  moq               NUMERIC(20, 6) NOT NULL DEFAULT 1 CHECK (moq > 0),
  lead_time_days    INTEGER NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0),
  effective_from    DATE,
  effective_to      DATE,
  is_preferred      BOOLEAN NOT NULL DEFAULT false,
  price_tiers_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes             TEXT,
  is_active         BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_from <= effective_to),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, vendor_id) REFERENCES ops.contacts (entity_id, id),
  FOREIGN KEY (entity_id, item_id) REFERENCES ops.items (entity_id, id)
);

CREATE INDEX idx_ops_vendor_catalog_lookup
  ON ops.vendor_catalog_items (entity_id, item_id, vendor_id)
  WHERE is_active = true;

-- 2. Procurement settings & tiered approval rules
CREATE TABLE ops.procurement_settings (
  entity_id               UUID PRIMARY KEY,
  org_id                  UUID NOT NULL,
  price_variance_pct      NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (price_variance_pct >= 0),
  price_variance_abs_base NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (price_variance_abs_base >= 0),
  qty_variance_pct        NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (qty_variance_pct >= 0),
  max_over_receipt_pct    NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (max_over_receipt_pct >= 0),
  require_sod             BOOLEAN NOT NULL DEFAULT true,
  budget_overrun_policy   TEXT NOT NULL DEFAULT 'warn'
    CHECK (budget_overrun_policy IN ('warn', 'escalate')),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.procurement_approval_rules (
  id              UUID PRIMARY KEY,
  org_id          UUID NOT NULL,
  entity_id       UUID NOT NULL,
  doc_type        TEXT NOT NULL CHECK (doc_type IN ('purchase_requisition', 'purchase_order')),
  min_amount_base NUMERIC(20, 6) NOT NULL CHECK (min_amount_base >= 0),
  max_amount_base NUMERIC(20, 6),
  required_role   TEXT NOT NULL CHECK (required_role IN ('accountant', 'admin', 'owner')),
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (max_amount_base IS NULL OR max_amount_base >= min_amount_base),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE INDEX idx_ops_procurement_approval_rules_lookup
  ON ops.procurement_approval_rules (entity_id, doc_type, min_amount_base)
  WHERE is_active = true;

-- 3. Purchase Requisitions (PR)
CREATE TABLE ops.purchase_requisitions (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  pr_number              TEXT NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'partially_ordered', 'ordered', 'rejected', 'cancelled')),
  requester_user_id      UUID,
  created_by_actor       TEXT NOT NULL,
  request_date           DATE NOT NULL,
  needed_by_date         DATE,
  currency               CHAR(3) NOT NULL,
  fx_rate                NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  estimated_total_tx     NUMERIC(20, 6) NOT NULL DEFAULT 0,
  estimated_total_base   NUMERIC(20, 6) NOT NULL DEFAULT 0,
  department             TEXT,
  notes                  TEXT,
  required_approval_role TEXT CHECK (required_approval_role IS NULL OR required_approval_role IN ('accountant', 'admin', 'owner')),
  approved_by_user_id    UUID,
  approved_at            TIMESTAMPTZ,
  rejected_reason        TEXT,
  budget_warning_jsonb   JSONB,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, pr_number),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.purchase_requisition_lines (
  id                       UUID PRIMARY KEY,
  org_id                   UUID NOT NULL,
  entity_id                UUID NOT NULL,
  requisition_id           UUID NOT NULL,
  line_no                  SMALLINT NOT NULL CHECK (line_no >= 1),
  item_id                  UUID,
  preferred_vendor_id      UUID,
  account_id               UUID,
  description              TEXT NOT NULL,
  qty_requested            NUMERIC(20, 6) NOT NULL CHECK (qty_requested > 0),
  qty_ordered              NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_ordered >= 0),
  estimated_unit_price_tx  NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (estimated_unit_price_tx >= 0),
  estimated_line_amount_tx NUMERIC(20, 6) NOT NULL DEFAULT 0,
  budget_category          TEXT,
  needed_by_date           DATE,
  UNIQUE (entity_id, id),
  UNIQUE (requisition_id, line_no),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, requisition_id) REFERENCES ops.purchase_requisitions (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, item_id) REFERENCES ops.items (entity_id, id),
  FOREIGN KEY (entity_id, preferred_vendor_id) REFERENCES ops.contacts (entity_id, id),
  FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id)
);

-- 4. RFQs & Vendor Quotes
CREATE TABLE ops.rfqs (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL,
  entity_id          UUID NOT NULL,
  rfq_number         TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'evaluating', 'awarded', 'closed', 'cancelled')),
  title              TEXT NOT NULL,
  issue_date         DATE NOT NULL,
  due_date           DATE,
  currency           CHAR(3) NOT NULL,
  notes              TEXT,
  created_by_user_id UUID,
  created_by_actor   TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, rfq_number),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.rfq_lines (
  id                  UUID PRIMARY KEY,
  org_id              UUID NOT NULL,
  entity_id           UUID NOT NULL,
  rfq_id              UUID NOT NULL,
  line_no             SMALLINT NOT NULL CHECK (line_no >= 1),
  requisition_line_id UUID,
  item_id             UUID,
  description         TEXT NOT NULL,
  qty_requested       NUMERIC(20, 6) NOT NULL CHECK (qty_requested > 0),
  target_unit_price_tx NUMERIC(20, 6) CHECK (target_unit_price_tx IS NULL OR target_unit_price_tx >= 0),
  budget_category     TEXT,
  UNIQUE (entity_id, id),
  UNIQUE (rfq_id, line_no),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, rfq_id) REFERENCES ops.rfqs (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, requisition_line_id) REFERENCES ops.purchase_requisition_lines (entity_id, id),
  FOREIGN KEY (entity_id, item_id) REFERENCES ops.items (entity_id, id)
);

CREATE TABLE ops.rfq_vendors (
  id         UUID PRIMARY KEY,
  org_id     UUID NOT NULL,
  entity_id  UUID NOT NULL,
  rfq_id     UUID NOT NULL,
  vendor_id  UUID NOT NULL,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ,
  status     TEXT NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited', 'quoted', 'declined', 'awarded')),
  UNIQUE (entity_id, id),
  UNIQUE (rfq_id, vendor_id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, rfq_id) REFERENCES ops.rfqs (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, vendor_id) REFERENCES ops.contacts (entity_id, id)
);

CREATE TABLE ops.rfq_quotes (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL,
  entity_id          UUID NOT NULL,
  rfq_id             UUID NOT NULL,
  vendor_id          UUID NOT NULL,
  quote_reference    TEXT,
  quote_date         DATE NOT NULL,
  valid_until        DATE,
  currency           CHAR(3) NOT NULL,
  total_tx           NUMERIC(20, 6) NOT NULL DEFAULT 0,
  payment_terms_days INTEGER CHECK (payment_terms_days IS NULL OR (payment_terms_days >= 0 AND payment_terms_days <= 365)),
  attachment_sha256  CHAR(64),
  status             TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'submitted', 'partially_awarded', 'awarded', 'rejected')),
  notes              TEXT,
  created_by_actor   TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, rfq_id) REFERENCES ops.rfqs (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, vendor_id) REFERENCES ops.contacts (entity_id, id)
);

CREATE TABLE ops.rfq_quote_lines (
  id             UUID PRIMARY KEY,
  org_id         UUID NOT NULL,
  entity_id      UUID NOT NULL,
  quote_id       UUID NOT NULL,
  rfq_line_id    UUID NOT NULL,
  unit_price_tx  NUMERIC(20, 6) NOT NULL CHECK (unit_price_tx >= 0),
  qty_offered    NUMERIC(20, 6) NOT NULL CHECK (qty_offered > 0),
  line_amount_tx NUMERIC(20, 6) NOT NULL,
  lead_time_days INTEGER CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  is_awarded     BOOLEAN NOT NULL DEFAULT false,
  awarded_qty    NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (awarded_qty >= 0),
  notes          TEXT,
  UNIQUE (entity_id, id),
  UNIQUE (quote_id, rfq_line_id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, quote_id) REFERENCES ops.rfq_quotes (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, rfq_line_id) REFERENCES ops.rfq_lines (entity_id, id)
);

-- 5. Purchase Orders (PO) & Revisions
CREATE TABLE ops.purchase_orders (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  po_number              TEXT NOT NULL,
  revision_no            INTEGER NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
  status                 TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'sent', 'partially_received', 'received', 'closed', 'cancelled')),
  vendor_id              UUID NOT NULL,
  order_date             DATE NOT NULL,
  expected_delivery_date DATE,
  currency               CHAR(3) NOT NULL,
  fx_rate                NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_rate_date           DATE NOT NULL,
  fx_rate_source         TEXT NOT NULL DEFAULT 'system',
  payment_terms_days     INTEGER CHECK (payment_terms_days IS NULL OR (payment_terms_days >= 0 AND payment_terms_days <= 365)),
  payment_terms_label    TEXT,
  shipping_address       TEXT,
  notes                  TEXT,
  subtotal_tx            NUMERIC(20, 6) NOT NULL DEFAULT 0,
  estimated_tax_tx       NUMERIC(20, 6) NOT NULL DEFAULT 0,
  grand_total_tx         NUMERIC(20, 6) NOT NULL DEFAULT 0,
  grand_total_base       NUMERIC(20, 6) NOT NULL DEFAULT 0,
  tax_regime             TEXT NOT NULL CHECK (tax_regime IN ('non_vat', 'vat_registered', 'sales_tax')),
  pack_id                TEXT NOT NULL,
  pack_version           TEXT NOT NULL,
  created_by_user_id     UUID,
  created_by_actor       TEXT NOT NULL,
  required_approval_role TEXT CHECK (required_approval_role IS NULL OR required_approval_role IN ('accountant', 'admin', 'owner')),
  approved_by_user_id    UUID,
  approved_at            TIMESTAMPTZ,
  sent_at                TIMESTAMPTZ,
  closed_at              TIMESTAMPTZ,
  closed_reason          TEXT,
  cancelled_at           TIMESTAMPTZ,
  cancelled_reason       TEXT,
  budget_warning_jsonb   JSONB,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, po_number),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, vendor_id) REFERENCES ops.contacts (entity_id, id)
);

CREATE INDEX idx_ops_purchase_orders_entity_status
  ON ops.purchase_orders (entity_id, status, order_date DESC);

CREATE TABLE ops.purchase_order_lines (
  id                  UUID PRIMARY KEY,
  org_id              UUID NOT NULL,
  entity_id           UUID NOT NULL,
  purchase_order_id   UUID NOT NULL,
  line_no             SMALLINT NOT NULL CHECK (line_no >= 1),
  item_id             UUID,
  vendor_sku          TEXT,
  description         TEXT NOT NULL,
  account_id          UUID,
  match_mode          TEXT NOT NULL DEFAULT 'three_way'
    CHECK (match_mode IN ('two_way', 'three_way')),
  qty_ordered         NUMERIC(20, 6) NOT NULL CHECK (qty_ordered > 0),
  qty_received_net    NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_received_net >= 0),
  qty_billed          NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_billed >= 0),
  unit_price_tx       NUMERIC(20, 6) NOT NULL CHECK (unit_price_tx >= 0),
  line_amount_tx      NUMERIC(20, 6) NOT NULL,
  tax_point           TEXT NOT NULL DEFAULT 'accrual' CHECK (tax_point IN ('accrual', 'cash')),
  tax_deductibility   TEXT NOT NULL DEFAULT 'deductible'
    CHECK (tax_deductibility IN ('deductible', 'non_deductible', 'exempt')),
  is_reverse_charge   BOOLEAN NOT NULL DEFAULT false,
  explicit_tax_rate   NUMERIC(10, 6),
  wht_income_type     TEXT,
  budget_category     TEXT,
  requisition_line_id UUID,
  rfq_quote_line_id   UUID,
  UNIQUE (entity_id, id),
  UNIQUE (purchase_order_id, line_no),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, purchase_order_id) REFERENCES ops.purchase_orders (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, item_id) REFERENCES ops.items (entity_id, id),
  FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id),
  FOREIGN KEY (entity_id, requisition_line_id) REFERENCES ops.purchase_requisition_lines (entity_id, id),
  FOREIGN KEY (entity_id, rfq_quote_line_id) REFERENCES ops.rfq_quote_lines (entity_id, id)
);

CREATE TABLE ops.purchase_order_revisions (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL,
  entity_id         UUID NOT NULL,
  purchase_order_id UUID NOT NULL,
  revision_no       INTEGER NOT NULL CHECK (revision_no >= 1),
  reason            TEXT,
  changed_by_user_id UUID,
  snapshot_jsonb    JSONB NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (purchase_order_id, revision_no),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, purchase_order_id) REFERENCES ops.purchase_orders (entity_id, id) ON DELETE CASCADE
);

-- 6. Goods Receipts (GRN) & Returns to Vendor (RTV)
CREATE TABLE ops.goods_receipts (
  id                  UUID PRIMARY KEY,
  org_id              UUID NOT NULL,
  entity_id           UUID NOT NULL,
  receipt_number      TEXT NOT NULL,
  receipt_type        TEXT NOT NULL DEFAULT 'receipt' CHECK (receipt_type IN ('receipt', 'return')),
  purchase_order_id   UUID NOT NULL,
  original_receipt_id UUID,
  vendor_id           UUID NOT NULL,
  receipt_date        DATE NOT NULL,
  delivery_note_no    TEXT,
  attachment_sha256   CHAR(64),
  notes               TEXT,
  status              TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
  received_by_user_id UUID NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, receipt_number),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, purchase_order_id) REFERENCES ops.purchase_orders (entity_id, id),
  FOREIGN KEY (entity_id, original_receipt_id) REFERENCES ops.goods_receipts (entity_id, id),
  FOREIGN KEY (entity_id, vendor_id) REFERENCES ops.contacts (entity_id, id)
);

CREATE INDEX idx_ops_goods_receipts_po
  ON ops.goods_receipts (entity_id, purchase_order_id, receipt_date DESC);

CREATE TABLE ops.goods_receipt_lines (
  id               UUID PRIMARY KEY,
  org_id           UUID NOT NULL,
  entity_id        UUID NOT NULL,
  goods_receipt_id UUID NOT NULL,
  line_no          SMALLINT NOT NULL CHECK (line_no >= 1),
  po_line_id       UUID NOT NULL,
  qty_received     NUMERIC(20, 6) NOT NULL CHECK (qty_received >= 0),
  qty_rejected     NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (qty_rejected >= 0),
  rejection_reason TEXT,
  notes            TEXT,
  CHECK (qty_received > 0 OR qty_rejected > 0),
  UNIQUE (entity_id, id),
  UNIQUE (goods_receipt_id, line_no),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, goods_receipt_id) REFERENCES ops.goods_receipts (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, po_line_id) REFERENCES ops.purchase_order_lines (entity_id, id)
);

-- 7. M:N Bill Matching Links (2-way / 3-way)
CREATE TABLE ops.procurement_bill_links (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  draft_id               UUID,
  commercial_document_id UUID,
  document_line_no       SMALLINT NOT NULL CHECK (document_line_no >= 1),
  purchase_order_id      UUID NOT NULL,
  po_line_id             UUID NOT NULL,
  goods_receipt_line_id  UUID,
  matched_qty            NUMERIC(20, 6) NOT NULL CHECK (matched_qty > 0),
  billed_unit_price_tx   NUMERIC(20, 6) NOT NULL CHECK (billed_unit_price_tx >= 0),
  po_unit_price_tx       NUMERIC(20, 6) NOT NULL CHECK (po_unit_price_tx >= 0),
  price_variance_tx      NUMERIC(20, 6) NOT NULL DEFAULT 0,
  qty_variance           NUMERIC(20, 6) NOT NULL DEFAULT 0,
  match_status           TEXT NOT NULL CHECK (match_status IN ('matched', 'variance_hold', 'override_approved')),
  override_by_user_id    UUID,
  override_reason        TEXT,
  override_at            TIMESTAMPTZ,
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (draft_id IS NOT NULL OR commercial_document_id IS NOT NULL),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (draft_id) REFERENCES sys.drafts (id),
  FOREIGN KEY (entity_id, commercial_document_id) REFERENCES ops.commercial_documents (entity_id, id),
  FOREIGN KEY (entity_id, purchase_order_id) REFERENCES ops.purchase_orders (entity_id, id),
  FOREIGN KEY (entity_id, po_line_id) REFERENCES ops.purchase_order_lines (entity_id, id),
  FOREIGN KEY (entity_id, goods_receipt_line_id) REFERENCES ops.goods_receipt_lines (entity_id, id)
);

CREATE INDEX idx_ops_procurement_bill_links_draft
  ON ops.procurement_bill_links (entity_id, draft_id)
  WHERE status = 'active' AND draft_id IS NOT NULL;

CREATE INDEX idx_ops_procurement_bill_links_doc
  ON ops.procurement_bill_links (entity_id, commercial_document_id)
  WHERE status = 'active' AND commercial_document_id IS NOT NULL;

CREATE INDEX idx_ops_procurement_bill_links_po_line
  ON ops.procurement_bill_links (entity_id, po_line_id)
  WHERE status = 'active';

-- 8. Fail-closed FORCE ROW LEVEL SECURITY + restrictive MCP entity policy on all 14 new tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'vendor_catalog_items',
    'procurement_settings',
    'procurement_approval_rules',
    'purchase_requisitions',
    'purchase_requisition_lines',
    'rfqs',
    'rfq_lines',
    'rfq_vendors',
    'rfq_quotes',
    'rfq_quote_lines',
    'purchase_orders',
    'purchase_order_lines',
    'purchase_order_revisions',
    'goods_receipts',
    'goods_receipt_lines',
    'procurement_bill_links'
  ] LOOP
    EXECUTE format('ALTER TABLE ops.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE ops.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY p_org_isolation ON ops.%I FOR ALL TO PUBLIC '
      'USING (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      t
    );
    EXECUTE format(
      'CREATE POLICY p_mcp_entity ON ops.%I AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft '
      'USING (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid) '
      'WITH CHECK (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- 9. DB trigger guard enforcing draft-only procurement writes for zeroerp_mcp_ro_draft
CREATE OR REPLACE FUNCTION ops.guard_procurement_mcp_header()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user = 'zeroerp_mcp_ro_draft' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'MCP_PROCUREMENT_DRAFT_ONLY: MCP may only write draft records (status=%)', NEW.status
        USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'MCP_PROCUREMENT_IMMUTABLE: MCP cannot modify non-draft record (status=%)', OLD.status
        USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME IN ('purchase_requisitions', 'purchase_orders') THEN
      IF NEW.approved_by_user_id IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
        RAISE EXCEPTION 'MCP_PROCUREMENT_NO_APPROVAL: MCP cannot set approval fields'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION ops.guard_procurement_mcp_lines()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_parent_status TEXT;
BEGIN
  IF current_user = 'zeroerp_mcp_ro_draft' THEN
    IF TG_TABLE_NAME = 'purchase_requisition_lines' THEN
      SELECT status INTO v_parent_status FROM ops.purchase_requisitions WHERE id = NEW.requisition_id;
    ELSIF TG_TABLE_NAME = 'purchase_order_lines' THEN
      SELECT status INTO v_parent_status FROM ops.purchase_orders WHERE id = NEW.purchase_order_id;
    ELSIF TG_TABLE_NAME = 'rfq_quote_lines' THEN
      SELECT status INTO v_parent_status FROM ops.rfq_quotes WHERE id = NEW.quote_id;
    END IF;
    IF v_parent_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'MCP_PROCUREMENT_PARENT_NOT_DRAFT: MCP cannot modify lines of non-draft record (%: %)', TG_TABLE_NAME, v_parent_status
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION ops.guard_procurement_mcp_bill_links()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user = 'zeroerp_mcp_ro_draft' THEN
    IF NEW.commercial_document_id IS NOT NULL
       OR NEW.match_status = 'override_approved'
       OR NEW.override_by_user_id IS NOT NULL
       OR NEW.override_at IS NOT NULL THEN
      RAISE EXCEPTION 'MCP_PROCUREMENT_NO_OVERRIDE: MCP cannot override variances or link posted bills'
        USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.commercial_document_id IS NOT NULL THEN
      RAISE EXCEPTION 'MCP_PROCUREMENT_IMMUTABLE: MCP cannot modify posted bill links'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_mcp_guard_purchase_requisitions
  BEFORE INSERT OR UPDATE ON ops.purchase_requisitions
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_header();

CREATE TRIGGER trg_mcp_guard_purchase_orders
  BEFORE INSERT OR UPDATE ON ops.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_header();

CREATE TRIGGER trg_mcp_guard_rfq_quotes
  BEFORE INSERT OR UPDATE ON ops.rfq_quotes
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_header();

CREATE TRIGGER trg_mcp_guard_purchase_requisition_lines
  BEFORE INSERT OR UPDATE ON ops.purchase_requisition_lines
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_lines();

CREATE TRIGGER trg_mcp_guard_purchase_order_lines
  BEFORE INSERT OR UPDATE ON ops.purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_lines();

CREATE TRIGGER trg_mcp_guard_rfq_quote_lines
  BEFORE INSERT OR UPDATE ON ops.rfq_quote_lines
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_lines();

CREATE TRIGGER trg_mcp_guard_procurement_bill_links
  BEFORE INSERT OR UPDATE ON ops.procurement_bill_links
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_bill_links();

-- 10. Scoped Role Grants
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'vendor_catalog_items',
    'procurement_settings',
    'procurement_approval_rules',
    'purchase_requisitions',
    'purchase_requisition_lines',
    'rfqs',
    'rfq_lines',
    'rfq_vendors',
    'rfq_quotes',
    'rfq_quote_lines',
    'purchase_orders',
    'purchase_order_lines',
    'purchase_order_revisions',
    'goods_receipts',
    'goods_receipt_lines',
    'procurement_bill_links'
  ] LOOP
    EXECUTE format('REVOKE ALL ON ops.%I FROM PUBLIC, zeroerp_app, zeroerp_ledger_writer, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON ops.%I TO zeroerp_app', t);
    EXECUTE format('GRANT SELECT ON ops.%I TO zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft', t);
  END LOOP;
END;
$$;

GRANT DELETE ON
  ops.vendor_catalog_items,
  ops.procurement_approval_rules,
  ops.purchase_requisition_lines,
  ops.rfq_lines,
  ops.rfq_vendors,
  ops.rfq_quote_lines,
  ops.purchase_order_lines,
  ops.procurement_bill_links
TO zeroerp_app;

GRANT INSERT, UPDATE ON
  ops.purchase_requisitions,
  ops.purchase_requisition_lines,
  ops.purchase_orders,
  ops.purchase_order_lines,
  ops.rfq_quotes,
  ops.rfq_quote_lines,
  ops.procurement_bill_links
TO zeroerp_mcp_ro_draft;
