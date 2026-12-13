import { UuidSchema } from "@zeroerp/contracts";
import type { ZeroErpKysely } from "@zeroerp/db";
import { Hono } from "hono";
import { z } from "zod";
import { type ApiEnv, getPrincipal, requirePermission } from "../middleware/auth.ts";
import { UserRoleError, UserRoleService } from "../services/user-role.service.ts";

const RoleAssignmentInputSchema = z.object({
  roleId: UuidSchema,
  entityId: UuidSchema.nullable().optional(),
});

const CreateInviteBodySchema = z.object({
  email: z.string().email(),
  displayName: z.string().max(120).optional(),
  roleAssignments: z.array(RoleAssignmentInputSchema).default([]),
});

const ReplaceRolesBodySchema = z.object({
  roleAssignments: z.array(RoleAssignmentInputSchema),
});

const SetStatusBodySchema = z.object({
  isActive: z.boolean(),
});

function handleUserRoleError(err: unknown) {
  if (err instanceof UserRoleError) {
    return { body: { code: err.code, message: err.message }, status: err.status };
  }
  if (err instanceof z.ZodError) {
    return { body: { code: "VALIDATION_ERROR", message: err.message }, status: 400 as const };
  }
  throw err;
}

export function createUserRoutes(db: ZeroErpKysely | null, publicOrigin: string) {
  const app = new Hono<ApiEnv>();
  const service = db ? new UserRoleService(db) : null;

  app.use("*", requirePermission("users:manage"));

  app.get("/", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const items = await service.listOrgUsers(p.orgId);
    return c.json({ items }, 200);
  });

  app.get("/invites", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    const p = getPrincipal(c);
    const items = await service.listInvites(p.orgId);
    return c.json({ items }, 200);
  });

  app.post("/invites", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const body = CreateInviteBodySchema.parse(await c.req.json());
      const { invite, token } = await service.createInvite(p, body);
      const baseOrigin = publicOrigin.replace(/\/+$/, "");
      return c.json(
        {
          invite,
          inviteUrl: `${baseOrigin}/invite/${token}`,
          token,
        },
        201,
      );
    } catch (err) {
      const { body, status } = handleUserRoleError(err);
      return c.json(body, status);
    }
  });

  app.delete("/invites/:id", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const inviteId = UuidSchema.parse(c.req.param("id"));
      await service.revokeInvite(p.orgId, inviteId);
      return c.json({ ok: true }, 200);
    } catch (err) {
      const { body, status } = handleUserRoleError(err);
      return c.json(body, status);
    }
  });

  app.patch("/:id/roles", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const targetUserId = UuidSchema.parse(c.req.param("id"));
      const body = ReplaceRolesBodySchema.parse(await c.req.json());
      await service.replaceUserRoles(p, targetUserId, body.roleAssignments);
      return c.json({ ok: true }, 200);
    } catch (err) {
      const { body, status } = handleUserRoleError(err);
      return c.json(body, status);
    }
  });

  app.patch("/:id/status", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const targetUserId = UuidSchema.parse(c.req.param("id"));
      const body = SetStatusBodySchema.parse(await c.req.json());
      await service.setUserActiveStatus(p, targetUserId, body.isActive);
      return c.json({ ok: true }, 200);
    } catch (err) {
      const { body, status } = handleUserRoleError(err);
      return c.json(body, status);
    }
  });

  app.post("/:id/reset-password", async (c) => {
    if (!service) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const targetUserId = UuidSchema.parse(c.req.param("id"));
      const { invite, token } = await service.createPasswordReset(p, targetUserId);
      const baseOrigin = publicOrigin.replace(/\/+$/, "");
      return c.json(
        {
          invite,
          resetUrl: `${baseOrigin}/invite/${token}`,
          token,
        },
        201,
      );
    } catch (err) {
      const { body, status } = handleUserRoleError(err);
      return c.json(body, status);
    }
  });

  return app;
}
