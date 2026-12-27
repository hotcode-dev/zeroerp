-- ZeroERP: Sales Quotations (Customer Quotes) & MCP Draft RFQ Support
-- Non-posting pre-accounting commercial quotations that convert into Approval Inbox `core.invoice` drafts.
-- Extends draft-only DB trigger guards & grants for `zeroerp_mcp_ro_draft` to `ops.rfqs*` and `ops.sales_quotations*`.

-- 1. Sales Quotations Header & Lines
CREATE TABLE ops.sales_quotations (
  id                    UUID PRIMARY KEY,
  org_id                UUID NOT NULL,
  entity_id             UUID NOT NULL,
  quotation_number      TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'expired', 'converted', 'cancelled')),
  customer_id           UUID NOT NULL,
  issue_date            DATE NOT NULL,
  valid_until           DATE,
  currency              CHAR(3) NOT NULL,
  fx_rate               NUMERIC(24, 10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  subtotal_tx           NUMERIC(20, 6) NOT NULL DEFAULT 0,
  discount_total_tx     NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (discount_total_tx >= 0),
  tax_rate              NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 1),
  estimated_tax_tx      NUMERIC(20, 6) NOT NULL DEFAULT 0,
  grand_total_tx        NUMERIC(20, 6) NOT NULL DEFAULT 0,
  grand_total_base      NUMERIC(20, 6) NOT NULL DEFAULT 0,
  reference             TEXT,
  payment_terms         TEXT,
  notes                 TEXT,
  terms_and_conditions  TEXT,
  sent_at               TIMESTAMPTZ,
  accepted_at           TIMESTAMPTZ,
  declined_at           TIMESTAMPTZ,
  declined_reason       TEXT,
  converted_draft_id    UUID,
  converted_document_id UUID,
  created_by_user_id    UUID,
  created_by_actor      TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, quotation_number),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, customer_id) REFERENCES ops.contacts (entity_id, id),
  FOREIGN KEY (converted_draft_id) REFERENCES sys.drafts (id),
  FOREIGN KEY (entity_id, converted_document_id) REFERENCES ops.commercial_documents (entity_id, id)
);

CREATE INDEX idx_ops_sales_quotations_entity_status
  ON ops.sales_quotations (entity_id, status, issue_date DESC);

CREATE INDEX idx_ops_sales_quotations_customer
  ON ops.sales_quotations (entity_id, customer_id, issue_date DESC);

CREATE INDEX idx_ops_sales_quotations_converted_draft
  ON ops.sales_quotations (entity_id, converted_draft_id)
  WHERE converted_draft_id IS NOT NULL;

CREATE TABLE ops.sales_quotation_lines (
  id             UUID PRIMARY KEY,
  org_id         UUID NOT NULL,
  entity_id      UUID NOT NULL,
  quotation_id   UUID NOT NULL,
  line_no        SMALLINT NOT NULL CHECK (line_no >= 1),
  item_id        UUID,
  account_id     UUID,
  description    TEXT NOT NULL,
  quantity       NUMERIC(20, 6) NOT NULL CHECK (quantity > 0),
  unit_price_tx  NUMERIC(20, 6) NOT NULL CHECK (unit_price_tx >= 0),
  discount_tx    NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (discount_tx >= 0),
  line_amount_tx NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (line_amount_tx >= 0),
  tax_point      TEXT NOT NULL DEFAULT 'cash' CHECK (tax_point IN ('cash', 'accrual')),
  UNIQUE (entity_id, id),
  UNIQUE (quotation_id, line_no),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, quotation_id) REFERENCES ops.sales_quotations (entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, item_id) REFERENCES ops.items (entity_id, id),
  FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id)
);

-- 2. Fail-closed FORCE ROW LEVEL SECURITY + restrictive MCP entity policy
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sales_quotations',
    'sales_quotation_lines'
  ] LOOP
    EXECUTE format('ALTER TABLE ops.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE ops.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY p_org_isolation ON ops.%I USING (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) WITH CHECK (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      t
    );
    EXECUTE format(
      'CREATE POLICY p_mcp_entity ON ops.%I AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft USING (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid) WITH CHECK (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- 3. Extend MCP draft-only trigger guards to ops.rfqs, ops.rfq_lines, ops.rfq_vendors, and ops.sales_quotations*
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
    ELSIF TG_TABLE_NAME IN ('rfq_lines', 'rfq_vendors') THEN
      SELECT status INTO v_parent_status FROM ops.rfqs WHERE id = NEW.rfq_id;
      IF TG_TABLE_NAME = 'rfq_vendors' THEN
        IF NEW.status <> 'invited' OR NEW.sent_at IS NOT NULL THEN
          RAISE EXCEPTION 'MCP_RFQ_VENDOR_DRAFT_ONLY: MCP may only invite vendors on draft RFQs'
            USING ERRCODE = '42501';
        END IF;
      END IF;
    ELSIF TG_TABLE_NAME = 'sales_quotation_lines' THEN
      SELECT status INTO v_parent_status FROM ops.sales_quotations WHERE id = NEW.quotation_id;
    END IF;
    IF v_parent_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'MCP_PROCUREMENT_PARENT_NOT_DRAFT: MCP cannot modify lines of non-draft record (%: %)', TG_TABLE_NAME, v_parent_status
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION ops.guard_sales_quotation_mcp_header()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user = 'zeroerp_mcp_ro_draft' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'MCP_QUOTATION_DRAFT_ONLY: MCP may only write draft sales quotations (status=%)', NEW.status
        USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'MCP_QUOTATION_IMMUTABLE: MCP cannot modify non-draft quotation (status=%)', OLD.status
        USING ERRCODE = '42501';
    END IF;
    IF NEW.sent_at IS NOT NULL
       OR NEW.accepted_at IS NOT NULL
       OR NEW.declined_at IS NOT NULL
       OR NEW.converted_draft_id IS NOT NULL
       OR NEW.converted_document_id IS NOT NULL THEN
      RAISE EXCEPTION 'MCP_QUOTATION_NO_LIFECYCLE: MCP cannot set send/accept/convert fields'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_mcp_guard_rfqs
  BEFORE INSERT OR UPDATE ON ops.rfqs
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_header();

CREATE TRIGGER trg_mcp_guard_rfq_lines
  BEFORE INSERT OR UPDATE ON ops.rfq_lines
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_lines();

CREATE TRIGGER trg_mcp_guard_rfq_vendors
  BEFORE INSERT OR UPDATE ON ops.rfq_vendors
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_lines();

CREATE TRIGGER trg_mcp_guard_sales_quotations
  BEFORE INSERT OR UPDATE ON ops.sales_quotations
  FOR EACH ROW EXECUTE FUNCTION ops.guard_sales_quotation_mcp_header();

CREATE TRIGGER trg_mcp_guard_sales_quotation_lines
  BEFORE INSERT OR UPDATE ON ops.sales_quotation_lines
  FOR EACH ROW EXECUTE FUNCTION ops.guard_procurement_mcp_lines();

-- 4. Scoped Role Grants
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sales_quotations',
    'sales_quotation_lines'
  ] LOOP
    EXECUTE format('REVOKE ALL ON ops.%I FROM PUBLIC, zeroerp_app, zeroerp_ledger_writer, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON ops.%I TO zeroerp_app', t);
    EXECUTE format('GRANT SELECT ON ops.%I TO zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft', t);
  END LOOP;
END;
$$;

GRANT DELETE ON ops.sales_quotation_lines TO zeroerp_app;

GRANT INSERT, UPDATE ON
  ops.rfqs,
  ops.rfq_lines,
  ops.rfq_vendors,
  ops.sales_quotations,
  ops.sales_quotation_lines
TO zeroerp_mcp_ro_draft;
