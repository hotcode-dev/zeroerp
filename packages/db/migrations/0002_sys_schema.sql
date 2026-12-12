-- Migration 0002: System, Auth, Drafts, Usage & Audit tables (sys.*) + Pre-Auth Resolvers.

CREATE TABLE sys.orgs (
  id         UUID PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sys.users (
  id               UUID PRIMARY KEY,
  email            TEXT NOT NULL,
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash    TEXT NOT NULL,
  display_name     TEXT NOT NULL,
  locale           TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'th')),
  default_view     TEXT NOT NULL DEFAULT 'founder' CHECK (default_view IN ('founder', 'cpa')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sys.entities (
  id                       UUID PRIMARY KEY,
  org_id                   UUID NOT NULL REFERENCES sys.orgs(id),
  legal_name               TEXT NOT NULL,
  legal_name_local         TEXT,
  legal_type               TEXT NOT NULL CHECK (legal_type IN ('sole_proprietor', 'thai_co_ltd', 'other_corporate')),
  timezone                 TEXT NOT NULL DEFAULT 'Asia/Bangkok',
  functional_currency      CHAR(3) NOT NULL DEFAULT 'THB',
  functional_currency_scale SMALLINT NOT NULL DEFAULT 2 CHECK (functional_currency_scale BETWEEN 0 AND 6),
  active_pack_id           TEXT NOT NULL,
  tax_id                   TEXT,
  branch_code              TEXT NOT NULL DEFAULT '00000',
  address_jsonb            JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active                BOOLEAN NOT NULL DEFAULT true,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

CREATE TABLE sys.org_memberships (
  id                       UUID PRIMARY KEY,
  org_id                   UUID NOT NULL REFERENCES sys.orgs(id),
  user_id                  UUID NOT NULL REFERENCES sys.users(id),
  role                     TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'accountant', 'member')),
  allow_accountant_approve BOOLEAN NOT NULL DEFAULT false,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);

CREATE TABLE sys.sessions (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL REFERENCES sys.orgs(id),
  user_id            UUID NOT NULL REFERENCES sys.users(id),
  auth_surface       TEXT NOT NULL CHECK (auth_surface IN ('web_cookie', 'jwt_bearer')),
  token_hash         TEXT NOT NULL UNIQUE,
  refresh_token_hash TEXT UNIQUE,
  expires_at         TIMESTAMPTZ NOT NULL,
  revoked_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sys.api_keys (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL,
  entity_id          UUID NOT NULL,
  created_by_user_id UUID NOT NULL REFERENCES sys.users(id),
  name               TEXT NOT NULL,
  key_prefix         TEXT NOT NULL,
  key_hash           TEXT NOT NULL UNIQUE,
  actor_type         TEXT NOT NULL CHECK (actor_type IN ('agent_mcp', 'service')),
  scopes             TEXT[] NOT NULL,
  last_used_at       TIMESTAMPTZ,
  revoked_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE sys.drafts (
  id                      UUID PRIMARY KEY,
  org_id                  UUID NOT NULL,
  entity_id               UUID NOT NULL,
  module_id               TEXT NOT NULL DEFAULT 'core.expenses',
  kind                    TEXT NOT NULL,
  schema_version          INTEGER NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  version                 INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'rejected', 'superseded')),
  risk_tier               TEXT NOT NULL DEFAULT 'needs_attention' CHECK (risk_tier IN ('routine', 'needs_attention')),
  warnings_jsonb          JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload_jsonb           JSONB NOT NULL,
  content_sha256          CHAR(64) NOT NULL,
  source_actor            TEXT NOT NULL,
  source_channel          TEXT NOT NULL,
  external_message_id     TEXT,
  attachment_sha256       CHAR(64),
  idempotency_key         TEXT,
  approval_idempotency_key TEXT,
  committed_ref           UUID,
  expires_at              TIMESTAMPTZ NOT NULL DEFAULT now() + interval '90 days',
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE UNIQUE INDEX uq_sys_drafts_ext_msg
  ON sys.drafts (entity_id, source_channel, external_message_id)
  WHERE external_message_id IS NOT NULL;

CREATE UNIQUE INDEX uq_sys_drafts_idempotency
  ON sys.drafts (entity_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_sys_drafts_inbox ON sys.drafts (entity_id, status, risk_tier, created_at DESC);

CREATE TABLE sys.draft_revisions (
  id               UUID PRIMARY KEY,
  org_id           UUID NOT NULL,
  entity_id        UUID NOT NULL,
  draft_id         UUID NOT NULL REFERENCES sys.drafts(id),
  version          INTEGER NOT NULL CHECK (version >= 1),
  actor_type       TEXT NOT NULL CHECK (actor_type IN ('human', 'agent_mcp', 'system_worker')),
  actor_id         TEXT NOT NULL,
  payload_jsonb    JSONB NOT NULL,
  content_sha256   CHAR(64) NOT NULL,
  diff_summary_jsonb JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (draft_id, version),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE sys.chat_bindings (
  id               UUID PRIMARY KEY,
  org_id           UUID NOT NULL,
  entity_id        UUID NOT NULL,
  user_id          UUID NOT NULL REFERENCES sys.users(id),
  channel          TEXT NOT NULL CHECK (channel IN ('telegram', 'line')),
  external_user_id TEXT NOT NULL,
  external_chat_id TEXT,
  paired_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at       TIMESTAMPTZ,
  UNIQUE (channel, external_user_id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE sys.org_usage_ledger (
  id            UUID PRIMARY KEY,
  org_id        UUID NOT NULL REFERENCES sys.orgs(id),
  entity_id     UUID,
  period_month  CHAR(7) NOT NULL,
  metric        TEXT NOT NULL CHECK (metric IN ('vision_extract', 'vision_escalate', 'pdf_render')),
  units         INTEGER NOT NULL CHECK (units > 0),
  input_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sys_usage_month ON sys.org_usage_ledger (org_id, period_month, metric);

CREATE TABLE sys.audit_log (
  id             UUID PRIMARY KEY,
  org_id         UUID NOT NULL REFERENCES sys.orgs(id),
  entity_id      UUID,
  actor_type     TEXT NOT NULL,
  actor_id       TEXT NOT NULL,
  action         TEXT NOT NULL,
  target_type    TEXT NOT NULL,
  target_id      TEXT NOT NULL,
  trace_id       TEXT NOT NULL,
  metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sys_audit_org ON sys.audit_log (org_id, created_at DESC);

CREATE TABLE sys.idempotency_keys (
  org_id              UUID NOT NULL REFERENCES sys.orgs(id),
  scope               TEXT NOT NULL,
  key                 TEXT NOT NULL,
  request_hash        CHAR(64) NOT NULL,
  response_status     SMALLINT NOT NULL,
  response_body_jsonb JSONB NOT NULL,
  expires_at          TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (org_id, scope, key)
);

-- Guard MCP draft writes at the PostgreSQL layer (allows pending/rejected transitions,
-- strictly forbids posting, mutating posted drafts, or downgrading risk_tier/warnings).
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

CREATE TRIGGER trg_sys_drafts_mcp_guard
  BEFORE INSERT OR UPDATE ON sys.drafts
  FOR EACH ROW EXECUTE FUNCTION sys.guard_mcp_draft_write();

-- Append-only guard on sys.draft_revisions.
CREATE OR REPLACE FUNCTION sys.forbid_draft_revision_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'DRAFT_REVISION_IMMUTABLE: sys.draft_revisions is append-only'
    USING ERRCODE = 'P0001';
END;
$$;

CREATE TRIGGER trg_sys_draft_revisions_immutable
  BEFORE UPDATE OR DELETE ON sys.draft_revisions
  FOR EACH ROW EXECUTE FUNCTION sys.forbid_draft_revision_mutation();

-- Enable fail-closed FORCE ROW LEVEL SECURITY on all org_id-scoped sys.* tables.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'entities', 'org_memberships', 'sessions', 'api_keys',
    'drafts', 'draft_revisions', 'chat_bindings', 'org_usage_ledger',
    'audit_log', 'idempotency_keys'
  ] LOOP
    EXECUTE format('ALTER TABLE sys.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sys.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY p_org_isolation ON sys.%I FOR ALL TO PUBLIC '
      'USING (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- Restrictive entity_id RLS strictly for zeroerp_mcp_ro_draft.
CREATE POLICY p_mcp_entity_drafts ON sys.drafts
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (
    status IN ('pending', 'rejected')
    AND entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid
  );

CREATE POLICY p_mcp_entity_draft_revs ON sys.draft_revisions
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

CREATE POLICY p_mcp_entity_entities ON sys.entities
  AS RESTRICTIVE FOR SELECT TO zeroerp_mcp_ro_draft
  USING (id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

-- Pre-auth SECURITY DEFINER resolver functions (owned by BYPASSRLS zeroerp_migrator).
CREATE OR REPLACE FUNCTION sys.resolve_login(p_email_normalized TEXT)
RETURNS TABLE (
  user_id UUID,
  password_hash TEXT,
  display_name TEXT,
  locale TEXT,
  default_view TEXT,
  org_id UUID,
  role TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT u.id, u.password_hash, u.display_name, u.locale, u.default_view, m.org_id, m.role
  FROM sys.users u
  JOIN sys.org_memberships m ON m.user_id = u.id
  WHERE u.email_normalized = p_email_normalized;
$$;

CREATE OR REPLACE FUNCTION sys.resolve_session(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  org_id UUID,
  user_id UUID,
  auth_surface TEXT,
  role TEXT,
  allow_accountant_approve BOOLEAN,
  expires_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT s.id, s.org_id, s.user_id, s.auth_surface, m.role, m.allow_accountant_approve, s.expires_at
  FROM sys.sessions s
  JOIN sys.org_memberships m ON m.org_id = s.org_id AND m.user_id = s.user_id
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now();
$$;

CREATE OR REPLACE FUNCTION sys.resolve_api_key(p_key_hash TEXT)
RETURNS TABLE (
  api_key_id UUID,
  org_id UUID,
  entity_id UUID,
  created_by_user_id UUID,
  actor_type TEXT,
  scopes TEXT[]
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT k.id, k.org_id, k.entity_id, k.created_by_user_id, k.actor_type, k.scopes
  FROM sys.api_keys k
  WHERE k.key_hash = p_key_hash
    AND k.revoked_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION sys.resolve_chat_binding(p_channel TEXT, p_external_user_id TEXT)
RETURNS TABLE (
  chat_binding_id UUID,
  org_id UUID,
  entity_id UUID,
  user_id UUID,
  role TEXT,
  allow_accountant_approve BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT b.id, b.org_id, b.entity_id, b.user_id, m.role, m.allow_accountant_approve
  FROM sys.chat_bindings b
  JOIN sys.org_memberships m ON m.org_id = b.org_id AND m.user_id = b.user_id
  WHERE b.channel = p_channel
    AND b.external_user_id = p_external_user_id
    AND b.revoked_at IS NULL;
$$;

-- Least-privilege table & function grants on sys.*
REVOKE ALL ON ALL TABLES IN SCHEMA sys FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sys FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE ON
  sys.orgs, sys.users, sys.entities, sys.org_memberships,
  sys.sessions, sys.api_keys, sys.drafts, sys.chat_bindings, sys.org_usage_ledger,
  sys.audit_log, sys.idempotency_keys
  TO zeroerp_app;
GRANT SELECT, INSERT ON sys.draft_revisions TO zeroerp_app;
GRANT DELETE ON sys.idempotency_keys TO zeroerp_app;

GRANT SELECT ON sys.entities TO zeroerp_ledger_writer;

GRANT SELECT ON sys.entities, sys.drafts, sys.draft_revisions TO zeroerp_mcp_ro_draft;
GRANT INSERT, UPDATE ON sys.drafts TO zeroerp_mcp_ro_draft;
GRANT INSERT ON sys.draft_revisions TO zeroerp_mcp_ro_draft;

GRANT SELECT ON sys.entities, sys.chat_bindings, sys.drafts, sys.draft_revisions, sys.org_usage_ledger TO zeroerp_worker_ro_draft;
GRANT INSERT, UPDATE ON sys.drafts TO zeroerp_worker_ro_draft;
GRANT INSERT ON sys.draft_revisions, sys.org_usage_ledger TO zeroerp_worker_ro_draft;

GRANT EXECUTE ON FUNCTION sys.resolve_login(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_session(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_api_key(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_chat_binding(TEXT, TEXT) TO zeroerp_app, zeroerp_worker_ro_draft;
