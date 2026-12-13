import { createHash, randomBytes } from "node:crypto";
import {
  type ActorType,
  type AuthSurface,
  newUuidV7,
  type RbacRole,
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
  role: RbacRole;
  allowAccountantApprove: boolean;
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

function generateOpaqueToken(prefix = ""): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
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
    role: RbacRole;
    allowAccountantApprove: boolean;
  }): Promise<string> {
    return new SignJWT({
      orgId: claims.orgId,
      sid: claims.sessionId,
      role: claims.role,
      allowAccountantApprove: claims.allowAccountantApprove,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime(`${this.accessTokenTtlSec}s`)
      .sign(this.jwtKey);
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
      defaultView: "founder" | "cpa";
    };
    orgs: Array<{ id: UUIDv7; name: string; slug: string; role: RbacRole }>;
    entities: Array<{
      id: UUIDv7;
      legalName: string;
      legalType: string;
      functionalCurrency: string;
      activePackId: string;
    }>;
  } | null> {
    const emailNorm = input.email.trim().toLowerCase();
    const loginRows = await sql<{
      user_id: string;
      password_hash: string;
      display_name: string;
      locale: "en" | "th";
      default_view: "founder" | "cpa";
      org_id: string;
      role: RbacRole;
    }>`SELECT * FROM sys.resolve_login(${emailNorm})`.execute(this.db);

    const primary = loginRows.rows[0];
    if (!primary) return null;

    const valid = await Bun.password.verify(input.password, primary.password_hash);
    if (!valid) return null;

    const sessionId = newUuidV7();
    const rawToken = generateOpaqueToken(input.surface === "web_cookie" ? "zsid_" : "zref_");
    const tokenHash = sha256Hex(rawToken);
    const ttlSec = input.surface === "jwt_bearer" ? this.refreshTokenTtlSec : this.sessionTtlSec;
    const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString();

    const { orgs, entities, allowAccountantApprove } = await runInOrgTx(
      this.db,
      primary.org_id,
      async (tx) => {
        await tx
          .insertInto("sys.sessions")
          .values({
            id: sessionId,
            family_id: sessionId,
            org_id: primary.org_id,
            user_id: primary.user_id,
            auth_surface: input.surface,
            token_hash: tokenHash,
            refresh_token_hash: input.surface === "jwt_bearer" ? tokenHash : null,
            expires_at: expiresAt,
          })
          .execute();

        const membership = await tx
          .selectFrom("sys.org_memberships")
          .select(["allow_accountant_approve"])
          .where("org_id", "=", primary.org_id)
          .where("user_id", "=", primary.user_id)
          .executeTakeFirst();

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

        return {
          allowAccountantApprove: membership?.allow_accountant_approve ?? false,
          orgs: [{ id: orgRow.id, name: orgRow.name, slug: orgRow.slug, role: primary.role }],
          entities: entityRows.map((e) => ({
            id: e.id,
            legalName: e.legal_name,
            legalType: e.legal_type,
            functionalCurrency: e.functional_currency,
            activePackId: e.active_pack_id,
          })),
        };
      },
    );

    const user = {
      id: primary.user_id,
      email: emailNorm,
      displayName: primary.display_name,
      locale: primary.locale,
      defaultView: primary.default_view,
    };

    if (input.surface === "web_cookie") {
      return { cookieToken: rawToken, user, orgs, entities };
    }

    const accessToken = await this.signAccessJwt({
      userId: primary.user_id,
      orgId: primary.org_id,
      sessionId,
      role: primary.role,
      allowAccountantApprove,
    });
    return { accessToken, refreshToken: rawToken, user, orgs, entities };
  }

  async resolveCookieSession(cookieToken: string): Promise<AuthenticatedPrincipal | null> {
    const hash = sha256Hex(cookieToken);
    const res = await sql<{
      session_id: string;
      org_id: string;
      user_id: string;
      auth_surface: AuthSurface;
      role: RbacRole;
      allow_accountant_approve: boolean;
    }>`SELECT * FROM sys.resolve_session(${hash})`.execute(this.db);
    const row = res.rows[0];
    if (!row || row.auth_surface !== "web_cookie") return null;
    return {
      actorType: "human",
      authSurface: "web_cookie",
      orgId: row.org_id,
      userId: row.user_id,
      role: row.role,
      allowAccountantApprove: row.allow_accountant_approve,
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
        role: "member",
        allowAccountantApprove: false,
        apiKeyId: row.api_key_id,
        boundEntityId: row.entity_id,
        scopes: row.scopes,
      };
    }

    // 2. Verify human JWT access token
    try {
      const { payload } = await jwtVerify(token, this.jwtKey, { algorithms: ["HS256"] });
      const userId = payload.sub;
      const orgId = payload.orgId;
      const sessionId = payload.sid;
      const role = payload.role;
      const allowAccountantApprove = Boolean(payload.allowAccountantApprove);
      if (
        typeof userId !== "string" ||
        typeof orgId !== "string" ||
        typeof sessionId !== "string" ||
        typeof role !== "string"
      ) {
        return null;
      }
      // Verify session has not been revoked
      const active = await runInOrgTx(this.db, orgId, (tx) =>
        tx
          .selectFrom("sys.sessions")
          .select(["id"])
          .where("id", "=", sessionId)
          .where("revoked_at", "is", null)
          .executeTakeFirst(),
      );
      if (!active) return null;
      return {
        actorType: "human",
        authSurface: "jwt_bearer",
        orgId,
        userId,
        role: role as RbacRole,
        allowAccountantApprove,
        sessionId,
      };
    } catch {
      return null;
    }
  }

  /**
   * Single-use refresh token rotation with family replay detection:
   * - If an already-revoked refresh token is presented (even if expired) or loses a concurrent race,
   *   revokes all active sessions sharing `family_id` and logs a WARN security audit event.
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
      role: RbacRole;
      allow_accountant_approve: boolean;
      expires_at: string | Date;
      revoked_at: string | Date | null;
    }>`SELECT * FROM sys.resolve_refresh_session(${hash})`.execute(this.db);
    const row = res.rows[0];
    if (!row || row.auth_surface !== "jwt_bearer") return null;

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
      apiLogger.warn(
        {
          traceId: opts?.traceId,
          orgId: row.org_id,
          userId: row.user_id,
          familyId: row.family_id,
          sessionId: row.session_id,
        },
        "Refresh token replay detected; revoked session family",
      );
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
        // Concurrent rotation race: revoke entire family to neutralize potential replay.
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
      apiLogger.warn(
        {
          traceId: opts?.traceId,
          orgId: row.org_id,
          userId: row.user_id,
          familyId: row.family_id,
          sessionId: row.session_id,
        },
        "Concurrent refresh token rotation race detected; revoked session family",
      );
      return null;
    }

    const accessToken = await this.signAccessJwt({
      userId: row.user_id,
      orgId: row.org_id,
      sessionId: nextSessionId,
      role: row.role,
      allowAccountantApprove: row.allow_accountant_approve,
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
