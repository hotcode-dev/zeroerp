import { PermissionStringSchema, UuidSchema } from "@zeroerp/contracts";
import type { ZeroErpKysely } from "@zeroerp/db";
import type { ModuleRegistry } from "@zeroerp/runtime";
import { Hono } from "hono";
import { z } from "zod";
import { type ApiEnv, getPrincipal, requirePermission } from "../middleware/auth.ts";
import { UserRoleError, UserRoleService } from "../services/user-role.service.ts";

const CreateRoleBodySchema = z.object({
  slug: z.string().min(2).max(50),
  name: z.string().min(1).max(80),
  description: z.string().max(300).optional(),
  permissions: z.array(PermissionStringSchema),
});

const UpdateRoleBodySchema = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(300).optional(),
  permissions: z.array(PermissionStringSchema).optional(),
});

function handleRoleError(err: unknown) {
  if (err instanceof UserRoleError) {
    return { body: { code: err.code, message: err.message }, status: err.status };
  }
  if (err instanceof z.ZodError) {
    return { body: { code: "VALIDATION_ERROR", message: err.message }, status: 400 as const };
  }
  throw err;
}

export function createRoleRoutes(db: ZeroErpKysely | null, moduleRegistry?: ModuleRegistry) {
  const app = new Hono<ApiEnv>();
  const service = db ? new UserRoleService(db, moduleRegistry) : null;

  app.use("*", requirePermission("roles:manage"));

  app.get("/", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const items = await service.listRoles(p.orgId);
    return c.json({ items }, 200);
  });

  app.post("/", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const body = CreateRoleBodySchema.parse(await c.req.json());
      const role = await service.createRole(p, body);
      return c.json({ role }, 201);
    } catch (err) {
      const { body, status } = handleRoleError(err);
      return c.json(body, status);
    }
  });

  app.patch("/:id", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const roleId = UuidSchema.parse(c.req.param("id"));
      const body = UpdateRoleBodySchema.parse(await c.req.json());
      const role = await service.updateRole(p, roleId, body);
      return c.json({ role }, 200);
    } catch (err) {
      const { body, status } = handleRoleError(err);
      return c.json(body, status);
    }
  });

  app.delete("/:id", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const roleId = UuidSchema.parse(c.req.param("id"));
      await service.deleteRole(p, roleId);
      return c.json({ ok: true }, 200);
    } catch (err) {
      const { body, status } = handleRoleError(err);
      return c.json(body, status);
    }
  });

  return app;
}

export function createPermissionCatalogRoutes(
  db: ZeroErpKysely | null,
  moduleRegistry?: ModuleRegistry,
) {
  const app = new Hono<ApiEnv>();
  const service = db ? new UserRoleService(db, moduleRegistry) : null;

  app.use("*", requirePermission("roles:manage"));

  app.get("/", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const catalog = await service.listPermissionCatalog(p.orgId);
    return c.json(catalog, 200);
  });

  return app;
}
