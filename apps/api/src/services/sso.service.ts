import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { newUuidV7, type UUIDv7 } from "@zeroerp/contracts";
import { runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import { decryptSecret, encryptSecret, isValidSecretsKeyHex } from "@zeroerp/runtime";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  type AuthenticatedPrincipal,
  type AuthService,
  getEffectivePermissions,
} from "./auth.service.ts";

export type SupportedOidcProviderId = "auth.google" | "auth.microsoft" | "auth.oidc";

const PUBLIC_CONSUMER_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
]);

const FORBIDDEN_MS_TENANTS = new Set(["common", "consumers", "organizations"]);
const AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const EXCHANGE_CODE_TTL_MS = 60 * 1000;

export class SsoError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 502 | 503,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SsoError";
  }
}

interface OidcDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

export interface UpsertSsoProviderInput {
  displayName: string;
  enabled: boolean;
  config: {
    clientId: string;
    tenantId?: string;
    issuerUrl?: string;
    scopes?: string[];
  };
  clientSecret?: string;
  allowedDomains: string[];
  jitProvisioning: boolean;
  defaultRoleId: UUIDv7 | null;
}

export interface PublicSsoProvider {
  orgId: UUIDv7;
  orgSlug: string;
  providerId: string;
  protocol: string;
  displayName: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pkceChallengeS256(verifier: string): string {
  return base64UrlEncode(createHash("sha256").update(verifier).digest());
}

function constantTimeHashEquals(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "utf8");
  const b = Buffer.from(bHex, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function sanitizeRedirectPath(raw: string | undefined | null): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/";
  }
  return trimmed;
}

export function normalizeAllowedDomains(domains: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of domains) {
    const d = raw.trim().toLowerCase().replace(/^@+/, "");
    if (!d) continue;
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) {
      throw new SsoError(400, "INVALID_DOMAIN", `Invalid domain '${raw}'.`);
    }
    if (PUBLIC_CONSUMER_DOMAINS.has(d)) {
      throw new SsoError(
        400,
        "CONSUMER_DOMAIN_FORBIDDEN",
        `Public consumer domain '${d}' cannot be added to allowedDomains.`,
      );
    }
    out.add(d);
  }
  return [...out];
}

function resolveIssuerUrl(
  providerId: SupportedOidcProviderId,
  config: Record<string, unknown>,
): string {
  if (providerId === "auth.google") {
    return "https://accounts.google.com";
  }
  if (providerId === "auth.microsoft") {
    const tenantId = typeof config.tenantId === "string" ? config.tenantId.trim() : "";
    if (!tenantId || FORBIDDEN_MS_TENANTS.has(tenantId.toLowerCase())) {
      throw new SsoError(
        400,
        "INVALID_TENANT_ID",
        "Microsoft Entra ID requires a specific tenant ID (not 'common', 'consumers', or 'organizations').",
      );
    }
    return `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/v2.0`;
  }
  const issuer = typeof config.issuerUrl === "string" ? config.issuerUrl.trim() : "";
  if (!issuer) {
    throw new SsoError(400, "INVALID_ISSUER", "Generic OIDC requires an issuerUrl.");
  }
  let parsed: URL;
  try {
    parsed = new URL(issuer);
  } catch {
    throw new SsoError(400, "INVALID_ISSUER", "issuerUrl must be a valid URL.");
  }
  const isLocalHttp =
    parsed.protocol === "http:" &&
    process.env.NODE_ENV !== "production" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new SsoError(400, "INVALID_ISSUER", "issuerUrl must use https://.");
  }
  return issuer.replace(/\/+$/, "");
}

export class SsoService {
  private readonly discoveryCache = new Map<string, { doc: OidcDiscoveryDoc; expiresAt: number }>();
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly db: ZeroErpKysely,
    private readonly authService: AuthService,
    private readonly opts: {
      secretsKey?: string;
      fetchImpl?: typeof fetch;
    } = {},
  ) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private requireSecretsKey(): string {
    if (!isValidSecretsKeyHex(this.opts.secretsKey)) {
      throw new SsoError(
        503,
        "SECRETS_KEY_NOT_CONFIGURED",
        "ZEROERP_SECRETS_KEY (64-char hex) must be configured to store or use SSO client secrets.",
      );
    }
    return this.opts.secretsKey!.trim();
  }

  private async fetchDiscovery(issuerUrl: string): Promise<OidcDiscoveryDoc> {
    const cached = this.discoveryCache.get(issuerUrl);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.doc;
    }
    const wellKnown = `${issuerUrl.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    const res = await this.fetchImpl(wellKnown, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      throw new SsoError(
        502,
        "OIDC_DISCOVERY_FAILED",
        `OIDC discovery returned HTTP ${res.status}.`,
      );
    }
    const doc = (await res.json()) as Partial<OidcDiscoveryDoc>;
    if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
      throw new SsoError(502, "OIDC_DISCOVERY_INVALID", "OIDC discovery document is incomplete.");
    }
    const valid = doc as OidcDiscoveryDoc;
    this.discoveryCache.set(issuerUrl, { doc: valid, expiresAt: Date.now() + 5 * 60 * 1000 });
    return valid;
  }

  async listPublicProviders(orgSlug?: string): Promise<PublicSsoProvider[]> {
    const slugParam = orgSlug?.trim() || null;
    const res = await sql<{
      org_id: string;
      org_slug: string;
      provider_id: string;
      protocol: string;
      display_name: string;
    }>`SELECT * FROM sys.list_public_sso_providers(${slugParam})`.execute(this.db);

    return res.rows.map((r) => ({
      orgId: r.org_id,
      orgSlug: r.org_slug,
      providerId: r.provider_id,
      protocol: r.protocol,
      displayName: r.display_name,
    }));
  }

  async listOrgProviders(orgId: UUIDv7) {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const rows = await tx
        .selectFrom("sys.org_sso_providers")
        .select([
          "id",
          "provider_id",
          "protocol",
          "display_name",
          "enabled",
          "config_jsonb",
          "secrets_encrypted",
          "allowed_domains",
          "jit_provisioning",
          "default_role_id",
          "created_at",
          "updated_at",
        ])
        .where("org_id", "=", orgId)
        .orderBy("provider_id")
        .execute();

      return rows.map((r) => ({
        id: r.id,
        providerId: r.provider_id,
        protocol: r.protocol,
        displayName: r.display_name,
        enabled: r.enabled,
        config: (r.config_jsonb ?? {}) as Record<string, unknown>,
        hasSecret: Boolean(r.secrets_encrypted),
        allowedDomains: r.allowed_domains ?? [],
        jitProvisioning: r.jit_provisioning,
        defaultRoleId: r.default_role_id,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
    });
  }

  async upsertOrgProvider(
    principal: AuthenticatedPrincipal,
    providerId: SupportedOidcProviderId,
    input: UpsertSsoProviderInput,
  ) {
    const allowedDomains = normalizeAllowedDomains(input.allowedDomains);
    const configObj: Record<string, unknown> = {
      clientId: input.config.clientId.trim(),
      ...(input.config.tenantId ? { tenantId: input.config.tenantId.trim() } : {}),
      ...(input.config.issuerUrl ? { issuerUrl: input.config.issuerUrl.trim() } : {}),
      ...(input.config.scopes ? { scopes: input.config.scopes } : {}),
    };
    if (!configObj.clientId) {
      throw new SsoError(400, "VALIDATION_ERROR", "config.clientId is required.");
    }
    // Validate issuer/tenant upfront
    resolveIssuerUrl(providerId, configObj);

    if (input.jitProvisioning && !input.defaultRoleId) {
      throw new SsoError(
        400,
        "VALIDATION_ERROR",
        "defaultRoleId is required when jitProvisioning is enabled.",
      );
    }

    let encryptedSecret: string | undefined;
    if (input.clientSecret !== undefined && input.clientSecret.trim().length > 0) {
      const key = this.requireSecretsKey();
      encryptedSecret = encryptSecret(
        JSON.stringify({ clientSecret: input.clientSecret.trim() }),
        key,
      );
    }

    return runInOrgTx(this.db, principal.orgId, async (tx) => {
      if (input.defaultRoleId) {
        const role = await tx
          .selectFrom("sys.roles")
          .select(["id", "slug"])
          .where("org_id", "=", principal.orgId)
          .where("id", "=", input.defaultRoleId)
          .executeTakeFirst();
        if (!role) {
          throw new SsoError(400, "ROLE_NOT_FOUND", "Configured defaultRoleId does not exist.");
        }
        const callerIsOwner = principal.roleAssignments.some(
          (a) => a.entityId === null && a.roleSlug === "owner",
        );
        if (role.slug === "owner" && !callerIsOwner) {
          throw new SsoError(
            403,
            "PRIVILEGE_ESCALATION",
            "Only an owner can set owner as the SSO default role.",
          );
        }
        if (!callerIsOwner) {
          const callerPerms = new Set(
            getEffectivePermissions(principal.roleAssignments, undefined),
          );
          const rolePermRows = await tx
            .selectFrom("sys.role_permissions")
            .select(["permission"])
            .where("org_id", "=", principal.orgId)
            .where("role_id", "=", role.id)
            .execute();
          for (const rp of rolePermRows) {
            if (!callerPerms.has(rp.permission)) {
              throw new SsoError(
                403,
                "PRIVILEGE_ESCALATION",
                `Cannot set defaultRoleId granting '${rp.permission}' which caller does not hold.`,
              );
            }
          }
        }
      }

      const existing = await tx
        .selectFrom("sys.org_sso_providers")
        .select(["id", "secrets_encrypted"])
        .where("org_id", "=", principal.orgId)
        .where("provider_id", "=", providerId)
        .executeTakeFirst();

      const nextSecret = encryptedSecret ?? existing?.secrets_encrypted ?? null;
      if (input.enabled && !nextSecret) {
        throw new SsoError(
          400,
          "CLIENT_SECRET_REQUIRED",
          "A clientSecret must be configured before enabling an OIDC provider.",
        );
      }

      if (existing) {
        await tx
          .updateTable("sys.org_sso_providers")
          .set({
            display_name: input.displayName.trim(),
            enabled: input.enabled,
            config_jsonb: JSON.stringify(configObj),
            secrets_encrypted: nextSecret,
            allowed_domains: allowedDomains,
            jit_provisioning: input.jitProvisioning,
            default_role_id: input.defaultRoleId,
            updated_at: sql`now()`,
          })
          .where("id", "=", existing.id)
          .execute();
        return { id: existing.id, providerId, hasSecret: Boolean(nextSecret) };
      }

      const id = newUuidV7();
      await tx
        .insertInto("sys.org_sso_providers")
        .values({
          id,
          org_id: principal.orgId,
          provider_id: providerId,
          protocol: "oidc",
          display_name: input.displayName.trim(),
          enabled: input.enabled,
          config_jsonb: JSON.stringify(configObj),
          secrets_encrypted: nextSecret,
          allowed_domains: allowedDomains,
          jit_provisioning: input.jitProvisioning,
          default_role_id: input.defaultRoleId,
        })
        .execute();
      return { id, providerId, hasSecret: Boolean(nextSecret) };
    });
  }

  async deleteOrgProvider(orgId: UUIDv7, providerId: SupportedOidcProviderId) {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const res = await tx
        .deleteFrom("sys.org_sso_providers")
        .where("org_id", "=", orgId)
        .where("provider_id", "=", providerId)
        .executeTakeFirst();
      return Number(res.numDeletedRows) > 0;
    });
  }

  async startAuthFlow(input: {
    providerId: SupportedOidcProviderId;
    orgSlug?: string;
    orgId?: UUIDv7;
    surface: "web_cookie" | "jwt_bearer";
    redirectTo?: string;
    linkUserId?: UUIDv7;
    inviteToken?: string;
    callbackUrl: string;
  }): Promise<{ authorizeUrl: string; browserNonce: string }> {
    let targetOrgId = input.orgId;
    let inviteTokenHash: string | null = null;

    if (input.inviteToken) {
      inviteTokenHash = sha256Hex(input.inviteToken.trim());
      const invRes = await sql<{ org_id: string }>`
        SELECT org_id FROM sys.resolve_invite_token(${inviteTokenHash})
      `.execute(this.db);
      const invRow = invRes.rows[0];
      if (!invRow) {
        throw new SsoError(404, "INVITE_INVALID", "Invite token is invalid or expired.");
      }
      targetOrgId = invRow.org_id;
    }

    if (!targetOrgId) {
      const pubProviders = await this.listPublicProviders(input.orgSlug);
      const match = pubProviders.find((p) => p.providerId === input.providerId);
      if (!match) {
        throw new SsoError(
          404,
          "SSO_PROVIDER_NOT_FOUND",
          `SSO provider '${input.providerId}' is not enabled for this organization.`,
        );
      }
      targetOrgId = match.orgId;
    }

    const provRes = await sql<{
      id: string;
      org_id: string;
      provider_id: string;
      protocol: string;
      config_jsonb: Record<string, unknown>;
      secrets_encrypted: string | null;
    }>`SELECT * FROM sys.resolve_sso_provider(${targetOrgId}, ${input.providerId})`.execute(
      this.db,
    );

    const provider = provRes.rows[0];
    if (!provider || provider.protocol !== "oidc") {
      throw new SsoError(
        404,
        "SSO_PROVIDER_NOT_FOUND",
        `OIDC provider '${input.providerId}' is not enabled.`,
      );
    }

    const config = (provider.config_jsonb ?? {}) as Record<string, unknown>;
    const clientId = String(config.clientId ?? "");
    const issuerUrl = resolveIssuerUrl(input.providerId, config);
    const discovery = await this.fetchDiscovery(issuerUrl);

    const rawState = base64UrlEncode(randomBytes(32));
    const codeVerifier = base64UrlEncode(randomBytes(32));
    const codeChallenge = pkceChallengeS256(codeVerifier);
    const nonce = base64UrlEncode(randomBytes(16));
    const browserNonce = base64UrlEncode(randomBytes(32));
    const redirectTo = sanitizeRedirectPath(input.redirectTo);
    const expiresAt = new Date(Date.now() + AUTH_STATE_TTL_MS).toISOString();

    await runInOrgTx(this.db, targetOrgId, async (tx) => {
      // Opportunistic pruning of expired auth states older than 1 hour
      await sql`
        DELETE FROM sys.sso_auth_states
        WHERE expires_at < now() - interval '1 hour'
      `.execute(tx);

      await tx
        .insertInto("sys.sso_auth_states")
        .values({
          state_hash: sha256Hex(rawState),
          org_id: targetOrgId,
          provider_id: input.providerId,
          code_verifier: codeVerifier,
          nonce,
          browser_nonce_hash: sha256Hex(browserNonce),
          auth_surface: input.surface,
          link_user_id: input.linkUserId ?? null,
          invite_token_hash: inviteTokenHash,
          redirect_to: redirectTo,
          expires_at: expiresAt,
        })
        .execute();
    });

    const scopes =
      Array.isArray(config.scopes) && config.scopes.length > 0
        ? (config.scopes as string[]).join(" ")
        : "openid email profile";

    const authUrl = new URL(discovery.authorization_endpoint);
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", input.callbackUrl);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", scopes);
    authUrl.searchParams.set("state", rawState);
    authUrl.searchParams.set("nonce", nonce);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    return { authorizeUrl: authUrl.toString(), browserNonce };
  }

  async handleCallback(input: {
    providerId: SupportedOidcProviderId;
    code: string;
    state: string;
    browserNonce: string | undefined;
    callbackUrl: string;
  }): Promise<
    | { kind: "linked"; redirectTo: string }
    | { kind: "web_session"; cookieToken: string; redirectTo: string }
    | { kind: "mobile_exchange"; exchangeCode: string }
  > {
    if (!input.browserNonce) {
      throw new SsoError(401, "SSO_CSRF_FAILED", "Missing SSO browser binding cookie.");
    }

    const stateRes = await sql<{
      state_hash: string;
      org_id: string;
      provider_id: string;
      code_verifier: string;
      nonce: string;
      browser_nonce_hash: string;
      auth_surface: "web_cookie" | "jwt_bearer";
      link_user_id: string | null;
      invite_token_hash: string | null;
      redirect_to: string;
    }>`SELECT * FROM sys.consume_sso_auth_state(${sha256Hex(input.state)})`.execute(this.db);

    const stateRow = stateRes.rows[0];
    if (!stateRow || stateRow.provider_id !== input.providerId) {
      throw new SsoError(
        401,
        "SSO_STATE_INVALID",
        "SSO state is invalid, expired, or already used.",
      );
    }

    if (!constantTimeHashEquals(sha256Hex(input.browserNonce), stateRow.browser_nonce_hash)) {
      throw new SsoError(401, "SSO_CSRF_FAILED", "SSO browser binding mismatch.");
    }

    const provRes = await sql<{
      id: string;
      org_id: string;
      provider_id: string;
      protocol: string;
      config_jsonb: Record<string, unknown>;
      secrets_encrypted: string | null;
      allowed_domains: string[];
      jit_provisioning: boolean;
      default_role_id: string | null;
    }>`SELECT * FROM sys.resolve_sso_provider(${stateRow.org_id}, ${input.providerId})`.execute(
      this.db,
    );

    const provider = provRes.rows[0];
    if (!provider || !provider.secrets_encrypted) {
      throw new SsoError(404, "SSO_PROVIDER_NOT_FOUND", "SSO provider is not configured.");
    }

    const config = (provider.config_jsonb ?? {}) as Record<string, unknown>;
    const clientId = String(config.clientId ?? "");
    const key = this.requireSecretsKey();
    const { clientSecret } = JSON.parse(decryptSecret(provider.secrets_encrypted, key)) as {
      clientSecret: string;
    };

    const issuerUrl = resolveIssuerUrl(input.providerId, config);
    const discovery = await this.fetchDiscovery(issuerUrl);

    // Exchange authorization code for tokens
    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.callbackUrl,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: stateRow.code_verifier,
    });
    const tokenRes = await this.fetchImpl(discovery.token_endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: tokenBody.toString(),
      signal: AbortSignal.timeout(8_000),
    });
    if (!tokenRes.ok) {
      throw new SsoError(401, "OIDC_TOKEN_EXCHANGE_FAILED", "OIDC token exchange failed.");
    }
    const tokenJson = (await tokenRes.json()) as { id_token?: string };
    if (!tokenJson.id_token) {
      throw new SsoError(401, "OIDC_ID_TOKEN_MISSING", "OIDC provider did not return an id_token.");
    }

    const jwks = createRemoteJWKSet(new URL(discovery.jwks_uri));
    let payload: Record<string, unknown>;
    try {
      const verified = await jwtVerify(tokenJson.id_token, jwks, {
        issuer: discovery.issuer,
        audience: clientId,
      });
      payload = verified.payload as Record<string, unknown>;
    } catch {
      throw new SsoError(401, "OIDC_ID_TOKEN_INVALID", "OIDC ID token verification failed.");
    }

    if (payload.nonce !== stateRow.nonce) {
      throw new SsoError(401, "OIDC_NONCE_MISMATCH", "OIDC ID token nonce mismatch.");
    }

    const sub = typeof payload.sub === "string" ? payload.sub : "";
    if (!sub) {
      throw new SsoError(401, "OIDC_SUBJECT_MISSING", "OIDC ID token missing subject.");
    }

    // Provider-specific email & tenant/domain verification
    let rawEmail = typeof payload.email === "string" ? payload.email.trim() : "";
    let emailVerified = payload.email_verified === true;
    const allowedDomains = (provider.allowed_domains ?? []).map((d) => d.toLowerCase());

    if (input.providerId === "auth.microsoft") {
      const expectedTenant = String(config.tenantId ?? "").trim();
      const tokenTid = typeof payload.tid === "string" ? payload.tid.trim() : "";
      if (!tokenTid || tokenTid.toLowerCase() !== expectedTenant.toLowerCase()) {
        throw new SsoError(403, "SSO_TENANT_MISMATCH", "Microsoft tenant ID does not match.");
      }
      if (!rawEmail && typeof payload.preferred_username === "string") {
        rawEmail = payload.preferred_username.trim();
      }
      // Entra ID v2.0 tokens from a pinned org tenant may omit email_verified
      if (payload.email_verified !== false && rawEmail.includes("@")) {
        emailVerified = true;
      }
    }

    if (!rawEmail || !emailVerified) {
      throw new SsoError(
        403,
        "SSO_EMAIL_UNVERIFIED",
        "SSO provider must supply a verified email address.",
      );
    }
    const emailNorm = rawEmail.toLowerCase();
    const emailDomain = emailNorm.split("@")[1] ?? "";
    const domainAllowed = allowedDomains.length > 0 && allowedDomains.includes(emailDomain);

    if (input.providerId === "auth.google" && allowedDomains.length > 0) {
      const hd = typeof payload.hd === "string" ? payload.hd.trim().toLowerCase() : "";
      if (!hd || !allowedDomains.includes(hd)) {
        throw new SsoError(
          403,
          "SSO_DOMAIN_NOT_ALLOWED",
          "Google Workspace hosted domain does not match allowed domains.",
        );
      }
    }

    const displayName =
      (typeof payload.name === "string" && payload.name.trim()) || rawEmail.split("@")[0] || "User";
    const profileJson = {
      name: displayName,
      email: rawEmail,
      ...(typeof payload.picture === "string" ? { picture: payload.picture } : {}),
    };

    // Priority 1: Authenticated self-link flow
    if (stateRow.link_user_id) {
      await sql`
        SELECT sys.link_user_identity(
          ${newUuidV7()},
          ${stateRow.org_id},
          ${provider.id},
          ${stateRow.link_user_id},
          ${input.providerId},
          ${sub},
          ${rawEmail},
          ${emailVerified},
          ${JSON.stringify(profileJson)}::jsonb
        )
      `.execute(this.db);
      return { kind: "linked", redirectTo: "/settings?sso=linked" };
    }

    // Priority 2: Already-linked identity in this org/provider
    const existingIdentityRes = await sql<{
      identity_id: string;
      user_id: string;
      org_id: string;
      is_active: boolean;
    }>`SELECT * FROM sys.resolve_user_identity(${provider.id}, ${sub})`.execute(this.db);

    let resolvedUserId: UUIDv7 | null = null;
    const existingIdentity = existingIdentityRes.rows[0];
    if (existingIdentity) {
      if (!existingIdentity.is_active) {
        throw new SsoError(403, "USER_DEACTIVATED", "Your account has been deactivated.");
      }
      resolvedUserId = existingIdentity.user_id;
    }

    // Priority 3: Invite-linked SSO onboarding
    if (!resolvedUserId && stateRow.invite_token_hash) {
      // Validate WITHOUT consuming: sys.consume_invite_token is a one-shot
      // destructive UPDATE. Consuming it before the org/email checks (or
      // outside the provisioning tx) permanently locks out the invitee on
      // email mismatch or tx failure. Mirrors acceptInviteToken in
      // user-role.service.ts: non-destructive resolve preview here, consume
      // inside the tx below.
      const resolvedInvRes = await sql<{ org_id: string; email_normalized: string }>`
        SELECT org_id, email_normalized FROM sys.resolve_invite_token(${stateRow.invite_token_hash})
      `.execute(this.db);
      const resolvedInv = resolvedInvRes.rows[0];
      if (!resolvedInv || resolvedInv.org_id !== stateRow.org_id) {
        throw new SsoError(401, "INVITE_INVALID", "Invite token is invalid or expired.");
      }
      if (resolvedInv.email_normalized !== emailNorm) {
        throw new SsoError(
          403,
          "SSO_INVITE_EMAIL_MISMATCH",
          "SSO email address does not match the invited email address.",
        );
      }

      resolvedUserId = await runInOrgTx(this.db, stateRow.org_id, async (tx) => {
        // Consume inside the provisioning tx so the token burn commits
        // atomically with user/membership creation; any failure rolls it back.
        const consumedInvRes = await sql<{
          id: string;
          org_id: string;
          email: string;
          email_normalized: string;
          display_name: string;
          kind: string;
          target_user_id: string | null;
          role_assignments_jsonb: unknown;
        }>`SELECT * FROM sys.consume_invite_token(${stateRow.invite_token_hash})`.execute(tx);
        const invite = consumedInvRes.rows[0];
        if (!invite) {
          throw new SsoError(401, "INVITE_INVALID", "Invite token is invalid or expired.");
        }

        let userId = invite.target_user_id;
        if (!userId) {
          const existingUser = await tx
            .selectFrom("sys.users")
            .select(["id"])
            .where("email_normalized", "=", emailNorm)
            .executeTakeFirst();
          if (existingUser) {
            userId = existingUser.id;
          } else {
            userId = newUuidV7();
            await tx
              .insertInto("sys.users")
              .values({
                id: userId,
                email: rawEmail,
                email_normalized: emailNorm,
                password_hash: null,
                display_name: invite.display_name || displayName,
                locale: "en",
                default_view: "employee",
              })
              .execute();
          }
        }

        let membership = await tx
          .selectFrom("sys.org_memberships")
          .select(["id"])
          .where("org_id", "=", stateRow.org_id)
          .where("user_id", "=", userId)
          .executeTakeFirst();
        if (!membership) {
          const memId = newUuidV7();
          await tx
            .insertInto("sys.org_memberships")
            .values({
              id: memId,
              org_id: stateRow.org_id,
              user_id: userId,
              is_active: true,
            })
            .execute();
          membership = { id: memId };
        }

        const assignments = Array.isArray(invite.role_assignments_jsonb)
          ? (invite.role_assignments_jsonb as Array<{ roleId: string; entityId?: string | null }>)
          : [];
        for (const ra of assignments) {
          await tx
            .insertInto("sys.org_membership_roles")
            .values({
              id: newUuidV7(),
              org_id: stateRow.org_id,
              membership_id: membership.id,
              role_id: ra.roleId,
              entity_id: ra.entityId ?? null,
            })
            .onConflict((oc) => oc.doNothing())
            .execute();
        }
        return userId;
      });
    }

    // Priority 4 & 5: Verified-domain existing-user link OR JIT provisioning
    if (!resolvedUserId && domainAllowed) {
      resolvedUserId = await runInOrgTx(this.db, stateRow.org_id, async (tx) => {
        const existingUser = await tx
          .selectFrom("sys.users")
          .select(["id"])
          .where("email_normalized", "=", emailNorm)
          .executeTakeFirst();

        if (existingUser) {
          const membership = await tx
            .selectFrom("sys.org_memberships")
            .select(["id", "is_active"])
            .where("org_id", "=", stateRow.org_id)
            .where("user_id", "=", existingUser.id)
            .executeTakeFirst();

          if (membership) {
            if (!membership.is_active) {
              throw new SsoError(403, "USER_DEACTIVATED", "Your account has been deactivated.");
            }
            return existingUser.id;
          }
        }

        if (!provider.jit_provisioning || !provider.default_role_id) {
          return null;
        }

        const userId = existingUser?.id ?? newUuidV7();
        if (!existingUser) {
          await tx
            .insertInto("sys.users")
            .values({
              id: userId,
              email: rawEmail,
              email_normalized: emailNorm,
              password_hash: null,
              display_name: displayName,
              locale: "en",
              default_view: "employee",
            })
            .execute();
        }

        const memId = newUuidV7();
        await tx
          .insertInto("sys.org_memberships")
          .values({
            id: memId,
            org_id: stateRow.org_id,
            user_id: userId,
            is_active: true,
          })
          .execute();
        await tx
          .insertInto("sys.org_membership_roles")
          .values({
            id: newUuidV7(),
            org_id: stateRow.org_id,
            membership_id: memId,
            role_id: provider.default_role_id,
            entity_id: null,
          })
          .execute();
        return userId;
      });
    }

    if (!resolvedUserId) {
      throw new SsoError(
        403,
        "ACCOUNT_NOT_LINKED",
        "No linked ZeroERP account found for this SSO identity.",
      );
    }

    // Link / touch sys.user_identities
    await sql`
      SELECT sys.link_user_identity(
        ${newUuidV7()},
        ${stateRow.org_id},
        ${provider.id},
        ${resolvedUserId},
        ${input.providerId},
        ${sub},
        ${rawEmail},
        ${emailVerified},
        ${JSON.stringify(profileJson)}::jsonb
      )
    `.execute(this.db);

    if (stateRow.auth_surface === "jwt_bearer") {
      const exchangeCode = base64UrlEncode(randomBytes(32));
      const expiresAt = new Date(Date.now() + EXCHANGE_CODE_TTL_MS).toISOString();
      await runInOrgTx(this.db, stateRow.org_id, async (tx) => {
        await sql`
          DELETE FROM sys.sso_exchange_codes
          WHERE expires_at < now() - interval '1 hour'
        `.execute(tx);
        await tx
          .insertInto("sys.sso_exchange_codes")
          .values({
            code_hash: sha256Hex(exchangeCode),
            org_id: stateRow.org_id,
            user_id: resolvedUserId,
            expires_at: expiresAt,
          })
          .execute();
      });
      return { kind: "mobile_exchange", exchangeCode };
    }

    const session = await this.authService.createSessionForUser({
      orgId: stateRow.org_id,
      userId: resolvedUserId,
      surface: "web_cookie",
    });

    // Determine default redirect (portal-only users go to /portal if redirect_to was "/")
    let redirectTo = stateRow.redirect_to;
    if (redirectTo === "/") {
      const allPerms = await runInOrgTx(this.db, stateRow.org_id, async (tx) => {
        const rows = await tx
          .selectFrom("sys.org_memberships as m")
          .innerJoin("sys.org_membership_roles as mr", (join) =>
            join.onRef("mr.org_id", "=", "m.org_id").onRef("mr.membership_id", "=", "m.id"),
          )
          .innerJoin("sys.role_permissions as rp", (join) =>
            join.onRef("rp.org_id", "=", "mr.org_id").onRef("rp.role_id", "=", "mr.role_id"),
          )
          .select(["rp.permission"])
          .where("m.org_id", "=", stateRow.org_id)
          .where("m.user_id", "=", resolvedUserId)
          .execute();
        return rows.map((r) => r.permission);
      });
      const hasErpPerm = allPerms.some((p) => !p.endsWith(":own"));
      if (!hasErpPerm && allPerms.length > 0) {
        redirectTo = "/portal";
      }
    }

    return { kind: "web_session", cookieToken: session.cookieToken!, redirectTo };
  }

  async redeemExchangeCode(exchangeCode: string) {
    const consumedRes = await sql<{ org_id: string; user_id: string }>`
      SELECT * FROM sys.consume_sso_exchange_code(${sha256Hex(exchangeCode.trim())})
    `.execute(this.db);
    const row = consumedRes.rows[0];
    if (!row) {
      throw new SsoError(401, "INVALID_EXCHANGE_CODE", "Exchange code is invalid or expired.");
    }

    const session = await this.authService.createSessionForUser({
      orgId: row.org_id,
      userId: row.user_id,
      surface: "jwt_bearer",
    });

    const userRow = await runInOrgTx(this.db, row.org_id, async (tx) =>
      tx
        .selectFrom("sys.users")
        .select(["id", "email", "display_name", "locale", "default_view"])
        .where("id", "=", row.user_id)
        .executeTakeFirstOrThrow(),
    );

    return {
      accessToken: session.accessToken!,
      refreshToken: session.refreshToken!,
      user: {
        id: userRow.id,
        email: userRow.email,
        displayName: userRow.display_name,
        locale: userRow.locale,
        defaultView: userRow.default_view,
      },
    };
  }

  async listUserIdentities(orgId: UUIDv7, userId: UUIDv7) {
    return runInOrgTx(this.db, orgId, async (tx) =>
      tx
        .selectFrom("sys.user_identities")
        .select(["id", "provider_id", "email", "email_verified", "created_at", "last_login_at"])
        .where("org_id", "=", orgId)
        .where("user_id", "=", userId)
        .orderBy("created_at")
        .execute(),
    );
  }

  async unlinkUserIdentity(orgId: UUIDv7, userId: UUIDv7, identityId: UUIDv7) {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const user = await tx
        .selectFrom("sys.users")
        .select(["password_hash"])
        .where("id", "=", userId)
        .executeTakeFirstOrThrow();

      const identities = await tx
        .selectFrom("sys.user_identities")
        .select(["id"])
        .where("org_id", "=", orgId)
        .where("user_id", "=", userId)
        .execute();

      const target = identities.find((i) => i.id === identityId);
      if (!target) {
        throw new SsoError(404, "IDENTITY_NOT_FOUND", "SSO identity not found.");
      }
      if (!user.password_hash && identities.length <= 1) {
        throw new SsoError(
          409,
          "LAST_AUTH_METHOD",
          "Cannot unlink your sole sign-in method when no password is set.",
        );
      }

      await tx
        .deleteFrom("sys.user_identities")
        .where("org_id", "=", orgId)
        .where("user_id", "=", userId)
        .where("id", "=", identityId)
        .execute();
    });
  }
}
