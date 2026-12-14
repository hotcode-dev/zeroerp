import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { ModuleUiManifestSchema } from "@zeroerp/contracts";
import { ModuleRegistryError, type ZeroErpRuntime } from "@zeroerp/runtime";
import { type ApiEnv, getPrincipal, requireHuman, requirePermission } from "../middleware/auth.ts";
import { getEffectivePermissions } from "../services/auth.service.ts";

const OrgModuleStateSchema = z.object({
  moduleId: z.string(),
  description: z.string().optional(),
  version: z.string(),
  kind: z.enum(["system", "feature", "localization", "connector"]),
  builtin: z.boolean(),
  enabled: z.boolean(),
  requires: z.record(z.string(), z.string()),
  optionalRequires: z.record(z.string(), z.string()),
  config: z.record(z.string(), z.unknown()),
  ui: ModuleUiManifestSchema.optional(),
});

const listModulesRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Modules"],
  request: {
    query: z.object({
      locale: z.string().min(2).max(35).optional(),
    }),
  },
  responses: {
    200: {
      description: "Organization modules and role-filtered Tier-1 UI manifests for enabled modules",
      content: {
        "application/json": {
          schema: z.object({
            items: z.array(OrgModuleStateSchema),
          }),
        },
      },
    },
    503: { description: "Runtime unavailable" },
  },
});

const patchModuleRoute = createRoute({
  method: "patch",
  path: "/{moduleId}",
  tags: ["Modules"],
  request: {
    params: z.object({ moduleId: z.string().min(1) }),
    body: {
      content: {
        "application/json": {
          schema: z.object({
            enabled: z.boolean(),
            enableWithDependencies: z.boolean().optional(),
            cascadeDisable: z.boolean().optional(),
            config: z.record(z.string(), z.unknown()).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Module state updated",
      content: {
        "application/json": {
          schema: z.object({
            changedModules: z.array(z.string()),
            disabledDraftCount: z.number().int().nonnegative(),
          }),
        },
      },
    },
    400: { description: "Built-in module locked or invalid input" },
    404: { description: "Module not found" },
    409: { description: "Dependency conflict or module in use" },
    422: { description: "Validation failed" },
    503: { description: "Runtime unavailable" },
  },
});

function statusForModuleError(code: ModuleRegistryError["code"]): 400 | 404 | 409 | 422 {
  switch (code) {
    case "MODULE_BUILTIN_LOCKED":
      return 400;
    case "MODULE_NOT_FOUND":
      return 404;
    case "MODULE_DEPENDENCIES_DISABLED":
    case "MODULE_DEPENDENCY_CONFLICT":
    case "MODULE_IN_USE_BY_ENTITY":
      return 409;
    default:
      return 422;
  }
}

export function createModuleRoutes(
  runtime: ZeroErpRuntime | null,
  opts?: { tier2ModulesEnabled?: boolean },
) {
  const app = new OpenAPIHono<ApiEnv>();

  app.use("/", requireHuman());
  app.use("/:moduleId", requirePermission("modules:manage"));

  app.openapi(listModulesRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const entityId = c.req.header("x-zeroerp-entity-id") || undefined;
    const effectivePermissions = getEffectivePermissions(p.roleAssignments, entityId);
    const { locale: queryLocale } = c.req.valid("query");
    const locale = queryLocale ?? c.req.header("accept-language") ?? "en";
    const includeTier2 = Boolean(opts?.tier2ModulesEnabled) && p.authSurface === "web_cookie";
    const items = await runtime.moduleRegistry.listOrgModules(
      runtime.db.db,
      p.orgId,
      effectivePermissions,
      {
        includeTier2,
        locale,
      },
    );
    return c.json({ items }, 200);
  });

  app.openapi(patchModuleRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const { moduleId } = c.req.valid("param");
    const body = c.req.valid("json");

    try {
      const result = await runtime.moduleRegistry.setModuleEnabled(runtime.db.db, {
        orgId: p.orgId,
        moduleId,
        enabled: body.enabled,
        ...(body.enableWithDependencies !== undefined
          ? { enableWithDependencies: body.enableWithDependencies }
          : {}),
        ...(body.cascadeDisable !== undefined ? { cascadeDisable: body.cascadeDisable } : {}),
        ...(body.config ? { config: body.config } : {}),
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof ModuleRegistryError) {
        const prefix = `${err.code}: `;
        const message = err.message.startsWith(prefix)
          ? err.message.slice(prefix.length)
          : err.message;
        return c.json(
          { code: err.code, message, details: err.details },
          statusForModuleError(err.code),
        );
      }
      throw err;
    }
  });

  return app;
}
