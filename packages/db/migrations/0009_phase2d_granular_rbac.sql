-- Migration 0009: Phase 2D Granular Multi-Role RBAC, Per-Org Membership Activation,
-- Optional Per-Entity Role Scoping & One-Time User Invites / Password Resets.

-- 1. Expand sys.users.default_view to include 'employee'
ALTER TABLE sys.users DROP CONSTRAINT IF EXISTS users_default_view_check;
ALTER TABLE sys.users
  ADD CONSTRAINT users_default_view_check CHECK (default_view IN ('founder', 'cpa', 'employee'));

-- 2. Add per-org activation + composite unique key on sys.org_memberships
ALTER TABLE sys.org_memberships
  ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT true,
  ADD CONSTRAINT org_memberships_org_id_id_key UNIQUE (org_id, id);

-- 3. Track one-time module role/grant sync on sys.org_modules
ALTER TABLE sys.org_modules
  ADD COLUMN roles_synced_at TIMESTAMPTZ NULL;

-- 4. Org-scoped roles (built-in presets, module-contributed roles, and custom roles)
CREATE TABLE sys.roles (
  id               UUID PRIMARY KEY,
  org_id           UUID NOT NULL REFERENCES sys.orgs(id),
  slug             TEXT NOT NULL,
  name             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  source_module_id TEXT NULL,
  is_system        BOOLEAN NOT NULL DEFAULT false,
  is_locked        BOOLEAN NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug),
  UNIQUE (org_id, id)
);

-- 5. Granular permission grants per role
CREATE TABLE sys.role_permissions (
  org_id     UUID NOT NULL,
  role_id    UUID NOT NULL,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission),
  FOREIGN KEY (org_id, role_id) REFERENCES sys.roles (org_id, id) ON DELETE CASCADE
);

-- 6. Multi-role assignments with optional per-entity scoping (entity_id NULL = org-wide)
CREATE TABLE sys.org_membership_roles (
  id            UUID PRIMARY KEY,
  org_id        UUID NOT NULL,
  membership_id UUID NOT NULL,
  role_id       UUID NOT NULL,
  entity_id     UUID NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, membership_id) REFERENCES sys.org_memberships (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, role_id)       REFERENCES sys.roles (org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, entity_id)     REFERENCES sys.entities (org_id, id) ON DELETE CASCADE,
  UNIQUE NULLS NOT DISTINCT (org_id, membership_id, role_id, entity_id)
);

CREATE INDEX idx_sys_org_membership_roles_membership
  ON sys.org_membership_roles (org_id, membership_id);

-- 7. One-time invite & password-reset tokens (stored exclusively as SHA-256 hex)
CREATE TABLE sys.user_invites (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES sys.orgs(id),
  email                  TEXT NOT NULL,
  email_normalized       TEXT NOT NULL,
  display_name           TEXT NOT NULL DEFAULT '',
  kind                   TEXT NOT NULL CHECK (kind IN ('invite', 'password_reset')),
  token_hash             TEXT NOT NULL UNIQUE,
  target_user_id         UUID NULL REFERENCES sys.users(id),
  role_assignments_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_user_id     UUID NOT NULL REFERENCES sys.users(id),
  expires_at             TIMESTAMPTZ NOT NULL,
  consumed_at            TIMESTAMPTZ NULL,
  revoked_at             TIMESTAMPTZ NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sys_user_invites_org_active
  ON sys.user_invites (org_id, created_at DESC)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

-- 8. Backfill existing orgs & memberships before dropping legacy columns
DO $$
DECLARE
  v_org RECORD;
  v_mem RECORD;
  v_owner_role_id UUID;
  v_admin_role_id UUID;
  v_accountant_role_id UUID;
  v_member_role_id UUID;
  v_target_role_id UUID;
BEGIN
  FOR v_org IN SELECT id FROM sys.orgs LOOP
    v_owner_role_id := gen_random_uuid();
    v_admin_role_id := gen_random_uuid();
    v_accountant_role_id := gen_random_uuid();
    v_member_role_id := gen_random_uuid();

    INSERT INTO sys.roles (id, org_id, slug, name, description, is_system, is_locked) VALUES
      (v_owner_role_id, v_org.id, 'owner', 'Owner', 'Full unrestricted organization owner (immutable).', true, true),
      (v_admin_role_id, v_org.id, 'admin', 'Admin', 'Organization administrator with full operational and user management access.', true, false),
      (v_accountant_role_id, v_org.id, 'accountant', 'Accountant', 'Full accounting, ledger, reconciliation, and statutory reporting access.', true, false),
      (v_member_role_id, v_org.id, 'member', 'Member', 'Standard operational staff with read and draft-creation access.', true, false)
    ON CONFLICT (org_id, slug) DO NOTHING;

    SELECT id INTO v_owner_role_id FROM sys.roles WHERE org_id = v_org.id AND slug = 'owner';
    SELECT id INTO v_admin_role_id FROM sys.roles WHERE org_id = v_org.id AND slug = 'admin';
    SELECT id INTO v_accountant_role_id FROM sys.roles WHERE org_id = v_org.id AND slug = 'accountant';
    SELECT id INTO v_member_role_id FROM sys.roles WHERE org_id = v_org.id AND slug = 'member';

    INSERT INTO sys.role_permissions (org_id, role_id, permission)
    VALUES (v_org.id, v_owner_role_id, '*')
    ON CONFLICT DO NOTHING;

    INSERT INTO sys.role_permissions (org_id, role_id, permission)
    SELECT v_org.id, v_admin_role_id, p FROM unnest(ARRAY[
      'dashboard:read','contacts:read','contacts:write','items:read','items:write',
      'attachments:read','attachments:write','drafts:read','drafts:write','drafts:approve',
      'documents:read','documents:write','documents:approve','settlements:read','settlements:write',
      'bank:read','bank:reconcile','ledger:read','ledger:write','reports:read',
      'entities:manage','modules:manage','connectors:read','connectors:manage','connectors:sync',
      'api_keys:manage','users:manage','roles:manage'
    ]) AS p
    ON CONFLICT DO NOTHING;

    INSERT INTO sys.role_permissions (org_id, role_id, permission)
    SELECT v_org.id, v_accountant_role_id, p FROM unnest(ARRAY[
      'dashboard:read','contacts:read','contacts:write','items:read','items:write',
      'attachments:read','attachments:write','drafts:read','drafts:write',
      'documents:read','documents:write','settlements:read','settlements:write',
      'bank:read','bank:reconcile','ledger:read','ledger:write','reports:read',
      'connectors:read','connectors:sync'
    ]) AS p
    ON CONFLICT DO NOTHING;

    INSERT INTO sys.role_permissions (org_id, role_id, permission)
    SELECT v_org.id, v_member_role_id, p FROM unnest(ARRAY[
      'dashboard:read','contacts:read','items:read','attachments:read','attachments:write',
      'drafts:read','drafts:write','documents:read','settlements:read'
    ]) AS p
    ON CONFLICT DO NOTHING;

    FOR v_mem IN SELECT id, role, allow_accountant_approve FROM sys.org_memberships WHERE org_id = v_org.id LOOP
      v_target_role_id := CASE v_mem.role
        WHEN 'owner' THEN v_owner_role_id
        WHEN 'admin' THEN v_admin_role_id
        WHEN 'accountant' THEN v_accountant_role_id
        ELSE v_member_role_id
      END;
      INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id)
      VALUES (gen_random_uuid(), v_org.id, v_mem.id, v_target_role_id, NULL)
      ON CONFLICT DO NOTHING;

      IF v_mem.role = 'accountant' AND v_mem.allow_accountant_approve THEN
        INSERT INTO sys.role_permissions (org_id, role_id, permission)
        VALUES
          (v_org.id, v_accountant_role_id, 'drafts:approve'),
          (v_org.id, v_accountant_role_id, 'documents:approve')
        ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

-- 9. Drop legacy single-role columns from sys.org_memberships
ALTER TABLE sys.org_memberships
  DROP COLUMN role,
  DROP COLUMN allow_accountant_approve;

-- 10. Enable & force RLS on new sys.* tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles', 'role_permissions', 'org_membership_roles', 'user_invites'] LOOP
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

-- 11. Internal helper to aggregate role assignments JSONB for a membership
CREATE OR REPLACE FUNCTION sys.membership_role_assignments_jsonb(p_org_id UUID, p_membership_id UUID)
RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'roleId', r.id,
        'roleSlug', r.slug,
        'roleName', r.name,
        'entityId', mr.entity_id,
        'permissions', COALESCE(
          (SELECT jsonb_agg(rp.permission ORDER BY rp.permission)
           FROM sys.role_permissions rp
           WHERE rp.org_id = p_org_id AND rp.role_id = r.id),
          '[]'::jsonb
        )
      )
      ORDER BY r.slug, mr.entity_id NULLS FIRST
    ),
    '[]'::jsonb
  )
  FROM sys.org_membership_roles mr
  JOIN sys.roles r ON r.org_id = mr.org_id AND r.id = mr.role_id
  WHERE mr.org_id = p_org_id AND mr.membership_id = p_membership_id;
$$;

-- 12. Replace pre-auth SECURITY DEFINER resolvers with live multi-role & is_active checks
DROP FUNCTION IF EXISTS sys.resolve_login(TEXT);
CREATE FUNCTION sys.resolve_login(p_email_normalized TEXT)
RETURNS TABLE (
  user_id UUID,
  password_hash TEXT,
  display_name TEXT,
  locale TEXT,
  default_view TEXT,
  org_id UUID,
  role_assignments_jsonb JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    u.id,
    u.password_hash,
    u.display_name,
    u.locale,
    u.default_view,
    m.org_id,
    sys.membership_role_assignments_jsonb(m.org_id, m.id)
  FROM sys.users u
  JOIN sys.org_memberships m ON m.user_id = u.id
  WHERE u.email_normalized = p_email_normalized
    AND m.is_active = true;
$$;

DROP FUNCTION IF EXISTS sys.resolve_session(TEXT);
CREATE FUNCTION sys.resolve_session(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  org_id UUID,
  user_id UUID,
  auth_surface TEXT,
  role_assignments_jsonb JSONB,
  expires_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    s.id,
    s.org_id,
    s.user_id,
    s.auth_surface,
    sys.membership_role_assignments_jsonb(m.org_id, m.id),
    s.expires_at
  FROM sys.sessions s
  JOIN sys.org_memberships m ON m.org_id = s.org_id AND m.user_id = s.user_id
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND m.is_active = true;
$$;

CREATE OR REPLACE FUNCTION sys.resolve_session_by_id(p_session_id UUID)
RETURNS TABLE (
  session_id UUID,
  org_id UUID,
  user_id UUID,
  auth_surface TEXT,
  role_assignments_jsonb JSONB,
  expires_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    s.id,
    s.org_id,
    s.user_id,
    s.auth_surface,
    sys.membership_role_assignments_jsonb(m.org_id, m.id),
    s.expires_at
  FROM sys.sessions s
  JOIN sys.org_memberships m ON m.org_id = s.org_id AND m.user_id = s.user_id
  WHERE s.id = p_session_id
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND m.is_active = true;
$$;

DROP FUNCTION IF EXISTS sys.resolve_refresh_session(TEXT);
CREATE FUNCTION sys.resolve_refresh_session(p_refresh_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  family_id UUID,
  org_id UUID,
  user_id UUID,
  auth_surface TEXT,
  is_active BOOLEAN,
  role_assignments_jsonb JSONB,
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
    m.is_active,
    sys.membership_role_assignments_jsonb(m.org_id, m.id),
    s.expires_at,
    s.revoked_at
  FROM sys.sessions s
  JOIN sys.org_memberships m
    ON m.org_id = s.org_id
   AND m.user_id = s.user_id
  WHERE s.refresh_token_hash = p_refresh_hash;
$$;

DROP FUNCTION IF EXISTS sys.resolve_chat_binding(TEXT, TEXT);
CREATE FUNCTION sys.resolve_chat_binding(p_channel TEXT, p_external_user_id TEXT)
RETURNS TABLE (
  chat_binding_id UUID,
  org_id UUID,
  entity_id UUID,
  user_id UUID,
  permissions TEXT[]
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    b.id,
    b.org_id,
    b.entity_id,
    b.user_id,
    COALESCE(
      ARRAY(
        SELECT DISTINCT rp.permission
        FROM sys.org_membership_roles mr
        JOIN sys.role_permissions rp ON rp.org_id = mr.org_id AND rp.role_id = mr.role_id
        WHERE mr.org_id = m.org_id
          AND mr.membership_id = m.id
          AND (mr.entity_id IS NULL OR mr.entity_id = b.entity_id)
        ORDER BY rp.permission
      ),
      ARRAY[]::TEXT[]
    )
  FROM sys.chat_bindings b
  JOIN sys.org_memberships m ON m.org_id = b.org_id AND m.user_id = b.user_id
  WHERE b.channel = p_channel
    AND b.external_user_id = p_external_user_id
    AND b.revoked_at IS NULL
    AND m.is_active = true;
$$;

-- 13. Pre-auth invite / password-reset token resolvers
CREATE OR REPLACE FUNCTION sys.resolve_invite_token(p_token_hash TEXT)
RETURNS TABLE (
  invite_id UUID,
  org_id UUID,
  org_name TEXT,
  email TEXT,
  email_normalized TEXT,
  display_name TEXT,
  kind TEXT,
  target_user_id UUID,
  role_assignments_jsonb JSONB,
  has_existing_user BOOLEAN,
  expires_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    i.id,
    i.org_id,
    o.name,
    i.email,
    i.email_normalized,
    i.display_name,
    i.kind,
    i.target_user_id,
    i.role_assignments_jsonb,
    EXISTS (SELECT 1 FROM sys.users u WHERE u.email_normalized = i.email_normalized),
    i.expires_at
  FROM sys.user_invites i
  JOIN sys.orgs o ON o.id = i.org_id
  WHERE i.token_hash = p_token_hash
    AND i.consumed_at IS NULL
    AND i.revoked_at IS NULL
    AND i.expires_at > now();
$$;

CREATE OR REPLACE FUNCTION sys.consume_invite_token(p_token_hash TEXT)
RETURNS TABLE (
  invite_id UUID,
  org_id UUID,
  email TEXT,
  email_normalized TEXT,
  display_name TEXT,
  kind TEXT,
  target_user_id UUID,
  role_assignments_jsonb JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  UPDATE sys.user_invites
  SET consumed_at = now()
  WHERE token_hash = p_token_hash
    AND consumed_at IS NULL
    AND revoked_at IS NULL
    AND expires_at > now()
  RETURNING
    id,
    org_id,
    email,
    email_normalized,
    display_name,
    kind,
    target_user_id,
    role_assignments_jsonb;
$$;

-- 14. Explicit least-privilege SQL grants
REVOKE ALL ON sys.roles, sys.role_permissions, sys.org_membership_roles, sys.user_invites FROM PUBLIC;
REVOKE ALL ON FUNCTION
  sys.membership_role_assignments_jsonb(UUID, UUID),
  sys.resolve_login(TEXT),
  sys.resolve_session(TEXT),
  sys.resolve_session_by_id(UUID),
  sys.resolve_refresh_session(TEXT),
  sys.resolve_chat_binding(TEXT, TEXT),
  sys.resolve_invite_token(TEXT),
  sys.consume_invite_token(TEXT)
FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  sys.roles, sys.role_permissions, sys.org_membership_roles
  TO zeroerp_app;
GRANT SELECT, INSERT, UPDATE ON sys.user_invites TO zeroerp_app;

GRANT EXECUTE ON FUNCTION sys.resolve_login(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_session(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_session_by_id(UUID) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_refresh_session(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_chat_binding(TEXT, TEXT) TO zeroerp_app, zeroerp_worker_ro_draft;
GRANT EXECUTE ON FUNCTION sys.resolve_invite_token(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.consume_invite_token(TEXT) TO zeroerp_app;
