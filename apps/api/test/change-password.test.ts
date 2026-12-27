import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, LocalFsBlobStore, runMigrations, sql } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

describe("POST /api/v1/auth/change-password", () => {
  let runtime: ZeroErpRuntime;
  let migratorDb: ReturnType<typeof createZeroErpDb>;
  let app: ReturnType<typeof createApiApp>["app"];
  let authService: NonNullable<ReturnType<typeof createApiApp>["authService"]>;

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const ssoUserId = newUuidV7();
  const email = `pw-change-${userId.slice(-8)}@test.local`;
  const ssoEmail = `sso-only-${ssoUserId.slice(-8)}@test.local`;
  const initialPassword = "InitialPassword#2026";
  const nextPassword = "UpdatedPassword#2026!";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
    });
    const created = createApiApp({ runtime });
    app = created.app;
    authService = created.authService!;

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`pw-org-${orgId.slice(-12)}`}, 'PW Change Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'PW Test Co', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    const roleId = newUuidV7();
    await sql`
      INSERT INTO sys.roles (id, org_id, slug, name, is_system, is_locked)
      VALUES (${roleId}, ${orgId}, 'owner', 'Owner', true, true)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.role_permissions (org_id, role_id, permission)
      VALUES (${orgId}, ${roleId}, '*')
    `.execute(migratorDb.db);

    const passwordHash = await Bun.password.hash(initialPassword, { algorithm: "argon2id" });
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES
        (${userId}, ${email}, ${email}, ${passwordHash}, 'Password User'),
        (${ssoUserId}, ${ssoEmail}, ${ssoEmail}, NULL, 'SSO Only User')
    `.execute(migratorDb.db);

    const mem1 = newUuidV7();
    const mem2 = newUuidV7();
    await sql`
      INSERT INTO sys.org_memberships (id, org_id, user_id, is_active)
      VALUES (${mem1}, ${orgId}, ${userId}, true), (${mem2}, ${orgId}, ${ssoUserId}, true)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id)
      VALUES (${newUuidV7()}, ${orgId}, ${mem1}, ${roleId}, NULL), (${newUuidV7()}, ${orgId}, ${mem2}, ${roleId}, NULL)
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  async function loginCookie(pw: string) {
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: pw, surface: "web_cookie" }),
    });
    const setCookieHeader = res.headers.get("set-cookie") ?? "";
    const cookie = setCookieHeader.split(";")[0] ?? "";
    return { res, cookie };
  }

  test("enforces CSRF, validates current/new password, updates hash, and revokes other sessions", async () => {
    // Open two concurrent cookie sessions
    const sess1 = await loginCookie(initialPassword);
    expect(sess1.res.status).toBe(200);
    const sess2 = await loginCookie(initialPassword);
    expect(sess2.res.status).toBe(200);

    // GET /me exposes hasPassword: true
    const meRes = await app.request("/api/v1/auth/me", {
      headers: { Cookie: sess1.cookie },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { user: { hasPassword: boolean } };
    expect(meBody.user.hasPassword).toBe(true);

    // Missing CSRF header on cookie session -> 403
    const noCsrfRes = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: sess1.cookie },
      body: JSON.stringify({ currentPassword: initialPassword, newPassword: nextPassword }),
    });
    expect(noCsrfRes.status).toBe(403);

    // Wrong current password -> 401
    const wrongRes = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sess1.cookie,
        "X-ZeroERP-CSRF": "1",
      },
      body: JSON.stringify({ currentPassword: "WrongPassword123!", newPassword: nextPassword }),
    });
    expect(wrongRes.status).toBe(401);
    expect(((await wrongRes.json()) as { code: string }).code).toBe("INVALID_CURRENT_PASSWORD");

    // Too short (< 12 chars) -> 400
    const shortRes = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sess1.cookie,
        "X-ZeroERP-CSRF": "1",
      },
      body: JSON.stringify({ currentPassword: initialPassword, newPassword: "short" }),
    });
    expect(shortRes.status).toBe(400);

    // Unchanged password -> 400
    const sameRes = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sess1.cookie,
        "X-ZeroERP-CSRF": "1",
      },
      body: JSON.stringify({ currentPassword: initialPassword, newPassword: initialPassword }),
    });
    expect(sameRes.status).toBe(400);
    expect(((await sameRes.json()) as { code: string }).code).toBe("PASSWORD_UNCHANGED");

    // Valid change succeeds, keeps sess1 alive, revokes sess2
    const okRes = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sess1.cookie,
        "X-ZeroERP-CSRF": "1",
      },
      body: JSON.stringify({ currentPassword: initialPassword, newPassword: nextPassword }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { ok: boolean; revokedOtherSessions: number };
    expect(okBody.ok).toBe(true);
    expect(okBody.revokedOtherSessions).toBe(1);

    // Current session (sess1) still authenticated
    const me1 = await app.request("/api/v1/auth/me", { headers: { Cookie: sess1.cookie } });
    expect(me1.status).toBe(200);

    // Other session (sess2) revoked -> 401
    const me2 = await app.request("/api/v1/auth/me", { headers: { Cookie: sess2.cookie } });
    expect(me2.status).toBe(401);

    // Old password rejected, new password succeeds
    const oldLogin = await loginCookie(initialPassword);
    expect(oldLogin.res.status).toBe(401);
    const newLogin = await loginCookie(nextPassword);
    expect(newLogin.res.status).toBe(200);
  });

  test("rejects password change for SSO-only users with PASSWORD_NOT_SET and reports hasPassword=false", async () => {
    const ssoSess = await authService.createSessionForUser({
      orgId,
      userId: ssoUserId,
      surface: "jwt_bearer",
    });

    const meRes = await app.request("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${ssoSess.accessToken}` },
    });
    expect(meRes.status).toBe(200);
    expect(((await meRes.json()) as { user: { hasPassword: boolean } }).user.hasPassword).toBe(
      false,
    );

    const res = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ssoSess.accessToken}`,
      },
      body: JSON.stringify({ currentPassword: "anyPassword123", newPassword: nextPassword }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("PASSWORD_NOT_SET");
  });
});
