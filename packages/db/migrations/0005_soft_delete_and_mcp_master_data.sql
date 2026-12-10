-- Migration 0005: Soft-delete enforcement on ops.module_records + reversible MCP master-data & draft-lifecycle writes.

-- 1. Convert ops.module_records from hard-delete to soft-delete (deleted_at) and revoke DELETE.
ALTER TABLE ops.module_records
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

DROP INDEX IF EXISTS ops.uq_ops_module_records_unique_key;
CREATE UNIQUE INDEX uq_ops_module_records_unique_key
  ON ops.module_records (entity_id, module_id, record_type, unique_key)
  WHERE unique_key IS NOT NULL AND deleted_at IS NULL;

REVOKE DELETE ON ops.module_records FROM zeroerp_app;

-- 2. Allow zeroerp_mcp_ro_draft to soft-reject and restore pending/rejected drafts
--    while strictly forbidding posting, mutating posted drafts, or downgrading risk/warnings.
CREATE OR REPLACE FUNCTION sys.guard_mcp_draft_write()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user = 'zeroerp_mcp_ro_draft' THEN
    IF NEW.committed_ref IS NOT NULL THEN
      RAISE EXCEPTION 'MCP_DRAFT_FIELD_FORBIDDEN: zeroerp_mcp_ro_draft cannot set committed_ref'
        USING ERRCODE = 'P0001';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.status <> 'pending' THEN
        RAISE EXCEPTION 'MCP_DRAFT_FIELD_FORBIDDEN: zeroerp_mcp_ro_draft may only stage pending drafts'
          USING ERRCODE = 'P0001';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF OLD.status NOT IN ('pending', 'rejected') OR NEW.status NOT IN ('pending', 'rejected') THEN
        RAISE EXCEPTION 'MCP_DRAFT_FIELD_FORBIDDEN: zeroerp_mcp_ro_draft may only transition pending/rejected drafts'
          USING ERRCODE = 'P0001';
      END IF;
      IF NEW.org_id <> OLD.org_id OR NEW.entity_id <> OLD.entity_id
         OR NEW.module_id <> OLD.module_id OR NEW.kind <> OLD.kind THEN
        RAISE EXCEPTION 'MCP_DRAFT_FIELD_FORBIDDEN: immutable draft scope fields cannot be changed'
          USING ERRCODE = 'P0001';
      END IF;
      IF OLD.risk_tier = 'needs_attention' AND NEW.risk_tier <> 'needs_attention' THEN
        RAISE EXCEPTION 'MCP_DRAFT_FIELD_FORBIDDEN: cannot downgrade risk_tier from needs_attention'
          USING ERRCODE = 'P0001';
      END IF;
      IF jsonb_array_length(NEW.warnings_jsonb) < jsonb_array_length(OLD.warnings_jsonb) THEN
        RAISE EXCEPTION 'MCP_DRAFT_FIELD_FORBIDDEN: cannot remove draft warnings'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP POLICY IF EXISTS p_mcp_entity_drafts ON sys.drafts;
CREATE POLICY p_mcp_entity_drafts ON sys.drafts
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (
    status IN ('pending', 'rejected')
    AND entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid
  );

-- 3. Grant entity-scoped, soft-deletable master-data INSERT/UPDATE to zeroerp_mcp_ro_draft
--    (no DELETE, no ledger_writer, no fiscal period locking, no document/payment mutations).
GRANT INSERT, UPDATE ON ops.contacts, ops.items TO zeroerp_mcp_ro_draft;
GRANT INSERT, UPDATE ON ledger.accounts, ledger.fx_rates TO zeroerp_mcp_ro_draft;

-- Upgrade restrictive entity RLS policies to FOR ALL on MCP-writable & entity-scoped tables.
DROP POLICY IF EXISTS p_mcp_entity ON ops.contacts;
CREATE POLICY p_mcp_entity ON ops.contacts
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

DROP POLICY IF EXISTS p_mcp_entity ON ops.items;
CREATE POLICY p_mcp_entity ON ops.items
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

DROP POLICY IF EXISTS p_mcp_entity ON ledger.accounts;
CREATE POLICY p_mcp_entity ON ledger.accounts
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ledger.fx_rates
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ledger.fiscal_periods
  AS RESTRICTIVE FOR SELECT TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ledger.entity_system_accounts
  AS RESTRICTIVE FOR SELECT TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ops.entity_tax_registrations
  AS RESTRICTIVE FOR SELECT TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ops.payment_allocations
  AS RESTRICTIVE FOR SELECT TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ops.attachments
  AS RESTRICTIVE FOR SELECT TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);
