import { existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { httpInstrumentationMiddleware } from "@hono/otel";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  newUuidV7,
  type OtaPublicKeyEntry,
  permissionsSatisfy,
  type UUIDv7,
} from "@zeroerp/contracts";
import type { EmailDeliveryPort } from "@zeroerp/contracts/server";
import { ModuleRecordsService } from "@zeroerp/core";
import { type PgBoss, runInOrgTx, sql } from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import { buildZeroErpMcpTools, handleStatelessMcpHttpRequest } from "@zeroerp/mcp";
import {
  createOtaRoutes,
  createOtaStoreFromEnv,
  type OtaObjectStore,
  parseOtaPublicKeysJson,
} from "@zeroerp/ota";
import {
  createEmailDeliveryFromEnv,
  TypstBinUnavailableError,
  type ZeroErpRuntime,
} from "@zeroerp/runtime";
import { cors } from "hono/cors";
import { ZodError } from "zod";
import { apiLogger } from "./logger.ts";
import {
  type ApiEnv,
  clientVersionGuard,
  csrfOriginGuard,
  getEntityId,
  getPrincipal,
  requireAuth,
  requireEntity,
  requireHuman,
} from "./middleware/auth.ts";
import {
  type AuthRateLimitOptions,
  authRateLimitMiddleware,
  securityHeadersMiddleware,
} from "./middleware/security.ts";
import { createApprovalRoutes } from "./routes/approvals.ts";
import { createAssistantRoutes } from "./routes/assistant.ts";
import { createAttachmentRoutes } from "./routes/attachments.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import {
  createBankAccountRoutes,
  createBankImportRoutes,
  createBankReconciliationLinkRoutes,
  createBankTransactionRoutes,
} from "./routes/bank-accounts.ts";
import { createConnectorRoutes } from "./routes/connectors.ts";
import { createConsolidationRoutes } from "./routes/consolidation.ts";
import { createContactRoutes } from "./routes/contacts.ts";
import { createDashboardRoutes } from "./routes/dashboard.ts";
import { createDocumentRoutes } from "./routes/documents.ts";
import { createDraftRoutes } from "./routes/drafts.ts";
import { createEntityRoutes } from "./routes/entities.ts";
import { createItemRoutes } from "./routes/items.ts";
import { createLedgerRoutes } from "./routes/ledger.ts";
import { createModuleRoutes } from "./routes/modules.ts";
import { createProcurementRoutes } from "./routes/procurement.ts";
import { createQuotationRoutes } from "./routes/quotations.ts";
import { createReportRoutes, createTaxDocumentPdfRoutes } from "./routes/reports.ts";
import { createPermissionCatalogRoutes, createRoleRoutes } from "./routes/roles.ts";
import { createSettlementRoutes } from "./routes/settlements.ts";
import { createManagedSsoRoutes, createPublicSsoRoutes } from "./routes/sso.ts";
import { createUserRoutes } from "./routes/users.ts";
import { createWebhookRoutes } from "./routes/webhooks.ts";
import { findAttachmentRowBySha256 } from "./services/attachment-lookup.ts";
import { AuthService, getEffectivePermissions } from "./services/auth.service.ts";
import { SsoService } from "./services/sso.service.ts";

export { apiLogger } from "./logger.ts";

export interface ApiAppConfig {
  publicOrigin: string;
  corsAllowedOrigins: string[];
  minWebVersion: string;
  minNativeVersion: string;
  serverVersion: string;
  aiMode: "mock" | "gemini";
  cookieName: string;
  cookieSecure: boolean;
  jwtSecret: string;
  pairingSecret: string;
  secretsKey?: string;
  mcpAllowedHosts: string[];
  mcpAllowedOrigins: string[];
  telegramBotToken: string;
  telegramWebhookSecret: string;
  lineChannelSecret: string;
  lineChannelAccessToken: string;
  staticSpaDir?: string;
  otaEnabled: boolean;
  otaPublicKeys: OtaPublicKeyEntry[];
  otaChannel: string;
  otaPublicCdnBaseUrl?: string;
  otaStore?: OtaObjectStore;
  tier2ModulesEnabled: boolean;
  trustProxy: boolean;
  authRateLimit?: Omit<AuthRateLimitOptions, "trustProxy">;
}

export function loadApiConfigFromEnv(): ApiAppConfig {
  const publicOrigin = process.env.ZEROERP_PUBLIC_ORIGIN ?? "http://localhost:3000";
  const defaultCorsOrigins =
    process.env.NODE_ENV === "production"
      ? [publicOrigin, "capacitor://localhost", "https://localhost"]
      : [publicOrigin, "capacitor://localhost", "https://localhost", "http://localhost"];
  const rawCorsEnv = process.env.ZEROERP_CORS_ALLOWED_ORIGINS?.trim();
  const corsAllowedOrigins = Array.from(
    new Set(
      (rawCorsEnv ? rawCorsEnv.split(",") : defaultCorsOrigins)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
  return {
    publicOrigin,
    corsAllowedOrigins,
    minWebVersion: process.env.ZEROERP_MIN_WEB_VERSION ?? "0.1.0",
    minNativeVersion: process.env.ZEROERP_MIN_NATIVE_VERSION ?? "0.1.0",
    serverVersion: "0.1.0",
    aiMode: process.env.ZEROERP_AI_MODE === "gemini" ? "gemini" : "mock",
    cookieName: process.env.ZEROERP_COOKIE_NAME ?? "zeroerp_sid",
    cookieSecure: process.env.ZEROERP_COOKIE_SECURE === "true",
    jwtSecret: process.env.ZEROERP_JWT_SECRET ?? "dev-only-jwt-secret-change-in-production",
    pairingSecret:
      process.env.ZEROERP_PAIRING_SECRET ?? "dev-only-pairing-secret-change-in-production",
    ...(process.env.ZEROERP_SECRETS_KEY?.trim()
      ? { secretsKey: process.env.ZEROERP_SECRETS_KEY.trim() }
      : {}),
    mcpAllowedHosts: (process.env.ZEROERP_MCP_ALLOWED_HOSTS ?? "localhost,127.0.0.1")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    mcpAllowedOrigins: (process.env.ZEROERP_MCP_ALLOWED_ORIGINS ?? publicOrigin)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    telegramBotToken: process.env.ZEROERP_TELEGRAM_BOT_TOKEN ?? "",
    telegramWebhookSecret: process.env.ZEROERP_TELEGRAM_WEBHOOK_SECRET ?? "",
    lineChannelSecret: process.env.ZEROERP_LINE_CHANNEL_SECRET ?? "",
    lineChannelAccessToken: process.env.ZEROERP_LINE_CHANNEL_ACCESS_TOKEN ?? "",
    staticSpaDir: resolve(process.cwd(), "apps/app/build"),
    otaEnabled: process.env.ZEROERP_OTA_ENABLED === "true",
    otaPublicKeys: parseOtaPublicKeysJson(process.env.ZEROERP_OTA_PUBLIC_KEYS),
    otaChannel: process.env.ZEROERP_OTA_CHANNEL?.trim() || "production",
    ...(process.env.ZEROERP_OTA_PUBLIC_CDN_BASE_URL?.trim()
      ? { otaPublicCdnBaseUrl: process.env.ZEROERP_OTA_PUBLIC_CDN_BASE_URL.trim() }
      : {}),
    tier2ModulesEnabled: process.env.ZEROERP_TIER2_MODULES_ENABLED === "true",
    trustProxy: process.env.ZEROERP_TRUST_PROXY === "true",
  };
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const compatibilityRoute = createRoute({
  method: "get",
  path: "/api/v1/meta/compatibility",
  tags: ["Meta"],
  responses: {
    200: {
      description: "API & client compatibility metadata",
      content: {
        "application/json": {
          schema: z.object({
            apiVersion: z.literal("1"),
            minWebVersion: z.string(),
            minNativeVersion: z.string(),
            serverVersion: z.string(),
          }),
        },
      },
    },
  },
});

const readinessRoute = createRoute({
  method: "get",
  path: "/api/v1/health/ready",
  tags: ["Meta"],
  responses: {
    200: {
      description: "PostgreSQL reachable; reports degraded when pg-boss jobs failed in last 15m",
      content: {
        "application/json": {
          schema: z.object({
            ok: z.literal(true),
            status: z.enum(["ok", "degraded"]),
            dbOk: z.literal(true),
            failedJobs15m: z.number().int().nonnegative(),
          }),
        },
      },
    },
    503: {
      description: "PostgreSQL database unreachable",
      content: {
        "application/json": {
          schema: z.object({
            ok: z.literal(false),
            status: z.literal("unavailable"),
            dbOk: z.literal(false),
            failedJobs15m: z.number().int().nonnegative(),
          }),
        },
      },
    },
  },
});

const PUBLIC_API_EXACT_PATHS = new Set([
  "/api/v1/health",
  "/api/v1/health/ready",
  "/api/v1/meta/compatibility",
]);
const PUBLIC_API_PREFIXES = ["/api/v1/auth/", "/api/v1/webhooks/"];

function isPublicApiPath(path: string): boolean {
  return (
    PUBLIC_API_EXACT_PATHS.has(path) ||
    PUBLIC_API_PREFIXES.some((prefix) => path.startsWith(prefix))
  );
}

export function createApiApp(deps: {
  runtime: ZeroErpRuntime | null;
  config?: Partial<ApiAppConfig>;
  boss?: PgBoss;
  emailDelivery?: EmailDeliveryPort;
}) {
  const config: ApiAppConfig = { ...loadApiConfigFromEnv(), ...(deps.config ?? {}) };
  const emailDelivery = deps.emailDelivery ?? createEmailDeliveryFromEnv();
  const app = new OpenAPIHono<ApiEnv>();

  const authService = deps.runtime
    ? new AuthService(deps.runtime.db.db, {
        jwtSecret: config.jwtSecret,
        cookieName: config.cookieName,
        cookieSecure: config.cookieSecure,
      })
    : null;

  const ssoService =
    deps.runtime && authService
      ? new SsoService(deps.runtime.db.db, authService, {
          ...(config.secretsKey ? { secretsKey: config.secretsKey } : {}),
        })
      : null;

  // Global error handler returning structured JSON without stack trace leaks
  app.onError((err, c) => {
    if (err instanceof ZodError) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400,
      );
    }
    // Statutory PDF rendering requires the Typst binary at runtime; surface an
    // actionable 503 (matching the UNAVAILABLE 503 pattern) instead of a bare 500.
    if (err instanceof TypstBinUnavailableError) {
      return c.json({ code: "PDF_RENDERER_UNAVAILABLE", message: err.message }, 503);
    }
    // Ledger domain errors carry a structured client-safe payload; map them once
    // here so route handlers can simply re-throw instead of repeating this branch.
    if (err instanceof LedgerDomainError) {
      return c.json(err.structured, 422);
    }
    apiLogger.error({ traceId: c.get("traceId"), err: err.message }, "Unhandled API error");
    return c.json({ code: "INTERNAL_ERROR", message: "Internal server error." }, 500);
  });

  // Trace ID, OTel, HTTP security headers, API version header, and client version 426 guard
  app.use("*", httpInstrumentationMiddleware());
  app.use(
    "*",
    securityHeadersMiddleware({
      publicOrigin: config.publicOrigin,
      tier2ModulesEnabled: config.tier2ModulesEnabled,
    }),
  );
  app.use("*", async (c, next) => {
    const traceId = c.req.header("x-trace-id") ?? newUuidV7();
    c.set("traceId", traceId);
    c.header("X-ZeroERP-API-Version", "1");
    c.header("X-Trace-Id", traceId);
    await next();
  });
  // Split Capacitor vs. Web-Cookie CORS dispatcher (excludes /api/v1/webhooks/*).
  // `hono/cors` takes a static boolean for `credentials`, so we dispatch between two pre-built handlers:
  // - Web-cookie origins (publicOrigin & explicit https:// web origins) -> credentials: true
  // - Native Capacitor / bearer-only origins (capacitor://localhost, https://localhost, dev http://localhost) -> credentials: false
  const publicOriginLower = config.publicOrigin.toLowerCase();
  const isBearerOnlyOrigin = (originLower: string) =>
    originLower === "capacitor://localhost" ||
    originLower === "https://localhost" ||
    (originLower === "http://localhost" && originLower !== publicOriginLower);

  const webCookieOrigins = new Set<string>();
  const nativeBearerOrigins = new Set<string>();
  for (const raw of config.corsAllowedOrigins) {
    const norm = raw.trim().toLowerCase();
    if (!norm) continue;
    if (isBearerOnlyOrigin(norm)) {
      nativeBearerOrigins.add(norm);
    } else {
      webCookieOrigins.add(norm);
    }
  }

  const corsCommon = {
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: [
      "Authorization",
      "Content-Type",
      "X-ZeroERP-Entity-Id",
      "X-ZeroERP-Client-Version",
      "X-ZeroERP-Native-Version",
      "X-ZeroERP-CSRF",
      "Idempotency-Key",
      "X-Trace-Id",
    ],
    exposeHeaders: ["X-ZeroERP-API-Version", "X-Trace-Id", "Content-Disposition"],
  };
  const webCookieCors = cors({
    ...corsCommon,
    origin: (origin) => (webCookieOrigins.has(origin.toLowerCase()) ? origin : null),
    credentials: true,
  });
  const nativeBearerCors = cors({
    ...corsCommon,
    origin: (origin) => (nativeBearerOrigins.has(origin.toLowerCase()) ? origin : null),
    credentials: false,
  });
  const corsDispatch: Parameters<typeof app.use>[1] = async (c, next) => {
    if (c.req.path.startsWith("/api/v1/webhooks/")) {
      return next();
    }
    const origin = c.req.header("origin");
    c.header("Vary", "Origin");
    if (origin && webCookieOrigins.has(origin.toLowerCase())) {
      return webCookieCors(c, next);
    }
    return nativeBearerCors(c, next);
  };
  app.use("/api/*", corsDispatch);
  app.use("/runtime-config.json", corsDispatch);

  app.use(
    "/api/*",
    clientVersionGuard({
      minWebVersion: config.minWebVersion,
      minNativeVersion: config.minNativeVersion,
    }),
  );

  app.use(
    "/api/v1/auth/*",
    authRateLimitMiddleware({
      trustProxy: config.trustProxy,
      ...(config.authRateLimit ?? {}),
    }),
  );

  // Default-protect all /api/v1/* routes with auth + CSRF guard except the explicit public allowlist.
  if (authService) {
    const authMw = requireAuth(authService);
    const csrfMw = csrfOriginGuard([config.publicOrigin, ...config.mcpAllowedOrigins]);
    app.use("/api/v1/*", async (c, next) => {
      if (isPublicApiPath(c.req.path)) {
        return next();
      }
      return authMw(c, next);
    });
    app.use("/api/v1/*", async (c, next) => {
      if (isPublicApiPath(c.req.path)) {
        return next();
      }
      return csrfMw(c, next);
    });
  }

  // Public runtime-config, compatibility, liveness & readiness endpoints
  app.get("/runtime-config.json", (c) =>
    c.json({
      apiBaseUrl: "/api/v1",
      publicOrigin: config.publicOrigin,
      minWebVersion: config.minWebVersion,
      aiMode: config.aiMode,
    }),
  );

  app.openapi(compatibilityRoute, (c) =>
    c.json(
      {
        apiVersion: "1" as const,
        minWebVersion: config.minWebVersion,
        minNativeVersion: config.minNativeVersion,
        serverVersion: config.serverVersion,
      },
      200,
    ),
  );

  app.get("/api/v1/health", (c) => c.json({ ok: true, version: config.serverVersion }));

  // Optional Clean-Room Apache 2.0 OTA server (/api/ota/latest & /api/ota/bundles/:channel/:filename)
  if (config.otaEnabled && config.otaPublicKeys.length > 0) {
    const otaStore = config.otaStore ?? createOtaStoreFromEnv();
    app.route(
      "/api/ota",
      createOtaRoutes({
        store: otaStore,
        publicKeys: config.otaPublicKeys,
        publicOrigin: config.publicOrigin,
        defaultChannel: config.otaChannel,
        ...(config.otaPublicCdnBaseUrl ? { publicCdnBaseUrl: config.otaPublicCdnBaseUrl } : {}),
      }),
    );
  }

  app.openapi(readinessRoute, async (c) => {
    // Null-runtime guard and DB-probe failure share one 503 wire shape;
    // single-source it so the two branches cannot drift (Ponytail Rung 2).
    const unavailable = () =>
      c.json(
        {
          ok: false as const,
          status: "unavailable" as const,
          dbOk: false as const,
          failedJobs15m: 0,
        },
        503,
      );
    if (!deps.runtime) {
      return unavailable();
    }
    try {
      await sql`SELECT 1`.execute(deps.runtime.db.db);
    } catch {
      return unavailable();
    }

    let failedJobs15m = 0;
    try {
      const failedRes = await sql<{ cnt: string }>`
        SELECT COUNT(*)::text AS cnt
        FROM jobs.job
        WHERE state = 'failed'
          AND completed_on >= now() - interval '15 minutes'
      `.execute(deps.runtime.db.db);
      failedJobs15m = Number.parseInt(failedRes.rows[0]?.cnt ?? "0", 10);
    } catch {
      failedJobs15m = 0;
    }

    return c.json(
      {
        ok: true as const,
        status: failedJobs15m > 0 ? ("degraded" as const) : ("ok" as const),
        dbOk: true as const,
        failedJobs15m,
      },
      200,
    );
  });

  // Public auth + SSO + webhook routes
  app.route(
    "/api/v1/auth/sso",
    createPublicSsoRoutes({
      ssoService,
      publicOrigin: config.publicOrigin,
      cookieName: config.cookieName,
      cookieSecure: config.cookieSecure,
    }),
  );

  app.route(
    "/api/v1/auth",
    createAuthRoutes({
      runtime: deps.runtime,
      authService,
      pairingSecret: config.pairingSecret,
      allowedOrigins: [config.publicOrigin, ...config.mcpAllowedOrigins],
    }),
  );

  app.route(
    "/api/v1/webhooks",
    createWebhookRoutes(
      deps.runtime,
      {
        telegramBotToken: config.telegramBotToken,
        telegramWebhookSecret: config.telegramWebhookSecret,
        lineChannelSecret: config.lineChannelSecret,
        lineChannelAccessToken: config.lineChannelAccessToken,
        pairingSecret: config.pairingSecret,
      },
      deps.boss,
    ),
  );

  // Dynamic optional-module router mount: ALL /api/v1/m/:moduleId/*
  if (deps.runtime) {
    const rt = deps.runtime;
    app.all("/api/v1/m/:moduleId/*", requireHuman(), requireEntity(rt.db.db), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const moduleId = c.req.param("moduleId");
      const enabled = await rt.moduleRegistry.isEnabled(rt.db.db, p.orgId, moduleId);
      if (!enabled) {
        return c.json(
          { code: "MODULE_DISABLED", message: `Module '${moduleId}' is not enabled.` },
          404,
        );
      }
      const mod = rt.moduleRegistry.getModule(moduleId);
      if (!mod?.registerRoutes) {
        return c.json(
          { code: "MODULE_NO_ROUTES", message: `Module '${moduleId}' exposes no HTTP routes.` },
          404,
        );
      }
      const accessor = await rt.moduleRegistry.createServiceAccessor(
        rt.db.db,
        p.orgId,
        entityId,
        moduleId,
      );
      const storage = new ModuleRecordsService(
        rt.db.db,
        { orgId: p.orgId, entityId, moduleId },
        mod.recordSchemas,
      );
      const effectivePermissions = getEffectivePermissions(p.roleAssignments, entityId);
      const { entityMeta, moduleConfig } = await runInOrgTx(rt.db.db, p.orgId, async (tx) => {
        const [entityRow, modRow] = await Promise.all([
          tx
            .selectFrom("sys.entities")
            .select([
              "active_pack_id",
              "functional_currency",
              "legal_name",
              "tax_id",
              "branch_code",
            ])
            .where("id", "=", entityId)
            .executeTakeFirst(),
          tx
            .selectFrom("sys.org_modules")
            .select(["config_jsonb"])
            .where("org_id", "=", p.orgId)
            .where("module_id", "=", moduleId)
            .executeTakeFirst(),
        ]);
        const cfg =
          modRow?.config_jsonb && typeof modRow.config_jsonb === "object"
            ? (modRow.config_jsonb as Record<string, unknown>)
            : {};
        return {
          entityMeta: entityRow,
          moduleConfig: cfg,
        };
      });
      const routeConfig: Record<string, unknown> = {
        ...moduleConfig,
        ...(entityMeta
          ? {
              countryCode: entityMeta.active_pack_id === "pack.th" ? "TH" : "GLOBAL",
              baseCurrency: entityMeta.functional_currency,
              entityLegalName: entityMeta.legal_name,
              entityTaxId: entityMeta.tax_id ?? undefined,
              entityBranchCode: entityMeta.branch_code,
            }
          : {}),
      };
      const handler = mod.registerRoutes({
        orgId: p.orgId,
        entityId,
        principal: {
          userId: p.userId,
          permissions: effectivePermissions,
          hasPermission(permission: string) {
            return permissionsSatisfy(effectivePermissions, permission);
          },
        },
        modules: accessor,
        storage,
        pdfRenderer: rt.pdfRenderer,
        config: routeConfig,
        ledger: {
          async listAccountCodes() {
            return runInOrgTx(rt.db.db, p.orgId, async (tx) => {
              const rows = await tx
                .selectFrom("ledger.accounts")
                .select(["code"])
                .where("entity_id", "=", entityId)
                .where("archived_at", "is", null)
                .where("is_active", "=", true)
                .execute();
              return rows.map((r) => r.code);
            });
          },
        },
        users: {
          async listOrgUsers() {
            return runInOrgTx(rt.db.db, p.orgId, async (tx) => {
              const rows = await tx
                .selectFrom("sys.org_memberships as m")
                .innerJoin("sys.users as u", "u.id", "m.user_id")
                .select([
                  "m.user_id as id",
                  "u.email",
                  "u.display_name as displayName",
                  "m.is_active as isActive",
                ])
                .where("m.is_active", "=", true)
                .orderBy("u.email", "asc")
                .execute();
              return rows.map((r) => ({
                id: r.id as UUIDv7,
                email: r.email,
                displayName: r.displayName,
                isActive: r.isActive,
              }));
            });
          },
        },
        drafts: {
          stageDraft(input) {
            return rt.drafts.createDraft(rt.db.db, {
              orgId: p.orgId,
              entityId,
              moduleId,
              kind: input.kind,
              payload: input.payload,
              sourceActor: "human",
              actorId: p.userId,
              sourceChannel: "module",
              ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
              ...(input.attachmentSha256 ? { attachmentSha256: input.attachmentSha256 } : {}),
              ...(input.initialWarnings ? { initialWarnings: input.initialWarnings } : {}),
            });
          },
          getDraft(draftId) {
            return rt.drafts.getDraft(rt.db.db, p.orgId, entityId, draftId);
          },
        },
        attachments: {
          upload(input) {
            return runInOrgTx(rt.db.db, p.orgId, (tx) =>
              rt.attachments.upload(tx, {
                orgId: p.orgId,
                entityId,
                bytes: input.bytes,
                mimeType: input.mimeType,
                ...(input.originalFilename ? { originalFilename: input.originalFilename } : {}),
                uploadedByActor: `human:${p.userId}`,
              }),
            );
          },
          async download(sha256) {
            const row = await runInOrgTx(rt.db.db, p.orgId, (tx) =>
              findAttachmentRowBySha256(tx, entityId, sha256),
            );
            if (!row) return null;
            const stream = await rt.blobStore.getStream(row.blob_key);
            if (!stream) return null;
            return {
              stream,
              mimeType: row.mime_type,
              ...(row.original_filename ? { originalFilename: row.original_filename } : {}),
            };
          },
        },
      });
      const url = new URL(c.req.url);
      url.pathname = url.pathname.replace(/^\/api\/v1\/m\/[^/]+/, "") || "/";

      // Split-Trust enforcement for Tier-2 static ESM assets (/assets/*):
      // Web-cookie self-hosted sessions only, `.js`/`.mjs` only, strict nosniff + JS MIME.
      if (url.pathname.startsWith("/assets/")) {
        if (!config.tier2ModulesEnabled || p.authSurface !== "web_cookie") {
          return c.json(
            {
              code: "TIER2_MODULES_DISABLED",
              message:
                "Tier-2 module assets are only available on opt-in self-hosted Web sessions.",
            },
            403,
          );
        }
        if (!/\.(?:m?js)$/i.test(url.pathname)) {
          return c.json(
            {
              code: "TIER2_FORBIDDEN_ASSET_TYPE",
              message: "Tier-2 module assets must be .js or .mjs ES modules.",
            },
            403,
          );
        }
        const assetRes = await handler.fetch(new Request(url.href, c.req.raw));
        if (!assetRes.ok) return assetRes;
        const headers = new Headers(assetRes.headers);
        headers.set("Content-Type", "text/javascript; charset=utf-8");
        headers.set("X-Content-Type-Options", "nosniff");
        return new Response(assetRes.body, { status: assetRes.status, headers });
      }

      return handler.fetch(new Request(url.href, c.req.raw));
    });
  }

  app.route(
    "/api/v1/modules",
    createModuleRoutes(deps.runtime, { tier2ModulesEnabled: config.tier2ModulesEnabled }),
  );
  app.route(
    "/api/v1/users",
    createUserRoutes(deps.runtime?.db.db ?? null, config.publicOrigin, emailDelivery),
  );
  app.route(
    "/api/v1/sso",
    createManagedSsoRoutes({
      ssoService,
      publicOrigin: config.publicOrigin,
      cookieSecure: config.cookieSecure,
    }),
  );
  app.route(
    "/api/v1/roles",
    createRoleRoutes(deps.runtime?.db.db ?? null, deps.runtime?.moduleRegistry),
  );
  app.route(
    "/api/v1/permissions",
    createPermissionCatalogRoutes(deps.runtime?.db.db ?? null, deps.runtime?.moduleRegistry),
  );
  app.route("/api/v1/entities", createEntityRoutes(deps.runtime));
  app.route("/api/v1/dashboard", createDashboardRoutes(deps.runtime));
  // Built-In AI Assistant (Increment 1): read-only chat grounded in the live
  // RBAC-scoped tool surface. aiMode flows through config (no second env parse).
  app.route(
    "/api/v1/assistant",
    createAssistantRoutes(deps.runtime, {
      aiMode: config.aiMode,
      publicOrigin: config.publicOrigin,
    }),
  );
  app.route("/api/v1/contacts", createContactRoutes(deps.runtime));
  app.route("/api/v1/items", createItemRoutes(deps.runtime));
  app.route("/api/v1/attachments", createAttachmentRoutes(deps.runtime, deps.boss));
  app.route("/api/v1/drafts", createDraftRoutes(deps.runtime));
  app.route("/api/v1/documents", createDocumentRoutes(deps.runtime, deps.boss));
  app.route("/api/v1/quotations", createQuotationRoutes(deps.runtime, emailDelivery));
  app.route("/api/v1/approvals", createApprovalRoutes(deps.runtime));
  app.route("/api/v1/procurement", createProcurementRoutes(deps.runtime, emailDelivery));
  app.route("/api/v1/settlements", createSettlementRoutes(deps.runtime, deps.boss));
  // ORDER-BEARING: the consolidation sub-app must be mounted BEFORE /api/v1/ledger.
  // Hono merges sub-app routes (including the ledger sub-app's `use("*")` entity +
  // permission middleware) into the parent router in registration order; if the
  // ledger wildcard were registered first it would intercept these paths and 400
  // with ENTITY_HEADER_REQUIRED (verified against hono@5.0.0 dispatch semantics).
  app.route("/api/v1/ledger/consolidation", createConsolidationRoutes(deps.runtime));
  app.route("/api/v1/ledger", createLedgerRoutes(deps.runtime));
  app.route("/api/v1/bank-accounts", createBankAccountRoutes(deps.runtime));
  app.route("/api/v1/bank-imports", createBankImportRoutes(deps.runtime));
  app.route("/api/v1/bank-reconciliation-links", createBankReconciliationLinkRoutes(deps.runtime));
  app.route("/api/v1/bank-transactions", createBankTransactionRoutes(deps.runtime));
  app.route("/api/v1/connectors", createConnectorRoutes(deps.runtime));
  app.route("/api/v1/reports", createReportRoutes(deps.runtime));
  app.route("/api/v1/tax-documents", createTaxDocumentPdfRoutes(deps.runtime));

  // Live MCP tool catalog for the active entity & enabled modules (shown in Settings -> MCP)
  if (deps.runtime) {
    const runtime = deps.runtime;
    app.get("/api/v1/mcp/tools", requireEntity(runtime.db.db), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const gateway = runtime.createMcpGateway(p.orgId, entityId, "ui-catalog");
      const taxSnapshots = runtime.createTaxSnapshotPort(p.orgId);

      const entity = await gateway.getEntity();
      const activePackId =
        typeof entity?.active_pack_id === "string" ? entity.active_pack_id : null;
      const registry = runtime.moduleRegistry;
      const enabled = new Set<string>(
        (await gateway.listModules())
          .filter((row) => row.enabled && typeof row.module_id === "string")
          .map((row) => String(row.module_id)),
      );
      const mcpDb = runtime.db.mcpDb ?? runtime.db.db;
      const enabledSkills = registry.listEnabledSkills(enabled, activePackId);

      const coreTools = buildZeroErpMcpTools(gateway, {
        publicOrigin: config.publicOrigin,
        taxSnapshots,
      }).map((tool) => ({
        name: tool.name,
        description: tool.description,
        readOnly: tool.readOnly,
        source: "core",
        category: tool.readOnly
          ? ("read" as const)
          : tool.name.includes("_draft") || tool.name.startsWith("draft_")
            ? ("draft" as const)
            : ("master_data" as const),
      }));

      const skillCatalog =
        enabledSkills.length > 0
          ? [
              {
                name: "list_module_skills",
                description:
                  "List AI agent skills and usage instructions exposed by enabled ZeroERP modules.",
                readOnly: true,
                source: "modules",
                category: "module" as const,
              },
            ]
          : [];

      const moduleTools = registry.getAllModules().flatMap((mod) => {
        if (!mod.builtin && !enabled.has(mod.id)) return [];
        if (mod.kind === "localization" && mod.id !== activePackId) return [];
        const storage = registry.createReadOnlyStorage(mcpDb, p.orgId, entityId, mod.id);
        return (mod.registerMcpTools?.({ gateway, taxSnapshots, storage }) ?? []).map((tool) => ({
          name: tool.name,
          description: tool.description,
          readOnly: tool.readOnly,
          source: mod.id,
          category: "module" as const,
        }));
      });

      return c.json({ items: [...coreTools, ...skillCatalog, ...moduleTools] });
    });
  }

  // Stateless Streamable HTTP MCP endpoint: POST /mcp (agent_mcp PAT + Host/Origin allowlists)
  app.post("/mcp", async (c) => {
    if (!authService || !deps.runtime) {
      return c.json({ code: "UNAVAILABLE" }, 503);
    }
    const authHeader = c.req.header("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return c.json({ code: "UNAUTHORIZED", message: "Bearer agent_mcp API key required." }, 401);
    }
    const principal = await authService.resolveBearerToken(authHeader.slice(7).trim());
    if (
      !principal ||
      principal.actorType !== "agent_mcp" ||
      !principal.boundEntityId ||
      !principal.apiKeyId
    ) {
      return c.json(
        { code: "FORBIDDEN_MCP_KEY", message: "Valid entity-scoped agent_mcp API key required." },
        403,
      );
    }

    const gateway = deps.runtime.createMcpGateway(
      principal.orgId,
      principal.boundEntityId,
      principal.apiKeyId,
    );
    const taxSnapshots = deps.runtime.createTaxSnapshotPort(principal.orgId);

    // Only the bound entity's pack may provide localization tools.
    const entity = await gateway.getEntity();
    const activePackId = typeof entity?.active_pack_id === "string" ? entity.active_pack_id : null;
    const registry = deps.runtime.moduleRegistry;
    const enabled = new Set<string>(
      (await gateway.listModules())
        .filter((row) => row.enabled && typeof row.module_id === "string")
        .map((row) => String(row.module_id)),
    );
    const mcpDb = deps.runtime.db.mcpDb ?? deps.runtime.db.db;
    const enabledSkills = registry.listEnabledSkills(enabled, activePackId);
    const skillTools =
      enabledSkills.length > 0
        ? [
            {
              name: "list_module_skills",
              description:
                "List AI agent skills and usage instructions exposed by enabled ZeroERP modules.",
              inputSchema: z.object({}),
              readOnly: true,
              async execute() {
                const md = enabledSkills
                  .map(
                    (s) =>
                      `### ${s.name} (\`${s.moduleId}/${s.id}\`)\n${s.description}\n\n${s.instructionsMarkdown}`,
                  )
                  .join("\n\n");
                return { markdown: md };
              },
            },
          ]
        : [];
    const extraTools = [
      ...skillTools,
      ...registry.getAllModules().flatMap((mod) => {
        if (!mod.builtin && !enabled.has(mod.id)) return [];
        if (mod.kind === "localization" && mod.id !== activePackId) return [];
        const storage = registry.createReadOnlyStorage(
          mcpDb,
          principal.orgId,
          principal.boundEntityId!,
          mod.id,
        );
        return mod.registerMcpTools?.({ gateway, taxSnapshots, storage }) ?? [];
      }),
    ];

    return handleStatelessMcpHttpRequest(
      c.req.raw,
      {
        gateway,
        taxSnapshots,
        publicOrigin: config.publicOrigin,
        extraTools,
        skills: enabledSkills,
      },
      {
        allowedHosts: config.mcpAllowedHosts,
        allowedOrigins: config.mcpAllowedOrigins,
      },
    );
  });

  // Same-origin static SvelteKit SPA fallback (skips /api/* and /mcp strictly)
  app.get("*", async (c) => {
    const reqPath = c.req.path;
    if (reqPath.startsWith("/api/") || reqPath === "/mcp" || reqPath.startsWith("/mcp/")) {
      return c.json({ code: "NOT_FOUND", message: `Route ${reqPath} not found.` }, 404);
    }
    const staticDir = config.staticSpaDir;
    if (!staticDir || !existsSync(staticDir)) {
      return c.text("ZeroERP API running. Build apps/app to serve static SPA.", 200);
    }

    const safeRel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const candidate = resolve(staticDir, safeRel);
    const isWithinStaticDir = candidate === staticDir || candidate.startsWith(`${staticDir}${sep}`);
    const fileToServe =
      isWithinStaticDir && existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : join(staticDir, "index.html");

    if (!existsSync(fileToServe)) {
      return c.text("Not Found", 404);
    }
    const mime = MIME_BY_EXT[extname(fileToServe)] ?? "application/octet-stream";
    return new Response(Bun.file(fileToServe), {
      status: 200,
      headers: { "content-type": mime },
    });
  });

  return { app, authService, config };
}
