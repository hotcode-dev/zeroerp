ALTER TABLE sys.drafts DROP CONSTRAINT drafts_status_check;
ALTER TABLE sys.drafts ADD CONSTRAINT drafts_status_check
  CHECK (status IN ('pending', 'posted', 'rejected', 'superseded', 'module_disabled'));

CREATE TABLE sys.org_modules (
  org_id UUID NOT NULL REFERENCES sys.orgs(id),
  module_id TEXT NOT NULL,
  builtin BOOLEAN NOT NULL DEFAULT false,
  enabled BOOLEAN NOT NULL DEFAULT false,
  config_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled_at TIMESTAMPTZ,
  PRIMARY KEY (org_id, module_id),
  CHECK (NOT builtin OR enabled)
);

INSERT INTO sys.org_modules (org_id, module_id, builtin, enabled, enabled_at)
SELECT id, module_id, true, true, now() FROM sys.orgs
CROSS JOIN unnest(ARRAY['core.ledger','core.parties','core.invoicing','core.expenses','core.settlements']) AS module_id;

INSERT INTO sys.org_modules (org_id, module_id, enabled, enabled_at)
SELECT DISTINCT org_id, active_pack_id, true, now() FROM sys.entities WHERE is_active;

CREATE TABLE ops.module_records (
  id UUID PRIMARY KEY,
  org_id UUID NOT NULL,
  entity_id UUID NOT NULL,
  module_id TEXT NOT NULL,
  record_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  unique_key TEXT,
  sort_key TEXT,
  data_jsonb JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE UNIQUE INDEX uq_ops_module_records_unique_key
  ON ops.module_records (entity_id, module_id, record_type, unique_key)
  WHERE unique_key IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_ops_module_records_sort
  ON ops.module_records (entity_id, module_id, record_type, sort_key);
CREATE INDEX idx_ops_module_records_gin ON ops.module_records USING gin (data_jsonb);

ALTER TABLE sys.org_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE sys.org_modules FORCE ROW LEVEL SECURITY;
CREATE POLICY p_org_isolation ON sys.org_modules FOR ALL
  USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
ALTER TABLE ops.module_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.module_records FORCE ROW LEVEL SECURITY;
CREATE POLICY p_org_isolation ON ops.module_records FOR ALL
  USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
CREATE POLICY p_mcp_entity ON ops.module_records AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON sys.org_modules, ops.module_records TO zeroerp_app;
GRANT SELECT ON sys.org_modules, ops.module_records TO zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;
