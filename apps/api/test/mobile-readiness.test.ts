import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, LocalFsBlobStore, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const migratorUrl =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5439/zeroerp";
const appUrl =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5439/zeroerp";
const mcpUrl =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5439/zeroerp";

describe("Phase 2B.1 — API Mobile Readiness (CORS, Dual 426, Session Families)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let api: ReturnType<typeof createApiApp>["app"];
  const blobDir = join(tmpdir(), `zeroerp-mobile-2b1-${Date.now()}`);

  const orgId = newUuidV7();
  const suffix = orgId.slice(-12);
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const email = `mobile-${suffix}@zeroerp.test`;
  const password = "mobile-test-password-123";
  const publicOrigin = "https://erp.acme.test";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`mob-${suffix}`}, 'Mobile Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES (${userId}, ${email}, ${email}, ${passwordHash}, 'Mobile Founder')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.org_memberships (id, org_id, user_id, role, allow_accountant_approve)
      VALUES (${newUuidV7()}, ${orgId}, ${userId}, 'owner', true)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, functional_currency, active_pack_id, is_active)
      VALUES (${entityId}, ${orgId}, 'Acme Co., Ltd.', 'thai_co_ltd', 'THB', 'pack.th', true)
    `.execute(migratorDb.db);

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
    });
    const created = createApiApp({
      runtime,
      config: {
        publicOrigin,
        corsAllowedOrigins: [publicOrigin, "capacitor://localhost", "https://localhost"],
        minWebVersion: "0.2.0",
        minNativeVersion: "0.2.0",
        jwtSecret: "phase2b-mobile-test-jwt-secret-32chars!",
      },
    });
    api = created.app;
  });

  afterAll(async () => {
    await sql`DELETE FROM sys.sessions WHERE org_id = ${orgId}`.execute(migratorDb.db);
    await sql`DELETE FROM sys.entities WHERE org_id = ${orgId}`.execute(migratorDb.db);
    await sql`DELETE FROM sys.org_memberships WHERE org_id = ${orgId}`.execute(migratorDb.db);
    await sql`DELETE FROM sys.users WHERE id = ${userId}`.execute(migratorDb.db);
    await sql`DELETE FROM sys.orgs WHERE id = ${orgId}`.execute(migratorDb.db);
    await zdb.close();
    await migratorDb.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  describe("Split Capacitor CORS", () => {
    test("allows capacitor://localhost preflight with credentials=false and Vary: Origin", async () => {
      const res = await api.request("/api/v1/meta/compatibility", {
        method: "OPTIONS",
        headers: {
          Origin: "capacitor://localhost",
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers":
            "Authorization, X-ZeroERP-Entity-Id, X-ZeroERP-Native-Version",
        },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
      expect(res.headers.get("vary")).toContain("Origin");
      const allowedHeaders = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase();
      expect(allowedHeaders).toContain("authorization");
      expect(allowedHeaders).toContain("x-zeroerp-native-version");
    });

    test("allows https://localhost on /runtime-config.json with credentials=false", async () => {
      const res = await api.request("/runtime-config.json", {
        headers: { Origin: "https://localhost" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("https://localhost");
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
      expect(res.headers.get("vary")).toContain("Origin");
    });

    test("allows publicOrigin with credentials=true and Vary: Origin", async () => {
      const res = await api.request("/api/v1/meta/compatibility", {
        headers: { Origin: publicOrigin },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(publicOrigin);
      expect(res.headers.get("access-control-allow-credentials")).toBe("true");
      expect(res.headers.get("vary")).toContain("Origin");
    });

    test("rejects unrecognized origins (no Access-Control-Allow-Origin)", async () => {
      const res = await api.request("/api/v1/meta/compatibility", {
        headers: { Origin: "https://evil.example" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    });

    test("excludes /api/v1/webhooks/* from CORS headers", async () => {
      const res = await api.request("/api/v1/webhooks/telegram", {
        method: "POST",
        headers: { Origin: "capacitor://localhost", "Content-Type": "application/json" },
        body: "{}",
      });
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  describe("Dual Client-Version 426 Guard", () => {
    test("returns 426 upgradeTarget=native when X-ZeroERP-Native-Version is outdated (even if web is current)", async () => {
      const res = await api.request("/api/v1/auth/me", {
        headers: {
          "X-ZeroERP-Native-Version": "0.1.9",
          "X-ZeroERP-Client-Version": "web:0.3.0",
        },
      });
      expect(res.status).toBe(426);
      const body = (await res.json()) as {
        code: string;
        upgradeTarget: string;
        minVersion: string;
      };
      expect(body.code).toBe("CLIENT_UPGRADE_REQUIRED");
      expect(body.upgradeTarget).toBe("native");
      expect(body.minVersion).toBe("0.2.0");
    });

    test("returns 426 upgradeTarget=web when X-ZeroERP-Client-Version web is outdated and native is current", async () => {
      const res = await api.request("/api/v1/auth/me", {
        headers: {
          "X-ZeroERP-Native-Version": "0.2.0",
          "X-ZeroERP-Client-Version": "web:0.1.5",
        },
      });
      expect(res.status).toBe(426);
      const body = (await res.json()) as {
        code: string;
        upgradeTarget: string;
        minVersion: string;
      };
      expect(body.code).toBe("CLIENT_UPGRADE_REQUIRED");
      expect(body.upgradeTarget).toBe("web");
      expect(body.minVersion).toBe("0.2.0");
    });

    test("preserves backwards compatibility with X-ZeroERP-Client-Version: native:<semver>", async () => {
      const res = await api.request("/api/v1/auth/me", {
        headers: { "X-ZeroERP-Client-Version": "native:0.1.0" },
      });
      expect(res.status).toBe(426);
      const body = (await res.json()) as { upgradeTarget: string };
      expect(body.upgradeTarget).toBe("native");
    });

    test("exempts /api/v1/meta/compatibility, /api/v1/health, and /api/ota/* from 426", async () => {
      const outdatedHeaders = {
        "X-ZeroERP-Native-Version": "0.0.1",
        "X-ZeroERP-Client-Version": "web:0.0.1",
      };
      const compatRes = await api.request("/api/v1/meta/compatibility", {
        headers: outdatedHeaders,
      });
      expect(compatRes.status).toBe(200);

      const healthRes = await api.request("/api/v1/health", { headers: outdatedHeaders });
      expect(healthRes.status).toBe(200);

      const otaRes = await api.request("/api/ota/latest", {
        method: "POST",
        headers: outdatedHeaders,
      });
      expect(otaRes.status).not.toBe(426);
    });
  });

  describe("Session Families, 30-Day Mobile TTL & Replay Detection", () => {
    async function login(surface: "jwt_bearer" | "web_cookie") {
      const res = await api.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, surface }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { accessToken?: string; refreshToken?: string };
    }

    test("populates family_id on both web_cookie (14d) and jwt_bearer (30d) logins", async () => {
      await login("web_cookie");
      await login("jwt_bearer");

      const rows = await sql<{
        id: string;
        family_id: string;
        auth_surface: string;
        ttl_days: number;
      }>`
        SELECT
          id,
          family_id,
          auth_surface,
          EXTRACT(EPOCH FROM (expires_at - created_at)) / 86400.0 AS ttl_days
        FROM sys.sessions
        WHERE org_id = ${orgId}
        ORDER BY created_at ASC
      `.execute(migratorDb.db);

      const cookieRow = rows.rows.find((r) => r.auth_surface === "web_cookie");
      const bearerRow = rows.rows.find((r) => r.auth_surface === "jwt_bearer");
      expect(cookieRow).toBeDefined();
      expect(bearerRow).toBeDefined();
      expect(cookieRow!.family_id).toBe(cookieRow!.id);
      expect(bearerRow!.family_id).toBe(bearerRow!.id);
      expect(Number(cookieRow!.ttl_days)).toBeGreaterThan(13);
      expect(Number(cookieRow!.ttl_days)).toBeLessThan(15);
      expect(Number(bearerRow!.ttl_days)).toBeGreaterThan(29);
      expect(Number(bearerRow!.ttl_days)).toBeLessThan(31);
    });

    test("revokes entire family on replay while leaving unrelated device family active", async () => {
      const deviceA = await login("jwt_bearer");
      const deviceB = await login("jwt_bearer");

      // Rotate deviceA: R1 -> R2 -> R3
      const rot1Res = await api.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: deviceA.refreshToken }),
      });
      expect(rot1Res.status).toBe(200);
      const rot1 = (await rot1Res.json()) as { accessToken: string; refreshToken: string };

      const rot2Res = await api.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: rot1.refreshToken }),
      });
      expect(rot2Res.status).toBe(200);
      const rot2 = (await rot2Res.json()) as { accessToken: string; refreshToken: string };

      // Replay R1 (already revoked) -> 401 AND revokes R3
      const replayRes = await api.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: deviceA.refreshToken }),
      });
      expect(replayRes.status).toBe(401);

      // R3 access token and refresh token are now revoked
      const meAfterReplay = await api.request("/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${rot2.accessToken}` },
      });
      expect(meAfterReplay.status).toBe(401);

      const rot3AfterReplay = await api.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: rot2.refreshToken }),
      });
      expect(rot3AfterReplay.status).toBe(401);

      // Device B (different family_id) remains unaffected
      const meDeviceB = await api.request("/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${deviceB.accessToken}` },
      });
      expect(meDeviceB.status).toBe(200);
    });

    test("detects replay on an expired-but-revoked token and revokes active descendant", async () => {
      const s1 = await login("jwt_bearer");
      const rotRes = await api.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: s1.refreshToken }),
      });
      expect(rotRes.status).toBe(200);
      const s2 = (await rotRes.json()) as { accessToken: string; refreshToken: string };

      // Backdate expires_at on the already-revoked s1 row so it is both revoked AND expired
      await sql`
        UPDATE sys.sessions
        SET expires_at = now() - interval '2 days'
        WHERE org_id = ${orgId}
          AND revoked_at IS NOT NULL
      `.execute(migratorDb.db);

      const replayRes = await api.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: s1.refreshToken }),
      });
      expect(replayRes.status).toBe(401);

      // Active descendant s2 must be revoked
      const meS2 = await api.request("/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${s2.accessToken}` },
      });
      expect(meS2.status).toBe(401);
    });

    test("explicit logout revokes the session family", async () => {
      const s1 = await login("jwt_bearer");
      const logoutRes = await api.request("/api/v1/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${s1.accessToken}` },
      });
      expect(logoutRes.status).toBe(200);

      const meRes = await api.request("/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${s1.accessToken}` },
      });
      expect(meRes.status).toBe(401);

      const refreshRes = await api.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: s1.refreshToken }),
      });
      expect(refreshRes.status).toBe(401);
    });
  });
});
