import { newUuidV7, PRESET_ROLE_DEFINITIONS } from "@zeroerp/contracts";
import type pg from "pg";
import type { ZeroErpKysely } from "./client.ts";

/**
 * Idempotently seeds the four built-in preset roles (`owner`, `admin`, `accountant`, `member`)
 * and their default permission grants for an organization using a `pg.Client` (migrator/bootstrap).
 * Returns a map of `roleSlug -> roleId`.
 */
export async function seedDefaultOrgRoles(
  client: pg.Client,
  orgId: string,
): Promise<Record<string, string>> {
  const roleIds: Record<string, string> = {};

  for (const preset of PRESET_ROLE_DEFINITIONS) {
    const candidateId = newUuidV7();
    await client.query(
      `INSERT INTO sys.roles (id, org_id, slug, name, description, is_system, is_locked)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (org_id, slug) DO NOTHING`,
      [
        candidateId,
        orgId,
        preset.slug,
        preset.name,
        preset.description,
        preset.isSystem,
        preset.isLocked,
      ],
    );

    const existing = await client.query<{ id: string }>(
      "SELECT id FROM sys.roles WHERE org_id = $1 AND slug = $2",
      [orgId, preset.slug],
    );
    const roleId = existing.rows[0]!.id;
    roleIds[preset.slug] = roleId;

    for (const permission of preset.permissions) {
      await client.query(
        `INSERT INTO sys.role_permissions (org_id, role_id, permission)
         VALUES ($1, $2, $3)
         ON CONFLICT (role_id, permission) DO NOTHING`,
        [orgId, roleId, permission],
      );
    }
  }

  return roleIds;
}

/**
 * Kysely helper (for migrator-role tests & fixtures) that idempotently seeds default preset roles
 * for `orgId`, creates a `sys.org_memberships` row for `userId`, and attaches `roleSlug`
 * (org-wide if `entityId` is null/omitted).
 */
export async function seedOrgMemberWithRole(
  db: ZeroErpKysely,
  orgId: string,
  userId: string,
  roleSlug: "owner" | "admin" | "accountant" | "member" = "owner",
  entityId: string | null = null,
): Promise<{ membershipId: string; roleIds: Record<string, string> }> {
  const roleIds: Record<string, string> = {};

  for (const preset of PRESET_ROLE_DEFINITIONS) {
    await db
      .insertInto("sys.roles")
      .values({
        id: newUuidV7(),
        org_id: orgId,
        slug: preset.slug,
        name: preset.name,
        description: preset.description,
        is_system: preset.isSystem,
        is_locked: preset.isLocked,
      })
      .onConflict((oc) => oc.columns(["org_id", "slug"]).doNothing())
      .execute();

    const row = await db
      .selectFrom("sys.roles")
      .select(["id"])
      .where("org_id", "=", orgId)
      .where("slug", "=", preset.slug)
      .executeTakeFirstOrThrow();
    roleIds[preset.slug] = row.id;

    for (const permission of preset.permissions) {
      await db
        .insertInto("sys.role_permissions")
        .values({ org_id: orgId, role_id: row.id, permission })
        .onConflict((oc) => oc.columns(["role_id", "permission"]).doNothing())
        .execute();
    }
  }

  await db
    .insertInto("sys.org_memberships")
    .values({ id: newUuidV7(), org_id: orgId, user_id: userId, is_active: true })
    .onConflict((oc) => oc.columns(["org_id", "user_id"]).doNothing())
    .execute();

  const mem = await db
    .selectFrom("sys.org_memberships")
    .select(["id"])
    .where("org_id", "=", orgId)
    .where("user_id", "=", userId)
    .executeTakeFirstOrThrow();

  await db
    .insertInto("sys.org_membership_roles")
    .values({
      id: newUuidV7(),
      org_id: orgId,
      membership_id: mem.id,
      role_id: roleIds[roleSlug]!,
      entity_id: entityId,
    })
    .onConflict((oc) => oc.columns(["org_id", "membership_id", "role_id", "entity_id"]).doNothing())
    .execute();

  return { membershipId: mem.id, roleIds };
}
