import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx } from "@zeroerp/db";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createApiApp } from "../src/app.ts";
import { AuthService } from "../src/services/auth.service.ts";

const APP_URL =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5432/zeroerp";
const MCP_URL =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5432/zeroerp";
const WORKER_URL =
  process.env.DATABASE_WORKER_URL ??
  "postgres://zeroerp_worker_ro_draft:zeroerp_worker_dev@localhost:5432/zeroerp";

describe("Phase 2E.2 OIDC SSO end-to-end (mock OIDC IdP)", () => {
  const db = createZeroErpDb({ appUrl: APP_URL, mcpUrl: MCP_URL, workerUrl: WORKER_URL });
  const secretsKey = randomBytes(32).toString("hex");
  const orgId = newUuidV7();
  const orgSlug = `sso-e2e-${orgId.slice(-12)}`;
  const aliceDomain = `acme-${orgId.slice(-8)}.example`;
  const aliceEmail = `alice@${aliceDomain}`;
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
    sub: `oidc-sub-alice-${orgId.slice(-8)}`,
    email: aliceEmail,
    email_verified: true,
    name: "Alice SSO",
  };

  let app: ReturnType<typeof createApiApp>["app"];

  beforeAll(async () => {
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

    // Seed org, owner, roles
    await db.db
      .insertInto("sys.orgs")
      .values({ id: orgId, name: "Acme SSO Co", slug: orgSlug })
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
          { org_id: orgId, role_id: ownerRoleId, permission: "roles:manage" },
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
      blobStore: new LocalFsBlobStore("/tmp/zeroerp-test-blobs-sso"),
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
  });

  it("rejects consumer domains and saves encrypted OIDC provider config", async () => {
    const badRes = await app.request("/api/v1/sso/providers/auth.oidc", {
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
        allowedDomains: ["gmail.com"],
        jitProvisioning: true,
        defaultRoleId: memberRoleId,
      }),
    });
    expect(badRes.status).toBe(400);
    const badJson = (await badRes.json()) as { code: string };
    expect(badJson.code).toBe("CONSUMER_DOMAIN_FORBIDDEN");

    const okRes = await app.request("/api/v1/sso/providers/auth.oidc", {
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
        allowedDomains: [aliceDomain],
        jitProvisioning: true,
        defaultRoleId: memberRoleId,
      }),
    });
    expect(okRes.status).toBe(200);

    // Public list by orgSlug exposes provider without secrets
    const pubRes = await app.request(`/api/v1/auth/sso/providers?orgSlug=${orgSlug}`);
    expect(pubRes.status).toBe(200);
    const pubJson = (await pubRes.json()) as { providers: Array<{ providerId: string }> };
    expect(pubJson.providers.some((p) => p.providerId === "auth.oidc")).toBe(true);
  });

  it("completes web_cookie OIDC JIT login, blocks Login CSRF, and rejects password login for SSO-only user", async () => {
    // 1. Start OIDC flow
    const startRes = await app.request(
      `/api/v1/auth/sso/auth.oidc/start?orgSlug=${orgSlug}&surface=web_cookie`,
    );
    expect(startRes.status).toBe(302);
    const authorizeUrl = new URL(startRes.headers.get("location")!);
    const setCookieHeader = startRes.headers.get("set-cookie") ?? "";
    const nonceCookie = setCookieHeader.split(";")[0]!;
    expect(nonceCookie.startsWith("zeroerp_sso_nonce=")).toBe(true);

    // Ask mock IdP to mint an auth code bound to the nonce
    const idpAuthRes = await fetch(authorizeUrl.toString());
    const { code } = (await idpAuthRes.json()) as { code: string };
    const state = authorizeUrl.searchParams.get("state")!;

    // 2. Callback without browser nonce cookie fails (Login CSRF protection)
    const csrfRes = await app.request(
      `/api/v1/auth/sso/auth.oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    );
    expect(csrfRes.status).toBe(302);
    expect(csrfRes.headers.get("location")).toContain("ssoError=sso_csrf_failed");

    // 3. Valid callback with browser nonce cookie succeeds and issues web_cookie
    const cbRes = await app.request(
      `/api/v1/auth/sso/auth.oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: nonceCookie } },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("http://localhost:3000/");
    const sessionCookies = cbRes.headers.getSetCookie();
    const sidCookie = sessionCookies.find((c) => c.startsWith("zeroerp_sid="));
    expect(sidCookie).toBeTruthy();

    // 4. Password login for SSO-only user returns 401 (no crash on NULL password_hash)
    const pwRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: aliceEmail,
        password: "any-password-1234",
        surface: "web_cookie",
      }),
    });
    expect(pwRes.status).toBe(401);

    // 5. Unlinking sole identity when password_hash IS NULL returns 409 LAST_AUTH_METHOD
    const aliceSid = sidCookie!.split(";")[0]!;
    const listRes = await app.request("/api/v1/sso/identities", {
      headers: { Cookie: aliceSid },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: Array<{ id: string }> };
    expect(listJson.items).toHaveLength(1);

    const unlinkRes = await app.request(`/api/v1/sso/identities/${listJson.items[0]!.id}`, {
      method: "DELETE",
      headers: { Cookie: aliceSid, Origin: "http://localhost:3000", "X-ZeroERP-CSRF": "1" },
    });
    expect(unlinkRes.status).toBe(409);
  });

  it("issues single-use mobile exchangeCode and rejects replay", async () => {
    const startRes = await app.request(
      `/api/v1/auth/sso/auth.oidc/start?orgSlug=${orgSlug}&surface=jwt_bearer`,
    );
    expect(startRes.status).toBe(302);
    const authorizeUrl = new URL(startRes.headers.get("location")!);
    const nonceCookie = (startRes.headers.get("set-cookie") ?? "").split(";")[0]!;
    const { code } = (await (await fetch(authorizeUrl.toString())).json()) as { code: string };
    const state = authorizeUrl.searchParams.get("state")!;

    const cbRes = await app.request(
      `/api/v1/auth/sso/auth.oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: nonceCookie } },
    );
    expect(cbRes.status).toBe(302);
    const loc = cbRes.headers.get("location")!;
    expect(loc.startsWith("zeroerp://auth/callback?exchangeCode=")).toBe(true);
    const exchangeCode = new URL(loc).searchParams.get("exchangeCode")!;

    // First redemption succeeds
    const ex1 = await app.request("/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exchangeCode }),
    });
    expect(ex1.status).toBe(200);
    const ex1Json = (await ex1.json()) as { accessToken: string; refreshToken: string };
    expect(ex1Json.accessToken).toBeTruthy();
    expect(ex1Json.refreshToken).toBeTruthy();

    // Replay fails with 401
    const ex2 = await app.request("/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exchangeCode }),
    });
    expect(ex2.status).toBe(401);
  });
});
