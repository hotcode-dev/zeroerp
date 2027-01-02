import { createHash, randomBytes } from "node:crypto";
import {
  type ActorType,
  type AuthSurface,
  newUuidV7,
  ORG_SCOPED_PERMISSIONS,
  permissionsSatisfy,
  type RoleAssignmentSummary,
  type UUIDv7,
} from "@zeroerp/contracts";
import { runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import { jwtVerify, SignJWT } from "jose";
import { apiLogger } from "../logger.ts";

export interface AuthenticatedPrincipal {
  actorType: ActorType;
  authSurface: AuthSurface;
  orgId: UUIDv7;
  userId: UUIDv7;
  roleAssignments: readonly RoleAssignmentSummary[];
  sessionId?: UUIDv7;
  apiKeyId?: UUIDv7;
  boundEntityId?: UUIDv7;
  scopes?: readonly string[];
}

export interface AuthServiceConfig {
  jwtSecret: string;
  cookieName: string;
  cookieSecure: boolean;
  sessionTtlSec?: number;
  refreshTokenTtlSec?: number;
  accessTokenTtlSec?: number;
}

export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateOpaqueToken(prefix = ""): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

export function parseRoleAssignmentsJsonb(raw: unknown): RoleAssignmentSummary[] {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      roleId: String(item.roleId ?? ""),
      roleSlug: String(item.roleSlug ?? ""),
      roleName: String(item.roleName ?? ""),
      entityId: typeof item.entityId === "string" ? item.entityId : null,
      permissions: Array.isArray(item.permissions) ? item.permissions.map(String) : [],
    }));
}

/**
 * Computes the effective deduplicated permission list for a principal.
 * - If `entityId` is provided: union of org-wide (`entityId === null`) + matching entity assignments.
 * - If `entityId` is omitted: union of org-wide (`entityId === null`) assignments only.
 */
export function getEffectivePermissions(
  roleAssignments: readonly RoleAssignmentSummary[],
  entityId?: UUIDv7,
): string[] {
  const perms = new Set<string>();
  for (const a of roleAssignments) {
    if (a.entityId === null || (entityId !== undefined && a.entityId === entityId)) {
      for (const p of a.permissions) {
        perms.add(p);
      }
    }
  }
  return Array.from(perms).sort();
}

/**
 * Checks whether a human principal satisfies `permission`.
 * Org-scoped permissions (`users:manage`, `roles:manage`, `entities:manage`, `modules:manage`)
 * ALWAYS require an org-wide (`entityId === null`) role assignment.
 */
export function principalHasPermission(
  principal: AuthenticatedPrincipal,
  permission: string,
  entityId?: UUIDv7,
): boolean {
  if (principal.actorType !== "human") return false;
  const effective = ORG_SCOPED_PERMISSIONS.has(permission)
    ? getEffectivePermissions(principal.roleAssignments)
    : getEffectivePermissions(principal.roleAssignments, entityId);
  return permissionsSatisfy(effective, permission);
}

/**
 * Returns true if the human principal holds at least one org-wide (`entityId === null`)
 * or entity-specific (`entityId === targetEntityId`) role assignment.
 */
export function principalCanAccessEntity(
  principal: AuthenticatedPrincipal,
  targetEntityId: UUIDv7,
): boolean {
  if (principal.actorType !== "human") {
    return principal.boundEntityId === targetEntityId;
  }
  return principal.roleAssignments.some(
    (a) => a.entityId === null || a.entityId === targetEntityId,
  );
}

export function buildPermissionSummary(
  roleAssignments: readonly RoleAssignmentSummary[],
  entityIds: readonly UUIDv7[],
): {
  orgPermissions: string[];
  entityPermissions: Record<string, string[]>;
} {
  const orgPermissions = getEffectivePermissions(roleAssignments);
  const entityPermissions: Record<string, string[]> = {};
  for (const eid of entityIds) {
    entityPermissions[eid] = getEffectivePermissions(roleAssignments, eid);
  }
  return { orgPermissions, entityPermissions };
}

export class AuthService {
  private readonly jwtKey: Uint8Array;
  private readonly sessionTtlSec: number;
  private readonly refreshTokenTtlSec: number;
  private readonly accessTokenTtlSec: number;

  constructor(
    private readonly db: ZeroErpKysely,
    readonly config: AuthServiceConfig,
  ) {
    this.jwtKey = new TextEncoder().encode(config.jwtSecret);
    this.sessionTtlSec = config.sessionTtlSec ?? 60 * 60 * 24 * 14; // 14 days (web_cookie)
    this.refreshTokenTtlSec = config.refreshTokenTtlSec ?? 60 * 60 * 24 * 30; // 30 days (jwt_bearer)
    this.accessTokenTtlSec = config.accessTokenTtlSec ?? 60 * 15; // 15 minutes
  }

  private async signAccessJwt(claims: {
    userId: UUIDv7;
    orgId: UUIDv7;
    sessionId: UUIDv7;
  }): Promise<string> {
    return new SignJWT({
      orgId: claims.orgId,
      sid: claims.sessionId,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime(`${this.accessTokenTtlSec}s`)
      .sign(this.jwtKey);
  }

  async createSessionForUser(input: {
    orgId: UUIDv7;
    userId: UUIDv7;
    surface: "web_cookie" | "jwt_bearer";
  }): Promise<{
    sessionId: UUIDv7;
    cookieToken?: string;
    accessToken?: string;
    refreshToken?: string;
  }> {
    const sessionId = newUuidV7();
    const rawToken = generateOpaqueToken(input.surface === "web_cookie" ? "zsid_" : "zref_");
    const tokenHash = sha256Hex(rawToken);
    const ttlSec = input.surface === "jwt_bearer" ? this.refreshTokenTtlSec : this.sessionTtlSec;
    const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString();

    await runInOrgTx(this.db, input.orgId, async (tx) => {
      await tx
        .insertInto("sys.sessions")
        .values({
          id: sessionId,
          family_id: sessionId,
          org_id: input.orgId,
          user_id: input.userId,
          auth_surface: input.surface,
          token_hash: tokenHash,
          refresh_token_hash: input.surface === "jwt_bearer" ? tokenHash : null,
          expires_at: expiresAt,
        })
        .execute();
    });

    if (input.surface === "web_cookie") {
      return { sessionId, cookieToken: rawToken };
    }
    const accessToken = await this.signAccessJwt({
      userId: input.userId,
      orgId: input.orgId,
      sessionId,
    });
    return { sessionId, accessToken, refreshToken: rawToken };
  }

  async login(input: {
    email: string;
    password: string;
    surface: "web_cookie" | "jwt_bearer";
  }): Promise<{
    cookieToken?: string;
    accessToken?: string;
    refreshToken?: string;
    user: {
      id: UUIDv7;
      email: string;
      displayName: string;
      locale: "en" | "th";
      defaultView: "founder" | "cpa" | "employee";
    };
    orgs: Array<{ id: UUIDv7; name: string; slug: string }>;
    entities: Array<{
      id: UUIDv7;
      legalName: string;
      legalType: string;
      functionalCurrency: string;
      activePackId: string;
    }>;
    roleAssignments: RoleAssignmentSummary[];
    orgPermissions: string[];
    entityPermissions: Record<string, string[]>;
  } | null> {
    const emailNorm = input.email.trim().toLowerCase();
    const loginRows = await sql<{
      user_id: string;
      password_hash: string | null;
      display_name: string;
      locale: "en" | "th";
      default_view: "founder" | "cpa" | "employee";
      org_id: string;
      role_assignments_jsonb: unknown;
    }>`SELECT * FROM sys.resolve_login(${emailNorm})`.execute(this.db);

    const primary = loginRows.rows[0];
    if (!primary || !primary.password_hash) return null;

    const valid = await Bun.password.verify(input.password, primary.password_hash);
    if (!valid) return null;

    const roleAssignments = parseRoleAssignmentsJsonb(primary.role_assignments_jsonb);
    const hasOrgWideRole = roleAssignments.some((a) => a.entityId === null);
    const allowedEntityIds = new Set(
      roleAssignments.map((a) => a.entityId).filter((id): id is string => id !== null),
    );

    const session = await this.createSessionForUser({
      orgId: primary.org_id,
      userId: primary.user_id,
      surface: input.surface,
    });

    const { orgs, entities } = await runInOrgTx(this.db, primary.org_id, async (tx) => {
      const orgRow = await tx
        .selectFrom("sys.orgs")
        .select(["id", "name", "slug"])
        .where("id", "=", primary.org_id)
        .executeTakeFirstOrThrow();

      const entityRows = await tx
        .selectFrom("sys.entities")
        .select(["id", "legal_name", "legal_type", "functional_currency", "active_pack_id"])
        .where("is_active", "=", true)
        .orderBy("created_at", "asc")
        .execute();

      const accessibleEntities = hasOrgWideRole
        ? entityRows
        : entityRows.filter((e) => allowedEntityIds.has(e.id));

      return {
        orgs: [{ id: orgRow.id, name: orgRow.name, slug: orgRow.slug }],
        entities: accessibleEntities.map((e) => ({
          id: e.id,
          legalName: e.legal_name,
          legalType: e.legal_type,
          functionalCurrency: e.functional_currency,
          activePackId: e.active_pack_id,
        })),
      };
    });

    const { orgPermissions, entityPermissions } = buildPermissionSummary(
      roleAssignments,
      entities.map((e) => e.id),
    );

    const user = {
      id: primary.user_id,
      email: emailNorm,
      displayName: primary.display_name,
      locale: primary.locale,
      defaultView: primary.default_view,
    };

    return {
      ...(session.cookieToken ? { cookieToken: session.cookieToken } : {}),
      ...(session.accessToken ? { accessToken: session.accessToken } : {}),
      ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
      user,
      orgs,
      entities,
      roleAssignments,
      orgPermissions,
      entityPermissions,
    };
  }

  async changePassword(input: {
    orgId: UUIDv7;
    userId: UUIDv7;
    currentPassword: string;
    newPassword: string;
    currentSessionId?: UUIDv7;
  }): Promise<
    | { ok: true; revokedOtherSessions: number }
    | {
        ok: false;
        code: "PASSWORD_NOT_SET" | "INVALID_CURRENT_PASSWORD" | "PASSWORD_UNCHANGED";
        message: string;
        status: 400 | 401;
      }
  > {
    const userRow = await runInOrgTx(this.db, input.orgId, (tx) =>
      tx
        .selectFrom("sys.users")
        .select(["id", "password_hash"])
        .where("id", "=", input.userId)
        .executeTakeFirst(),
    );

    if (!userRow?.password_hash) {
      return {
        ok: false,
        code: "PASSWORD_NOT_SET",
        message: "This account signs in via SSO and does not have a local password.",
        status: 400,
      };
    }

    const valid = await Bun.password.verify(input.currentPassword, userRow.password_hash);
    if (!valid) {
      return {
        ok: false,
        code: "INVALID_CURRENT_PASSWORD",
        message: "Current password is incorrect.",
        status: 401,
      };
    }

    if (input.newPassword === input.currentPassword) {
      return {
        ok: false,
        code: "PASSWORD_UNCHANGED",
        message: "New password must be different from your current password.",
        status: 400,
      };
    }

    const nextHash = await Bun.password.hash(input.newPassword, { algorithm: "argon2id" });

    const revokedOtherSessions = await runInOrgTx(this.db, input.orgId, async (tx) => {
      await tx
        .updateTable("sys.users")
        .set({ password_hash: nextHash })
        .where("id", "=", input.userId)
        .execute();

      let revokeQuery = tx
        .updateTable("sys.sessions")
        .set({ revoked_at: new Date().toISOString() })
        .where("user_id", "=", input.userId)
        .where("revoked_at", "is", null);

      if (input.currentSessionId) {
        revokeQuery = revokeQuery.where("id", "!=", input.currentSessionId);
      }

      const revoked = await revokeQuery.returning("id").execute();
      return revoked.length;
    });

    return { ok: true, revokedOtherSessions };
  }

  async resolveCookieSession(cookieToken: string): Promise<AuthenticatedPrincipal | null> {
    const hash = sha256Hex(cookieToken);
    const res = await sql<{
      session_id: string;
      org_id: string;
      user_id: string;
      auth_surface: AuthSurface;
      role_assignments_jsonb: unknown;
    }>`SELECT * FROM sys.resolve_session(${hash})`.execute(this.db);
    const row = res.rows[0];
    if (row?.auth_surface !== "web_cookie") return null;
    return {
      actorType: "human",
      authSurface: "web_cookie",
      orgId: row.org_id,
      userId: row.user_id,
      roleAssignments: parseRoleAssignmentsJsonb(row.role_assignments_jsonb),
      sessionId: row.session_id,
    };
  }

  async resolveBearerToken(token: string): Promise<AuthenticatedPrincipal | null> {
    // 1. Check API key (PAT) prefix `zerp_`
    if (token.startsWith("zerp_")) {
      const hash = sha256Hex(token);
      const res = await sql<{
        api_key_id: string;
        org_id: string;
        entity_id: string;
        created_by_user_id: string;
        actor_type: "agent_mcp" | "service";
        scopes: string[];
      }>`SELECT * FROM sys.resolve_api_key(${hash})`.execute(this.db);
      const row = res.rows[0];
      if (!row) return null;
      return {
        actorType: row.actor_type === "agent_mcp" ? "agent_mcp" : "system_worker",
        authSurface: "mcp_token",
        orgId: row.org_id,
        userId: row.created_by_user_id,
        roleAssignments: [],
        apiKeyId: row.api_key_id,
        boundEntityId: row.entity_id,
        scopes: row.scopes,
      };
    }

    // 2. Verify human JWT access token and resolve live active membership + roles from DB
    try {
      const { payload } = await jwtVerify(token, this.jwtKey, { algorithms: ["HS256"] });
      const userId = payload.sub;
      const orgId = payload.orgId;
      const sessionId = payload.sid;
      if (
        typeof userId !== "string" ||
        typeof orgId !== "string" ||
        typeof sessionId !== "string"
      ) {
        return null;
      }
      const res = await sql<{
        session_id: string;
        org_id: string;
        user_id: string;
        auth_surface: AuthSurface;
        role_assignments_jsonb: unknown;
      }>`SELECT * FROM sys.resolve_session_by_id(${sessionId})`.execute(this.db);
      const row = res.rows[0];
      if (!row || row.org_id !== orgId || row.user_id !== userId) return null;
      return {
        actorType: "human",
        authSurface: "jwt_bearer",
        orgId: row.org_id,
        userId: row.user_id,
        roleAssignments: parseRoleAssignmentsJsonb(row.role_assignments_jsonb),
        sessionId: row.session_id,
      };
    } catch {
      return null;
    }
  }

  /**
   * Single-use refresh token rotation with family replay detection:
   * - If an already-revoked refresh token is presented (even if expired) or loses a concurrent race,
   *   revokes all active sessions sharing `family_id` and logs a WARN security audit event.
   * - Rejects deactivated memberships (`is_active = false`).
   * - Otherwise revokes the presented session and issues a new access + refresh pair in the same family.
   */
  async rotateRefreshToken(
    refreshToken: string,
    opts?: { traceId?: string },
  ): Promise<{ accessToken: string; refreshToken: string } | null> {
    const hash = sha256Hex(refreshToken);
    const res = await sql<{
      session_id: string;
      family_id: string;
      org_id: string;
      user_id: string;
      auth_surface: AuthSurface;
      is_active: boolean;
      role_assignments_jsonb: unknown;
      expires_at: string | Date;
      revoked_at: string | Date | null;
    }>`SELECT * FROM sys.resolve_refresh_session(${hash})`.execute(this.db);
    const row = res.rows[0];
    if (row?.auth_surface !== "jwt_bearer") return null;

    // Both family-revocation paths (replay + rotation race) log the identical
    // 5-field binding; single-source it so the audit shape cannot drift
    // (Ponytail Rung 2).
    const logSessionFamilyRevoked = (message: string) => {
      apiLogger.warn(
        {
          traceId: opts?.traceId,
          orgId: row.org_id,
          userId: row.user_id,
          familyId: row.family_id,
          sessionId: row.session_id,
        },
        message,
      );
    };

    // Check replay BEFORE expiry so an expired-but-revoked token still revokes active descendants.
    if (row.revoked_at !== null) {
      await runInOrgTx(this.db, row.org_id, async (tx) => {
        await tx
          .updateTable("sys.sessions")
          .set({ revoked_at: new Date().toISOString() })
          .where("family_id", "=", row.family_id)
          .where("revoked_at", "is", null)
          .execute();
      });
      logSessionFamilyRevoked("Refresh token replay detected; revoked session family");
      return null;
    }

    if (!row.is_active) {
      return null;
    }

    const expiresMs =
      row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(row.expires_at);
    if (Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
      return null;
    }

    const nextSessionId = newUuidV7();
    const nextRefresh = generateOpaqueToken("zref_");
    const nextHash = sha256Hex(nextRefresh);
    const expiresAt = new Date(Date.now() + this.refreshTokenTtlSec * 1000).toISOString();

    const outcome = await runInOrgTx(this.db, row.org_id, async (tx) => {
      const nowIso = new Date().toISOString();
      const upd = await tx
        .updateTable("sys.sessions")
        .set({ revoked_at: nowIso })
        .where("id", "=", row.session_id)
        .where("revoked_at", "is", null)
        .returning("id")
        .executeTakeFirst();
      if (!upd) {
        await tx
          .updateTable("sys.sessions")
          .set({ revoked_at: nowIso })
          .where("family_id", "=", row.family_id)
          .where("revoked_at", "is", null)
          .execute();
        return "race_revoked" as const;
      }
      await tx
        .insertInto("sys.sessions")
        .values({
          id: nextSessionId,
          family_id: row.family_id,
          org_id: row.org_id,
          user_id: row.user_id,
          auth_surface: "jwt_bearer",
          token_hash: nextHash,
          refresh_token_hash: nextHash,
          expires_at: expiresAt,
        })
        .execute();
      return "rotated" as const;
    });

    if (outcome !== "rotated") {
      logSessionFamilyRevoked(
        "Concurrent refresh token rotation race detected; revoked session family",
      );
      return null;
    }

    const accessToken = await this.signAccessJwt({
      userId: row.user_id,
      orgId: row.org_id,
      sessionId: nextSessionId,
    });
    return { accessToken, refreshToken: nextRefresh };
  }

  async revokeSession(orgId: UUIDv7, sessionId: UUIDv7): Promise<void> {
    await runInOrgTx(this.db, orgId, async (tx) => {
      const target = await tx
        .selectFrom("sys.sessions")
        .select(["family_id"])
        .where("id", "=", sessionId)
        .executeTakeFirst();
      const nowIso = new Date().toISOString();
      if (target?.family_id) {
        await tx
          .updateTable("sys.sessions")
          .set({ revoked_at: nowIso })
          .where("family_id", "=", target.family_id)
          .where("revoked_at", "is", null)
          .execute();
      } else {
        await tx
          .updateTable("sys.sessions")
          .set({ revoked_at: nowIso })
          .where("id", "=", sessionId)
          .execute();
      }
    });
  }

  async revokeAllUserSessionsInOrg(orgId: UUIDv7, userId: UUIDv7): Promise<void> {
    await runInOrgTx(this.db, orgId, async (tx) => {
      await tx
        .updateTable("sys.sessions")
        .set({ revoked_at: new Date().toISOString() })
        .where("user_id", "=", userId)
        .where("revoked_at", "is", null)
        .execute();
    });
  }

  async createApiKey(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    createdByUserId: UUIDv7;
    name: string;
    actorType?: "agent_mcp" | "service";
    scopes?: string[];
  }): Promise<{ id: UUIDv7; plaintextKey: string; keyPrefix: string }> {
    const id = newUuidV7();
    const plaintextKey = generateOpaqueToken("zerp_");
    const keyPrefix = plaintextKey.slice(0, 12);
    const keyHash = sha256Hex(plaintextKey);
    const scopes = input.scopes ?? ["mcp:read", "mcp:draft"];
    await runInOrgTx(this.db, input.orgId, async (tx) => {
      await tx
        .insertInto("sys.api_keys")
        .values({
          id,
          org_id: input.orgId,
          entity_id: input.entityId,
          created_by_user_id: input.createdByUserId,
          name: input.name,
          key_prefix: keyPrefix,
          key_hash: keyHash,
          actor_type: input.actorType ?? "agent_mcp",
          scopes,
        })
        .execute();
    });
    return { id, plaintextKey, keyPrefix };
  }
}
