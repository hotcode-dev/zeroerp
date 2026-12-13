import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type CounterpartyLegalType,
  type CurrencyCode,
  DecimalStringSchema,
  FiscalDateSchema,
  type FxRateType,
  newUuidV7,
  type OpsDomainEvent,
  type TaxRegime,
} from "@zeroerp/contracts";
import { type PgBoss, runInOrgTx, toPgBossDb } from "@zeroerp/db";
import { LedgerDomainError, LedgerQueryService } from "@zeroerp/ledger";
import { EInvoiceServiceError, type ZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
  toHumanPostingActor,
} from "../middleware/auth.ts";

export function createDocumentRoutes(runtime: ZeroErpRuntime | null, boss?: PgBoss) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.use("*", requireEntity(db), requirePermission("documents:read"));

  app.get("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const docType = c.req.query("docType");
    const status = c.req.query("status");
    const limit = Math.min(Number(c.req.query("limit") ?? "100") || 100, 100);

    const items = await runInOrgTx(db, p.orgId, (tx) => {
      let q = tx
        .selectFrom("ops.commercial_documents")
        .selectAll()
        .where("entity_id", "=", entityId);
      if (docType) q = q.where("doc_type", "=", docType);
      if (status) q = q.where("status", "=", status);
      return q.orderBy("issue_date", "desc").limit(limit).execute();
    });
    return c.json({ items });
  });

  app.get("/:id", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const docId = c.req.param("id");

    const data = await runInOrgTx(db, p.orgId, async (tx) => {
      const document = await tx
        .selectFrom("ops.commercial_documents")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("id", "=", docId)
        .executeTakeFirst();
      if (!document) return null;
      const lines = await tx
        .selectFrom("ops.commercial_document_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("document_id", "=", docId)
        .orderBy("line_no", "asc")
        .execute();
      const taxDocuments = await tx
        .selectFrom("ops.tax_documents")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("commercial_document_id", "=", docId)
        .execute();
      const taxLines = await tx
        .selectFrom("ops.document_tax_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("document_id", "=", docId)
        .execute();
      return { document, lines, taxDocuments, taxLines };
    });

    if (!data) {
      return c.json({ code: "DOCUMENT_NOT_FOUND", message: "Document not found." }, 404);
    }
    return c.json(data);
  });

  app.post("/:id/edit-correct", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        correctedAmountTx: DecimalStringSchema,
        reason: z.string().min(1).max(300),
      })
      .parse(await c.req.json());

    try {
      const res = await runtime.orchestrator.editAndCorrectDocument({
        orgId: p.orgId,
        entityId,
        originalDocumentId: c.req.param("id"),
        correctedAmountTx: body.correctedAmountTx,
        reason: body.reason,
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
      });
      return c.json(res);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  app.post("/:id/void", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z.object({ reason: z.string().min(1).max(300) }).parse(await c.req.json());

    try {
      const res = await runtime.orchestrator.voidDocument({
        orgId: p.orgId,
        entityId,
        documentId: c.req.param("id"),
        reason: body.reason,
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
      });
      return c.json(res);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  // Milestone 1B.1: Delayed Vendor Tax Invoice attachment (`TaxInvoiceAttached`: VAT_INPUT_DEFERRED -> VAT_INPUT)
  app.post("/:id/attach-tax-invoice", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const documentId = c.req.param("id");
    const body = z
      .object({
        vendorTaxInvoiceNo: z.string().min(1),
        claimDate: FiscalDateSchema,
        inputVatBase: DecimalStringSchema,
        taxableBaseBaseCcy: DecimalStringSchema,
      })
      .parse(await c.req.json());

    try {
      const res = await runInOrgTx(db, p.orgId, async (tx) => {
        const entity = await tx
          .selectFrom("sys.entities")
          .select(["functional_currency", "functional_currency_scale", "active_pack_id"])
          .where("id", "=", entityId)
          .executeTakeFirstOrThrow();
        const pack = runtime.packRegistry.get(entity.active_pack_id);
        const attached = await runtime.documents.attachVendorTaxInvoice(tx, {
          orgId: p.orgId,
          entityId,
          documentId,
          vendorTaxInvoiceNo: body.vendorTaxInvoiceNo,
          claimDate: body.claimDate,
          inputVatBase: body.inputVatBase,
          taxableBaseBaseCcy: body.taxableBaseBaseCcy,
          packId: pack.id,
          packVersion: pack.version,
        });

        const sysAccounts = await new LedgerQueryService(tx).getSystemAccounts(entityId);
        const event: OpsDomainEvent = {
          eventId: newUuidV7(),
          eventType: "TaxInvoiceAttached",
          schemaVersion: 1,
          orgId: p.orgId,
          entityId,
          occurredAt: new Date().toISOString(),
          accountingDate: body.claimDate,
          actor: toHumanPostingActor(p),
          correlationId: c.get("traceId"),
          idempotencyKey: `attach-tiv:${documentId}:${body.vendorTaxInvoiceNo}`,
          payload: {
            documentId,
            taxDocumentId: attached.taxDocumentId,
            vendorTaxInvoiceNo: body.vendorTaxInvoiceNo,
            claimDate: body.claimDate,
            inputVatBase: body.inputVatBase,
          },
        };
        const plan = pack.buildPostingPlan(event, sysAccounts, {
          functionalCurrency: entity.functional_currency as CurrencyCode,
          functionalScale: entity.functional_currency_scale,
          rates: {},
        });
        await runtime.ledgerPosting.postEntry(tx, plan);
        return { ...attached, journalEntryId: plan.entryId };
      });
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  // Milestone 1B.1: Credit Note (`CreditNotePosted`) inheriting parent document's pinned tax_regime/pack_version
  app.post("/:id/credit-note", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const originalDocumentId = c.req.param("id");
    const body = z
      .object({
        issueDate: FiscalDateSchema,
        amountTx: DecimalStringSchema,
        reasonCode: z.string().min(1),
        unpaidPortionVatBase: DecimalStringSchema.optional(),
        paidPortionVatBase: DecimalStringSchema.optional(),
      })
      .parse(await c.req.json());

    try {
      const res = await runInOrgTx(db, p.orgId, async (tx) => {
        const parent = await tx
          .selectFrom("ops.commercial_documents")
          .selectAll()
          .where("entity_id", "=", entityId)
          .where("id", "=", originalDocumentId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        const parentLines = await tx
          .selectFrom("ops.commercial_document_lines")
          .selectAll()
          .where("entity_id", "=", entityId)
          .where("document_id", "=", originalDocumentId)
          .orderBy("line_no", "asc")
          .execute();
        const entity = await tx
          .selectFrom("sys.entities")
          .select(["functional_currency", "functional_currency_scale", "branch_code"])
          .where("id", "=", entityId)
          .executeTakeFirstOrThrow();
        const contact = await tx
          .selectFrom("ops.contacts")
          .select(["name", "tax_id", "sub_unit_code", "legal_type"])
          .where("entity_id", "=", entityId)
          .where("id", "=", parent.contact_id)
          .executeTakeFirstOrThrow();

        const pack = runtime.packRegistry.get(parent.pack_id);
        const firstLine = parentLines[0]!;
        const cnLines = [
          {
            lineNo: 1,
            description: `Credit Note (${body.reasonCode}) for ${parent.doc_number}`,
            accountId: firstLine.account_id,
            quantity: "1",
            unitPriceTx: body.amountTx,
            lineAmountTx: body.amountTx,
            taxPoint: firstLine.tax_point as "accrual" | "cash",
            taxDeductibility: firstLine.tax_deductibility as
              | "deductible"
              | "non_deductible"
              | "exempt",
            isReverseCharge: false,
            taxBorneBy: "payee" as const,
            isContinuousContract: false,
          },
        ];

        const taxRes = pack.computeDocumentTaxes(
          {
            docType: "credit_note",
            taxRegime: parent.tax_regime as TaxRegime,
            currency: parent.currency as CurrencyCode,
            functionalCurrency: entity.functional_currency as CurrencyCode,
            fxRate: parent.fx_rate,
            counterpartyLegalType: contact.legal_type as CounterpartyLegalType,
            lines: cnLines,
          },
          body.issueDate,
        );

        const seq = await runtime.sequences.nextNumber(tx, {
          orgId: p.orgId,
          entityId,
          branchCode: entity.branch_code,
          docType: "credit_note",
          docDate: body.issueDate,
        });

        const cnId = newUuidV7();
        const sysAccounts = await new LedgerQueryService(tx).getSystemAccounts(entityId);
        const event: OpsDomainEvent = {
          eventId: newUuidV7(),
          eventType: "CreditNotePosted",
          schemaVersion: 1,
          orgId: p.orgId,
          entityId,
          occurredAt: new Date().toISOString(),
          accountingDate: body.issueDate,
          actor: toHumanPostingActor(p),
          correlationId: c.get("traceId"),
          idempotencyKey: `cn:${originalDocumentId}:${cnId}`,
          payload: {
            documentId: cnId,
            docNumber: seq.formatted,
            contactId: parent.contact_id,
            issueDate: body.issueDate,
            taxDate: body.issueDate,
            currency: parent.currency as CurrencyCode,
            fxRate: parent.fx_rate,
            fxRateType: parent.fx_rate_type as FxRateType,
            fxRateDate: parent.fx_rate_date,
            fxRateSource: parent.fx_rate_source,
            subtotalTx: taxRes.subtotalTx,
            taxTotalTx: taxRes.taxTotalTx,
            grandTotalTx: taxRes.grandTotalTx,
            taxRegime: parent.tax_regime as TaxRegime,
            taxReportingAction: "normal",
            originalDocumentId,
            reasonCode: body.reasonCode,
            ...(body.unpaidPortionVatBase
              ? { unpaidPortionVatBase: body.unpaidPortionVatBase }
              : {}),
            ...(body.paidPortionVatBase ? { paidPortionVatBase: body.paidPortionVatBase } : {}),
            lines: cnLines,
          },
        };

        const plan = pack.buildPostingPlan(event, sysAccounts, {
          functionalCurrency: entity.functional_currency as CurrencyCode,
          functionalScale: entity.functional_currency_scale,
          rates: {},
        });

        const grandBase = new Decimal(taxRes.grandTotalTx)
          .mul(parent.fx_rate)
          .toDecimalPlaces(entity.functional_currency_scale, Decimal.ROUND_HALF_UP)
          .toFixed(entity.functional_currency_scale);

        await runtime.documents.createPostedDocument(tx, {
          id: cnId,
          orgId: p.orgId,
          entityId,
          docType: "credit_note",
          docNumber: seq.formatted,
          contactId: parent.contact_id,
          issueDate: body.issueDate,
          taxDate: body.issueDate,
          currency: parent.currency as CurrencyCode,
          fxRate: parent.fx_rate,
          fxRateType: parent.fx_rate_type as FxRateType,
          fxRateDate: parent.fx_rate_date,
          fxRateSource: parent.fx_rate_source,
          subtotalTx: taxRes.subtotalTx,
          taxTotalTx: taxRes.taxTotalTx,
          grandTotalTx: taxRes.grandTotalTx,
          grandTotalBase: grandBase,
          packId: parent.pack_id,
          packVersion: parent.pack_version,
          parentDocumentId: originalDocumentId,
          journalEntryId: plan.entryId,
          issuerSnapshot: (typeof parent.issuer_snapshot_jsonb === "string"
            ? JSON.parse(parent.issuer_snapshot_jsonb)
            : parent.issuer_snapshot_jsonb) as Record<string, unknown>,
          lines: cnLines,
          taxLines: taxRes.taxLines,
          counterpartySnapshot: {
            name: contact.name,
            ...(contact.tax_id ? { taxId: contact.tax_id } : {}),
            ...(contact.sub_unit_code ? { branch: contact.sub_unit_code } : {}),
          },
        });

        // If paid VAT portion > 0, issue §86/10 sequential Tax Credit Note
        let taxCreditNoteNo: string | undefined;
        let taxCreditNoteId: string | undefined;
        if (body.paidPortionVatBase && new Decimal(body.paidPortionVatBase).gt(0)) {
          const tcnSeq = await runtime.sequences.nextNumber(tx, {
            orgId: p.orgId,
            entityId,
            branchCode: entity.branch_code,
            docType: "tax_credit_note",
            docDate: body.issueDate,
          });
          taxCreditNoteNo = tcnSeq.formatted;
          const issuedTcn = await runtime.documents.issueTaxDocument(tx, {
            orgId: p.orgId,
            entityId,
            docType: "tax_credit_note",
            docNumber: tcnSeq.formatted,
            issueDate: body.issueDate,
            commercialDocumentId: cnId,
            issuerSnapshot: (typeof parent.issuer_snapshot_jsonb === "string"
              ? JSON.parse(parent.issuer_snapshot_jsonb)
              : parent.issuer_snapshot_jsonb) as Record<string, unknown>,
          });
          taxCreditNoteId = issuedTcn.id;
          if (boss && pack.resolveDocumentTemplate) {
            await boss.send(
              "pdf.render",
              {
                orgId: p.orgId,
                entityId,
                packId: parent.pack_id,
                documentId: cnId,
                taxDocumentId: issuedTcn.id,
                docKind: "credit_note",
              },
              { db: toPgBossDb(tx) },
            );
          }
        }

        // Decrement parent document's open_balance_tx & open_balance_base to maintain AR/AP subledger parity.
        const scale = entity.functional_currency_scale;
        const parentOpenTx = new Decimal(parent.open_balance_tx);
        const parentOpenBase = new Decimal(parent.open_balance_base);
        const cnGrandTx = new Decimal(taxRes.grandTotalTx);
        const cnGrandBase = new Decimal(grandBase);
        const nextParentOpenTx = Decimal.max(new Decimal(0), parentOpenTx.minus(cnGrandTx));
        const nextParentOpenBase = nextParentOpenTx.isZero()
          ? new Decimal(0)
          : Decimal.max(new Decimal(0), parentOpenBase.minus(cnGrandBase));
        const nextParentStatus = nextParentOpenTx.isZero()
          ? "paid"
          : nextParentOpenTx.lt(new Decimal(parent.grand_total_tx))
            ? "partially_paid"
            : parent.status;

        await tx
          .updateTable("ops.commercial_documents")
          .set({
            open_balance_tx: nextParentOpenTx.toFixed(scale),
            open_balance_base: nextParentOpenBase.toFixed(scale),
            status: nextParentStatus,
          })
          .where("entity_id", "=", entityId)
          .where("id", "=", originalDocumentId)
          .execute();

        await tx
          .insertInto("ops.domain_events")
          .values({
            id: event.eventId,
            org_id: p.orgId,
            entity_id: entityId,
            event_type: event.eventType,
            schema_version: 1,
            accounting_date: body.issueDate,
            actor_jsonb: JSON.stringify(event.actor),
            correlation_id: event.correlationId,
            idempotency_key: event.idempotencyKey,
            payload_jsonb: JSON.stringify(event.payload),
          })
          .execute();

        await runtime.ledgerPosting.postEntry(tx, plan);
        return {
          creditNoteId: cnId,
          docNumber: seq.formatted,
          taxRegime: parent.tax_regime,
          journalEntryId: plan.entryId,
          ...(taxCreditNoteNo ? { taxCreditNoteNo } : {}),
          ...(taxCreditNoteId ? { taxCreditNoteId } : {}),
        };
      });
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  const EInvoiceGenerateBodySchema = z.object({
    regenerate: z.boolean().optional(),
    transmit: z.boolean().optional(),
    recipientEndpointId: z.string().min(1).max(128).optional(),
  });

  app.post("/:id/einvoice", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const documentId = c.req.param("id");
    const raw = await c.req.json().catch(() => ({}));
    const body = EInvoiceGenerateBodySchema.parse(raw);

    try {
      const { submission, created } = await runtime.einvoice.generateOrSubmit({
        orgId: p.orgId,
        entityId,
        documentId,
        userId: p.userId,
        ...(body.regenerate !== undefined ? { regenerate: body.regenerate } : {}),
        ...(body.transmit !== undefined ? { transmit: body.transmit } : {}),
        ...(body.recipientEndpointId ? { recipientEndpointId: body.recipientEndpointId } : {}),
      });
      return c.json(submission, created ? 201 : 200);
    } catch (err) {
      if (err instanceof EInvoiceServiceError) {
        return c.json({ code: err.code, message: err.message }, err.httpStatus);
      }
      throw err;
    }
  });

  app.get("/:id/einvoice", requirePermission("documents:read"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const documentId = c.req.param("id");
    const submission = await runtime.einvoice.getLatestSubmission(p.orgId, entityId, documentId);
    if (!submission) {
      return c.json(
        { code: "EINVOICE_NOT_FOUND", message: "No e-invoice generated for this document." },
        404,
      );
    }
    return c.json(submission, 200);
  });

  app.get("/:id/einvoice/xml", requirePermission("documents:read"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const documentId = c.req.param("id");
    try {
      const { bytes, filename } = await runtime.einvoice.getXmlBytes(p.orgId, entityId, documentId);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
        },
      });
    } catch (err) {
      if (err instanceof EInvoiceServiceError) {
        return c.json({ code: err.code, message: err.message }, err.httpStatus);
      }
      throw err;
    }
  });

  app.get("/:id/einvoice/pdfa3", requirePermission("documents:read"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const documentId = c.req.param("id");
    try {
      const { bytes, filename } = await runtime.einvoice.getPdfA3Bytes(
        p.orgId,
        entityId,
        documentId,
      );
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
        },
      });
    } catch (err) {
      if (err instanceof EInvoiceServiceError) {
        return c.json({ code: err.code, message: err.message }, err.httpStatus);
      }
      throw err;
    }
  });

  return app;
}
