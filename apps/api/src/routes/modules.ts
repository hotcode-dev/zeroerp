import { OpenAPIHono, z } from "@hono/zod-openapi";
import { ModuleRegistryError, type ZeroErpRuntime } from "@zeroerp/runtime";
import { type ApiEnv, getPrincipal, requireHuman } from "../middleware/auth.ts";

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

export function createModuleRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.get("/", requireHuman("member"), async (c) => {
    const p = getPrincipal(c);
    const items = await runtime.moduleRegistry.listOrgModules(db, p.orgId);
    return c.json({ items });
  });

  app.patch("/:moduleId", requireHuman("admin"), async (c) => {
    const p = getPrincipal(c);
    const moduleId = c.req.param("moduleId");
    const body = z
      .object({
        enabled: z.boolean(),
        enableWithDependencies: z.boolean().optional(),
        cascadeDisable: z.boolean().optional(),
        config: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(await c.req.json());

    try {
      const result = await runtime.moduleRegistry.setModuleEnabled(db, {
        orgId: p.orgId,
        moduleId,
        enabled: body.enabled,
        ...(body.enableWithDependencies !== undefined
          ? { enableWithDependencies: body.enableWithDependencies }
          : {}),
        ...(body.cascadeDisable !== undefined ? { cascadeDisable: body.cascadeDisable } : {}),
        ...(body.config ? { config: body.config } : {}),
      });
      return c.json(result);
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
