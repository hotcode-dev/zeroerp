import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { DraftKindSchema, ModuleSlugSchema } from "@zeroerp/contracts";
import { LedgerDomainError } from "@zeroerp/ledger";
import { DraftConflictError, type ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireApprover,
  requireEntity,
  requireHuman,
  toHumanPostingActor,
} from "../middleware/auth.ts";

const DraftListResponseSchema = z
  .object({
    routine: z.array(z.record(z.string(), z.unknown())),
    needsAttention: z.array(z.record(z.string(), z.unknown())),
    rejected: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .openapi("DraftInboxResponse");

const ApproveBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    contentSha256: z.string().min(12),
  })
  .openapi("ApproveDraftRequest");

const ApproveResponseSchema = z
  .object({
    documentId: z.string(),
    journalEntryId: z.string(),
    docNumber: z.string(),
  })
  .openapi("ApproveDraftResponse");

const BulkApproveBodySchema = z
  .object({
    items: z
      .array(
        z.object({
          draftId: z.string().uuid(),
          expectedVersion: z.number().int().positive(),
          contentSha256: z.string().min(12),
        }),
      )
      .min(1)
      .max(100),
  })
  .openapi("BulkApproveRequest");

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Drafts"],
  responses: {
    200: {
      description: "Inbox split",
      content: { "application/json": { schema: DraftListResponseSchema } },
    },
  },
});

const approveRoute = createRoute({
  method: "post",
  path: "/{id}/approve",
  tags: ["Drafts"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: ApproveBodySchema } } },
  },
  responses: {
    200: {
      description: "Posted",
      content: { "application/json": { schema: ApproveResponseSchema } },
    },
    403: { description: "Forbidden (non-human or insufficient role)" },
    409: { description: "Draft version/hash conflict" },
    422: { description: "Structured ledger or period error" },
  },
});

export function createDraftRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    app.use("*", requireEntity(db));
  }

  app.openapi(listRoute, async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const limit = Math.min(Number(c.req.query("limit") ?? "100") || 100, 200);
    const includeRejected = c.req.query("includeRejected") === "true";
    const inbox = await runtime!.drafts.listInbox(runtime!.db.db, {
      orgId: p.orgId,
      entityId,
      limit,
      includeRejected,
    });
    return c.json(
      {
        routine: inbox.routine as unknown as Record<string, unknown>[],
        needsAttention: inbox.needsAttention as unknown as Record<string, unknown>[],
        ...(includeRejected
          ? { rejected: inbox.rejected as unknown as Record<string, unknown>[] }
          : {}),
      },
      200,
    );
  });

  if (runtime) {
    const dbRef = runtime.db.db;

    app.post("/", requireHuman("member"), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const body = z
        .object({
          moduleId: ModuleSlugSchema.default("core.expenses"),
          kind: DraftKindSchema,
          payload: z.record(z.string(), z.unknown()),
          attachmentSha256: z.string().length(64).optional(),
          idempotencyKey: z.string().optional(),
        })
        .parse(await c.req.json());

      const created = await runtime.drafts.createDraft(dbRef, {
        orgId: p.orgId,
        entityId,
        moduleId: body.moduleId,
        kind: body.kind,
        payload: body.payload,
        sourceActor: "human",
        actorId: p.userId,
        sourceChannel: "web",
        ...(body.attachmentSha256 ? { attachmentSha256: body.attachmentSha256 } : {}),
        ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
      });
      return c.json(created, 201);
    });

    app.get("/:id", async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const draft = await runtime.drafts.getDraft(dbRef, p.orgId, entityId, c.req.param("id"));
      if (!draft) {
        return c.json({ code: "DRAFT_NOT_FOUND", message: "Draft not found." }, 404);
      }
      return c.json(draft);
    });

    app.patch("/:id", requireHuman("member"), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const body = z
        .object({
          expectedVersion: z.number().int().positive(),
          payload: z.record(z.string(), z.unknown()),
        })
        .parse(await c.req.json());

      try {
        const updated = await runtime.drafts.updateDraft(dbRef, {
          orgId: p.orgId,
          entityId,
          draftId: c.req.param("id"),
          expectedVersion: body.expectedVersion,
          payload: body.payload,
          actorType: "human",
          actorId: p.userId,
        });
        return c.json(updated);
      } catch (err) {
        if (err instanceof DraftConflictError) {
          return c.json(err.conflict, 409);
        }
        throw err;
      }
    });

    // Bulk Approve MUST be registered before /:id/approve or with explicit path match
    app.post("/bulk-approve", requireApprover(), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const body = BulkApproveBodySchema.parse(await c.req.json());

      // Check upfront if any draft is needs_attention -> HTTP 422
      const draftsToCheck = await Promise.all(
        body.items.map((item) => runtime.drafts.getDraft(dbRef, p.orgId, entityId, item.draftId)),
      );
      const highRisk = draftsToCheck.filter((d) => d && d.riskTier !== "routine");
      if (highRisk.length > 0) {
        return c.json(
          {
            code: "BULK_APPROVE_NEEDS_ATTENTION_FORBIDDEN",
            message: "Bulk Approve rejects needs_attention drafts; inspect each individually.",
            draftIds: highRisk.map((d) => d!.id),
          },
          422,
        );
      }

      const result = await runtime.orchestrator.bulkApproveDrafts({
        orgId: p.orgId,
        entityId,
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
        items: body.items.map((i) => ({
          draftId: i.draftId,
          expectedVersion: i.expectedVersion,
          contentSha256: i.contentSha256,
        })),
      });
      return c.json(result);
    });

    app.post("/:id/reject", requireHuman("member"), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      await runtime.drafts.rejectDraft(dbRef, {
        orgId: p.orgId,
        entityId,
        draftId: c.req.param("id"),
      });
      return c.json({ ok: true });
    });

    app.post("/:id/restore", requireHuman("member"), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const restored = await runtime.drafts.restoreDraft(dbRef, {
        orgId: p.orgId,
        entityId,
        draftId: c.req.param("id"),
      });
      if (!restored) {
        return c.json(
          { code: "DRAFT_NOT_RESTORABLE", message: "Only rejected drafts can be restored." },
          404,
        );
      }
      return c.json(restored);
    });
  }

  // Register OpenAPI approve route with requireApprover guard
  app.use("/:id/approve", requireApprover());
  app.openapi(approveRoute, async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const idempotencyKey =
      c.req.header("idempotency-key") ?? `approve:${id}:v${body.expectedVersion}`;

    try {
      const res = await runtime!.orchestrator.approveAndPostDraft({
        orgId: p.orgId,
        entityId,
        draftId: id,
        expectedVersion: body.expectedVersion,
        contentSha256OrPrefix: body.contentSha256,
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
        idempotencyKey,
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof DraftConflictError) {
        return c.json(err.conflict, 409);
      }
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  return app;
}
