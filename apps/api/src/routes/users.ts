import { UuidSchema } from "@zeroerp/contracts";
import type { EmailDeliveryPort } from "@zeroerp/contracts/server";
import { runInOrgTx, type ZeroErpKysely } from "@zeroerp/db";
import {
  type EmailLocale,
  NoopEmailAdapter,
  renderInviteEmail,
  renderPasswordResetEmail,
  renderTestEmail,
} from "@zeroerp/runtime";
import { Hono } from "hono";
import { z } from "zod";
import { type ApiEnv, getPrincipal, requirePermission } from "../middleware/auth.ts";
import { UserRoleError, UserRoleService } from "../services/user-role.service.ts";

const EMAIL_TEST_WINDOW_MS = 15 * 60 * 1000;
const EMAIL_TEST_MAX_PER_WINDOW = 5;
const INVITE_TTL_HOURS = 72;
const RESET_TTL_HOURS = 24;

const RoleAssignmentInputSchema = z.object({
  roleId: UuidSchema,
  entityId: UuidSchema.nullable().optional(),
});

const CreateInviteBodySchema = z.object({
  email: z.string().email(),
  displayName: z.string().max(120).optional(),
  locale: z.enum(["en", "th"]).optional(),
  roleAssignments: z.array(RoleAssignmentInputSchema).default([]),
});

const ResetPasswordBodySchema = z
  .object({
    locale: z.enum(["en", "th"]).optional(),
  })
  .optional();

const EmailTestBodySchema = z
  .object({
    to: z.string().email().optional(),
    locale: z.enum(["en", "th"]).optional(),
  })
  .optional();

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

async function resolveOrgName(db: ZeroErpKysely, orgId: string): Promise<string> {
  try {
    const row = await runInOrgTx(db, orgId, async (tx) =>
      tx.selectFrom("sys.orgs").select(["name"]).where("id", "=", orgId).executeTakeFirst(),
    );
    return row?.name?.trim() || "ZeroERP";
  } catch {
    return "ZeroERP";
  }
}

export function createUserRoutes(
  db: ZeroErpKysely | null,
  publicOrigin: string,
  emailDelivery: EmailDeliveryPort = new NoopEmailAdapter(),
) {
  const app = new Hono<ApiEnv>();
  const service = db ? new UserRoleService(db) : null;
  const testEmailBuckets = new Map<string, number[]>();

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
    if (!service || !db) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const body = CreateInviteBodySchema.parse(await c.req.json());
      const { invite, token } = await service.createInvite(p, body);
      const baseOrigin = publicOrigin.replace(/\/+$/, "");
      const inviteUrl = `${baseOrigin}/invite/${token}`;

      let deliveryStatus: "sent" | "skipped" | "failed" = "skipped";
      let deliveryError: string | undefined;
      if (emailDelivery.provider !== "none") {
        const orgName = await resolveOrgName(db, p.orgId);
        const rendered = renderInviteEmail({
          orgName,
          ...(body.displayName ? { displayName: body.displayName } : {}),
          inviteUrl,
          expiresHours: INVITE_TTL_HOURS,
          locale: (body.locale ?? "en") as EmailLocale,
        });
        try {
          const result = await emailDelivery.send({
            to: body.email,
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html,
          });
          deliveryStatus = result.status;
          deliveryError = result.error;
        } catch {
          deliveryStatus = "failed";
          deliveryError = "EMAIL_PROVIDER_ERROR";
        }
      }

      return c.json(
        {
          invite,
          inviteUrl,
          token,
          deliveryStatus,
          ...(deliveryError ? { deliveryError } : {}),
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

  app.post("/email-test", async (c) => {
    if (!service || !db) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const now = Date.now();
      const recent = (testEmailBuckets.get(p.userId) ?? []).filter(
        (ts) => now - ts < EMAIL_TEST_WINDOW_MS,
      );
      if (recent.length >= EMAIL_TEST_MAX_PER_WINDOW) {
        return c.json(
          {
            code: "RATE_LIMITED",
            message: "Too many test emails sent. Try again in 15 minutes.",
          },
          429,
        );
      }
      recent.push(now);
      testEmailBuckets.set(p.userId, recent);

      const raw = await c.req.json().catch(() => ({}));
      const body = EmailTestBodySchema.parse(raw);

      let recipient = body?.to;
      if (!recipient) {
        const caller = await db
          .selectFrom("sys.users")
          .select(["email"])
          .where("id", "=", p.userId)
          .executeTakeFirst();
        recipient = caller?.email;
      }
      if (!recipient) {
        return c.json(
          { code: "VALIDATION_ERROR", message: "Recipient email address is required." },
          400,
        );
      }

      const orgName = await resolveOrgName(db, p.orgId);
      const rendered = renderTestEmail({
        orgName,
        provider: emailDelivery.provider,
        locale: (body?.locale ?? "en") as EmailLocale,
      });
      const result = await emailDelivery.send({
        to: recipient,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      });

      return c.json(
        {
          provider: emailDelivery.provider,
          to: recipient,
          status: result.status,
          ...(result.messageId ? { messageId: result.messageId } : {}),
          ...(result.error ? { error: result.error } : {}),
        },
        200,
      );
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
    if (!service || !db) return c.json({ code: "UNAVAILABLE" }, 503);
    try {
      const p = getPrincipal(c);
      const targetUserId = UuidSchema.parse(c.req.param("id"));
      const raw = await c.req.json().catch(() => ({}));
      const body = ResetPasswordBodySchema.parse(raw);
      const { invite, token } = await service.createPasswordReset(p, targetUserId);
      const baseOrigin = publicOrigin.replace(/\/+$/, "");
      const resetUrl = `${baseOrigin}/invite/${token}`;

      let deliveryStatus: "sent" | "skipped" | "failed" = "skipped";
      let deliveryError: string | undefined;
      if (emailDelivery.provider !== "none") {
        const orgName = await resolveOrgName(db, p.orgId);
        const rendered = renderPasswordResetEmail({
          orgName,
          ...(invite.displayName ? { displayName: invite.displayName } : {}),
          resetUrl,
          expiresHours: RESET_TTL_HOURS,
          locale: (body?.locale ?? "en") as EmailLocale,
        });
        try {
          const result = await emailDelivery.send({
            to: invite.email,
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html,
          });
          deliveryStatus = result.status;
          deliveryError = result.error;
        } catch {
          deliveryStatus = "failed";
          deliveryError = "EMAIL_PROVIDER_ERROR";
        }
      }

      return c.json(
        {
          invite,
          resetUrl,
          token,
          deliveryStatus,
          ...(deliveryError ? { deliveryError } : {}),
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
