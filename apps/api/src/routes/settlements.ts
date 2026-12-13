import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  FxRateTypeSchema,
} from "@zeroerp/contracts";
import { type PgBoss, runInOrgTx } from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
  toHumanPostingActor,
} from "../middleware/auth.ts";

const SettlementAllocationRequestSchema = z.object({
  documentId: z.string().uuid(),
  allocatedDocCcy: DecimalStringSchema,
  whtDeductedTx: DecimalStringSchema.optional(),
  whtIncomeType: z.string().min(1).max(64).optional(),
  taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
});

const PostSettlementBodySchema = z
  .object({
    direction: z.enum(["inbound", "outbound"]),
    contactId: z.string().uuid(),
    paymentDate: FiscalDateSchema,
    currency: CurrencyCodeSchema,
    grossAmountTx: DecimalStringSchema,
    bankFeeTx: DecimalStringSchema.default("0.00"),
    whtDeductedTx: DecimalStringSchema.default("0.00"),
    netCashTx: DecimalStringSchema,
    taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
    whtIncomeType: z.string().min(1).max(64).optional(),
    settlementFxRate: DecimalStringSchema.optional(),
    settlementFxType: FxRateTypeSchema.optional(),
    settlementFxDate: FiscalDateSchema.optional(),
    settlementFxSource: z.string().min(1).max(64).optional(),
    cashAccountId: z.string().uuid(),
    attachmentSha256: z.string().length(64).optional(),
    allocations: z.array(SettlementAllocationRequestSchema).min(1),
  })
  .openapi("PostSettlementRequest");

const PostSettlementResponseSchema = z
  .object({
    paymentId: z.string().uuid(),
    journalEntryId: z.string().uuid(),
    realizedFxTotalBase: DecimalStringSchema,
    taxDocumentIds: z.array(z.string().uuid()).optional(),
    cashJournalLineId: z.string().uuid().optional(),
  })
  .openapi("PostSettlementResponse");

const listSettlementsRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Settlements"],
  responses: {
    200: {
      description: "List of settlements for the active entity",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(z.record(z.string(), z.unknown())) }),
        },
      },
    },
    503: { description: "Runtime unavailable" },
  },
});

const postSettlementRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Settlements"],
  request: {
    body: { content: { "application/json": { schema: PostSettlementBodySchema } } },
  },
  responses: {
    201: {
      description: "Settlement posted",
      content: { "application/json": { schema: PostSettlementResponseSchema } },
    },
    422: { description: "Ledger or settlement validation error" },
    503: { description: "Runtime unavailable" },
  },
});

const ReverseSettlementBodySchema = z
  .object({
    reason: z.string().min(1).max(300),
  })
  .openapi("ReverseSettlementRequest");

const ReverseSettlementResponseSchema = z
  .object({
    reversalJournalEntryId: z.string().uuid(),
    effectiveDate: FiscalDateSchema,
    unreconciledLinksCount: z.number().int().nonnegative(),
  })
  .openapi("ReverseSettlementResponse");

const reverseSettlementRoute = createRoute({
  method: "post",
  path: "/{id}/reverse",
  tags: ["Settlements"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: ReverseSettlementBodySchema } } },
  },
  responses: {
    200: {
      description: "Settlement reversed",
      content: { "application/json": { schema: ReverseSettlementResponseSchema } },
    },
    404: { description: "Payment not found" },
    422: { description: "Period soft-closed, locked tax document, or already reversed" },
    503: { description: "Runtime unavailable" },
  },
});

export function createSettlementRoutes(runtime: ZeroErpRuntime | null, _boss?: PgBoss) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    app.use("*", requireEntity(db), requirePermission("settlements:read"));
  }

  app.openapi(listSettlementsRoute, async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      tx
        .selectFrom("ops.payments")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("payment_date", "desc")
        .limit(100)
        .execute(),
    );
    return c.json({ items }, 200);
  });

  if (db) {
    app.use("/", async (c, next) => {
      if (c.req.method === "POST") {
        return requirePermission("settlements:write")(c, next);
      }
      return next();
    });
  }

  app.openapi(postSettlementRoute, async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = c.req.valid("json");

    try {
      const idempotencyKey = c.req.header("idempotency-key");
      const result = await runtime.orchestrator.postSettlement({
        orgId: p.orgId,
        entityId,
        direction: body.direction,
        contactId: body.contactId,
        paymentDate: body.paymentDate,
        currency: body.currency,
        grossAmountTx: body.grossAmountTx,
        bankFeeTx: body.bankFeeTx,
        whtDeductedTx: body.whtDeductedTx,
        netCashTx: body.netCashTx,
        ...(body.taxBorneBy ? { taxBorneBy: body.taxBorneBy } : {}),
        ...(body.whtIncomeType ? { whtIncomeType: body.whtIncomeType } : {}),
        ...(body.settlementFxRate ? { settlementFxRate: body.settlementFxRate } : {}),
        ...(body.settlementFxType ? { settlementFxType: body.settlementFxType } : {}),
        ...(body.settlementFxDate ? { settlementFxDate: body.settlementFxDate } : {}),
        ...(body.settlementFxSource ? { settlementFxSource: body.settlementFxSource } : {}),
        cashAccountId: body.cashAccountId,
        ...(body.attachmentSha256 ? { attachmentSha256: body.attachmentSha256 } : {}),
        allocations: body.allocations.map((a) => ({
          documentId: a.documentId,
          allocatedDocCcy: a.allocatedDocCcy,
          ...(a.whtDeductedTx !== undefined ? { whtDeductedTx: a.whtDeductedTx } : {}),
          ...(a.whtIncomeType ? { whtIncomeType: a.whtIncomeType } : {}),
          ...(a.taxBorneBy ? { taxBorneBy: a.taxBorneBy } : {}),
        })),
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (
        err instanceof Error &&
        (err.message.startsWith("SETTLEMENT_") || err.message.startsWith("ALLOCATION_"))
      ) {
        const code = err.message.split(":")[0] ?? "SETTLEMENT_VALIDATION_ERROR";
        return c.json({ code, message: err.message }, 422);
      }
      throw err;
    }
  });

  if (db) {
    app.use("/:id/reverse", requirePermission("settlements:write"));
  }

  app.openapi(reverseSettlementRoute, async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const result = await runtime.orchestrator.reversePayment({
        orgId: p.orgId,
        entityId,
        paymentId: id,
        reason: body.reason,
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof Error && err.message.startsWith("PAYMENT_NOT_FOUND")) {
        return c.json({ code: "PAYMENT_NOT_FOUND", message: err.message }, 404);
      }
      if (err instanceof Error && err.message.startsWith("PAYMENT_")) {
        return c.json({ code: err.message.split(":")[0], message: err.message }, 422);
      }
      throw err;
    }
  });

  return app;
}
