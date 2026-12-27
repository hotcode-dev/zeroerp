import { OpenAPIHono } from "@hono/zod-openapi";
import {
  ConvertQuotationToInvoiceInputSchema,
  CreateSalesQuotationInputSchema,
  DeclineQuotationInputSchema,
  EmailQuotationInputSchema,
  SalesQuotationStatusSchema,
  UpdateSalesQuotationInputSchema,
} from "@zeroerp/contracts";
import type { EmailDeliveryPort } from "@zeroerp/contracts/server";
import { QuotationDomainError } from "@zeroerp/core";
import { runInOrgTx } from "@zeroerp/db";
import { NoopEmailAdapter, type ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requireHuman,
  requirePermission,
} from "../middleware/auth.ts";
import { renderQuotationPdf } from "../services/quotation-pdf.service.ts";

export function createQuotationRoutes(
  runtime: ZeroErpRuntime | null,
  emailDelivery: EmailDeliveryPort = new NoopEmailAdapter(),
) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.onError((err, c) => {
    if (err instanceof QuotationDomainError) {
      return c.json(
        { code: err.code, message: err.message },
        err.httpStatus as 400 | 403 | 404 | 422,
      );
    }
    throw err;
  });

  app.use("*", requireHuman(), requireEntity(db), requirePermission("documents:read"));

  app.get("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const statusParam = c.req.query("status");
    const customerId = c.req.query("customerId") || undefined;
    const limitParam = c.req.query("limit");
    const status = statusParam ? SalesQuotationStatusSchema.parse(statusParam) : undefined;
    const limit = limitParam ? Number.parseInt(limitParam, 10) : undefined;

    const quotations = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.listQuotations(tx, entityId, {
        ...(status ? { status } : {}),
        ...(customerId ? { customerId } : {}),
        ...(limit && Number.isFinite(limit) ? { limit } : {}),
      }),
    );
    return c.json({ quotations });
  });

  app.post("/", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = CreateSalesQuotationInputSchema.parse(await c.req.json());

    const created = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.createQuotation(tx, {
        orgId: p.orgId,
        entityId,
        customerId: body.customerId,
        issueDate: body.issueDate,
        validUntil: body.validUntil,
        currency: body.currency,
        fxRate: body.fxRate,
        taxRate: body.taxRate,
        reference: body.reference,
        paymentTerms: body.paymentTerms,
        notes: body.notes,
        termsAndConditions: body.termsAndConditions,
        createdByUserId: p.userId,
        createdByActor: `human:${p.userId}`,
        lines: body.lines,
      }),
    );
    return c.json(created, 201);
  });

  app.get("/:id", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const detail = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.getQuotation(tx, entityId, c.req.param("id")),
    );
    if (!detail) {
      return c.json({ code: "QUOTATION_NOT_FOUND", message: "Quotation not found." }, 404);
    }
    return c.json({ quotation: detail });
  });

  app.patch("/:id", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = UpdateSalesQuotationInputSchema.parse(await c.req.json());

    const updated = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.updateQuotation(tx, {
        orgId: p.orgId,
        entityId,
        quotationId: c.req.param("id"),
        customerId: body.customerId,
        issueDate: body.issueDate,
        validUntil: body.validUntil,
        currency: body.currency,
        fxRate: body.fxRate,
        taxRate: body.taxRate,
        reference: body.reference,
        paymentTerms: body.paymentTerms,
        notes: body.notes,
        termsAndConditions: body.termsAndConditions,
        lines: body.lines,
      }),
    );
    return c.json(updated);
  });

  app.post("/:id/send", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.transitionStatus(tx, {
        entityId,
        quotationId: c.req.param("id"),
        toStatus: "sent",
      }),
    );
    return c.json(res);
  });

  app.post("/:id/accept", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.transitionStatus(tx, {
        entityId,
        quotationId: c.req.param("id"),
        toStatus: "accepted",
      }),
    );
    return c.json(res);
  });

  app.post("/:id/decline", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const raw = await c.req.json().catch(() => ({}));
    const body = DeclineQuotationInputSchema.parse(raw);
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.transitionStatus(tx, {
        entityId,
        quotationId: c.req.param("id"),
        toStatus: "declined",
        reason: body.reason,
      }),
    );
    return c.json(res);
  });

  app.post("/:id/expire", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.transitionStatus(tx, {
        entityId,
        quotationId: c.req.param("id"),
        toStatus: "expired",
      }),
    );
    return c.json(res);
  });

  app.post("/:id/cancel", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.transitionStatus(tx, {
        entityId,
        quotationId: c.req.param("id"),
        toStatus: "cancelled",
      }),
    );
    return c.json(res);
  });

  app.post(
    "/:id/convert-to-invoice",
    requirePermission("documents:write"),
    requirePermission("drafts:write"),
    async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const quotationId = c.req.param("id");
      const raw = await c.req.json().catch(() => ({}));
      const body = ConvertQuotationToInvoiceInputSchema.parse(raw);

      const { quotationNumber, payload } = await runInOrgTx(db, p.orgId, (tx) =>
        runtime.quotations.resolveInvoiceDraftPayload(tx, {
          entityId,
          quotationId,
          invoiceDate: body.invoiceDate,
          defaultAccountId: body.defaultAccountId,
          notes: body.notes,
        }),
      );

      const draft = await runtime.drafts.createDraft(db, {
        orgId: p.orgId,
        entityId,
        moduleId: "core.invoicing",
        kind: "core.invoice",
        payload,
        sourceActor: "human",
        actorId: p.userId,
        sourceChannel: "web",
        idempotencyKey: `quotation.convert:${quotationId}`,
      });

      await runInOrgTx(db, p.orgId, (tx) =>
        runtime.quotations.markConvertedToDraft(tx, {
          entityId,
          quotationId,
          draftId: draft.id,
        }),
      );

      return c.json(
        {
          quotationId,
          quotationNumber,
          draftId: draft.id,
          status: "converted" as const,
        },
        201,
      );
    },
  );

  app.get("/:id/pdf", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { quotationNumber, pdfBytes } = await renderQuotationPdf(runtime, {
      orgId: p.orgId,
      entityId,
      quotationId: c.req.param("id"),
    });
    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${quotationNumber}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  });

  app.post("/:id/email", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const quotationId = c.req.param("id");
    const body = EmailQuotationInputSchema.parse(await c.req.json());

    const detail = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.quotations.getQuotation(tx, entityId, quotationId),
    );
    if (!detail) {
      return c.json({ code: "QUOTATION_NOT_FOUND", message: "Quotation not found." }, 404);
    }

    const { quotationNumber, pdfBytes } = await renderQuotationPdf(runtime, {
      orgId: p.orgId,
      entityId,
      quotationId,
    });

    const note = body.message?.trim()
      ? `\n\n${body.message.trim()}`
      : "\n\nPlease find the attached Quotation PDF for your review.";
    const filename = `${quotationNumber}.pdf`;

    const delivery = await emailDelivery.send({
      to: body.to,
      subject: `Quotation ${quotationNumber} (${detail.header.currency} ${detail.header.grand_total_tx})`,
      text: `Quotation ${quotationNumber} for ${detail.header.customer_name}${note}`,
      html: `<p><strong>Quotation ${quotationNumber}</strong> — ${detail.header.currency} ${detail.header.grand_total_tx}</p><p>${(body.message?.trim() || "Please find the attached Quotation PDF for your review.").replaceAll("<", "&lt;")}</p>`,
      attachments: [
        {
          filename,
          content: pdfBytes,
          contentType: "application/pdf",
        },
      ],
    });

    if (delivery.status === "sent" && body.markSent !== false && detail.header.status === "draft") {
      await runInOrgTx(db, p.orgId, (tx) =>
        runtime.quotations.transitionStatus(tx, {
          entityId,
          quotationId,
          toStatus: "sent",
        }),
      );
    }

    return c.json({
      quotationNumber,
      provider: emailDelivery.provider,
      delivery,
      filename,
      to: body.to,
    });
  });

  return app;
}
