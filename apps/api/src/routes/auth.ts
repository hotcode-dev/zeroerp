import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createPairingToken, verifyPairingToken } from "@zeroerp/channels";
import { newUuidV7 } from "@zeroerp/contracts";
import { runInOrgTx } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import { deleteCookie, setCookie } from "hono/cookie";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireAuth,
  requireEntity,
  requireHuman,
} from "../middleware/auth.ts";
import type { AuthService } from "../services/auth.service.ts";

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
      defaultView: z.enum(["founder", "cpa"]),
    }),
    orgs: z.array(
      z.object({ id: z.string(), name: z.string(), slug: z.string(), role: z.string() }),
    ),
    entities: z.array(
      z.object({
        id: z.string(),
        legalName: z.string(),
        legalType: z.string(),
        functionalCurrency: z.string(),
        activePackId: z.string(),
      }),
    ),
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

export function createAuthRoutes(deps: {
  runtime: ZeroErpRuntime | null;
  authService: AuthService | null;
  pairingSecret: string;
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

    app.post("/logout", authMw, requireHuman("member"), async (c) => {
      const p = getPrincipal(c);
      if (p.sessionId) {
        await deps.authService!.revokeSession(p.orgId, p.sessionId);
      }
      deleteCookie(c, deps.authService!.config.cookieName, { path: "/" });
      return c.json({ ok: true });
    });

    app.get("/me", authMw, requireHuman("member"), async (c) => {
      const p = getPrincipal(c);
      const data = await runInOrgTx(db, p.orgId, async (tx) => {
        const user = await tx
          .selectFrom("sys.users")
          .select(["id", "email", "display_name", "locale", "default_view"])
          .where("id", "=", p.userId)
          .executeTakeFirstOrThrow();
        const orgs = await tx
          .selectFrom("sys.orgs")
          .select(["id", "name", "slug"])
          .where("id", "=", p.orgId)
          .execute();
        const entities = await tx
          .selectFrom("sys.entities")
          .select(["id", "legal_name", "legal_type", "functional_currency", "active_pack_id"])
          .where("is_active", "=", true)
          .orderBy("created_at", "asc")
          .execute();
        return { user, orgs, entities };
      });
      return c.json({
        user: {
          id: data.user.id,
          email: data.user.email,
          displayName: data.user.display_name,
        },
        locale: data.user.locale,
        defaultView: data.user.default_view,
        role: p.role,
        allowAccountantApprove: p.allowAccountantApprove,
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

    app.patch("/preferences", authMw, requireHuman("member"), async (c) => {
      const p = getPrincipal(c);
      const body = z
        .object({
          locale: z.enum(["en", "th"]).optional(),
          defaultView: z.enum(["founder", "cpa"]).optional(),
        })
        .parse(await c.req.json());

      await runInOrgTx(db, p.orgId, async (tx) => {
        const patch: { locale?: "en" | "th"; default_view?: "founder" | "cpa" } = {};
        if (body.locale) patch.locale = body.locale;
        if (body.defaultView) patch.default_view = body.defaultView;
        if (Object.keys(patch).length > 0) {
          await tx.updateTable("sys.users").set(patch).where("id", "=", p.userId).execute();
        }
      });
      return c.json({ ok: true, ...body });
    });

    // Scoped agent_mcp API Keys (admin+)
    app.get("/api-keys", authMw, requireHuman("admin"), requireEntity(db), async (c) => {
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
    });

    app.post("/api-keys", authMw, requireHuman("admin"), requireEntity(db), async (c) => {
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
    });

    app.delete("/api-keys/:id", authMw, requireHuman("admin"), async (c) => {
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
    });

    app.post("/api-keys/:id/restore", authMw, requireHuman("admin"), async (c) => {
      const p = getPrincipal(c);
      const keyId = c.req.param("id");
      await runInOrgTx(db, p.orgId, (tx) =>
        tx.updateTable("sys.api_keys").set({ revoked_at: null }).where("id", "=", keyId).execute(),
      );
      return c.json({ ok: true });
    });

    // 5-minute HMAC Chat Pairing
    app.post(
      "/chat-pairing/token",
      authMw,
      requireHuman("member"),
      requireEntity(db),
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

    app.post("/chat-pairing/confirm", authMw, requireHuman("member"), async (c) => {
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

  return app;
}
