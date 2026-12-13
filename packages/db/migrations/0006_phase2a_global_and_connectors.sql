-- Phase 2A forward-only migration:
-- 1. Support `sales_tax` regime and `sales_tax_output` tax lines for @zeroerp/pack-global.
-- 2. Support `ofx`, `camt053`, and `connector` bank statement imports (nullable imported_by_user_id for connector batches).
-- 3. Add entity-scoped `ops.connector_connections` with FORCE RLS, `p_mcp_entity`, and pre-auth `SECURITY DEFINER` webhook resolver.

ALTER TABLE ops.entity_tax_registrations
  DROP CONSTRAINT entity_tax_registrations_tax_regime_check,
  ADD CONSTRAINT entity_tax_registrations_tax_regime_check
    CHECK (tax_regime IN ('non_vat', 'vat_registered', 'sales_tax'));

ALTER TABLE ops.commercial_documents
  DROP CONSTRAINT commercial_documents_tax_regime_check,
  ADD CONSTRAINT commercial_documents_tax_regime_check
    CHECK (tax_regime IN ('non_vat', 'vat_registered', 'sales_tax'));

ALTER TABLE ops.document_tax_lines
  DROP CONSTRAINT document_tax_lines_tax_type_check,
  ADD CONSTRAINT document_tax_lines_tax_type_check
    CHECK (tax_type IN (
      'vat_output', 'vat_output_deferred', 'vat_input', 'vat_input_deferred',
      'vat_non_deductible', 'vat_reverse_charge', 'wht_payable', 'wht_receivable',
      'sales_tax_output'
    ));

ALTER TABLE ops.bank_statement_imports
  DROP CONSTRAINT bank_statement_imports_source_format_check,
  ADD CONSTRAINT bank_statement_imports_source_format_check
    CHECK (source_format IN ('csv', 'ofx', 'camt053', 'connector'));

ALTER TABLE ops.bank_statement_imports
  ALTER COLUMN imported_by_user_id DROP NOT NULL,
  ADD CONSTRAINT bank_statement_imports_importer_check
    CHECK (imported_by_user_id IS NOT NULL OR source_format = 'connector');

CREATE TABLE ops.connector_connections (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  connector_id           TEXT NOT NULL,
  display_name           TEXT NOT NULL,
  bank_account_id        UUID,
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'error')),
  config_jsonb           JSONB NOT NULL DEFAULT '{}'::jsonb,
  cursor_jsonb           JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_sync_status       TEXT CHECK (last_sync_status IN ('succeeded', 'failed')),
  last_sync_counts_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at         TIMESTAMPTZ,
  last_error             TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at             TIMESTAMPTZ,
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, bank_account_id) REFERENCES ops.bank_accounts (entity_id, id)
);

CREATE UNIQUE INDEX uq_ops_connector_connections_name
  ON ops.connector_connections (entity_id, connector_id, display_name)
  WHERE deleted_at IS NULL;

CREATE INDEX idx_ops_connector_connections_active
  ON ops.connector_connections (entity_id, connector_id)
  WHERE deleted_at IS NULL;

ALTER TABLE ops.connector_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.connector_connections FORCE ROW LEVEL SECURITY;

CREATE POLICY p_org_isolation ON ops.connector_connections FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ops.connector_connections AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON ops.connector_connections TO zeroerp_app;
GRANT SELECT ON ops.connector_connections TO zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;

CREATE OR REPLACE FUNCTION ops.resolve_connector_connection(
  p_connector_id TEXT,
  p_connection_id UUID
)
RETURNS TABLE (
  id UUID,
  org_id UUID,
  entity_id UUID,
  bank_account_id UUID,
  status TEXT,
  config_jsonb JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, ops
AS $$
  SELECT c.id, c.org_id, c.entity_id, c.bank_account_id, c.status, c.config_jsonb
  FROM ops.connector_connections c
  WHERE c.id = p_connection_id
    AND c.connector_id = p_connector_id
    AND c.deleted_at IS NULL
    AND c.status = 'active'
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION ops.resolve_connector_connection(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.resolve_connector_connection(TEXT, UUID) TO zeroerp_app;
