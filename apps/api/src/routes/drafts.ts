import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  DraftKindSchema,
  FiscalDateSchema,
  ModuleSlugSchema,
} from "@zeroerp/contracts";
import { ProcurementDomainError } from "@zeroerp/core";
import { LedgerDomainError } from "@zeroerp/ledger";
import { DraftConflictError, type ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
  resolvePrincipalRbacRole,
  toHumanPostingActor,
} from "../middleware/auth.ts";
import { principalHasPermission } from "../services/auth.service.ts";

const OptionalUuid = z.union([z.string().uuid(), z.literal("")]).optional();
const OptionalDate = z.union([FiscalDateSchema, z.literal("")]).optional();
const OptionalDecimal = z.union([DecimalStringSchema, z.literal("")]).optional();

const DocumentDraftPartialPayloadSchema = z
  .object({
    contactId: OptionalUuid,
    accountId: OptionalUuid,
    docDate: OptionalDate,
    dueDate: OptionalDate,
    taxDate: OptionalDate,
    amount: OptionalDecimal,
    currency: CurrencyCodeSchema.optional(),
    fxRate: OptionalDecimal,
    description: z.string().max(1000).optional(),
    taxPoint: z.enum(["accrual", "cash"]).optional(),
    taxDeductibility: z.enum(["deductible", "non_deductible", "exempt"]).optional(),
    isReverseCharge: z.boolean().optional(),
    taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
    isContinuousContract: z.boolean().optional(),
    whtIncomeType: z.string().max(64).optional(),
    lines: z
      .array(
        z
          .object({
            itemId: OptionalUuid,
            description: z.string().optional(),
            accountId: OptionalUuid,
            quantity: OptionalDecimal,
            unitPriceTx: OptionalDecimal,
            lineAmountTx: OptionalDecimal,
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

const PaymentDraftPartialPayloadSchema = z
  .object({
    direction: z.enum(["inbound", "outbound"]).optional(),
    contactId: OptionalUuid,
    cashAccountId: OptionalUuid,
    accountId: OptionalUuid,
    paymentDate: OptionalDate,
    docDate: OptionalDate,
    currency: CurrencyCodeSchema.optional(),
    grossAmountTx: OptionalDecimal,
    bankFeeTx: OptionalDecimal,
    whtDeductedTx: OptionalDecimal,
    netCashTx: OptionalDecimal,
    amount: OptionalDecimal,
    fxRate: OptionalDecimal,
    settlementFxRate: OptionalDecimal,
    description: z.string().max(1000).optional(),
    taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
    whtIncomeType: z.string().max(64).optional(),
    allocations: z
      .array(
        z
          .object({
            documentId: z.string().uuid(),
            allocatedDocCcy: DecimalStringSchema,
            whtDeductedTx: OptionalDecimal,
            whtIncomeType: z.string().max(64).optional(),
            taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

function validateDraftPayloadByKind(kind: string, payload: Record<string, unknown>) {
  if (kind === "core.payment") {
    return PaymentDraftPartialPayloadSchema.parse(payload);
  }
  if (kind === "core.invoice" || kind === "core.bill" || kind === "core.expense") {
    return DocumentDraftPartialPayloadSchema.parse(payload);
  }
  return payload;
}

const DraftListResponseSchema = z
  .object({
    routine: z.array(z.record(z.string(), z.unknown())),
    needsAttention: z.array(z.record(z.string(), z.unknown())),
    rejected: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .openapi("DraftInboxResponse");

const PatchDraftBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    payload: z.record(z.string(), z.unknown()),
  })
  .openapi("PatchDraftRequest");

const ApproveBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    contentSha256: z.string().min(12),
    varianceOverrideReason: z.string().min(1).max(500).optional(),
  })
  .openapi("ApproveDraftRequest");

const ApproveResponseSchema = z
  .object({
    journalEntryId: z.string(),
    documentId: z.string().optional(),
    docNumber: z.string().optional(),
    paymentId: z.string().optional(),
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

const patchDraftRoute = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["Drafts"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: PatchDraftBodySchema } } },
  },
  responses: {
    200: {
      description: "Updated draft",
      content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
    },
    400: { description: "Payload validation failed" },
    404: { description: "Draft not found" },
    409: { description: "Draft version conflict" },
    503: { description: "Runtime unavailable" },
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
    app.use("/", async (c, next) => {
      if (c.req.method === "GET") {
        const p = getPrincipal(c);
        if (
          p.actorType === "human" &&
          !principalHasPermission(p, "drafts:read", c.get("entityId"))
        ) {
          return c.json(
            { code: "FORBIDDEN_PERMISSION", message: "Permission 'drafts:read' is required." },
            403,
          );
        }
      }
      return next();
    });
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

    app.post("/", requirePermission("drafts:write"), async (c) => {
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

    // Bulk Approve MUST be registered before /:id/approve or with explicit path match
    app.post("/bulk-approve", requirePermission("drafts:approve"), async (c) => {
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

    app.post("/:id/reject", requirePermission("drafts:write"), async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      await runtime.drafts.rejectDraft(dbRef, {
        orgId: p.orgId,
        entityId,
        draftId: c.req.param("id"),
      });
      return c.json({ ok: true });
    });

    app.post("/:id/restore", requirePermission("drafts:write"), async (c) => {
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

  // Register OpenAPI PATCH route with per-kind partial Zod validation
  if (db) {
    app.use("/:id", async (c, next) => {
      if (c.req.method === "PATCH") return requirePermission("drafts:write")(c, next);
      if (c.req.method === "GET") return requirePermission("drafts:read")(c, next);
      return next();
    });
  }
  app.openapi(patchDraftRoute, async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");

    const existing = await runtime.drafts.getDraft(runtime.db.db, p.orgId, entityId, id);
    if (!existing) {
      return c.json({ code: "DRAFT_NOT_FOUND", message: "Draft not found." }, 404);
    }

    const validatedPayload = validateDraftPayloadByKind(existing.kind, body.payload);

    try {
      const updated = await runtime.drafts.updateDraft(runtime.db.db, {
        orgId: p.orgId,
        entityId,
        draftId: id,
        expectedVersion: body.expectedVersion,
        payload: validatedPayload,
        actorType: "human",
        actorId: p.userId,
      });
      return c.json(updated as unknown as Record<string, unknown>, 200);
    } catch (err) {
      if (err instanceof DraftConflictError) {
        return c.json(err.conflict, 409);
      }
      throw err;
    }
  });

  // Register OpenAPI approve route with drafts:approve permission guard
  app.use("/:id/approve", requirePermission("drafts:approve"));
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
        approverRole: resolvePrincipalRbacRole(p, entityId),
        ...(body.varianceOverrideReason
          ? { varianceOverrideReason: body.varianceOverrideReason }
          : {}),
        correlationId: c.get("traceId"),
        idempotencyKey,
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof DraftConflictError) {
        return c.json(err.conflict, 409);
      }
      if (err instanceof ProcurementDomainError) {
        return c.json(
          {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
          err.statusCode as 400 | 403 | 404 | 422,
        );
      }
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (
        err instanceof Error &&
        (err.message.startsWith("PAYMENT_DRAFT_") ||
          err.message.startsWith("SETTLEMENT_") ||
          err.message.startsWith("ALLOCATION_"))
      ) {
        return c.json({ code: err.message.split(":")[0], message: err.message }, 422);
      }
      throw err;
    }
  });

  return app;
}
