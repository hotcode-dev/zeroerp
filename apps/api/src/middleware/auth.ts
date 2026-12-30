import type {
  HumanPostingActor,
  PermissionString,
  ProcurementActorRole,
  UUIDv7,
} from "@zeroerp/contracts";
import { UuidSchema } from "@zeroerp/contracts";
import { runInOrgTx, type ZeroErpKysely } from "@zeroerp/db";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import {
  type AuthenticatedPrincipal,
  type AuthService,
  getEffectivePermissions,
  principalCanAccessEntity,
  principalHasPermission,
} from "../services/auth.service.ts";

function isSemverLt(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10));
  const pb = b.split(".").map((n) => Number.parseInt(n, 10));
  if (pa.length < 3 || pb.length < 3 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
    return false;
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! < pb[i]!;
  }
  return false;
}

export interface ApiEnv {
  Variables: {
    principal?: AuthenticatedPrincipal;
    entityId?: UUIDv7;
    traceId: string;
  };
}

const VERSION_GUARD_EXEMPT_EXACT = new Set([
  "/api/v1/meta/compatibility",
  "/api/v1/health",
  "/api/v1/health/ready",
]);

function isVersionGuardExempt(path: string): boolean {
  return VERSION_GUARD_EXEMPT_EXACT.has(path) || path.startsWith("/api/ota/");
}

function parseSemver(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^\d+\.\d+\.\d+/.test(trimmed) ? trimmed : null;
}

/**
 * Checks optional `X-ZeroERP-Native-Version: <semver>` and
 * `X-ZeroERP-Client-Version: <web|native>:<semver>`, returning 426 with
 * `upgradeTarget: "native" | "web"` if outdated.
 * Exempts `/api/v1/meta/compatibility`, `/api/v1/health*`, and `/api/ota/*`.
 */
export function clientVersionGuard(config: {
  minWebVersion: string;
  minNativeVersion: string;
}): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (isVersionGuardExempt(c.req.path)) {
      return next();
    }

    const clientHdr = c.req.header("x-zeroerp-client-version");
    const [clientPlatform, clientRawVer] = clientHdr
      ? clientHdr.split(":")
      : [undefined, undefined];

    // 1. Native binary version check (higher priority than web/OTA bundle check)
    const nativeVer =
      parseSemver(c.req.header("x-zeroerp-native-version")) ??
      (clientPlatform === "native" ? parseSemver(clientRawVer) : null);
    if (nativeVer && isSemverLt(nativeVer, config.minNativeVersion)) {
      return c.json(
        {
          code: "CLIENT_UPGRADE_REQUIRED",
          upgradeTarget: "native" as const,
          message: `Native client ${nativeVer} is below minimum ${config.minNativeVersion}. Update ZeroERP from the App Store or Google Play.`,
          minVersion: config.minNativeVersion,
        },
        426,
      );
    }

    // 2. Web / OTA bundle version check
    const webVer = clientPlatform === "web" ? parseSemver(clientRawVer) : null;
    if (webVer && isSemverLt(webVer, config.minWebVersion)) {
      return c.json(
        {
          code: "CLIENT_UPGRADE_REQUIRED",
          upgradeTarget: "web" as const,
          message: `Web client ${webVer} is below minimum ${config.minWebVersion}. Reload or apply the latest OTA update.`,
          minVersion: config.minWebVersion,
        },
        426,
      );
    }

    await next();
  };
}

/**
 * Enforces `Origin` / `X-ZeroERP-CSRF: 1` on state-changing requests authenticated via cookies.
 */
export function csrfOriginGuard(allowedOrigins: readonly string[]): MiddlewareHandler<ApiEnv> {
  const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
  return async (c, next) => {
    const principal = c.get("principal");
    if (principal?.authSurface === "web_cookie" && !safeMethods.has(c.req.method)) {
      const csrfHdr = c.req.header("x-zeroerp-csrf");
      const origin = c.req.header("origin");
      const originOk =
        !origin || allowedOrigins.some((o) => o.toLowerCase() === origin.toLowerCase());
      if (csrfHdr !== "1" || !originOk) {
        return c.json(
          {
            code: "CSRF_FORBIDDEN",
            message: "Missing X-ZeroERP-CSRF: 1 header or disallowed Origin.",
          },
          403,
        );
      }
    }
    await next();
  };
}

/**
 * Authenticates via Bearer token (JWT or PAT) OR HttpOnly session cookie.
 */
export function requireAuth(authService: AuthService): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const authHeader = c.req.header("authorization");
    let principal: AuthenticatedPrincipal | null = null;

    if (authHeader?.startsWith("Bearer ")) {
      principal = await authService.resolveBearerToken(authHeader.slice(7).trim());
    } else {
      const cookieVal = getCookie(c, authService.config.cookieName);
      if (cookieVal) {
        principal = await authService.resolveCookieSession(cookieVal);
      }
    }

    if (!principal) {
      return c.json({ code: "UNAUTHORIZED", message: "Authentication required." }, 401);
    }

    c.set("principal", principal);
    await next();
  };
}

/**
 * Shared preamble for `requireHuman` / `requirePermission`: 401 when no
 * principal is set, 403 `HUMAN_ACTOR_REQUIRED` for non-human actors.
 * Returns `undefined` when the request may proceed.
 */
function humanActorGuard(c: Context<ApiEnv>): Response | undefined {
  const principal = c.get("principal");
  if (!principal) {
    return c.json({ code: "UNAUTHORIZED", message: "Authentication required." }, 401);
  }
  if (principal.actorType !== "human") {
    return c.json(
      {
        code: "HUMAN_ACTOR_REQUIRED",
        message: "AI agents and service keys are restricted to read and draft endpoints.",
      },
      403,
    );
  }
  return undefined;
}

/**
 * Enforces human-only actor (`actorType === 'human'`), returning 403 for `agent_mcp`/`service`.
 */
export function requireHuman(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const denied = humanActorGuard(c);
    if (denied) return denied;
    await next();
  };
}

/**
 * Enforces human-only actor AND that the principal satisfies `permission`
 * (using the active `entityId` if set, or org-wide roles for org-scoped permissions).
 */
export function requirePermission(permission: PermissionString): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const denied = humanActorGuard(c);
    if (denied) return denied;
    const principal = c.get("principal")!;
    const entityId = c.get("entityId");
    if (!principalHasPermission(principal, permission, entityId)) {
      return c.json(
        {
          code: "FORBIDDEN_PERMISSION",
          message: `Permission '${permission}' is required.`,
        },
        403,
      );
    }
    await next();
  };
}

/**
 * Validates `X-ZeroERP-Entity-Id` header against `sys.entities` within the authenticated `org_id`.
 */
export function requireEntity(db: ZeroErpKysely): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const principal = c.get("principal");
    if (!principal) {
      return c.json({ code: "UNAUTHORIZED", message: "Authentication required." }, 401);
    }
    const rawEntityId = c.req.header("x-zeroerp-entity-id");
    if (!rawEntityId || !UuidSchema.safeParse(rawEntityId).success) {
      return c.json(
        {
          code: "ENTITY_HEADER_REQUIRED",
          message: "Header X-ZeroERP-Entity-Id (UUID) is required.",
        },
        400,
      );
    }
    if (principal.boundEntityId && principal.boundEntityId !== rawEntityId) {
      return c.json(
        { code: "ENTITY_SCOPE_FORBIDDEN", message: "API key is scoped to a different entity." },
        403,
      );
    }

    const exists = await runInOrgTx(db, principal.orgId, (tx) =>
      tx.selectFrom("sys.entities").select(["id"]).where("id", "=", rawEntityId).executeTakeFirst(),
    );
    if (!exists) {
      return c.json(
        { code: "ENTITY_NOT_FOUND", message: "Entity not found in organization." },
        404,
      );
    }

    if (!principalCanAccessEntity(principal, rawEntityId)) {
      return c.json(
        {
          code: "FORBIDDEN_ENTITY",
          message: "You do not have access to this entity.",
        },
        403,
      );
    }

    c.set("entityId", rawEntityId);
    await next();
  };
}

export function getPrincipal(c: Context<ApiEnv>): AuthenticatedPrincipal {
  const p = c.get("principal");
  if (!p) throw new Error("Principal missing from authenticated route context");
  return p;
}

export function getEntityId(c: Context<ApiEnv>): UUIDv7 {
  const e = c.get("entityId");
  if (!e) throw new Error("EntityId missing from entity-scoped route context");
  return e;
}

export function resolvePrincipalRbacRole(
  principal: AuthenticatedPrincipal,
  entityId: string,
): ProcurementActorRole {
  const activeRoles = principal.roleAssignments.filter(
    (r) => r.entityId === null || r.entityId === entityId,
  );
  const slugs = new Set(activeRoles.map((r) => r.roleSlug));
  const perms = new Set(getEffectivePermissions(principal.roleAssignments, entityId));
  if (slugs.has("owner") || perms.has("*")) return "owner";
  if (slugs.has("admin") || perms.has("entities:manage")) return "admin";
  if (slugs.has("accountant") || perms.has("drafts:approve")) return "accountant";
  return "member";
}

export function toHumanPostingActor(p: AuthenticatedPrincipal): HumanPostingActor {
  if (p.actorType !== "human") {
    throw new Error("Non-human principal cannot create HumanPostingActor");
  }
  const surface: HumanPostingActor["authSurface"] =
    p.authSurface === "jwt_bearer" || p.authSurface === "chat_paired"
      ? p.authSurface
      : "web_cookie";
  return {
    type: "human",
    userId: p.userId,
    authSurface: surface,
  };
}
