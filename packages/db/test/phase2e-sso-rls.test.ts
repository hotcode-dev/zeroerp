import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runInOrgTx, sql } from "../src/index.ts";

const APP_URL =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5432/zeroerp";
const MCP_URL =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5432/zeroerp";

describe("Phase 2E.2 SSO migration 0010 RLS & least-privilege GRANTs", () => {
  const db = createZeroErpDb({
    appUrl: APP_URL,
    mcpUrl: MCP_URL,
    workerUrl:
      process.env.DATABASE_WORKER_URL ??
      "postgres://zeroerp_worker_ro_draft:zeroerp_worker_dev@localhost:5432/zeroerp",
  });

  const orgA = newUuidV7();
  const orgB = newUuidV7();
  const roleA = newUuidV7();
  const providerA = newUuidV7();

  beforeAll(async () => {
    await db.db
      .insertInto("sys.orgs")
      .values([
        { id: orgA, name: "SSO RLS Org A", slug: `sso-rls-a-${orgA.slice(-12)}` },
        { id: orgB, name: "SSO RLS Org B", slug: `sso-rls-b-${orgB.slice(-12)}` },
      ])
      .execute();

    await runInOrgTx(db.db, orgA, async (tx) => {
      await tx
        .insertInto("sys.roles")
        .values({
          id: roleA,
          org_id: orgA,
          slug: "sso-default",
          name: "SSO Default",
          description: "Test role",
          is_system: false,
          is_locked: false,
        })
        .execute();

      await tx
        .insertInto("sys.org_sso_providers")
        .values({
          id: providerA,
          org_id: orgA,
          provider_id: "auth.google",
          protocol: "oidc",
          display_name: "Google A",
          enabled: true,
          config_jsonb: { clientId: "cid-a" },
          allowed_domains: ["orga.example"],
          jit_provisioning: false,
          default_role_id: roleA,
        })
        .execute();
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("enforces FORCE RLS on sys.org_sso_providers across orgs", async () => {
    const rowsA = await runInOrgTx(db.db, orgA, async (tx) =>
      tx.selectFrom("sys.org_sso_providers").select(["id"]).execute(),
    );
    const rowsB = await runInOrgTx(db.db, orgB, async (tx) =>
      tx.selectFrom("sys.org_sso_providers").select(["id"]).execute(),
    );
    expect(rowsA.some((r) => r.id === providerA)).toBe(true);
    expect(rowsB.some((r) => r.id === providerA)).toBe(false);
  });

  it("sets default_role_id to NULL (not org_id) when referenced role is deleted (PG 15+)", async () => {
    await runInOrgTx(db.db, orgA, async (tx) => {
      await tx.deleteFrom("sys.roles").where("id", "=", roleA).execute();
      const row = await tx
        .selectFrom("sys.org_sso_providers")
        .select(["org_id", "default_role_id"])
        .where("id", "=", providerA)
        .executeTakeFirstOrThrow();
      expect(row.org_id).toBe(orgA);
      expect(row.default_role_id).toBeNull();
    });
  });

  it("denies zeroerp_mcp_ro_draft access to all four SSO tables", async () => {
    for (const table of [
      "sys.org_sso_providers",
      "sys.user_identities",
      "sys.sso_auth_states",
      "sys.sso_exchange_codes",
    ]) {
      let failed = false;
      try {
        await sql.raw(`SELECT 1 FROM ${table} LIMIT 1`).execute(db.mcpDb!);
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    }
  });
});
