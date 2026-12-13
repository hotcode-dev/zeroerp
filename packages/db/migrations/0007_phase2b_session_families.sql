-- Phase 2B forward-only migration:
-- 1. Add `family_id UUID NOT NULL` to `sys.sessions` (backfilled to `id`) for refresh-token family revocation.
-- 2. Add partial index on active sessions by `(org_id, family_id)`.
-- 3. Add `SECURITY DEFINER` function `sys.resolve_refresh_session(TEXT)` returning revoked rows so
--    `AuthService.rotateRefreshToken` can detect replay attacks and revoke the entire session family.

ALTER TABLE sys.sessions
  ADD COLUMN family_id UUID;

UPDATE sys.sessions
  SET family_id = id
  WHERE family_id IS NULL;

ALTER TABLE sys.sessions
  ALTER COLUMN family_id SET NOT NULL;

CREATE INDEX idx_sys_sessions_family
  ON sys.sessions (org_id, family_id)
  WHERE revoked_at IS NULL;

CREATE OR REPLACE FUNCTION sys.resolve_refresh_session(p_refresh_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  family_id UUID,
  org_id UUID,
  user_id UUID,
  auth_surface TEXT,
  role TEXT,
  allow_accountant_approve BOOLEAN,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    s.id,
    s.family_id,
    s.org_id,
    s.user_id,
    s.auth_surface,
    m.role,
    m.allow_accountant_approve,
    s.expires_at,
    s.revoked_at
  FROM sys.sessions s
  JOIN sys.org_memberships m
    ON m.org_id = s.org_id
   AND m.user_id = s.user_id
  WHERE s.refresh_token_hash = p_refresh_hash;
$$;

REVOKE ALL ON FUNCTION sys.resolve_refresh_session(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sys.resolve_refresh_session(TEXT) TO zeroerp_app;
