import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  FxRateTypeSchema,
  type OpsDomainEvent,
  newUuidV7,
} from "@zeroerp/contracts";
import { computeAllocationFx } from "@zeroerp/core";
import { runInOrgTx } from "@zeroerp/db";
import { LedgerDomainError, LedgerQueryService } from "@zeroerp/ledger";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireApprover,
  requireEntity,
  requireHuman,
  toHumanPostingActor,
} from "../middleware/auth.ts";

export function createSettlementRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.use("*", requireHuman("member"), requireEntity(db));

  app.get("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("ops.payments")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("payment_date", "desc")
        .limit(100)
        .execute(),
    );
    return c.json({ items });
  });

  app.post("/", requireApprover(), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        direction: z.enum(["inbound", "outbound"]),
        contactId: z.string().uuid(),
        paymentDate: FiscalDateSchema,
        currency: CurrencyCodeSchema,
        grossAmountTx: DecimalStringSchema,
        bankFeeTx: DecimalStringSchema.default("0.00"),
        whtDeductedTx: DecimalStringSchema.default("0.00"),
        netCashTx: DecimalStringSchema,
        settlementFxRate: DecimalStringSchema.default("1"),
        settlementFxType: FxRateTypeSchema.default("identity"),
        cashAccountId: z.string().uuid(),
        attachmentSha256: z.string().length(64).optional(),
        allocations: z
          .array(
            z.object({
              documentId: z.string().uuid(),
              allocatedDocCcy: DecimalStringSchema,
            }),
          )
          .min(1),
      })
      .parse(await c.req.json());

    try {
      const result = await runInOrgTx(db, p.orgId, async (tx) => {
        const entity = await tx
          .selectFrom("sys.entities")
          .select(["functional_currency", "functional_currency_scale", "active_pack_id"])
          .where("id", "=", entityId)
          .executeTakeFirstOrThrow();

        const querySvc = new LedgerQueryService(tx);
        const sysAccounts = await querySvc.getSystemAccounts(entityId);
        const pack = runtime.moduleRegistry.getLocalizationPack(entity.active_pack_id);
        const paymentId = newUuidV7();
        const eventId = newUuidV7();

        // Compute allocation FX details via SettlementService inside the same TX
        const {
          paymentId: persistedPaymentId,
          realizedFxTotalBase,
          journalEntryId,
        } = await (async () => {
          // Pre-read docs to build exact SettlementPosted event for pure pack posting plan
          const docs = await tx
            .selectFrom("ops.commercial_documents")
            .select(["id", "fx_rate", "currency", "grand_total_tx", "tax_total_tx"])
            .where("entity_id", "=", entityId)
            .where(
              "id",
              "in",
              body.allocations.map((a) => a.documentId),
            )
            .forUpdate()
            .execute();

          const docMap = new Map(docs.map((d) => [d.id, d]));
          const firstDoc = docMap.get(body.allocations[0]!.documentId);
          if (!firstDoc) throw new Error("ALLOCATION_DOCUMENT_NOT_FOUND");

          const computedAllocs = body.allocations.map((a) => {
            const d = docMap.get(a.documentId)!;
            const fx = computeAllocationFx({
              direction: body.direction,
              allocatedDocCcy: a.allocatedDocCcy,
              bookingFxRate: d.fx_rate,
              settlementFxRate: body.settlementFxRate,
              scale: entity.functional_currency_scale,
            });
            return {
              documentId: a.documentId,
              allocatedDocCcy: a.allocatedDocCcy,
              bookingFxRate: d.fx_rate,
              settlementFxRate: body.settlementFxRate,
              settledFunctionalCcy: fx.settledFunctionalCcy,
              realizedFxGainLoss: fx.realizedFxGainLoss,
            };
          });

          const event: OpsDomainEvent = {
            eventId,
            eventType: "SettlementPosted",
            schemaVersion: 1,
            orgId: p.orgId,
            entityId,
            occurredAt: new Date().toISOString(),
            accountingDate: body.paymentDate,
            actor: toHumanPostingActor(p),
            correlationId: c.get("traceId"),
            idempotencyKey: c.req.header("idempotency-key") ?? `settlement:${paymentId}`,
            payload: {
              paymentId,
              direction: body.direction,
              contactId: body.contactId,
              paymentDate: body.paymentDate,
              currency: body.currency,
              grossAmountTx: body.grossAmountTx,
              bankFeeTx: body.bankFeeTx,
              whtDeductedTx: body.whtDeductedTx,
              netCashTx: body.netCashTx,
              settlementFxRate: body.settlementFxRate,
              settlementFxType: body.settlementFxType,
              cashAccountId: body.cashAccountId,
              allocations: computedAllocs,
            },
          };

          const plan = pack.buildPostingPlan(event, sysAccounts, {
            functionalCurrency: entity.functional_currency as typeof body.currency,
            functionalScale: entity.functional_currency_scale,
            rates: {},
          });

          const settled = await runtime.settlements.recordSettlement(tx, {
            id: paymentId,
            orgId: p.orgId,
            entityId,
            direction: body.direction,
            contactId: body.contactId,
            paymentDate: body.paymentDate,
            currency: body.currency,
            functionalScale: entity.functional_currency_scale,
            grossAmountTx: body.grossAmountTx,
            bankFeeTx: body.bankFeeTx,
            whtDeductedTx: body.whtDeductedTx,
            netCashTx: body.netCashTx,
            settlementFxRate: body.settlementFxRate,
            settlementFxType: body.settlementFxType,
            cashAccountId: body.cashAccountId,
            journalEntryId: plan.entryId,
            ...(body.attachmentSha256 ? { attachmentSha256: body.attachmentSha256 } : {}),
            allocations: body.allocations,
          });

          await runtime.ledgerPosting.postEntry(tx, plan);
          const totalFx = settled.allocations
            .reduce((acc, item) => acc.plus(item.realizedFxGainLoss), new Decimal(0))
            .toFixed(entity.functional_currency_scale);
          return {
            paymentId: settled.paymentId,
            realizedFxTotalBase: totalFx,
            journalEntryId: plan.entryId,
          };
        })();

        return { paymentId: persistedPaymentId, journalEntryId, realizedFxTotalBase };
      });

      return c.json(result, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  return app;
}
