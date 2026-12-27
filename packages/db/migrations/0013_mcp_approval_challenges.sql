-- ZeroERP: 2-Step MCP Approval Challenges (Human-in-the-Loop Confirmation Handoff)
-- MCP agents may only INSERT pending confirmation challenges bound to a content SHA-256 hash.
-- Only authenticated humans (`zeroerp_app`) may inspect and confirm/reject challenges, with full
-- user acceptance audit logging in both `sys.mcp_approval_challenges` and `sys.audit_log`.

CREATE TABLE sys.mcp_approval_challenges (
  id                      UUID PRIMARY KEY,
  org_id                  UUID NOT NULL REFERENCES sys.orgs(id),
  entity_id               UUID NOT NULL,
  target_kind             TEXT NOT NULL
    CHECK (target_kind IN ('draft', 'quotation', 'purchase_order')),
  target_id               UUID NOT NULL,
  action                  TEXT NOT NULL
    CHECK (action IN ('approve_draft', 'send_quotation', 'accept_quotation', 'convert_quotation', 'approve_po')),
  content_sha256          CHAR(64) NOT NULL,
  expected_version        INTEGER,
  summary_jsonb           JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_note          TEXT,
  status                  TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  initiated_by_actor      TEXT NOT NULL,
  initiated_by_api_key_id TEXT,
  approved_by_user_id     UUID REFERENCES sys.users(id),
  approved_by_name        TEXT,
  decision_note           TEXT,
  decision_ip             TEXT,
  decision_user_agent     TEXT,
  result_jsonb            JSONB,
  expires_at              TIMESTAMPTZ NOT NULL,
  decided_at              TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE INDEX idx_sys_mcp_approval_challenges_org_status
  ON sys.mcp_approval_challenges (org_id, entity_id, status, created_at DESC);

CREATE INDEX idx_sys_mcp_approval_challenges_target
  ON sys.mcp_approval_challenges (entity_id, target_kind, target_id, created_at DESC);

-- Fail-closed FORCE ROW LEVEL SECURITY + restrictive MCP entity policy
ALTER TABLE sys.mcp_approval_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE sys.mcp_approval_challenges FORCE ROW LEVEL SECURITY;

CREATE POLICY p_org_isolation ON sys.mcp_approval_challenges
  USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON sys.mcp_approval_challenges
  AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

-- Guard: zeroerp_mcp_ro_draft may ONLY insert pending challenges with no decision metadata.
CREATE OR REPLACE FUNCTION sys.guard_mcp_approval_challenge_write()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user = 'zeroerp_mcp_ro_draft' THEN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'MCP_APPROVAL_CHALLENGE_IMMUTABLE: MCP cannot update or delete approval challenges'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.status <> 'pending'
       OR NEW.approved_by_user_id IS NOT NULL
       OR NEW.approved_by_name IS NOT NULL
       OR NEW.decided_at IS NOT NULL
       OR NEW.result_jsonb IS NOT NULL
       OR NEW.decision_note IS NOT NULL
       OR NEW.decision_ip IS NOT NULL
       OR NEW.decision_user_agent IS NOT NULL THEN
      RAISE EXCEPTION 'MCP_APPROVAL_CHALLENGE_PENDING_ONLY: MCP may only create pending approval challenges'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_mcp_guard_approval_challenges
  BEFORE INSERT OR UPDATE OR DELETE ON sys.mcp_approval_challenges
  FOR EACH ROW EXECUTE FUNCTION sys.guard_mcp_approval_challenge_write();

-- Scoped Role Grants
REVOKE ALL ON sys.mcp_approval_challenges
  FROM PUBLIC, zeroerp_app, zeroerp_ledger_writer, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;

GRANT SELECT, INSERT, UPDATE ON sys.mcp_approval_challenges TO zeroerp_app;
GRANT SELECT, INSERT ON sys.mcp_approval_challenges TO zeroerp_mcp_ro_draft;
GRANT SELECT ON sys.mcp_approval_challenges TO zeroerp_worker_ro_draft;
