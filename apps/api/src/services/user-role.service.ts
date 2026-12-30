import {
  CORE_PERMISSIONS,
  newUuidV7,
  type PermissionString,
  PermissionStringSchema,
  type RoleAssignmentSummary,
  type UUIDv7,
} from "@zeroerp/contracts";
import { runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import type { ModuleRegistry } from "@zeroerp/runtime";
import { z } from "zod";
import {
  type AuthenticatedPrincipal,
  generateOpaqueToken,
  getEffectivePermissions,
  sha256Hex,
} from "./auth.service.ts";

export class UserRoleError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = "UserRoleError";
  }
}

/**
 * Shared route error responder for UserRoleError/ZodError failures:
 * maps them to a `{ body, status }` pair for `c.json(body, status)`.
 * Anything else is rethrown so the caller can apply its own fallback.
 */
export function handleUserRoleError(err: unknown) {
  if (err instanceof UserRoleError) {
    return { body: { code: err.code, message: err.message }, status: err.status };
  }
  if (err instanceof z.ZodError) {
    return { body: { code: "VALIDATION_ERROR", message: err.message }, status: 400 as const };
  }
  throw err;
}

export interface RoleRecord {
  id: UUIDv7;
  slug: string;
  name: string;
  description: string;
  sourceModuleId: string | null;
  isSystem: boolean;
  isLocked: boolean;
  permissions: string[];
  memberCount: number;
}

export interface OrgUserRecord {
  userId: UUIDv7;
  membershipId: UUIDv7;
  email: string;
  displayName: string;
  isActive: boolean;
  createdAt: string;
  roleAssignments: RoleAssignmentSummary[];
}

export interface InviteRecord {
  id: UUIDv7;
  email: string;
  displayName: string;
  kind: "invite" | "password_reset";
  targetUserId: UUIDv7 | null;
  roleAssignments: Array<{ roleId: UUIDv7; entityId: UUIDv7 | null }>;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

const INVITE_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours
const RESET_TTL_MS = 60 * 60 * 60 * 1000; // 1 hour

/**
 * Serializes org user-mutation endpoints behind a Postgres advisory lock and
 * asserts the target user holds a membership before role/active-status changes.
 * Shared by replaceUserRoles and setUserActiveStatus so the security guard
 * cannot drift between the two mutation endpoints.
 */
async function lockOrgAndRequireMembershipId(
  tx: Parameters<Parameters<typeof runInOrgTx>[2]>[0],
  orgId: string,
  targetUserId: string,
): Promise<string> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${orgId}, 7))`.execute(tx);
  const membership = await tx
    .selectFrom("sys.org_memberships")
    .select(["id"])
    .where("user_id", "=", targetUserId)
    .executeTakeFirst();
  if (!membership) {
    throw new UserRoleError("USER_NOT_FOUND", "User membership not found.", 404);
  }
  return membership.id;
}

export class UserRoleService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly moduleRegistry?: ModuleRegistry,
  ) {}

  private isCallerOwner(caller: AuthenticatedPrincipal): boolean {
    return getEffectivePermissions(caller.roleAssignments).includes("*");
  }

  private assertCallerCanGrantPermissions(
    caller: AuthenticatedPrincipal,
    requestedPermissions: readonly string[],
  ): void {
    const callerPerms = getEffectivePermissions(caller.roleAssignments);
    if (callerPerms.includes("*")) return;
    for (const perm of requestedPermissions) {
      if (perm === "*") {
        throw new UserRoleError(
          "FORBIDDEN_ESCALATION",
          "Only organization owners may grant wildcard '*' permissions.",
          403,
        );
      }
      if (!callerPerms.includes(perm)) {
        throw new UserRoleError(
          "FORBIDDEN_ESCALATION",
          `Cannot grant permission '${perm}' that you do not hold.`,
          403,
        );
      }
    }
  }

  async listPermissionCatalog(orgId: UUIDv7): Promise<{
    core: Array<{ key: string; group: string; scope: "org" | "entity" }>;
    modules: Array<{
      moduleId: string;
      key: string;
      labelEn: string;
      labelLocal?: string;
      descriptionEn?: string;
      scope: "org" | "entity" | "own";
    }>;
  }> {
    const orgScoped = new Set([
      "entities:manage",
      "modules:manage",
      "users:manage",
      "roles:manage",
    ]);
    const core = CORE_PERMISSIONS.map((key) => ({
      key,
      group: key.split(":")[0] ?? "core",
      scope: (orgScoped.has(key) ? "org" : "entity") as "org" | "entity",
    }));

    const enabledSet = this.moduleRegistry
      ? await this.moduleRegistry.getEnabledSet(this.db, orgId)
      : new Set<string>();
    const modules = this.moduleRegistry
      ? this.moduleRegistry.listEnabledPermissions(enabledSet).map((p) => ({
          moduleId: p.moduleId,
          key: p.key,
          labelEn: p.labelEn,
          ...(p.labelLocal ? { labelLocal: p.labelLocal } : {}),
          ...(p.descriptionEn ? { descriptionEn: p.descriptionEn } : {}),
          scope: p.scope ?? "entity",
        }))
      : [];

    return { core, modules };
  }

  async listRoles(orgId: UUIDv7): Promise<RoleRecord[]> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const roles = await tx
        .selectFrom("sys.roles")
        .selectAll()
        .orderBy("is_locked", "desc")
        .orderBy("is_system", "desc")
        .orderBy("slug", "asc")
        .execute();
      const perms = await tx.selectFrom("sys.role_permissions").selectAll().execute();
      const assignments = await tx
        .selectFrom("sys.org_membership_roles")
        .select(["role_id", "membership_id"])
        .execute();

      const permsByRole = new Map<string, string[]>();
      for (const p of perms) {
        const list = permsByRole.get(p.role_id) ?? [];
        list.push(p.permission);
        permsByRole.set(p.role_id, list);
      }
      const membersByRole = new Map<string, Set<string>>();
      for (const a of assignments) {
        const set = membersByRole.get(a.role_id) ?? new Set<string>();
        set.add(a.membership_id);
        membersByRole.set(a.role_id, set);
      }

      return roles.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        sourceModuleId: r.source_module_id,
        isSystem: r.is_system,
        isLocked: r.is_locked,
        permissions: (permsByRole.get(r.id) ?? []).sort(),
        memberCount: membersByRole.get(r.id)?.size ?? 0,
      }));
    });
  }

  async createRole(
    caller: AuthenticatedPrincipal,
    input: {
      slug: string;
      name: string;
      description?: string | undefined;
      permissions: PermissionString[];
    },
  ): Promise<RoleRecord> {
    const slug = input.slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{1,48}$/.test(slug)) {
      throw new UserRoleError("INVALID_SLUG", "Role slug must be lowercase alphanumeric/._-.", 400);
    }
    const uniquePerms = Array.from(new Set(input.permissions)).map((p) =>
      PermissionStringSchema.parse(p),
    );
    this.assertCallerCanGrantPermissions(caller, uniquePerms);

    return runInOrgTx(this.db, caller.orgId, async (tx) => {
      const dup = await tx
        .selectFrom("sys.roles")
        .select(["id"])
        .where("slug", "=", slug)
        .executeTakeFirst();
      if (dup) {
        throw new UserRoleError("ROLE_SLUG_EXISTS", `Role slug '${slug}' already exists.`, 409);
      }
      const id = newUuidV7();
      await tx
        .insertInto("sys.roles")
        .values({
          id,
          org_id: caller.orgId,
          slug,
          name: input.name.trim(),
          description: input.description?.trim() ?? "",
          source_module_id: null,
          is_system: false,
          is_locked: false,
        })
        .execute();
      for (const permission of uniquePerms) {
        await tx
          .insertInto("sys.role_permissions")
          .values({ org_id: caller.orgId, role_id: id, permission })
          .execute();
      }
      return {
        id,
        slug,
        name: input.name.trim(),
        description: input.description?.trim() ?? "",
        sourceModuleId: null,
        isSystem: false,
        isLocked: false,
        permissions: uniquePerms.sort(),
        memberCount: 0,
      };
    });
  }

  async updateRole(
    caller: AuthenticatedPrincipal,
    roleId: UUIDv7,
    input: {
      name?: string | undefined;
      description?: string | undefined;
      permissions?: PermissionString[] | undefined;
    },
  ): Promise<RoleRecord> {
    const uniquePerms = input.permissions
      ? Array.from(new Set(input.permissions)).map((p) => PermissionStringSchema.parse(p))
      : undefined;
    if (uniquePerms) {
      this.assertCallerCanGrantPermissions(caller, uniquePerms);
    }

    return runInOrgTx(this.db, caller.orgId, async (tx) => {
      const existing = await tx
        .selectFrom("sys.roles")
        .selectAll()
        .where("id", "=", roleId)
        .executeTakeFirst();
      if (!existing) {
        throw new UserRoleError("ROLE_NOT_FOUND", "Role not found.", 404);
      }
      if (existing.is_locked) {
        throw new UserRoleError("ROLE_LOCKED", "Locked system roles cannot be modified.", 403);
      }

      if (input.name !== undefined || input.description !== undefined) {
        await tx
          .updateTable("sys.roles")
          .set({
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.description !== undefined ? { description: input.description.trim() } : {}),
          })
          .where("id", "=", roleId)
          .execute();
      }

      if (uniquePerms !== undefined) {
        await tx.deleteFrom("sys.role_permissions").where("role_id", "=", roleId).execute();
        for (const permission of uniquePerms) {
          await tx
            .insertInto("sys.role_permissions")
            .values({ org_id: caller.orgId, role_id: roleId, permission })
            .execute();
        }
      }

      const perms = await tx
        .selectFrom("sys.role_permissions")
        .select(["permission"])
        .where("role_id", "=", roleId)
        .execute();
      const members = await tx
        .selectFrom("sys.org_membership_roles")
        .select(["membership_id"])
        .where("role_id", "=", roleId)
        .execute();

      return {
        id: existing.id,
        slug: existing.slug,
        name: input.name?.trim() ?? existing.name,
        description: input.description?.trim() ?? existing.description,
        sourceModuleId: existing.source_module_id,
        isSystem: existing.is_system,
        isLocked: existing.is_locked,
        permissions: perms.map((p) => p.permission).sort(),
        memberCount: new Set(members.map((m) => m.membership_id)).size,
      };
    });
  }

  async deleteRole(caller: AuthenticatedPrincipal, roleId: UUIDv7): Promise<void> {
    await runInOrgTx(this.db, caller.orgId, async (tx) => {
      const existing = await tx
        .selectFrom("sys.roles")
        .select(["id", "is_locked", "is_system"])
        .where("id", "=", roleId)
        .executeTakeFirst();
      if (!existing) {
        throw new UserRoleError("ROLE_NOT_FOUND", "Role not found.", 404);
      }
      if (existing.is_locked || existing.is_system) {
        throw new UserRoleError("ROLE_LOCKED", "System roles cannot be deleted.", 403);
      }
      const inUse = await tx
        .selectFrom("sys.org_membership_roles")
        .select(["id"])
        .where("role_id", "=", roleId)
        .executeTakeFirst();
      if (inUse) {
        throw new UserRoleError(
          "ROLE_IN_USE",
          "Reassign users off this role before deleting it.",
          409,
        );
      }
      await tx.deleteFrom("sys.roles").where("id", "=", roleId).execute();
    });
  }

  async listOrgUsers(orgId: UUIDv7): Promise<OrgUserRecord[]> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const rows = await tx
        .selectFrom("sys.org_memberships as m")
        .innerJoin("sys.users as u", "u.id", "m.user_id")
        .select([
          "m.id as membership_id",
          "m.user_id",
          "m.is_active",
          "m.created_at",
          "u.email",
          "u.display_name",
        ])
        .orderBy("m.created_at", "asc")
        .execute();

      const roleRows = await tx
        .selectFrom("sys.org_membership_roles as mr")
        .innerJoin("sys.roles as r", (join) =>
          join.onRef("r.id", "=", "mr.role_id").onRef("r.org_id", "=", "mr.org_id"),
        )
        .select([
          "mr.membership_id",
          "mr.entity_id",
          "r.id as role_id",
          "r.slug as role_slug",
          "r.name as role_name",
        ])
        .execute();

      const permRows = await tx.selectFrom("sys.role_permissions").selectAll().execute();
      const permsByRole = new Map<string, string[]>();
      for (const p of permRows) {
        const list = permsByRole.get(p.role_id) ?? [];
        list.push(p.permission);
        permsByRole.set(p.role_id, list);
      }

      const byMembership = new Map<string, RoleAssignmentSummary[]>();
      for (const rr of roleRows) {
        const list = byMembership.get(rr.membership_id) ?? [];
        list.push({
          roleId: rr.role_id,
          roleSlug: rr.role_slug,
          roleName: rr.role_name,
          entityId: rr.entity_id,
          permissions: (permsByRole.get(rr.role_id) ?? []).sort(),
        });
        byMembership.set(rr.membership_id, list);
      }

      return rows.map((r) => ({
        userId: r.user_id,
        membershipId: r.membership_id,
        email: r.email,
        displayName: r.display_name,
        isActive: r.is_active,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        roleAssignments: byMembership.get(r.membership_id) ?? [],
      }));
    });
  }

  private async validateRoleAssignmentsInTx(
    tx: Parameters<Parameters<typeof runInOrgTx>[2]>[0],
    caller: AuthenticatedPrincipal,
    assignments: readonly { roleId: UUIDv7; entityId?: UUIDv7 | null | undefined }[],
  ): Promise<Array<{ roleId: UUIDv7; entityId: UUIDv7 | null }>> {
    const callerIsOwner = this.isCallerOwner(caller);
    const normalized: Array<{ roleId: UUIDv7; entityId: UUIDv7 | null }> = [];
    const seen = new Set<string>();

    for (const a of assignments) {
      const entityId = a.entityId ?? null;
      const dedupeKey = `${a.roleId}:${entityId ?? "*"}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const role = await tx
        .selectFrom("sys.roles")
        .select(["id", "slug", "is_locked"])
        .where("id", "=", a.roleId)
        .executeTakeFirst();
      if (!role) {
        throw new UserRoleError("ROLE_NOT_FOUND", `Role '${a.roleId}' not found.`, 404);
      }
      if (role.is_locked && !callerIsOwner) {
        throw new UserRoleError(
          "FORBIDDEN_ESCALATION",
          "Only organization owners may assign the Owner role.",
          403,
        );
      }
      if (!callerIsOwner) {
        const perms = await tx
          .selectFrom("sys.role_permissions")
          .select(["permission"])
          .where("role_id", "=", role.id)
          .execute();
        this.assertCallerCanGrantPermissions(
          caller,
          perms.map((p) => p.permission),
        );
      }
      if (entityId !== null) {
        const ent = await tx
          .selectFrom("sys.entities")
          .select(["id"])
          .where("id", "=", entityId)
          .executeTakeFirst();
        if (!ent) {
          throw new UserRoleError("ENTITY_NOT_FOUND", `Entity '${entityId}' not found.`, 404);
        }
      }
      normalized.push({ roleId: a.roleId, entityId });
    }
    return normalized;
  }

  private async assertOrgRetainsActiveOwner(
    tx: Parameters<Parameters<typeof runInOrgTx>[2]>[0],
    orgId: UUIDv7,
  ): Promise<void> {
    const ownerCount = await tx
      .selectFrom("sys.org_membership_roles as mr")
      .innerJoin("sys.org_memberships as m", (join) =>
        join.onRef("m.id", "=", "mr.membership_id").onRef("m.org_id", "=", "mr.org_id"),
      )
      .innerJoin("sys.roles as r", (join) =>
        join.onRef("r.id", "=", "mr.role_id").onRef("r.org_id", "=", "mr.org_id"),
      )
      .select(["m.id"])
      .where("m.org_id", "=", orgId)
      .where("m.is_active", "=", true)
      .where("r.slug", "=", "owner")
      .where("mr.entity_id", "is", null)
      .execute();

    if (ownerCount.length === 0) {
      throw new UserRoleError(
        "LAST_OWNER_LOCKOUT",
        "Organization must retain at least one active org-wide Owner.",
        409,
      );
    }
  }

  async replaceUserRoles(
    caller: AuthenticatedPrincipal,
    targetUserId: UUIDv7,
    assignments: readonly { roleId: UUIDv7; entityId?: UUIDv7 | null | undefined }[],
  ): Promise<void> {
    await runInOrgTx(this.db, caller.orgId, async (tx) => {
      const membershipId = await lockOrgAndRequireMembershipId(tx, caller.orgId, targetUserId);

      const normalized = await this.validateRoleAssignmentsInTx(tx, caller, assignments);
      await tx
        .deleteFrom("sys.org_membership_roles")
        .where("membership_id", "=", membershipId)
        .execute();

      for (const a of normalized) {
        await tx
          .insertInto("sys.org_membership_roles")
          .values({
            id: newUuidV7(),
            org_id: caller.orgId,
            membership_id: membershipId,
            role_id: a.roleId,
            entity_id: a.entityId,
          })
          .execute();
      }

      await this.assertOrgRetainsActiveOwner(tx, caller.orgId);
    });
  }

  async setUserActiveStatus(
    caller: AuthenticatedPrincipal,
    targetUserId: UUIDv7,
    isActive: boolean,
  ): Promise<void> {
    await runInOrgTx(this.db, caller.orgId, async (tx) => {
      const membershipId = await lockOrgAndRequireMembershipId(tx, caller.orgId, targetUserId);

      await tx
        .updateTable("sys.org_memberships")
        .set({ is_active: isActive })
        .where("id", "=", membershipId)
        .execute();

      if (!isActive) {
        await this.assertOrgRetainsActiveOwner(tx, caller.orgId);
        await tx
          .updateTable("sys.sessions")
          .set({ revoked_at: new Date().toISOString() })
          .where("user_id", "=", targetUserId)
          .where("revoked_at", "is", null)
          .execute();
      }
    });
  }

  async createInvite(
    caller: AuthenticatedPrincipal,
    input: {
      email: string;
      displayName?: string | undefined;
      roleAssignments: readonly { roleId: UUIDv7; entityId?: UUIDv7 | null | undefined }[];
    },
  ): Promise<{ invite: InviteRecord; token: string }> {
    const email = input.email.trim();
    const emailNormalized = email.toLowerCase();
    const rawToken = generateOpaqueToken("zinv_");
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    const invite = await runInOrgTx(this.db, caller.orgId, async (tx) => {
      const normalized = await this.validateRoleAssignmentsInTx(tx, caller, input.roleAssignments);
      const id = newUuidV7();
      await tx
        .insertInto("sys.user_invites")
        .values({
          id,
          org_id: caller.orgId,
          email,
          email_normalized: emailNormalized,
          display_name: input.displayName?.trim() ?? "",
          kind: "invite",
          token_hash: tokenHash,
          target_user_id: null,
          role_assignments_jsonb: JSON.stringify(normalized),
          created_by_user_id: caller.userId,
          expires_at: expiresAt,
        })
        .execute();

      return {
        id,
        email,
        displayName: input.displayName?.trim() ?? "",
        kind: "invite" as const,
        targetUserId: null,
        roleAssignments: normalized,
        expiresAt: expiresAt.toISOString(),
        consumedAt: null,
        revokedAt: null,
        createdAt: new Date().toISOString(),
      };
    });

    return { invite, token: rawToken };
  }

  async createPasswordReset(
    caller: AuthenticatedPrincipal,
    targetUserId: UUIDv7,
  ): Promise<{ invite: InviteRecord; token: string }> {
    const rawToken = generateOpaqueToken("zrst_");
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + RESET_TTL_MS);

    const invite = await runInOrgTx(this.db, caller.orgId, async (tx) => {
      const row = await tx
        .selectFrom("sys.org_memberships as m")
        .innerJoin("sys.users as u", "u.id", "m.user_id")
        .select(["u.id", "u.email", "u.email_normalized", "u.display_name"])
        .where("m.user_id", "=", targetUserId)
        .executeTakeFirst();
      if (!row) {
        throw new UserRoleError("USER_NOT_FOUND", "User not found in organization.", 404);
      }
      const id = newUuidV7();
      await tx
        .insertInto("sys.user_invites")
        .values({
          id,
          org_id: caller.orgId,
          email: row.email,
          email_normalized: row.email_normalized,
          display_name: row.display_name,
          kind: "password_reset",
          token_hash: tokenHash,
          target_user_id: row.id,
          role_assignments_jsonb: "[]",
          created_by_user_id: caller.userId,
          expires_at: expiresAt,
        })
        .execute();

      return {
        id,
        email: row.email,
        displayName: row.display_name,
        kind: "password_reset" as const,
        targetUserId: row.id,
        roleAssignments: [],
        expiresAt: expiresAt.toISOString(),
        consumedAt: null,
        revokedAt: null,
        createdAt: new Date().toISOString(),
      };
    });

    return { invite, token: rawToken };
  }

  async listInvites(orgId: UUIDv7): Promise<InviteRecord[]> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const rows = await tx
        .selectFrom("sys.user_invites")
        .selectAll()
        .orderBy("created_at", "desc")
        .limit(100)
        .execute();
      return rows.map((r) => {
        const rawAssign =
          typeof r.role_assignments_jsonb === "string"
            ? JSON.parse(r.role_assignments_jsonb)
            : r.role_assignments_jsonb;
        return {
          id: r.id,
          email: r.email,
          displayName: r.display_name,
          kind: r.kind as "invite" | "password_reset",
          targetUserId: r.target_user_id,
          roleAssignments: Array.isArray(rawAssign) ? rawAssign : [],
          expiresAt:
            r.expires_at instanceof Date ? r.expires_at.toISOString() : String(r.expires_at),
          consumedAt:
            r.consumed_at instanceof Date ? r.consumed_at.toISOString() : (r.consumed_at ?? null),
          revokedAt:
            r.revoked_at instanceof Date ? r.revoked_at.toISOString() : (r.revoked_at ?? null),
          createdAt:
            r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        };
      });
    });
  }

  async revokeInvite(orgId: UUIDv7, inviteId: UUIDv7): Promise<void> {
    await runInOrgTx(this.db, orgId, async (tx) => {
      const updated = await tx
        .updateTable("sys.user_invites")
        .set({ revoked_at: new Date() })
        .where("id", "=", inviteId)
        .where("consumed_at", "is", null)
        .where("revoked_at", "is", null)
        .returning("id")
        .executeTakeFirst();
      if (!updated) {
        throw new UserRoleError("INVITE_NOT_FOUND", "Active invite not found.", 404);
      }
    });
  }

  async previewInviteToken(rawToken: string): Promise<{
    orgName: string;
    email: string;
    displayName: string;
    kind: "invite" | "password_reset";
    hasExistingUser: boolean;
    expiresAt: string;
  } | null> {
    const tokenHash = sha256Hex(rawToken);
    const res = await sql<{
      org_name: string;
      email: string;
      display_name: string;
      kind: "invite" | "password_reset";
      has_existing_user: boolean;
      expires_at: string | Date;
    }>`SELECT * FROM sys.resolve_invite_token(${tokenHash})`.execute(this.db);
    const row = res.rows[0];
    if (!row) return null;
    return {
      orgName: row.org_name,
      email: row.email,
      displayName: row.display_name,
      kind: row.kind,
      hasExistingUser: row.has_existing_user,
      expiresAt:
        row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
    };
  }

  async acceptInviteToken(
    rawToken: string,
    input: { password: string; displayName?: string },
  ): Promise<{
    kind: "invite" | "password_reset";
    orgId: UUIDv7;
    userId: UUIDv7;
    email: string;
  }> {
    if (input.password.length < 12) {
      throw new UserRoleError("WEAK_PASSWORD", "Password must be at least 12 characters.", 400);
    }

    const tokenHash = sha256Hex(rawToken);
    const previewRes = await sql<{
      invite_id: string;
      org_id: string;
      email: string;
      email_normalized: string;
      display_name: string;
      kind: "invite" | "password_reset";
      target_user_id: string | null;
      role_assignments_jsonb: unknown;
      has_existing_user: boolean;
    }>`SELECT * FROM sys.resolve_invite_token(${tokenHash})`.execute(this.db);
    const preview = previewRes.rows[0];
    if (!preview) {
      throw new UserRoleError(
        "INVITE_INVALID",
        "Invite link is invalid, expired, or already used.",
        404,
      );
    }

    if (preview.kind === "password_reset") {
      if (!preview.target_user_id) {
        throw new UserRoleError("INVITE_INVALID", "Invalid password reset target.", 400);
      }
      const newHash = await Bun.password.hash(input.password, { algorithm: "argon2id" });
      await runInOrgTx(this.db, preview.org_id, async (tx) => {
        const consumed = await sql<{ invite_id: string }>`
          SELECT invite_id FROM sys.consume_invite_token(${tokenHash})
        `.execute(tx);
        if (!consumed.rows[0]) {
          throw new UserRoleError(
            "INVITE_INVALID",
            "Reset token already consumed or expired.",
            409,
          );
        }
        await tx
          .updateTable("sys.users")
          .set({ password_hash: newHash })
          .where("id", "=", preview.target_user_id!)
          .execute();
        await tx
          .updateTable("sys.sessions")
          .set({ revoked_at: new Date().toISOString() })
          .where("user_id", "=", preview.target_user_id!)
          .where("revoked_at", "is", null)
          .execute();
      });
      return {
        kind: "password_reset",
        orgId: preview.org_id,
        userId: preview.target_user_id,
        email: preview.email,
      };
    }

    // kind === "invite"
    const rawAssignments =
      typeof preview.role_assignments_jsonb === "string"
        ? JSON.parse(preview.role_assignments_jsonb)
        : preview.role_assignments_jsonb;
    const roleAssignments: Array<{ roleId: string; entityId: string | null }> = Array.isArray(
      rawAssignments,
    )
      ? rawAssignments.map((a: { roleId: string; entityId?: string | null }) => ({
          roleId: a.roleId,
          entityId: a.entityId ?? null,
        }))
      : [];

    const resultUserId = await runInOrgTx(this.db, preview.org_id, async (tx) => {
      // Validate referenced roles & entities still exist before consuming token
      for (const a of roleAssignments) {
        const role = await tx
          .selectFrom("sys.roles")
          .select(["id"])
          .where("id", "=", a.roleId)
          .executeTakeFirst();
        if (!role) {
          throw new UserRoleError(
            "INVITE_ROLES_STALE",
            "One or more roles in this invite were deleted. Ask your admin for a new invite.",
            409,
          );
        }
        if (a.entityId) {
          const ent = await tx
            .selectFrom("sys.entities")
            .select(["id"])
            .where("id", "=", a.entityId)
            .executeTakeFirst();
          if (!ent) {
            throw new UserRoleError(
              "INVITE_ROLES_STALE",
              "An entity in this invite no longer exists. Ask your admin for a new invite.",
              409,
            );
          }
        }
      }

      const existingUser = await tx
        .selectFrom("sys.users")
        .select(["id", "password_hash"])
        .where("email_normalized", "=", preview.email_normalized)
        .executeTakeFirst();

      let userId: string;
      if (existingUser) {
        // NEVER overwrite existing user's password_hash — verify their existing password.
        const ok =
          existingUser.password_hash !== null &&
          (await Bun.password.verify(input.password, existingUser.password_hash));
        if (!ok) {
          throw new UserRoleError(
            "INVALID_EXISTING_PASSWORD",
            "An account with this email already exists. Enter your existing password to join this organization.",
            401,
          );
        }
        const existingMem = await tx
          .selectFrom("sys.org_memberships")
          .select(["id", "is_active"])
          .where("user_id", "=", existingUser.id)
          .executeTakeFirst();
        if (existingMem?.is_active) {
          throw new UserRoleError(
            "ALREADY_ORG_MEMBER",
            "This user is already an active member of this organization.",
            409,
          );
        }
        userId = existingUser.id;
      } else {
        const displayName = (
          input.displayName?.trim() ||
          preview.display_name ||
          preview.email
        ).slice(0, 120);
        const passwordHash = await Bun.password.hash(input.password, { algorithm: "argon2id" });
        userId = newUuidV7();
        await tx
          .insertInto("sys.users")
          .values({
            id: userId,
            email: preview.email,
            email_normalized: preview.email_normalized,
            password_hash: passwordHash,
            display_name: displayName,
            locale: "en",
            default_view: "employee",
          })
          .execute();
      }

      const consumed = await sql<{ invite_id: string }>`
        SELECT invite_id FROM sys.consume_invite_token(${tokenHash})
      `.execute(tx);
      if (!consumed.rows[0]) {
        throw new UserRoleError("INVITE_INVALID", "Invite token already consumed or expired.", 409);
      }

      const existingMem = await tx
        .selectFrom("sys.org_memberships")
        .select(["id"])
        .where("user_id", "=", userId)
        .executeTakeFirst();
      const membershipId = existingMem?.id ?? newUuidV7();
      if (existingMem) {
        await tx
          .updateTable("sys.org_memberships")
          .set({ is_active: true })
          .where("id", "=", membershipId)
          .execute();
      } else {
        await tx
          .insertInto("sys.org_memberships")
          .values({
            id: membershipId,
            org_id: preview.org_id,
            user_id: userId,
            is_active: true,
          })
          .execute();
      }

      for (const a of roleAssignments) {
        await tx
          .insertInto("sys.org_membership_roles")
          .values({
            id: newUuidV7(),
            org_id: preview.org_id,
            membership_id: membershipId,
            role_id: a.roleId,
            entity_id: a.entityId,
          })
          .onConflict((oc) =>
            oc.columns(["org_id", "membership_id", "role_id", "entity_id"]).doNothing(),
          )
          .execute();
      }

      return userId;
    });

    return {
      kind: "invite",
      orgId: preview.org_id,
      userId: resultUserId,
      email: preview.email,
    };
  }
}
