import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, type DbTx, runInOrgTx, runMigrations, type ZeroErpDb } from "@zeroerp/db";
import {
  insertMembershipRole,
  insertOrgMembership,
  insertProvisionedUser,
} from "../src/services/provisioning.ts";

// Field-level regression tests for the provisioning triad helpers (Rung-2
// dedupe of the sys.users + sys.org_memberships + sys.org_membership_roles
// insert blocks shared by sso.service.ts x2 and user-role.service.ts x1).
// Asserts the produced DB rows so the single-sourced field shapes —
// locale/default_view literals, is_active, password_hash nullability,
// entity_id scoping, ON CONFLICT modes — cannot drift silently.

const APP_URL =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5432/zeroerp";
const MIGRATOR_URL =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5432/zeroerp";

describe("provisioning triad helpers", () => {
  const db = createZeroErpDb({ appUrl: APP_URL });
  let migratorDb: ZeroErpDb;
  const orgId = newUuidV7();
  const orgSlug = `prov-triad-${orgId.slice(-12)}`;
  const roleId = newUuidV7();
  const entityId = newUuidV7();
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await runMigrations(MIGRATOR_URL);
    migratorDb = createZeroErpDb({ appUrl: MIGRATOR_URL });

    // Fixtures: org (no RLS), then role + entity inside an org tx.
    await db.db
      .insertInto("sys.orgs")
      .values({ id: orgId, name: "Provisioning Triad Co", slug: orgSlug })
      .execute();
    await runInOrgTx(db.db, orgId, async (tx) => {
      await tx
        .insertInto("sys.roles")
        .values({
          id: roleId,
          org_id: orgId,
          slug: "member",
          name: "Member",
          description: "Member",
          is_system: true,
          is_locked: false,
        })
        .execute();
      await tx
        .insertInto("sys.entities")
        .values({
          id: entityId,
          org_id: orgId,
          legal_name: "Triad Entity",
          legal_type: "thai_co_ltd",
          active_pack_id: "pack.th",
        })
        .execute();
    });
  });

  afterAll(async () => {
    // Keep the shared dev DB lean: remove fixtures (migrator bypasses RLS).
    if (migratorDb) {
      await migratorDb.db
        .deleteFrom("sys.org_membership_roles")
        .where("org_id", "=", orgId)
        .execute();
      await migratorDb.db.deleteFrom("sys.roles").where("org_id", "=", orgId).execute();
      await migratorDb.db.deleteFrom("sys.org_memberships").where("org_id", "=", orgId).execute();
      await migratorDb.db.deleteFrom("sys.entities").where("org_id", "=", orgId).execute();
      await migratorDb.db.deleteFrom("sys.users").where("id", "in", createdUserIds).execute();
      await migratorDb.db.deleteFrom("sys.orgs").where("id", "=", orgId).execute();
      await migratorDb.close();
    }
    await db.close();
  });

  // Each test provisions its own user inside a single org tx (UNIQUE
  // (org_id, user_id) on memberships is never hit across tests).
  async function withFreshUser(fn: (tx: DbTx, userId: string) => Promise<void>) {
    const userId = newUuidV7();
    createdUserIds.push(userId);
    const email = `u-${userId.slice(-10)}@${orgSlug}.example`;
    await runInOrgTx(db.db, orgId, async (tx) => {
      await insertProvisionedUser(tx, {
        userId,
        email,
        emailNormalized: email,
        passwordHash: null,
        displayName: `User ${userId.slice(-6)}`,
      });
      await fn(tx, userId);
    });
  }

  async function roleRowCount(tx: DbTx, membershipId: string): Promise<number> {
    const rows = await tx
      .selectFrom("sys.org_membership_roles")
      .select(["id"])
      .where("membership_id", "=", membershipId)
      .execute();
    return rows.length;
  }

  it("insertProvisionedUser writes the SSO-style row: null password, en/employee defaults", async () => {
    const userId = newUuidV7();
    createdUserIds.push(userId);
    await runInOrgTx(db.db, orgId, async (tx) => {
      await insertProvisionedUser(tx, {
        userId,
        email: `Invitee SSO@${orgSlug}.EXAMPLE`,
        emailNormalized: `invitee-sso@${orgSlug}.example`,
        passwordHash: null,
        displayName: "Invitee SSO",
      });
    });
    const row = await db.db
      .selectFrom("sys.users")
      .selectAll()
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    expect(row.id).toBe(userId);
    expect(row.email).toBe(`Invitee SSO@${orgSlug}.EXAMPLE`);
    expect(row.email_normalized).toBe(`invitee-sso@${orgSlug}.example`);
    expect(row.password_hash).toBeNull();
    expect(row.display_name).toBe("Invitee SSO");
    expect(row.locale).toBe("en");
    expect(row.default_view).toBe("employee");
  });

  it("insertProvisionedUser stores a provided password hash verbatim (invite self-join)", async () => {
    const userId = newUuidV7();
    createdUserIds.push(userId);
    const hash = await Bun.password.hash("triad-joiner-pw-123", { algorithm: "argon2id" });
    await runInOrgTx(db.db, orgId, async (tx) => {
      await insertProvisionedUser(tx, {
        userId,
        email: `joiner@${orgSlug}.example`,
        emailNormalized: `joiner@${orgSlug}.example`,
        passwordHash: hash,
        displayName: "Joiner",
      });
    });
    const row = await db.db
      .selectFrom("sys.users")
      .selectAll()
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    expect(row.password_hash).toBe(hash);
    expect(row.display_name).toBe("Joiner");
    expect(row.locale).toBe("en");
    expect(row.default_view).toBe("employee");
  });

  it("insertOrgMembership inserts an active membership and returns its generated id", async () => {
    await withFreshUser(async (tx, userId) => {
      const membershipId = await insertOrgMembership(tx, { orgId, userId });
      const row = await tx
        .selectFrom("sys.org_memberships")
        .selectAll()
        .where("id", "=", membershipId)
        .executeTakeFirstOrThrow();
      expect(row.org_id).toBe(orgId);
      expect(row.user_id).toBe(userId);
      expect(row.is_active).toBe(true);
    });
  });

  it("insertOrgMembership honors a caller-provided membership id", async () => {
    await withFreshUser(async (tx, userId) => {
      const membershipId = newUuidV7();
      const returned = await insertOrgMembership(tx, { orgId, userId, membershipId });
      expect(returned).toBe(membershipId);
      const row = await tx
        .selectFrom("sys.org_memberships")
        .selectAll()
        .where("id", "=", membershipId)
        .executeTakeFirstOrThrow();
      expect(row.user_id).toBe(userId);
      expect(row.is_active).toBe(true);
    });
  });

  it("insertMembershipRole writes the org-wide (null entity) assignment row", async () => {
    await withFreshUser(async (tx, userId) => {
      const membershipId = await insertOrgMembership(tx, { orgId, userId });
      await insertMembershipRole(tx, {
        orgId,
        membershipId,
        roleId,
        entityId: null,
      });
      const row = await tx
        .selectFrom("sys.org_membership_roles")
        .selectAll()
        .where("membership_id", "=", membershipId)
        .executeTakeFirstOrThrow();
      expect(row.org_id).toBe(orgId);
      expect(row.membership_id).toBe(membershipId);
      expect(row.role_id).toBe(roleId);
      expect(row.entity_id).toBeNull();
    });
  });

  it("insertMembershipRole stores a non-null entity_id (entity-scoped assignment)", async () => {
    await withFreshUser(async (tx, userId) => {
      const membershipId = await insertOrgMembership(tx, { orgId, userId });
      await insertMembershipRole(tx, {
        orgId,
        membershipId,
        roleId,
        entityId,
      });
      const row = await tx
        .selectFrom("sys.org_membership_roles")
        .selectAll()
        .where("membership_id", "=", membershipId)
        .executeTakeFirstOrThrow();
      expect(row.entity_id).toBe(entityId);
    });
  });

  it('insertMembershipRole onConflict "doNothing" skips a duplicate assignment', async () => {
    await withFreshUser(async (tx, userId) => {
      const membershipId = await insertOrgMembership(tx, { orgId, userId });
      const dup = { orgId, membershipId, roleId, entityId: null, onConflict: "doNothing" as const };
      await insertMembershipRole(tx, dup);
      await insertMembershipRole(tx, dup);
      expect(await roleRowCount(tx, membershipId)).toBe(1);
    });
  });

  it('insertMembershipRole onConflict "columns" skips a duplicate assignment', async () => {
    await withFreshUser(async (tx, userId) => {
      const membershipId = await insertOrgMembership(tx, { orgId, userId });
      const dup = { orgId, membershipId, roleId, entityId: null, onConflict: "columns" as const };
      await insertMembershipRole(tx, dup);
      await insertMembershipRole(tx, dup);
      expect(await roleRowCount(tx, membershipId)).toBe(1);
    });
  });

  it("insertMembershipRole without onConflict rejects a duplicate assignment (JIT path)", async () => {
    // Phase A: provision user + membership + one role assignment (commits).
    const userId = newUuidV7();
    createdUserIds.push(userId);
    const email = `u-${userId.slice(-10)}@${orgSlug}.example`;
    let membershipId = "";
    await runInOrgTx(db.db, orgId, async (tx) => {
      await insertProvisionedUser(tx, {
        userId,
        email,
        emailNormalized: email,
        passwordHash: null,
        displayName: "Dup Tester",
      });
      membershipId = await insertOrgMembership(tx, { orgId, userId });
      await insertMembershipRole(tx, { orgId, membershipId, roleId, entityId: null });
    });

    // Phase B: a second plain insert of the same assignment must reject (the
    // JIT path has no conflict handling); the failed tx rolls back by itself.
    let threw = false;
    try {
      await runInOrgTx(db.db, orgId, async (tx) => {
        await insertMembershipRole(tx, { orgId, membershipId, roleId, entityId: null });
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);

    // Phase C: the committed row count is unchanged (fresh tx — RLS-scoped).
    const count = await runInOrgTx(db.db, orgId, (tx) => roleRowCount(tx, membershipId));
    expect(count).toBe(1);
  });
});
