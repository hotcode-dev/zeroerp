import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createPairingToken, verifyPairingToken } from "@zeroerp/channels";
import { newUuidV7, RoleAssignmentSummarySchema } from "@zeroerp/contracts";
import { runInOrgTx } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import { deleteCookie, setCookie } from "hono/cookie";
import {
  type ApiEnv,
  csrfOriginGuard,
  getEntityId,
  getPrincipal,
  requireAuth,
  requireEntity,
  requireHuman,
  requirePermission,
} from "../middleware/auth.ts";
import {
  type AuthService,
  buildPermissionSummary,
  principalCanAccessEntity,
} from "../services/auth.service.ts";
import { UserRoleError, UserRoleService } from "../services/user-role.service.ts";

const LoginBodySchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(1),
    surface: z.enum(["web_cookie", "jwt_bearer"]).default("web_cookie"),
  })
  .openapi("LoginRequest");

const LoginResponseSchema = z
  .object({
    accessToken: z.string().optional(),
    refreshToken: z.string().optional(),
    user: z.object({
      id: z.string(),
      email: z.string(),
      displayName: z.string(),
      locale: z.enum(["en", "th"]),
      defaultView: z.enum(["founder", "cpa", "employee"]),
    }),
    orgs: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })),
    entities: z.array(
      z.object({
        id: z.string(),
        legalName: z.string(),
        legalType: z.string(),
        functionalCurrency: z.string(),
        activePackId: z.string(),
      }),
    ),
    roleAssignments: z.array(RoleAssignmentSummarySchema),
    orgPermissions: z.array(z.string()),
    entityPermissions: z.record(z.string(), z.array(z.string())),
  })
  .openapi("LoginResponse");

const ErrorSchema = z.object({ code: z.string(), message: z.string() }).openapi("ApiError");

const loginRoute = createRoute({
  method: "post",
  path: "/login",
  tags: ["Auth"],
  request: { body: { content: { "application/json": { schema: LoginBodySchema } } } },
  responses: {
    200: {
      description: "Authenticated",
      content: { "application/json": { schema: LoginResponseSchema } },
    },
    401: {
      description: "Invalid credentials",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

const refreshRoute = createRoute({
  method: "post",
  path: "/refresh",
  tags: ["Auth"],
  request: {
    body: {
      content: {
        "application/json": { schema: z.object({ refreshToken: z.string().min(1) }) },
      },
    },
  },
  responses: {
    200: {
      description: "Rotated tokens",
      content: {
        "application/json": {
          schema: z.object({ accessToken: z.string(), refreshToken: z.string() }),
        },
      },
    },
    401: {
      description: "Invalid or reused refresh token",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

const ChangePasswordBodySchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(12, "New password must be at least 12 characters.").max(128),
  })
  .openapi("ChangePasswordRequest");

const changePasswordRoute = createRoute({
  method: "post",
  path: "/change-password",
  tags: ["Auth"],
  request: {
    body: { content: { "application/json": { schema: ChangePasswordBodySchema } } },
  },
  responses: {
    200: {
      description: "Password updated and other sessions revoked",
      content: {
        "application/json": {
          schema: z.object({
            ok: z.literal(true),
            revokedOtherSessions: z.number().int().nonnegative(),
          }),
        },
      },
    },
    400: {
      description: "Validation error or SSO-only account",
      content: { "application/json": { schema: ErrorSchema } },
    },
    401: {
      description: "Incorrect current password or unauthenticated",
      content: { "application/json": { schema: ErrorSchema } },
    },
    403: {
      description: "CSRF forbidden or non-human actor",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function createAuthRoutes(deps: {
  runtime: ZeroErpRuntime | null;
  authService: AuthService | null;
  pairingSecret: string;
  allowedOrigins?: readonly string[];
}) {
  const app = new OpenAPIHono<ApiEnv>();

  app.openapi(loginRoute, async (c) => {
    const authService = deps.authService!;
    const body = c.req.valid("json");
    const result = await authService.login(body);
    if (!result) {
      return c.json({ code: "INVALID_CREDENTIALS", message: "Invalid email or password." }, 401);
    }
    if (result.cookieToken) {
      setCookie(c, authService.config.cookieName, result.cookieToken, {
        httpOnly: true,
        sameSite: "Lax",
        secure: authService.config.cookieSecure,
        path: "/",
        maxAge: 60 * 60 * 24 * 14,
      });
    }
    return c.json(
      {
        ...(result.accessToken ? { accessToken: result.accessToken } : {}),
        ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}),
        user: result.user,
        orgs: result.orgs,
        entities: result.entities,
        roleAssignments: result.roleAssignments,
        orgPermissions: result.orgPermissions,
        entityPermissions: result.entityPermissions,
      },
      200,
    );
  });

  app.openapi(refreshRoute, async (c) => {
    const authService = deps.authService!;
    const { refreshToken } = c.req.valid("json");
    const rotated = await authService.rotateRefreshToken(refreshToken, {
      traceId: c.get("traceId"),
    });
    if (!rotated) {
      return c.json(
        { code: "INVALID_REFRESH_TOKEN", message: "Refresh token invalid or already used." },
        401,
      );
    }
    return c.json(rotated, 200);
  });

  if (deps.authService && deps.runtime) {
    const authMw = requireAuth(deps.authService);
    const db = deps.runtime.db.db;
    const userRoleService = new UserRoleService(db, deps.runtime.moduleRegistry);

    // Public pre-auth invite & password-reset token preview / acceptance (rate-limited in security.ts)
    app.get("/invites/:token", async (c) => {
      const token = c.req.param("token");
      const preview = await userRoleService.previewInviteToken(token);
      if (!preview) {
        return c.json(
          { code: "INVITE_INVALID", message: "Invite link is invalid, expired, or already used." },
          404,
        );
      }
      return c.json(preview, 200);
    });

    app.post("/invites/:token/accept", async (c) => {
      try {
        const token = c.req.param("token");
        const body = z
          .object({
            password: z.string().min(12),
            displayName: z.string().max(120).optional(),
            surface: z.enum(["web_cookie", "jwt_bearer"]).default("web_cookie"),
          })
          .parse(await c.req.json());
        const res = await userRoleService.acceptInviteToken(token, {
          password: body.password,
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        });

        if (res.kind === "password_reset") {
          return c.json({ ok: true, kind: "password_reset", redirectTo: "/login" }, 200);
        }

        const session = await deps.authService!.createSessionForUser({
          orgId: res.orgId,
          userId: res.userId,
          surface: body.surface,
        });
        if (session.cookieToken) {
          setCookie(c, deps.authService!.config.cookieName, session.cookieToken, {
            httpOnly: true,
            sameSite: "Lax",
            secure: deps.authService!.config.cookieSecure,
            path: "/",
            maxAge: 60 * 60 * 24 * 14,
          });
        }
        return c.json(
          {
            ok: true,
            kind: "invite",
            ...(session.accessToken ? { accessToken: session.accessToken } : {}),
            ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
          },
          200,
        );
      } catch (err) {
        if (err instanceof UserRoleError) {
          return c.json({ code: err.code, message: err.message }, err.status);
        }
        if (err instanceof z.ZodError) {
          return c.json({ code: "VALIDATION_ERROR", message: err.message }, 400);
        }
        throw err;
      }
    });

    app.post("/logout", authMw, requireHuman(), async (c) => {
      const p = getPrincipal(c);
      if (p.sessionId) {
        await deps.authService!.revokeSession(p.orgId, p.sessionId);
      }
      deleteCookie(c, deps.authService!.config.cookieName, { path: "/" });
      return c.json({ ok: true });
    });

    app.get("/me", authMw, requireHuman(), async (c) => {
      const p = getPrincipal(c);
      const data = await runInOrgTx(db, p.orgId, async (tx) => {
        const user = await tx
          .selectFrom("sys.users")
          .select(["id", "email", "display_name", "locale", "default_view", "password_hash"])
          .where("id", "=", p.userId)
          .executeTakeFirstOrThrow();
        const orgs = await tx
          .selectFrom("sys.orgs")
          .select(["id", "name", "slug"])
          .where("id", "=", p.orgId)
          .execute();
        const allEntities = await tx
          .selectFrom("sys.entities")
          .select(["id", "legal_name", "legal_type", "functional_currency", "active_pack_id"])
          .where("is_active", "=", true)
          .orderBy("created_at", "asc")
          .execute();
        const entities = allEntities.filter((e) => principalCanAccessEntity(p, e.id));
        return { user, orgs, entities };
      });
      const { orgPermissions, entityPermissions } = buildPermissionSummary(
        p.roleAssignments,
        data.entities.map((e) => e.id),
      );
      return c.json({
        user: {
          id: data.user.id,
          email: data.user.email,
          displayName: data.user.display_name,
          hasPassword: data.user.password_hash !== null,
        },
        locale: data.user.locale,
        defaultView: data.user.default_view,
        roleAssignments: p.roleAssignments,
        orgPermissions,
        entityPermissions,
        orgs: data.orgs,
        entities: data.entities.map((e) => ({
          id: e.id,
          legalName: e.legal_name,
          legalType: e.legal_type,
          functionalCurrency: e.functional_currency,
          activePackId: e.active_pack_id,
        })),
      });
    });

    const csrfMw = csrfOriginGuard(deps.allowedOrigins ?? ["http://localhost:3000"]);
    app.use("/change-password", authMw, csrfMw, requireHuman());

    app.patch("/preferences", authMw, requireHuman(), async (c) => {
      const p = getPrincipal(c);
      const body = z
        .object({
          locale: z.enum(["en", "th"]).optional(),
          defaultView: z.enum(["founder", "cpa", "employee"]).optional(),
        })
        .parse(await c.req.json());

      await runInOrgTx(db, p.orgId, async (tx) => {
        const patch: { locale?: "en" | "th"; default_view?: "founder" | "cpa" | "employee" } = {};
        if (body.locale) patch.locale = body.locale;
        if (body.defaultView) patch.default_view = body.defaultView;
        if (Object.keys(patch).length > 0) {
          await tx.updateTable("sys.users").set(patch).where("id", "=", p.userId).execute();
        }
      });
      return c.json({ ok: true, ...body });
    });

    // Scoped agent_mcp API Keys (`api_keys:manage`)
    app.get(
      "/api-keys",
      authMw,
      requireEntity(db),
      requirePermission("api_keys:manage"),
      async (c) => {
        const p = getPrincipal(c);
        const entityId = getEntityId(c);
        const rows = await runInOrgTx(db, p.orgId, (tx) =>
          tx
            .selectFrom("sys.api_keys")
            .select([
              "id",
              "entity_id",
              "name",
              "key_prefix",
              "actor_type",
              "scopes",
              "last_used_at",
              "revoked_at",
              "created_at",
            ])
            .where("entity_id", "=", entityId)
            .orderBy("created_at", "desc")
            .execute(),
        );
        return c.json({ items: rows });
      },
    );

    app.post(
      "/api-keys",
      authMw,
      requireEntity(db),
      requirePermission("api_keys:manage"),
      async (c) => {
        const p = getPrincipal(c);
        const entityId = getEntityId(c);
        const body = z
          .object({
            name: z.string().min(1).max(120),
            actorType: z.enum(["agent_mcp", "service"]).default("agent_mcp"),
            scopes: z.array(z.string()).optional(),
          })
          .parse(await c.req.json());
        const created = await deps.authService!.createApiKey({
          orgId: p.orgId,
          entityId,
          createdByUserId: p.userId,
          name: body.name,
          actorType: body.actorType,
          ...(body.scopes ? { scopes: body.scopes } : {}),
        });
        return c.json(created, 201);
      },
    );

    app.delete(
      "/api-keys/:id",
      authMw,
      requireEntity(db),
      requirePermission("api_keys:manage"),
      async (c) => {
        const p = getPrincipal(c);
        const keyId = c.req.param("id");
        await runInOrgTx(db, p.orgId, (tx) =>
          tx
            .updateTable("sys.api_keys")
            .set({ revoked_at: new Date().toISOString() })
            .where("id", "=", keyId)
            .execute(),
        );
        return c.json({ ok: true });
      },
    );

    app.post(
      "/api-keys/:id/restore",
      authMw,
      requireEntity(db),
      requirePermission("api_keys:manage"),
      async (c) => {
        const p = getPrincipal(c);
        const keyId = c.req.param("id");
        await runInOrgTx(db, p.orgId, (tx) =>
          tx
            .updateTable("sys.api_keys")
            .set({ revoked_at: null })
            .where("id", "=", keyId)
            .execute(),
        );
        return c.json({ ok: true });
      },
    );

    // 5-minute HMAC Chat Pairing
    app.post(
      "/chat-pairing/token",
      authMw,
      requireEntity(db),
      requirePermission("drafts:write"),
      async (c) => {
        const p = getPrincipal(c);
        const entityId = getEntityId(c);
        const token = createPairingToken(deps.pairingSecret, {
          orgId: p.orgId,
          entityId,
          userId: p.userId,
          ttlSec: 300,
        });
        return c.json({ token, expiresInSec: 300 });
      },
    );

    app.post("/chat-pairing/confirm", authMw, requirePermission("drafts:write"), async (c) => {
      const body = z
        .object({
          token: z.string().min(1),
          channel: z.enum(["telegram", "line"]),
          externalUserId: z.string().min(1),
          externalChatId: z.string().optional(),
        })
        .parse(await c.req.json());

      const claims = verifyPairingToken(deps.pairingSecret, body.token);
      if (!claims) {
        return c.json(
          { code: "INVALID_PAIRING_TOKEN", message: "Pairing token invalid or expired." },
          400,
        );
      }

      const bindingId = newUuidV7();
      await runInOrgTx(db, claims.orgId, async (tx) => {
        await tx
          .insertInto("sys.chat_bindings")
          .values({
            id: bindingId,
            org_id: claims.orgId,
            entity_id: claims.entityId,
            user_id: claims.userId,
            channel: body.channel,
            external_user_id: body.externalUserId,
            external_chat_id: body.externalChatId ?? null,
          })
          .onConflict((oc) =>
            oc.columns(["channel", "external_user_id"]).doUpdateSet({
              entity_id: claims.entityId,
              user_id: claims.userId,
              external_chat_id: body.externalChatId ?? null,
              revoked_at: null,
              paired_at: new Date().toISOString(),
            }),
          )
          .execute();
      });

      return c.json({ ok: true, bindingId, entityId: claims.entityId });
    });
  }

  app.openapi(changePasswordRoute, async (c) => {
    const authService = deps.authService!;
    const p = getPrincipal(c);
    const body = c.req.valid("json");
    const result = await authService.changePassword({
      orgId: p.orgId,
      userId: p.userId,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
      ...(p.sessionId ? { currentSessionId: p.sessionId } : {}),
    });
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }
    return c.json({ ok: true as const, revokedOtherSessions: result.revokedOtherSessions }, 200);
  });

  return app;
}
