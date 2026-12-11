import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  FxRateTypeSchema,
  newUuidV7,
  type OpsDomainEvent,
} from "@zeroerp/contracts";
import { computeAllocationFx } from "@zeroerp/core";
import { type PgBoss, runInOrgTx, toPgBossDb } from "@zeroerp/db";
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

export function createSettlementRoutes(runtime: ZeroErpRuntime | null, boss?: PgBoss) {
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
        taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
        whtIncomeType: z.string().min(1).max(64).optional(),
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
          .select([
            "legal_name",
            "legal_name_local",
            "tax_id",
            "branch_code",
            "functional_currency",
            "functional_currency_scale",
            "active_pack_id",
          ])
          .where("id", "=", entityId)
          .executeTakeFirstOrThrow();

        const contact = await tx
          .selectFrom("ops.contacts")
          .select(["name", "tax_id", "sub_unit_code", "legal_type"])
          .where("entity_id", "=", entityId)
          .where("id", "=", body.contactId)
          .executeTakeFirstOrThrow();

        const querySvc = new LedgerQueryService(tx);
        const sysAccounts = await querySvc.getSystemAccounts(entityId);
        const pack = runtime.moduleRegistry.getLocalizationPack(entity.active_pack_id);
        const paymentId = newUuidV7();
        const eventId = newUuidV7();
        const scale = entity.functional_currency_scale;
        const issuerSnapshot = {
          legalName: entity.legal_name,
          legalNameLocal: entity.legal_name_local,
          taxId: entity.tax_id,
          branchCode: entity.branch_code,
        };

        // Pre-read docs & deferred VAT lines to compute FX, cash-basis VAT reclassification, and statutory tax docs
        const docs = await tx
          .selectFrom("ops.commercial_documents")
          .select([
            "id",
            "fx_rate",
            "currency",
            "subtotal_tx",
            "grand_total_tx",
            "tax_total_tx",
            "tax_regime",
            "pack_id",
            "pack_version",
          ])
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

        const firstDocLine = await tx
          .selectFrom("ops.commercial_document_lines")
          .select(["wht_income_type", "tax_borne_by"])
          .where("entity_id", "=", entityId)
          .where("document_id", "=", firstDoc.id)
          .orderBy("line_no", "asc")
          .limit(1)
          .executeTakeFirst();

        const effectiveTaxBorneBy =
          body.taxBorneBy ??
          (firstDocLine?.tax_borne_by as
            | "payee"
            | "payer_one_time"
            | "payer_recurring"
            | undefined) ??
          "payee";
        const effectiveWhtIncomeType = body.whtIncomeType ?? firstDocLine?.wht_income_type ?? null;
        const whtAbsorbedBase =
          body.direction === "outbound" &&
          effectiveTaxBorneBy !== "payee" &&
          new Decimal(body.whtDeductedTx).gt(0)
            ? new Decimal(body.whtDeductedTx)
                .mul(body.settlementFxRate)
                .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP)
                .toFixed(scale)
            : undefined;

        const deferredVatRows = await tx
          .selectFrom("ops.document_tax_lines")
          .select([
            "document_id",
            "tax_rate",
            "taxable_base_tx",
            "tax_amount_tx",
            "tax_amount_base_ccy",
          ])
          .where("entity_id", "=", entityId)
          .where(
            "document_id",
            "in",
            body.allocations.map((a) => a.documentId),
          )
          .where("tax_type", "=", "vat_output_deferred")
          .execute();
        const deferredByDoc = new Map<
          string,
          { rate: Decimal; baseTx: Decimal; vatTx: Decimal; vatBase: Decimal }
        >();
        for (const r of deferredVatRows) {
          const prev = deferredByDoc.get(r.document_id);
          if (!prev) {
            deferredByDoc.set(r.document_id, {
              rate: new Decimal(r.tax_rate),
              baseTx: new Decimal(r.taxable_base_tx),
              vatTx: new Decimal(r.tax_amount_tx),
              vatBase: new Decimal(r.tax_amount_base_ccy),
            });
          } else {
            prev.baseTx = prev.baseTx.plus(r.taxable_base_tx);
            prev.vatTx = prev.vatTx.plus(r.tax_amount_tx);
            prev.vatBase = prev.vatBase.plus(r.tax_amount_base_ccy);
          }
        }

        const pendingTaxInvoices: Array<{
          documentId: string;
          packId: string;
          packVersion: string;
          rate: string;
          dueBaseTx: string;
          dueVatTx: string;
          dueBaseBase: string;
          dueVatBase: string;
        }> = [];

        const computedAllocs = [];
        for (const a of body.allocations) {
          const d = docMap.get(a.documentId)!;
          const fx = computeAllocationFx({
            direction: body.direction,
            allocatedDocCcy: a.allocatedDocCcy,
            bookingFxRate: d.fx_rate,
            settlementFxRate: body.settlementFxRate,
            scale,
          });

          let deferredVatClearedBase: string | undefined;
          let outputVatDueBase: string | undefined;

          // Service cash-basis VAT (§78/1 & §9): reclassify Deferred Output VAT on payment and queue Tax Invoice issuance.
          const defVat = deferredByDoc.get(d.id);
          if (
            body.direction === "inbound" &&
            d.tax_regime === "vat_registered" &&
            defVat?.vatTx.gt(0) &&
            new Decimal(d.grand_total_tx).gt(0)
          ) {
            const ratio = new Decimal(a.allocatedDocCcy).div(d.grand_total_tx);
            const clearedBase = defVat.vatBase
              .mul(ratio)
              .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
            const dueVatTx = defVat.vatTx.mul(ratio).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
            const dueBaseTx = defVat.baseTx
              .mul(ratio)
              .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
            const dueVatBase = dueVatTx
              .mul(body.settlementFxRate)
              .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
            const dueBaseBase = dueBaseTx
              .mul(body.settlementFxRate)
              .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);

            deferredVatClearedBase = clearedBase.toFixed(scale);
            outputVatDueBase = dueVatBase.toFixed(scale);

            pendingTaxInvoices.push({
              documentId: d.id,
              packId: d.pack_id,
              packVersion: d.pack_version,
              rate: defVat.rate.toFixed(6),
              dueBaseTx: dueBaseTx.toFixed(scale),
              dueVatTx: dueVatTx.toFixed(scale),
              dueBaseBase: dueBaseBase.toFixed(scale),
              dueVatBase: dueVatBase.toFixed(scale),
            });
          }

          computedAllocs.push({
            documentId: a.documentId,
            allocatedDocCcy: a.allocatedDocCcy,
            bookingFxRate: d.fx_rate,
            settlementFxRate: body.settlementFxRate,
            settledFunctionalCcy: fx.settledFunctionalCcy,
            realizedFxGainLoss: fx.realizedFxGainLoss,
            ...(deferredVatClearedBase ? { deferredVatClearedBase } : {}),
            ...(outputVatDueBase ? { outputVatDueBase } : {}),
          });
        }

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
            ...(whtAbsorbedBase ? { whtAbsorbedBase } : {}),
            netCashTx: body.netCashTx,
            settlementFxRate: body.settlementFxRate,
            settlementFxType: body.settlementFxType,
            cashAccountId: body.cashAccountId,
            allocations: computedAllocs,
          },
        };

        const plan = pack.buildPostingPlan(event, sysAccounts, {
          functionalCurrency: entity.functional_currency as typeof body.currency,
          functionalScale: scale,
          rates: {},
        });

        // 1. Insert `ops.payments` + `ops.payment_allocations` first so `ops.tax_documents.payment_id` FK holds.
        const settled = await runtime.settlements.recordSettlement(tx, {
          id: paymentId,
          orgId: p.orgId,
          entityId,
          direction: body.direction,
          contactId: body.contactId,
          paymentDate: body.paymentDate,
          currency: body.currency,
          functionalScale: scale,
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

        // 2. Issue payment-time statutory Tax Invoices & link back to `ops.payment_allocations`.
        const issuedTaxDocIds: string[] = [];
        const taxLineInserts: Array<{
          documentId: string;
          taxDocumentId: string | null;
          taxType: "vat_output" | "wht_payable" | "wht_receivable";
          taxRate: string;
          taxableBaseTx: string;
          taxAmountTx: string;
          taxableBaseBaseCcy: string;
          taxAmountBaseCcy: string;
          pndForm: "pnd3" | "pnd53" | "pnd54" | null;
          packId: string;
          packVersion: string;
        }> = [];
        const pdfJobsToEnqueue: Array<{
          packId: string;
          documentId: string;
          taxDocumentId: string;
          docKind: "tax_invoice_receipt" | "wht_50_tawi";
        }> = [];

        for (const pti of pendingTaxInvoices) {
          const tivSeq = await runtime.sequences.nextNumber(tx, {
            orgId: p.orgId,
            entityId,
            branchCode: entity.branch_code,
            docType: "tax_invoice",
            docDate: body.paymentDate,
          });
          const issuedTiv = await runtime.documents.issueTaxDocument(tx, {
            orgId: p.orgId,
            entityId,
            docType: "tax_invoice",
            docNumber: tivSeq.formatted,
            issueDate: body.paymentDate,
            commercialDocumentId: pti.documentId,
            paymentId,
            issuerSnapshot,
          });
          issuedTaxDocIds.push(issuedTiv.id);
          await tx
            .updateTable("ops.payment_allocations")
            .set({ tax_document_id: issuedTiv.id })
            .where("entity_id", "=", entityId)
            .where("payment_id", "=", paymentId)
            .where("document_id", "=", pti.documentId)
            .execute();
          taxLineInserts.push({
            documentId: pti.documentId,
            taxDocumentId: issuedTiv.id,
            taxType: "vat_output",
            taxRate: pti.rate,
            taxableBaseTx: pti.dueBaseTx,
            taxAmountTx: pti.dueVatTx,
            taxableBaseBaseCcy: pti.dueBaseBase,
            taxAmountBaseCcy: pti.dueVatBase,
            pndForm: null,
            packId: pti.packId,
            packVersion: pti.packVersion,
          });
          pdfJobsToEnqueue.push({
            packId: pti.packId,
            documentId: pti.documentId,
            taxDocumentId: issuedTiv.id,
            docKind: "tax_invoice_receipt",
          });
        }

        // 3. If WHT is deducted on an outbound payment, issue a statutory 50 Tawi certificate.
        const whtDec = new Decimal(body.whtDeductedTx);
        if (whtDec.gt(0)) {
          const whtBaseCcy = whtDec
            .mul(body.settlementFxRate)
            .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
          const preVatBaseTx = new Decimal(body.grossAmountTx)
            .minus(
              new Decimal(firstDoc.tax_total_tx).gt(0) && new Decimal(firstDoc.grand_total_tx).gt(0)
                ? new Decimal(firstDoc.tax_total_tx)
                    .mul(body.grossAmountTx)
                    .div(firstDoc.grand_total_tx)
                : new Decimal(0),
            )
            .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
          const preVatBaseCcy = preVatBaseTx
            .mul(body.settlementFxRate)
            .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
          const effectiveRate = preVatBaseTx.gt(0)
            ? whtDec.div(preVatBaseTx).toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
            : new Decimal(0);
          const pndForm: "pnd3" | "pnd53" | "pnd54" =
            contact.legal_type === "individual"
              ? "pnd3"
              : contact.legal_type === "foreign_corporate"
                ? "pnd54"
                : "pnd53";

          if (body.direction === "outbound") {
            const whtSeq = await runtime.sequences.nextNumber(tx, {
              orgId: p.orgId,
              entityId,
              branchCode: entity.branch_code,
              docType: "wht_certificate",
              docDate: body.paymentDate,
            });
            const issuedWht = await runtime.documents.issueTaxDocument(tx, {
              orgId: p.orgId,
              entityId,
              docType: "wht_certificate",
              docNumber: whtSeq.formatted,
              whtBookNo: body.paymentDate.slice(0, 4),
              whtSeqNo: whtSeq.seq,
              issueDate: body.paymentDate,
              commercialDocumentId: firstDoc.id,
              paymentId,
              issuerSnapshot,
            });
            issuedTaxDocIds.push(issuedWht.id);
            taxLineInserts.push({
              documentId: firstDoc.id,
              taxDocumentId: issuedWht.id,
              taxType: "wht_payable",
              taxRate: effectiveRate.toFixed(6),
              taxableBaseTx: preVatBaseTx.toFixed(scale),
              taxAmountTx: whtDec.toFixed(scale),
              taxableBaseBaseCcy: preVatBaseCcy.toFixed(scale),
              taxAmountBaseCcy: whtBaseCcy.toFixed(scale),
              pndForm,
              packId: firstDoc.pack_id,
              packVersion: firstDoc.pack_version,
            });
            pdfJobsToEnqueue.push({
              packId: firstDoc.pack_id,
              documentId: firstDoc.id,
              taxDocumentId: issuedWht.id,
              docKind: "wht_50_tawi",
            });
          } else {
            taxLineInserts.push({
              documentId: firstDoc.id,
              taxDocumentId: null,
              taxType: "wht_receivable",
              taxRate: effectiveRate.toFixed(6),
              taxableBaseTx: preVatBaseTx.toFixed(scale),
              taxAmountTx: whtDec.toFixed(scale),
              taxableBaseBaseCcy: preVatBaseCcy.toFixed(scale),
              taxAmountBaseCcy: whtBaseCcy.toFixed(scale),
              pndForm,
              packId: firstDoc.pack_id,
              packVersion: firstDoc.pack_version,
            });
          }
        }

        if (taxLineInserts.length > 0) {
          await tx
            .insertInto("ops.document_tax_lines")
            .values(
              taxLineInserts.map((tl) => ({
                id: newUuidV7(),
                org_id: p.orgId,
                entity_id: entityId,
                document_id: tl.documentId,
                tax_document_id: tl.taxDocumentId,
                payment_id: paymentId,
                tax_type: tl.taxType,
                tax_rate: tl.taxRate,
                taxable_base_tx: tl.taxableBaseTx,
                tax_amount_tx: tl.taxAmountTx,
                taxable_base_base_ccy: tl.taxableBaseBaseCcy,
                tax_amount_base_ccy: tl.taxAmountBaseCcy,
                tax_point_date: body.paymentDate,
                tax_month: body.paymentDate.slice(0, 7),
                tax_reporting_action: "normal",
                wht_income_type:
                  tl.taxType === "wht_payable" || tl.taxType === "wht_receivable"
                    ? effectiveWhtIncomeType
                    : null,
                pnd_form: tl.pndForm,
                counterparty_tax_id_snapshot: contact.tax_id ?? null,
                counterparty_branch_snapshot: contact.sub_unit_code ?? null,
                counterparty_name_snapshot: contact.name,
                pack_id: tl.packId,
                pack_version: tl.packVersion,
              })),
            )
            .execute();
        }

        await runtime.ledgerPosting.postEntry(tx, plan);

        if (boss && pack.resolveDocumentTemplate) {
          for (const job of pdfJobsToEnqueue) {
            await boss.send(
              "pdf.render",
              {
                orgId: p.orgId,
                entityId,
                packId: job.packId,
                documentId: job.documentId,
                taxDocumentId: job.taxDocumentId,
                docKind: job.docKind,
              },
              { db: toPgBossDb(tx) },
            );
          }
        }

        const totalFx = settled.allocations
          .reduce((acc, item) => acc.plus(item.realizedFxGainLoss), new Decimal(0))
          .toFixed(scale);

        return {
          paymentId: settled.paymentId,
          journalEntryId: plan.entryId,
          realizedFxTotalBase: totalFx,
          ...(issuedTaxDocIds.length > 0 ? { taxDocumentIds: issuedTaxDocIds } : {}),
        };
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
