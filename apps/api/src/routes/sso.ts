import { UuidSchema } from "@zeroerp/contracts";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { type ApiEnv, getPrincipal, requirePermission } from "../middleware/auth.ts";
import {
  SsoError,
  type SsoService,
  type SupportedOidcProviderId,
} from "../services/sso.service.ts";

const SSO_NONCE_COOKIE = "zeroerp_sso_nonce";

const ProviderIdParamSchema = z.enum(["auth.google", "auth.microsoft", "auth.oidc"]);

const UpsertProviderBodySchema = z.object({
  displayName: z.string().min(1).max(120),
  enabled: z.boolean().default(false),
  config: z.object({
    clientId: z.string().min(1).max(300),
    tenantId: z.string().max(120).optional(),
    issuerUrl: z.string().max(500).optional(),
    scopes: z.array(z.string().min(1).max(80)).optional(),
  }),
  clientSecret: z.string().max(500).optional(),
  allowedDomains: z.array(z.string().max(255)).default([]),
  jitProvisioning: z.boolean().default(false),
  defaultRoleId: UuidSchema.nullable().default(null),
});

const InviteStartBodySchema = z.object({
  inviteToken: z.string().min(16).max(256),
  surface: z.enum(["web_cookie", "jwt_bearer"]).default("web_cookie"),
  redirectTo: z.string().max(500).optional(),
});

const ExchangeBodySchema = z.object({
  exchangeCode: z.string().min(16).max(256),
});

function handleSsoError(err: unknown) {
  if (err instanceof SsoError) {
    return { body: { code: err.code, message: err.message }, status: err.status };
  }
  if (err instanceof z.ZodError) {
    return { body: { code: "VALIDATION_ERROR", message: err.message }, status: 400 as const };
  }
  throw err;
}

function setSsoNonceCookie(
  c: Parameters<typeof setCookie>[0],
  browserNonce: string,
  cookieSecure: boolean,
) {
  setCookie(c, SSO_NONCE_COOKIE, browserNonce, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: "Lax",
    path: "/api/v1/auth/sso",
    maxAge: 600,
  });
}

/** Public pre-auth SSO routes mounted at `/api/v1/auth/sso/*`. */
export function createPublicSsoRoutes(opts: {
  ssoService: SsoService | null;
  publicOrigin: string;
  cookieName: string;
  cookieSecure: boolean;
}) {
  const app = new Hono<ApiEnv>();
  const baseOrigin = opts.publicOrigin.replace(/\/+$/, "");

  app.get("/providers", async (c) => {
    if (!opts.ssoService) return c.json({ providers: [] }, 200);
    const orgSlug = c.req.query("orgSlug");
    const providers = await opts.ssoService.listPublicProviders(orgSlug);
    return c.json({ providers }, 200);
  });

  app.get("/:providerId/start", async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const providerId = ProviderIdParamSchema.parse(c.req.param("providerId"));
      const orgSlug = c.req.query("orgSlug");
      const surface = c.req.query("surface") === "jwt_bearer" ? "jwt_bearer" : "web_cookie";
      const redirectTo = c.req.query("redirectTo");
      const callbackUrl = `${baseOrigin}/api/v1/auth/sso/${providerId}/callback`;

      const { authorizeUrl, browserNonce } = await opts.ssoService.startAuthFlow({
        providerId,
        ...(orgSlug ? { orgSlug } : {}),
        surface,
        ...(redirectTo ? { redirectTo } : {}),
        callbackUrl,
      });

      setSsoNonceCookie(c, browserNonce, opts.cookieSecure);
      return c.redirect(authorizeUrl, 302);
    } catch (err) {
      const { body, status } = handleSsoError(err);
      return c.json(body, status);
    }
  });

  app.post("/:providerId/invite-start", async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const providerId = ProviderIdParamSchema.parse(c.req.param("providerId"));
      const body = InviteStartBodySchema.parse(await c.req.json());
      const callbackUrl = `${baseOrigin}/api/v1/auth/sso/${providerId}/callback`;

      const { authorizeUrl, browserNonce } = await opts.ssoService.startAuthFlow({
        providerId,
        surface: body.surface,
        inviteToken: body.inviteToken,
        ...(body.redirectTo ? { redirectTo: body.redirectTo } : {}),
        callbackUrl,
      });

      setSsoNonceCookie(c, browserNonce, opts.cookieSecure);
      return c.json({ authorizeUrl }, 200);
    } catch (err) {
      const { body, status } = handleSsoError(err);
      return c.json(body, status);
    }
  });

  app.get("/:providerId/callback", async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    const providerIdRaw = c.req.param("providerId");
    const parsedProvider = ProviderIdParamSchema.safeParse(providerIdRaw);
    if (!parsedProvider.success) {
      return c.redirect(`${baseOrigin}/login?ssoError=invalid_provider`, 302);
    }
    const providerId: SupportedOidcProviderId = parsedProvider.data;

    const idpError = c.req.query("error");
    if (idpError) {
      return c.redirect(`${baseOrigin}/login?ssoError=${encodeURIComponent(idpError)}`, 302);
    }

    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.redirect(`${baseOrigin}/login?ssoError=missing_params`, 302);
    }

    const browserNonce = getCookie(c, SSO_NONCE_COOKIE);
    const callbackUrl = `${baseOrigin}/api/v1/auth/sso/${providerId}/callback`;

    try {
      const result = await opts.ssoService.handleCallback({
        providerId,
        code,
        state,
        browserNonce,
        callbackUrl,
      });

      // Clear one-time browser nonce cookie
      setCookie(c, SSO_NONCE_COOKIE, "", {
        httpOnly: true,
        secure: opts.cookieSecure,
        sameSite: "Lax",
        path: "/api/v1/auth/sso",
        maxAge: 0,
      });

      if (result.kind === "mobile_exchange") {
        return c.redirect(
          `zeroerp://auth/callback?exchangeCode=${encodeURIComponent(result.exchangeCode)}`,
          302,
        );
      }

      if (result.kind === "web_session") {
        setCookie(c, opts.cookieName, result.cookieToken, {
          httpOnly: true,
          secure: opts.cookieSecure,
          sameSite: "Lax",
          path: "/",
          maxAge: 14 * 24 * 60 * 60,
        });
      }

      return c.redirect(`${baseOrigin}${result.redirectTo}`, 302);
    } catch (err) {
      const errCode = err instanceof SsoError ? err.code.toLowerCase() : "sso_failed";
      return c.redirect(`${baseOrigin}/login?ssoError=${encodeURIComponent(errCode)}`, 302);
    }
  });

  app.post("/exchange", async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const body = ExchangeBodySchema.parse(await c.req.json());
      const payload = await opts.ssoService.redeemExchangeCode(body.exchangeCode);
      return c.json(payload, 200);
    } catch (err) {
      const { body, status } = handleSsoError(err);
      return c.json(body, status);
    }
  });

  return app;
}

/** Authenticated SSO self-link and admin management routes mounted at `/api/v1/sso/*`. */
export function createManagedSsoRoutes(opts: {
  ssoService: SsoService | null;
  publicOrigin: string;
  cookieSecure: boolean;
}) {
  const app = new Hono<ApiEnv>();
  const baseOrigin = opts.publicOrigin.replace(/\/+$/, "");

  // Authenticated self-link routes
  app.get("/identities", async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const items = await opts.ssoService.listUserIdentities(p.orgId, p.userId);
    return c.json({ items }, 200);
  });

  app.post("/:providerId/link/start", async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const providerId = ProviderIdParamSchema.parse(c.req.param("providerId"));
      const callbackUrl = `${baseOrigin}/api/v1/auth/sso/${providerId}/callback`;
      const { authorizeUrl, browserNonce } = await opts.ssoService.startAuthFlow({
        providerId,
        orgId: p.orgId,
        surface: "web_cookie",
        linkUserId: p.userId,
        redirectTo: "/settings?sso=linked",
        callbackUrl,
      });
      setSsoNonceCookie(c, browserNonce, opts.cookieSecure);
      return c.json({ authorizeUrl }, 200);
    } catch (err) {
      const { body, status } = handleSsoError(err);
      return c.json(body, status);
    }
  });

  app.delete("/identities/:identityId", async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const identityId = UuidSchema.parse(c.req.param("identityId"));
      await opts.ssoService.unlinkUserIdentity(p.orgId, p.userId, identityId);
      return c.json({ ok: true }, 200);
    } catch (err) {
      const { body, status } = handleSsoError(err);
      return c.json(body, status);
    }
  });

  // Org-wide admin provider management routes (users:manage)
  app.get("/providers", requirePermission("users:manage"), async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const items = await opts.ssoService.listOrgProviders(p.orgId);
    return c.json({ items }, 200);
  });

  app.put("/providers/:providerId", requirePermission("users:manage"), async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const providerId = ProviderIdParamSchema.parse(c.req.param("providerId"));
      const body = UpsertProviderBodySchema.parse(await c.req.json());
      const res = await opts.ssoService.upsertOrgProvider(p, providerId, {
        displayName: body.displayName,
        enabled: body.enabled,
        config: {
          clientId: body.config.clientId,
          ...(body.config.tenantId ? { tenantId: body.config.tenantId } : {}),
          ...(body.config.issuerUrl ? { issuerUrl: body.config.issuerUrl } : {}),
          ...(body.config.scopes ? { scopes: body.config.scopes } : {}),
        },
        ...(body.clientSecret !== undefined ? { clientSecret: body.clientSecret } : {}),
        allowedDomains: body.allowedDomains,
        jitProvisioning: body.jitProvisioning,
        defaultRoleId: body.defaultRoleId,
      });
      return c.json(res, 200);
    } catch (err) {
      const { body, status } = handleSsoError(err);
      return c.json(body, status);
    }
  });

  app.delete("/providers/:providerId", requirePermission("users:manage"), async (c) => {
    if (!opts.ssoService) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const providerId = ProviderIdParamSchema.parse(c.req.param("providerId"));
      const deleted = await opts.ssoService.deleteOrgProvider(p.orgId, providerId);
      return c.json({ ok: deleted }, 200);
    } catch (err) {
      const { body, status } = handleSsoError(err);
      return c.json(body, status);
    }
  });

  return app;
}
