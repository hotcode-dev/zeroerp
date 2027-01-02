import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import { budgetsModule } from "@zeroerp/core";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const APP_DB_URL =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5432/zeroerp";
const MIGRATOR_DB_URL =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5432/zeroerp";

const PUBLIC_ORIGIN = "http://localhost:3000";

async function loginCookie(
  app: ReturnType<typeof createApiApp>["app"],
  email: string,
  password: string,
): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, surface: "web_cookie" }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0]!;
}

describe("Phase 2D.1 — Granular Multi-Role RBAC, Entity Scoping, Invites & Security Guards", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let blobDir: string;
  let app: ReturnType<typeof createApiApp>["app"];

  const suffix = newUuidV7().slice(-10);
  const orgId = newUuidV7();
  const entityA = newUuidV7();
  const entityB = newUuidV7();
  const ownerId = newUuidV7();
  const ownerEmail = `p2d-owner-${suffix}@zeroerp.local`;
  const ownerPassword = "OwnerStrongPassword123!";
  let roleIds: Record<string, string> = {};

  beforeAll(async () => {
    await runMigrations(MIGRATOR_DB_URL);
    blobDir = await mkdtemp(join(tmpdir(), "zeroerp-p2d-"));
    zdb = createZeroErpDb({ appUrl: APP_DB_URL });
    migratorDb = createZeroErpDb({ appUrl: MIGRATOR_DB_URL });

    const pwHash = await Bun.password.hash(ownerPassword, { algorithm: "argon2id" });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`p2d-${suffix}`}, 'Phase2D Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES (${ownerId}, ${ownerEmail}, ${ownerEmail}, ${pwHash}, 'P2D Owner')
    `.execute(migratorDb.db);
    const seeded = await seedOrgMemberWithRole(migratorDb.db, orgId, ownerId, "owner");
    roleIds = seeded.roleIds;

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
      VALUES
        (${entityA}, ${orgId}, 'Entity A Co.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '00000'),
        (${entityB}, ${orgId}, 'Entity B Co.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '00001')
    `.execute(migratorDb.db);

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      modules: [budgetsModule],
    });
    app = createApiApp({
      runtime,
      config: {
        publicOrigin: PUBLIC_ORIGIN,
        jwtSecret: "phase2d-rbac-test-jwt-secret-32chars!",
      },
    }).app;
  });

  afterAll(async () => {
    await zdb.close();
    await migratorDb.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("custom role creation, entity-scoped invite acceptance, entity & permission isolation, and immediate deactivation", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    const csrfHeaders = {
      cookie: ownerCookie,
      origin: PUBLIC_ORIGIN,
      "x-zeroerp-csrf": "1",
      "content-type": "application/json",
    };

    // 1. Owner creates a restricted custom role ("Contacts Reader")
    const createRoleRes = await app.request("/api/v1/roles", {
      method: "POST",
      headers: csrfHeaders,
      body: JSON.stringify({
        slug: "contacts_reader",
        name: "Contacts Reader",
        description: "Can view contacts only",
        permissions: ["contacts:read"],
      }),
    });
    expect(createRoleRes.status).toBe(201);
    const { role: customRole } = (await createRoleRes.json()) as {
      role: { id: string; slug: string; permissions: string[] };
    };
    expect(customRole.permissions).toEqual(["contacts:read"]);

    // 2. Owner invites Alice scoped strictly to Entity A with Contacts Reader
    const aliceEmail = `alice-${suffix}@zeroerp.local`;
    const inviteRes = await app.request("/api/v1/users/invites", {
      method: "POST",
      headers: csrfHeaders,
      body: JSON.stringify({
        email: aliceEmail,
        displayName: "Alice Employee",
        roleAssignments: [{ roleId: customRole.id, entityId: entityA }],
      }),
    });
    expect(inviteRes.status).toBe(201);
    const { token: inviteToken } = (await inviteRes.json()) as { token: string };

    // 3. Public preview works without auth
    const previewRes = await app.request(`/api/v1/auth/invites/${inviteToken}`);
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      email: string;
      kind: string;
      hasExistingUser: boolean;
    };
    expect(preview.email).toBe(aliceEmail);
    expect(preview.kind).toBe("invite");
    expect(preview.hasExistingUser).toBe(false);

    // 4. Alice accepts invite and sets password
    const alicePassword = "AliceSecurePassword123!";
    const acceptRes = await app.request(`/api/v1/auth/invites/${inviteToken}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        password: alicePassword,
        displayName: "Alice Employee",
        surface: "web_cookie",
      }),
    });
    expect(acceptRes.status).toBe(200);
    const aliceCookie = (acceptRes.headers.get("set-cookie") ?? "").split(";")[0]!;

    // Replay of consumed invite token fails with 404
    const replayRes = await app.request(`/api/v1/auth/invites/${inviteToken}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: alicePassword }),
    });
    expect(replayRes.status).toBe(404);

    // 5. Alice /me returns ONLY Entity A (not Entity B) and her exact permissions
    const meRes = await app.request("/api/v1/auth/me", {
      headers: { cookie: aliceCookie },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      user: { id: string };
      entities: Array<{ id: string }>;
      orgPermissions: string[];
      entityPermissions: Record<string, string[]>;
    };
    expect(me.entities.map((e) => e.id)).toEqual([entityA]);
    expect(me.orgPermissions).toEqual([]);
    expect(me.entityPermissions[entityA]).toEqual(["contacts:read"]);

    // 6. Alice can read contacts on Entity A, gets 403 on Entity B, and 403 on ledger/dashboard
    const okContacts = await app.request("/api/v1/contacts", {
      headers: { cookie: aliceCookie, "x-zeroerp-entity-id": entityA },
    });
    expect(okContacts.status).toBe(200);

    const forbiddenEntityB = await app.request("/api/v1/contacts", {
      headers: { cookie: aliceCookie, "x-zeroerp-entity-id": entityB },
    });
    expect(forbiddenEntityB.status).toBe(403);

    const forbiddenDashboard = await app.request("/api/v1/dashboard/summary", {
      headers: { cookie: aliceCookie, "x-zeroerp-entity-id": entityA },
    });
    expect(forbiddenDashboard.status).toBe(403);

    const forbiddenUsers = await app.request("/api/v1/users", {
      headers: { cookie: aliceCookie },
    });
    expect(forbiddenUsers.status).toBe(403);

    // 7. Owner cannot deactivate themselves (last active org-wide owner lockout guard)
    const lockoutRes = await app.request(`/api/v1/users/${ownerId}/status`, {
      method: "PATCH",
      headers: csrfHeaders,
      body: JSON.stringify({ isActive: false }),
    });
    expect(lockoutRes.status).toBe(409);

    // 8. Owner deactivates Alice -> her active cookie session is revoked immediately
    const deactivateRes = await app.request(`/api/v1/users/${me.user.id}/status`, {
      method: "PATCH",
      headers: csrfHeaders,
      body: JSON.stringify({ isActive: false }),
    });
    expect(deactivateRes.status).toBe(200);

    const aliceAfterDeactivate = await app.request("/api/v1/auth/me", {
      headers: { cookie: aliceCookie },
    });
    expect(aliceAfterDeactivate.status).toBe(401);

    // Unused roleIds check to ensure preset owner role exists and is locked
    const lockPatch = await app.request(`/api/v1/roles/${roleIds.owner}`, {
      method: "PATCH",
      headers: csrfHeaders,
      body: JSON.stringify({ name: "Hacked Owner" }),
    });
    expect(lockPatch.status).toBe(403);
  });

  test("shared membership guard: role/status mutations 404 for a user without org membership; replaceUserRoles happy path updates assignments", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    const csrfHeaders = {
      cookie: ownerCookie,
      origin: PUBLIC_ORIGIN,
      "x-zeroerp-csrf": "1",
      "content-type": "application/json",
    };

    // A user row exists but holds NO membership in this org (e.g. membership removed).
    const orphanId = newUuidV7();
    const orphanEmail = `orphan-${suffix}@zeroerp.local`;
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, display_name)
      VALUES (${orphanId}, ${orphanEmail}, ${orphanEmail}, 'Orphan User')
    `.execute(migratorDb.db);

    // The shared guard 404s identically on BOTH mutation endpoints (drift hazard).
    const rolesRes = await app.request(`/api/v1/users/${orphanId}/roles`, {
      method: "PATCH",
      headers: csrfHeaders,
      body: JSON.stringify({ roleAssignments: [] }),
    });
    expect(rolesRes.status).toBe(404);
    expect(await rolesRes.json()).toEqual({
      code: "USER_NOT_FOUND",
      message: "User membership not found.",
    });

    const statusRes = await app.request(`/api/v1/users/${orphanId}/status`, {
      method: "PATCH",
      headers: csrfHeaders,
      body: JSON.stringify({ isActive: false }),
    });
    expect(statusRes.status).toBe(404);
    expect(await statusRes.json()).toEqual({
      code: "USER_NOT_FOUND",
      message: "User membership not found.",
    });

    // Happy path: replacing a seeded member's roles clears them (guard returns membership.id).
    const memberId = newUuidV7();
    const memberEmail = `member-${suffix}@zeroerp.local`;
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, display_name)
      VALUES (${memberId}, ${memberEmail}, ${memberEmail}, 'Seeded Member')
    `.execute(migratorDb.db);
    await seedOrgMemberWithRole(migratorDb.db, orgId, memberId, "member");
    const replaceRes = await app.request(`/api/v1/users/${memberId}/roles`, {
      method: "PATCH",
      headers: csrfHeaders,
      body: JSON.stringify({ roleAssignments: [] }),
    });
    expect(replaceRes.status).toBe(200);

    const usersRes = await app.request("/api/v1/users", { headers: { cookie: ownerCookie } });
    expect(usersRes.status).toBe(200);
    const { items } = (await usersRes.json()) as {
      items: Array<{ userId: string; roleAssignments: unknown[] }>;
    };
    expect(items.find((u) => u.userId === memberId)?.roleAssignments).toEqual([]);
  });
});
