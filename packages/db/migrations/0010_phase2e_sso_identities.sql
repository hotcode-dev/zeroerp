-- Phase 2E.2: Built-In OIDC SSO Providers, sys.user_identities, PKCE auth states, and mobile exchange codes

-- 1. Allow SSO-only users without a local password
ALTER TABLE sys.users
  ALTER COLUMN password_hash DROP NOT NULL;

-- 2. Per-org SSO provider configurations (OIDC shipped in v0.2.0; 'saml' reserved for post-v0.2.0)
CREATE TABLE sys.org_sso_providers (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL REFERENCES sys.orgs(id),
  provider_id       TEXT NOT NULL CHECK (provider_id IN ('auth.google', 'auth.microsoft', 'auth.oidc', 'auth.saml')),
  protocol          TEXT NOT NULL CHECK (protocol IN ('oidc', 'saml')),
  display_name      TEXT NOT NULL,
  enabled           BOOLEAN NOT NULL DEFAULT false,
  config_jsonb      JSONB NOT NULL DEFAULT '{}'::jsonb,
  secrets_encrypted TEXT NULL,
  allowed_domains   TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  jit_provisioning  BOOLEAN NOT NULL DEFAULT false,
  default_role_id   UUID NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, provider_id),
  FOREIGN KEY (org_id, default_role_id) REFERENCES sys.roles (org_id, id) ON DELETE SET NULL (default_role_id),
  CHECK (NOT jit_provisioning OR default_role_id IS NOT NULL)
);

-- 3. External SSO identities scoped to an org's configured provider (prevents cross-tenant subject collisions)
CREATE TABLE sys.user_identities (
  id                  UUID PRIMARY KEY,
  org_id              UUID NOT NULL REFERENCES sys.orgs(id),
  org_sso_provider_id UUID NOT NULL REFERENCES sys.org_sso_providers(id) ON DELETE CASCADE,
  user_id             UUID NOT NULL REFERENCES sys.users(id) ON DELETE CASCADE,
  provider_id         TEXT NOT NULL,
  provider_subject    TEXT NOT NULL,
  email               TEXT NOT NULL,
  email_verified      BOOLEAN NOT NULL DEFAULT false,
  profile_jsonb       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_sso_provider_id, provider_subject)
);

CREATE INDEX idx_sys_user_identities_user_id ON sys.user_identities (user_id);
CREATE INDEX idx_sys_user_identities_org_id ON sys.user_identities (org_id);

-- 4. Short-lived PKCE / CSRF browser-bound auth state (10-minute TTL)
CREATE TABLE sys.sso_auth_states (
  state_hash         TEXT PRIMARY KEY,
  org_id             UUID NOT NULL REFERENCES sys.orgs(id),
  provider_id        TEXT NOT NULL,
  code_verifier      TEXT NOT NULL,
  nonce              TEXT NOT NULL,
  browser_nonce_hash TEXT NOT NULL,
  auth_surface       TEXT NOT NULL CHECK (auth_surface IN ('web_cookie', 'jwt_bearer')),
  link_user_id       UUID NULL REFERENCES sys.users(id) ON DELETE CASCADE,
  invite_token_hash  TEXT NULL,
  redirect_to        TEXT NOT NULL DEFAULT '/',
  expires_at         TIMESTAMPTZ NOT NULL,
  consumed_at        TIMESTAMPTZ NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sys_sso_auth_states_expires_at ON sys.sso_auth_states (expires_at);

-- 5. Single-use 60-second mobile deep-link exchange codes
CREATE TABLE sys.sso_exchange_codes (
  code_hash   TEXT PRIMARY KEY,
  org_id      UUID NOT NULL REFERENCES sys.orgs(id),
  user_id     UUID NOT NULL REFERENCES sys.users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sys_sso_exchange_codes_expires_at ON sys.sso_exchange_codes (expires_at);

-- 6. Enable & force RLS on all four new sys.* tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_sso_providers', 'user_identities', 'sso_auth_states', 'sso_exchange_codes'] LOOP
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

-- 7. Pre-auth SECURITY DEFINER resolvers (hardened search_path, zeroerp_app EXECUTE only)
CREATE OR REPLACE FUNCTION sys.list_public_sso_providers(p_org_slug TEXT DEFAULT NULL)
RETURNS TABLE (
  org_id UUID,
  org_slug TEXT,
  provider_id TEXT,
  protocol TEXT,
  display_name TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    p.org_id,
    o.slug AS org_slug,
    p.provider_id,
    p.protocol,
    p.display_name
  FROM sys.org_sso_providers p
  JOIN sys.orgs o ON o.id = p.org_id
  WHERE p.enabled = true
    AND (
      (p_org_slug IS NOT NULL AND o.slug = p_org_slug)
      OR (p_org_slug IS NULL AND (SELECT COUNT(*) FROM sys.orgs) = 1)
    )
  ORDER BY p.provider_id;
$$;

CREATE OR REPLACE FUNCTION sys.resolve_sso_provider(p_org_id UUID, p_provider_id TEXT)
RETURNS TABLE (
  id UUID,
  org_id UUID,
  provider_id TEXT,
  protocol TEXT,
  display_name TEXT,
  config_jsonb JSONB,
  secrets_encrypted TEXT,
  allowed_domains TEXT[],
  jit_provisioning BOOLEAN,
  default_role_id UUID
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    p.id,
    p.org_id,
    p.provider_id,
    p.protocol,
    p.display_name,
    p.config_jsonb,
    p.secrets_encrypted,
    p.allowed_domains,
    p.jit_provisioning,
    p.default_role_id
  FROM sys.org_sso_providers p
  WHERE p.org_id = p_org_id
    AND p.provider_id = p_provider_id
    AND p.enabled = true;
$$;

CREATE OR REPLACE FUNCTION sys.resolve_user_identity(p_org_sso_provider_id UUID, p_provider_subject TEXT)
RETURNS TABLE (
  identity_id UUID,
  user_id UUID,
  org_id UUID,
  is_active BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  SELECT
    ui.id AS identity_id,
    ui.user_id,
    ui.org_id,
    COALESCE(m.is_active, false) AS is_active
  FROM sys.user_identities ui
  LEFT JOIN sys.org_memberships m
    ON m.org_id = ui.org_id AND m.user_id = ui.user_id
  WHERE ui.org_sso_provider_id = p_org_sso_provider_id
    AND ui.provider_subject = p_provider_subject;
$$;

CREATE OR REPLACE FUNCTION sys.link_user_identity(
  p_id UUID,
  p_org_id UUID,
  p_org_sso_provider_id UUID,
  p_user_id UUID,
  p_provider_id TEXT,
  p_provider_subject TEXT,
  p_email TEXT,
  p_email_verified BOOLEAN,
  p_profile_jsonb JSONB
)
RETURNS UUID
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  INSERT INTO sys.user_identities (
    id,
    org_id,
    org_sso_provider_id,
    user_id,
    provider_id,
    provider_subject,
    email,
    email_verified,
    profile_jsonb,
    last_login_at
  )
  VALUES (
    p_id,
    p_org_id,
    p_org_sso_provider_id,
    p_user_id,
    p_provider_id,
    p_provider_subject,
    p_email,
    p_email_verified,
    COALESCE(p_profile_jsonb, '{}'::jsonb),
    now()
  )
  ON CONFLICT (org_sso_provider_id, provider_subject)
  DO UPDATE SET
    email = EXCLUDED.email,
    email_verified = EXCLUDED.email_verified,
    profile_jsonb = EXCLUDED.profile_jsonb,
    last_login_at = now()
  RETURNING id;
$$;

CREATE OR REPLACE FUNCTION sys.consume_sso_auth_state(p_state_hash TEXT)
RETURNS TABLE (
  state_hash TEXT,
  org_id UUID,
  provider_id TEXT,
  code_verifier TEXT,
  nonce TEXT,
  browser_nonce_hash TEXT,
  auth_surface TEXT,
  link_user_id UUID,
  invite_token_hash TEXT,
  redirect_to TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  UPDATE sys.sso_auth_states
  SET consumed_at = now()
  WHERE state_hash = p_state_hash
    AND consumed_at IS NULL
    AND expires_at > now()
  RETURNING
    state_hash,
    org_id,
    provider_id,
    code_verifier,
    nonce,
    browser_nonce_hash,
    auth_surface,
    link_user_id,
    invite_token_hash,
    redirect_to;
$$;

CREATE OR REPLACE FUNCTION sys.consume_sso_exchange_code(p_code_hash TEXT)
RETURNS TABLE (
  org_id UUID,
  user_id UUID
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, sys
AS $$
  UPDATE sys.sso_exchange_codes
  SET consumed_at = now()
  WHERE code_hash = p_code_hash
    AND consumed_at IS NULL
    AND expires_at > now()
  RETURNING org_id, user_id;
$$;

-- 8. Explicit least-privilege SQL grants
REVOKE ALL ON
  sys.org_sso_providers,
  sys.user_identities,
  sys.sso_auth_states,
  sys.sso_exchange_codes
FROM PUBLIC;

REVOKE ALL ON FUNCTION
  sys.list_public_sso_providers(TEXT),
  sys.resolve_sso_provider(UUID, TEXT),
  sys.resolve_user_identity(UUID, TEXT),
  sys.link_user_identity(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, JSONB),
  sys.consume_sso_auth_state(TEXT),
  sys.consume_sso_exchange_code(TEXT)
FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  sys.org_sso_providers,
  sys.user_identities,
  sys.sso_auth_states,
  sys.sso_exchange_codes
TO zeroerp_app;

GRANT EXECUTE ON FUNCTION sys.list_public_sso_providers(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_sso_provider(UUID, TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.resolve_user_identity(UUID, TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.link_user_identity(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, JSONB) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.consume_sso_auth_state(TEXT) TO zeroerp_app;
GRANT EXECUTE ON FUNCTION sys.consume_sso_exchange_code(TEXT) TO zeroerp_app;
