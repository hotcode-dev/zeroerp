import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createApiApp } from "../src/app.ts";
import { AuthService } from "../src/services/auth.service.ts";

// Regression tests for zf-hdz-9cdf0593: the SSO invite token must NOT be
// consumed (sys.consume_invite_token) before validation or outside the
// provisioning transaction — otherwise an email mismatch or a tx failure
// burns the one-shot token and permanently locks out the invitee.
const APP_URL = process.env.DATABASE_URL ?? "postgres://zeroerp_app:***@localhost:5432/zeroerp";
const MCP_URL =
  process.env.DATABASE_MCP_URL ?? "postgres://zeroerp_mcp_ro_draft:***@localhost:5432/zeroerp";
const WORKER_URL =
  process.env.DATABASE_WORKER_URL ??
  "postgres://zeroerp_worker_ro_draft:***@localhost:5432/zeroerp";
const MIGRATOR_URL =
  process.env.DATABASE_MIGRATOR_URL ?? "postgres://zeroerp_migrator:***@localhost:5432/zeroerp";

describe("SSO invite token consumption is atomic with provisioning", () => {
  const db = createZeroErpDb({ appUrl: APP_URL, mcpUrl: MCP_URL, workerUrl: WORKER_URL });
  let migratorDb: ZeroErpDb;
  const secretsKey = randomBytes(32).toString("hex");
  const orgId = newUuidV7();
  const suffix = orgId.slice(-8);
  const orgSlug = `sso-inv-${suffix}`;
  const invitedEmail = `invitee-${suffix}@invited.example`;
  const invitedEmail2 = `invitee2-${suffix}@invited.example`;
  const wrongEmail = `wrong-${suffix}@other.example`;
  const ownerId = newUuidV7();
  const ownerRoleId = newUuidV7();
  const memberRoleId = newUuidV7();

  let ownerCookie = "";
  let mockIdpServer: ReturnType<typeof Bun.serve> | null = null;
  let mockIssuerUrl = "";
  const nextClaims: {
    sub: string;
    email: string;
    email_verified: boolean;
    name: string;
    nonce?: string;
  } = {
    sub: `oidc-sub-${suffix}`,
    email: invitedEmail,
    email_verified: true,
    name: "Invitee SSO",
  };

  let app: ReturnType<typeof createApiApp>["app"];

  beforeAll(async () => {
    await runMigrations(MIGRATOR_URL);
    migratorDb = createZeroErpDb({ appUrl: MIGRATOR_URL });

    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = "mock-key-1";
    publicJwk.alg = "RS256";
    publicJwk.use = "sig";

    const codeToNonce = new Map<string, string>();

    mockIdpServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        const origin = `http://127.0.0.1:${mockIdpServer!.port}`;
        if (url.pathname === "/.well-known/openid-configuration") {
          return Response.json({
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            jwks_uri: `${origin}/.well-known/jwks.json`,
          });
        }
        if (url.pathname === "/.well-known/jwks.json") {
          return Response.json({ keys: [publicJwk] });
        }
        if (url.pathname === "/authorize") {
          const nonce = url.searchParams.get("nonce") ?? "";
          const code = `mock-code-${randomBytes(8).toString("hex")}`;
          codeToNonce.set(code, nonce);
          return Response.json({ code });
        }
        if (url.pathname === "/token" && req.method === "POST") {
          const form = new URLSearchParams(await req.text());
          const code = form.get("code") ?? "";
          const nonce = nextClaims.nonce ?? codeToNonce.get(code) ?? "";
          const idToken = await new SignJWT({
            email: nextClaims.email,
            email_verified: nextClaims.email_verified,
            name: nextClaims.name,
            nonce,
          })
            .setProtectedHeader({ alg: "RS256", kid: "mock-key-1" })
            .setIssuer(origin)
            .setSubject(nextClaims.sub)
            .setAudience("mock-oidc-client")
            .setIssuedAt()
            .setExpirationTime("5m")
            .sign(privateKey);
          return Response.json({
            access_token: "mock-access",
            token_type: "Bearer",
            id_token: idToken,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    mockIssuerUrl = `http://127.0.0.1:${mockIdpServer.port}`;

    // Seed org, owner, roles (mirrors phase2e-sso.test.ts)
    await db.db
      .insertInto("sys.orgs")
      .values({ id: orgId, name: "Acme SSO Invite Co", slug: orgSlug })
      .execute();

    const pwHash = await Bun.password.hash("owner-super-secure-pw-123");
    await db.db
      .insertInto("sys.users")
      .values({
        id: ownerId,
        email: `owner@${orgSlug}.example`,
        email_normalized: `owner@${orgSlug}.example`,
        password_hash: pwHash,
        display_name: "Owner",
        locale: "en",
        default_view: "founder",
      })
      .execute();

    await runInOrgTx(db.db, orgId, async (tx) => {
      await tx
        .insertInto("sys.roles")
        .values([
          {
            id: ownerRoleId,
            org_id: orgId,
            slug: "owner",
            name: "Owner",
            description: "Owner",
            is_system: true,
            is_locked: true,
          },
          {
            id: memberRoleId,
            org_id: orgId,
            slug: "member",
            name: "Member",
            description: "Member",
            is_system: true,
            is_locked: false,
          },
        ])
        .execute();

      await tx
        .insertInto("sys.role_permissions")
        .values([
          { org_id: orgId, role_id: ownerRoleId, permission: "users:manage" },
          { org_id: orgId, role_id: memberRoleId, permission: "drafts:read" },
        ])
        .execute();

      const memId = newUuidV7();
      await tx
        .insertInto("sys.org_memberships")
        .values({ id: memId, org_id: orgId, user_id: ownerId, is_active: true })
        .execute();
      await tx
        .insertInto("sys.org_membership_roles")
        .values({
          id: newUuidV7(),
          org_id: orgId,
          membership_id: memId,
          role_id: ownerRoleId,
          entity_id: null,
        })
        .execute();
    });

    const runtime = createZeroErpRuntime({
      db,
      blobStore: new LocalFsBlobStore(`/tmp/zeroerp-test-blobs-sso-invite-${suffix}`),
    });
    ({ app } = createApiApp({
      runtime,
      config: {
        publicOrigin: "http://localhost:3000",
        cookieName: "zeroerp_sid",
        cookieSecure: false,
        secretsKey,
      },
    }));

    const authSvc = new AuthService(db.db, {
      jwtSecret: "dev-only-jwt-secret-change-in-production",
      cookieName: "zeroerp_sid",
      cookieSecure: false,
    });
    const session = await authSvc.createSessionForUser({
      orgId,
      userId: ownerId,
      surface: "web_cookie",
    });
    ownerCookie = `zeroerp_sid=${session.cookieToken}`;
  });

  afterAll(async () => {
    mockIdpServer?.stop(true);
    await db.close();
    await migratorDb?.close();
  });

  // ---- helpers ----------------------------------------------------------------

  function insertInvite(rawToken: string, email: string, roleAssignments: unknown[]) {
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    return sql`
      INSERT INTO sys.user_invites (
        id, org_id, email, email_normalized, display_name, kind, token_hash,
        target_user_id, role_assignments_jsonb, created_by_user_id, expires_at
      ) VALUES (
        ${newUuidV7()}, ${orgId}, ${email}, ${email}, ${`Invitee ${suffix}`}, 'invite',
        ${tokenHash}, NULL, ${JSON.stringify(roleAssignments)}::jsonb, ${ownerId},
        now() + interval '1 hour'
      )
    `.execute(migratorDb.db);
  }

  async function consumedAt(tokenHash: string): Promise<string | null> {
    const res = await sql<{ consumed_at: string | null }>`
      SELECT consumed_at FROM sys.user_invites WHERE token_hash = ${tokenHash}
    `.execute(migratorDb.db);
    return res.rows[0]?.consumed_at ?? null;
  }

  async function userCountFor(email: string): Promise<number> {
    const res = await sql<{ n: string }>`
      SELECT count(*)::text AS n FROM sys.users WHERE email_normalized = ${email}
    `.execute(migratorDb.db);
    return Number(res.rows[0]?.n ?? "0");
  }

  async function membershipActiveFor(email: string): Promise<boolean> {
    const res = await sql<{ is_active: boolean }>`
      SELECT m.is_active
      FROM sys.org_memberships m
      JOIN sys.users u ON u.id = m.user_id
      WHERE u.email_normalized = ${email}
    `.execute(migratorDb.db);
    return res.rows[0]?.is_active === true;
  }

  async function startInviteFlow(rawToken: string) {
    const res = await app.request("/api/v1/auth/sso/auth.oidc/invite-start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inviteToken: rawToken, surface: "web_cookie" }),
    });
    expect(res.status).toBe(200);
    const { authorizeUrl } = (await res.json()) as { authorizeUrl: string };
    const nonceCookie = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(nonceCookie.startsWith("zeroerp_sso_nonce=")).toBe(true);
    return { authorizeUrl, nonceCookie };
  }

  async function completeCallback(authorizeUrl: string, nonceCookie: string) {
    const idpRes = await fetch(authorizeUrl);
    const { code } = (await idpRes.json()) as { code: string };
    const state = new URL(authorizeUrl).searchParams.get("state")!;
    return app.request(
      `/api/v1/auth/sso/auth.oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: nonceCookie } },
    );
  }

  // ---- tests ------------------------------------------------------------------

  it("configures the OIDC provider for the invite org", async () => {
    const res = await app.request("/api/v1/sso/providers/auth.oidc", {
      method: "PUT",
      headers: {
        Cookie: ownerCookie,
        Origin: "http://localhost:3000",
        "X-ZeroERP-CSRF": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        displayName: "Corp OIDC",
        enabled: true,
        config: { clientId: "mock-oidc-client", issuerUrl: mockIssuerUrl },
        clientSecret: "mock-client-secret",
        allowedDomains: ["invited.example"],
        jitProvisioning: false,
        defaultRoleId: memberRoleId,
      }),
    });
    expect(res.status).toBe(200);
  });

  it("does not consume the invite token on SSO email mismatch; the rightful invitee can still complete login", async () => {
    // 1. Seed a one-shot invite for invitedEmail.
    const rawToken = randomBytes(24).toString("hex");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    await insertInvite(rawToken, invitedEmail, []);
    expect(await consumedAt(tokenHash)).toBeNull();

    // 2. IdP returns a DIFFERENT (but verified) email -> must 403-redirect with
    //    SSO_INVITE_EMAIL_MISMATCH and leave the token unconsumed.
    nextClaims.email = wrongEmail;
    nextClaims.sub = `oidc-sub-wrong-${suffix}`;
    const mismatchFlow = await startInviteFlow(rawToken);
    const mismatch = await completeCallback(mismatchFlow.authorizeUrl, mismatchFlow.nonceCookie);
    expect(mismatch.status).toBe(302);
    expect(mismatch.headers.get("location")).toContain("ssoError=sso_invite_email_mismatch");

    // Core regression assertion: token NOT burned by the failed attempt.
    expect(await consumedAt(tokenHash)).toBeNull();
    expect(await userCountFor(invitedEmail)).toBe(0);

    // 3. Retry with the invited email: the same token still works end-to-end.
    nextClaims.email = invitedEmail;
    nextClaims.sub = `oidc-sub-invitee-${suffix}`;
    const { authorizeUrl, nonceCookie } = await startInviteFlow(rawToken);
    const ok = await completeCallback(authorizeUrl, nonceCookie);
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).not.toContain("ssoError");

    // Token consumed exactly on the successful attempt; user + membership created.
    expect(await consumedAt(tokenHash)).not.toBeNull();
    expect(await userCountFor(invitedEmail)).toBe(1);
    expect(await membershipActiveFor(invitedEmail)).toBe(true);
  });

  it("rolls back invite consumption when the provisioning transaction fails", async () => {
    // 1. Invite whose role assignment references a non-existent role -> the
    //    org_membership_roles insert violates the FK and aborts the tx.
    const rawToken = randomBytes(24).toString("hex");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    await insertInvite(rawToken, invitedEmail2, [{ roleId: newUuidV7() }]);

    // 2. Callback with the matching email: provisioning tx fails (FK violation),
    //    the route redirects with the generic sso_failed error.
    nextClaims.email = invitedEmail2;
    nextClaims.sub = `oidc-sub-invitee2-${suffix}`;
    const { authorizeUrl, nonceCookie } = await startInviteFlow(rawToken);
    const failed = await completeCallback(authorizeUrl, nonceCookie);
    expect(failed.status).toBe(302);
    expect(failed.headers.get("location")).toContain("ssoError=sso_failed");

    // Core regression assertion: the tx failure rolled the consumption back —
    // the token is still usable (old behavior burned it outside the tx).
    expect(await consumedAt(tokenHash)).toBeNull();
    expect(await userCountFor(invitedEmail2)).toBe(0);
    expect(await membershipActiveFor(invitedEmail2)).toBe(false);

    // 3. A fresh attempt with a VALID role assignment still succeeds with the
    //    same (unburned) token: revoke the broken assignments first.
    await sql`
      UPDATE sys.user_invites
      SET role_assignments_jsonb = ${JSON.stringify([{ roleId: memberRoleId }])}::jsonb
      WHERE token_hash = ${tokenHash}
    `.execute(migratorDb.db);
    const { authorizeUrl: retryUrl, nonceCookie: retryNonce } = await startInviteFlow(rawToken);
    const retry = await completeCallback(retryUrl, retryNonce);
    expect(retry.status).toBe(302);
    expect(retry.headers.get("location")).not.toContain("ssoError");
    expect(await consumedAt(tokenHash)).not.toBeNull();
    expect(await userCountFor(invitedEmail2)).toBe(1);
    expect(await membershipActiveFor(invitedEmail2)).toBe(true);
  });
});
