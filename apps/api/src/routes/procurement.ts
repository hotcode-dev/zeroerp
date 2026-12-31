import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ApprovalDocTypeSchema,
  AwardRfqInputSchema,
  BillPoLinkInputSchema,
  ConvertPrLinesToPoInputSchema,
  ConvertPrLinesToRfqInputSchema,
  CreatePurchaseOrderInputSchema,
  CreatePurchaseRequisitionInputSchema,
  CreateRfqInputSchema,
  CreateRfqQuoteInputSchema,
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  GoodsReceiptTypeSchema,
  ProcurementSettingsInputSchema,
  PurchaseOrderLineInputSchema,
  PurchaseOrderStatusSchema,
  PurchaseRequisitionLineInputSchema,
  PurchaseRequisitionStatusSchema,
  ReplaceApprovalRulesInputSchema,
  RfqStatusSchema,
  todayFiscalDate,
  VendorPriceTierSchema,
} from "@zeroerp/contracts";
import type { EmailDeliveryPort } from "@zeroerp/contracts/server";
import { ProcurementDomainError } from "@zeroerp/core";
import { type DbTx, runInOrgTx } from "@zeroerp/db";
import { NoopEmailAdapter, type ZeroErpRuntime } from "@zeroerp/runtime";
import type { Context } from "hono";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requireHuman,
  requirePermission,
  resolvePrincipalRbacRole,
} from "../middleware/auth.ts";
import { procurementDomainErrorResponse } from "../middleware/error-response.ts";
import { renderPurchaseOrderPdf, renderRfqPdf } from "../services/procurement-pdf.service.ts";

export function createProcurementRoutes(
  runtime: ZeroErpRuntime | null,
  emailDelivery: EmailDeliveryPort = new NoopEmailAdapter(),
) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  // ---------------------------------------------------------------------------
  // Shared route-handler preambles: the getPrincipal + getEntityId +
  // runInOrgTx + c.json skeleton below, parameterized per handler family.
  // ---------------------------------------------------------------------------

  /**
   * Family A preamble — get-by-id-or-404: runs `load` in the org tx and answers
   * 404 `{ code, message }` when it resolves null/undefined, else the JSON body.
   */
  async function getOr404<T extends object>(
    c: Context<ApiEnv>,
    load: (tx: DbTx, entityId: string) => Promise<T | null | undefined>,
    notFound: { code: string; message: string },
  ): Promise<Response> {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) => load(tx, entityId));
    if (!res) {
      return c.json({ code: notFound.code, message: notFound.message }, 404);
    }
    return c.json(res);
  }

  /**
   * Family B preamble — simple action: runs `load` in the org tx and returns its
   * JSON body. No 404 branch: the service owns any not-found transition error.
   */
  async function runAction<T extends object>(
    c: Context<ApiEnv>,
    load: (tx: DbTx, entityId: string) => Promise<T>,
  ): Promise<Response> {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) => load(tx, entityId));
    return c.json(res);
  }

  /**
   * Family C preamble — reason-body action: parses an optional `reason` (max
   * 500) JSON body first, then runs `load` in the org tx with the parsed reason.
   */
  async function runActionWithReason<T extends object>(
    c: Context<ApiEnv>,
    load: (tx: DbTx, entityId: string, reason: string | undefined) => Promise<T>,
  ): Promise<Response> {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const raw = await c.req.json().catch(() => ({}));
    const body = z.object({ reason: z.string().max(500).optional() }).parse(raw);
    const res = await runInOrgTx(db, p.orgId, (tx) => load(tx, entityId, body.reason));
    return c.json(res);
  }

  app.onError((err, c) => {
    if (err instanceof ProcurementDomainError) {
      return procurementDomainErrorResponse(err, c);
    }
    throw err;
  });

  app.use("*", requireHuman(), requireEntity(db));

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  app.get("/settings", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const settings = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.getSettings(tx, entityId),
    );
    return c.json({ settings });
  });

  app.put("/settings", requirePermission("entities:manage"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = ProcurementSettingsInputSchema.parse(await c.req.json());
    const settings = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.upsertSettings(tx, {
        orgId: p.orgId,
        entityId,
        ...body,
      }),
    );
    return c.json({ settings });
  });

  app.get("/approval-rules", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const docTypeRaw = c.req.query("docType");
    const docType = docTypeRaw ? ApprovalDocTypeSchema.parse(docTypeRaw) : undefined;
    const rules = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.listApprovalRules(tx, entityId, docType),
    );
    return c.json({ rules });
  });

  app.put("/approval-rules", requirePermission("entities:manage"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = ReplaceApprovalRulesInputSchema.parse(await c.req.json());
    const rules = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.replaceApprovalRules(tx, {
        orgId: p.orgId,
        entityId,
        rules: body.rules,
      }),
    );
    return c.json({ rules });
  });

  app.get("/budget-check", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const periodMonth = c.req.query("periodMonth") ?? todayFiscalDate().slice(0, 7);
    const category = c.req.query("category") ?? "";
    const amountBase = c.req.query("amountBase") ?? "0";
    if (!/^\d{4}-\d{2}$/.test(periodMonth) || !category.trim()) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          message: "periodMonth (YYYY-MM) and category query parameters are required.",
        },
        400,
      );
    }
    const result = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.checkBudgetImpact(tx, {
        orgId: p.orgId,
        entityId,
        periodMonth,
        category: category.trim(),
        proposedAmountBase: DecimalStringSchema.parse(amountBase),
      }),
    );
    return c.json(result);
  });

  app.get("/overview", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const overview = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.getOverview(tx, entityId),
    );
    return c.json(overview);
  });

  // ---------------------------------------------------------------------------
  // Vendor Catalog & Price Lists
  // ---------------------------------------------------------------------------

  app.get("/catalog", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const vendorId = c.req.query("vendorId") || undefined;
    const itemId = c.req.query("itemId") || undefined;
    const includeInactive = c.req.query("includeInactive") === "true";

    const items = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.listCatalogItems(tx, entityId, {
        ...(vendorId ? { vendorId } : {}),
        ...(itemId ? { itemId } : {}),
        includeInactive,
      }),
    );
    return c.json({ items });
  });

  app.get("/catalog/lookup", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const itemId = c.req.query("itemId");
    if (!itemId) {
      return c.json({ code: "VALIDATION_ERROR", message: "itemId query param is required." }, 400);
    }
    const vendorId = c.req.query("vendorId") || undefined;
    const qty = c.req.query("qty") || undefined;
    const asOfDate = c.req.query("asOfDate") || undefined;

    const match = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.lookupVendorPrice(tx, {
        entityId,
        itemId,
        ...(vendorId ? { vendorId } : {}),
        ...(qty ? { qty } : {}),
        ...(asOfDate ? { asOfDate } : {}),
      }),
    );
    return c.json({ match });
  });

  app.post("/catalog", requirePermission("items:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        vendorId: z.string().uuid(),
        itemId: z.string().uuid(),
        vendorSku: z.string().max(120).optional(),
        currency: CurrencyCodeSchema,
        unitPrice: DecimalStringSchema,
        moq: DecimalStringSchema.optional(),
        leadTimeDays: z.number().int().min(0).max(365).optional(),
        effectiveFrom: FiscalDateSchema.optional(),
        effectiveTo: FiscalDateSchema.optional(),
        isPreferred: z.boolean().optional(),
        priceTiers: z.array(VendorPriceTierSchema).optional(),
        notes: z.string().max(1000).optional(),
      })
      .parse(await c.req.json());

    const created = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.createCatalogItem(tx, {
        orgId: p.orgId,
        entityId,
        ...body,
      }),
    );
    return c.json(created, 201);
  });

  app.patch("/catalog/:id", requirePermission("items:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const id = c.req.param("id");
    const body = z
      .object({
        vendorSku: z.string().max(120).nullable().optional(),
        currency: CurrencyCodeSchema.optional(),
        unitPrice: DecimalStringSchema.optional(),
        moq: DecimalStringSchema.optional(),
        leadTimeDays: z.number().int().min(0).max(365).optional(),
        effectiveFrom: FiscalDateSchema.nullable().optional(),
        effectiveTo: FiscalDateSchema.nullable().optional(),
        isPreferred: z.boolean().optional(),
        priceTiers: z.array(VendorPriceTierSchema).optional(),
        notes: z.string().max(1000).nullable().optional(),
        isActive: z.boolean().optional(),
      })
      .parse(await c.req.json());

    const ok = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.updateCatalogItem(tx, { entityId, id, ...body }),
    );
    if (!ok) {
      return c.json({ code: "NOT_FOUND", message: "Catalog item not found." }, 404);
    }
    return c.json({ id, ok: true });
  });

  app.delete("/catalog/:id", requirePermission("items:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const id = c.req.param("id");
    const ok = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.deleteCatalogItem(tx, entityId, id),
    );
    if (!ok) {
      return c.json({ code: "NOT_FOUND", message: "Catalog item not found." }, 404);
    }
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Purchase Orders & Revisions
  // ---------------------------------------------------------------------------

  app.get("/purchase-orders", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const statusRaw = c.req.query("status");
    const status = statusRaw ? PurchaseOrderStatusSchema.parse(statusRaw) : undefined;
    const vendorId = c.req.query("vendorId") || undefined;
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "100") || 100));

    const items = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.listPurchaseOrders(tx, entityId, {
        ...(status ? { status } : {}),
        ...(vendorId ? { vendorId } : {}),
        limit,
      }),
    );
    return c.json({ items });
  });

  app.get("/purchase-orders/:id", (c) =>
    getOr404(
      c,
      (tx, entityId) => runtime.procurement.getPurchaseOrder(tx, entityId, c.req.param("id")),
      { code: "PO_NOT_FOUND", message: "Purchase order not found." },
    ),
  );

  app.post("/purchase-orders", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = CreatePurchaseOrderInputSchema.parse(await c.req.json());

    const created = await runtime.procurementOrchestrator.createPurchaseOrder({
      orgId: p.orgId,
      entityId,
      vendorId: body.vendorId,
      orderDate: body.orderDate,
      ...(body.expectedDeliveryDate ? { expectedDeliveryDate: body.expectedDeliveryDate } : {}),
      currency: body.currency,
      ...(body.fxRate ? { fxRate: body.fxRate } : {}),
      ...(body.paymentTermsDays !== undefined ? { paymentTermsDays: body.paymentTermsDays } : {}),
      ...(body.paymentTermsLabel ? { paymentTermsLabel: body.paymentTermsLabel } : {}),
      ...(body.shippingAddress ? { shippingAddress: body.shippingAddress } : {}),
      ...(body.notes ? { notes: body.notes } : {}),
      createdByUserId: p.userId,
      createdByActor: `user:${p.userId}`,
      lines: body.lines,
    });
    return c.json(created, 201);
  });

  app.patch("/purchase-orders/:id", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const poId = c.req.param("id");
    const body = z
      .object({
        expectedDeliveryDate: FiscalDateSchema.nullable().optional(),
        paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
        paymentTermsLabel: z.string().max(120).nullable().optional(),
        shippingAddress: z.string().max(500).nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
        revisionReason: z.string().max(500).optional(),
        lines: z
          .array(
            PurchaseOrderLineInputSchema.extend({
              id: z.string().uuid().optional(),
            }),
          )
          .min(1),
      })
      .parse(await c.req.json());

    const res = await runtime.procurementOrchestrator.updateOrRevisePurchaseOrder({
      orgId: p.orgId,
      entityId,
      poId,
      ...(body.expectedDeliveryDate !== undefined
        ? { expectedDeliveryDate: body.expectedDeliveryDate }
        : {}),
      ...(body.paymentTermsDays !== undefined ? { paymentTermsDays: body.paymentTermsDays } : {}),
      ...(body.paymentTermsLabel !== undefined
        ? { paymentTermsLabel: body.paymentTermsLabel }
        : {}),
      ...(body.shippingAddress !== undefined ? { shippingAddress: body.shippingAddress } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      changedByUserId: p.userId,
      ...(body.revisionReason ? { revisionReason: body.revisionReason } : {}),
      lines: body.lines,
    });
    return c.json(res);
  });

  app.post("/purchase-orders/:id/submit", (c) =>
    runAction(c, (tx, entityId) =>
      runtime.procurement.submitPurchaseOrder(tx, { entityId, poId: c.req.param("id") }),
    ),
  );

  app.post("/purchase-orders/:id/approve", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.approvePurchaseOrder(tx, {
        orgId: p.orgId,
        entityId,
        poId: c.req.param("id"),
        approverUserId: p.userId,
        approverRole: resolvePrincipalRbacRole(p, entityId),
      }),
    );
    return c.json(res);
  });

  app.post("/purchase-orders/:id/send", requirePermission("documents:write"), (c) =>
    runAction(c, (tx, entityId) =>
      runtime.procurement.markPurchaseOrderSent(tx, { entityId, poId: c.req.param("id") }),
    ),
  );

  app.post("/purchase-orders/:id/close", requirePermission("documents:write"), (c) =>
    runActionWithReason(c, (tx, entityId, reason) =>
      runtime.procurement.closePurchaseOrder(tx, {
        entityId,
        poId: c.req.param("id"),
        ...(reason ? { reason } : {}),
      }),
    ),
  );

  app.post("/purchase-orders/:id/cancel", requirePermission("documents:write"), (c) =>
    runActionWithReason(c, (tx, entityId, reason) =>
      runtime.procurement.cancelPurchaseOrder(tx, {
        entityId,
        poId: c.req.param("id"),
        ...(reason ? { reason } : {}),
      }),
    ),
  );

  app.get("/purchase-orders/:id/pdf", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { poNumber, revisionNo, pdfBytes } = await renderPurchaseOrderPdf(runtime, {
      orgId: p.orgId,
      entityId,
      poId: c.req.param("id"),
    });
    const safeName = `${poNumber}-rev${revisionNo}.pdf`.replace(/[^a-zA-Z0-9._-]/g, "_");
    return new Response(pdfBytes.buffer as ArrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeName}"`,
      },
    });
  });

  app.post("/purchase-orders/:id/email", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const poId = c.req.param("id");
    const body = z
      .object({
        to: z.string().email(),
        message: z.string().max(2000).optional(),
        markSent: z.boolean().default(true),
      })
      .parse(await c.req.json());

    const po = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.getPurchaseOrder(tx, entityId, poId),
    );
    if (!po) {
      return c.json({ code: "PO_NOT_FOUND", message: "Purchase order not found." }, 404);
    }

    const { poNumber, revisionNo, pdfBytes } = await renderPurchaseOrderPdf(runtime, {
      orgId: p.orgId,
      entityId,
      poId,
    });
    const filename = `${poNumber}-rev${revisionNo}.pdf`.replace(/[^a-zA-Z0-9._-]/g, "_");
    const note = body.message?.trim()
      ? `\n\n${body.message.trim()}`
      : "\n\nPlease find the attached Purchase Order PDF.";

    const delivery = await emailDelivery.send({
      to: body.to,
      subject: `Purchase Order ${poNumber} (Rev ${revisionNo})`,
      text: `Purchase Order ${poNumber} (${po.header.currency} ${po.header.grand_total_tx})${note}`,
      html: `<p><strong>Purchase Order ${poNumber} (Rev ${revisionNo})</strong></p><p>Total: ${po.header.currency} ${po.header.grand_total_tx}</p><p>${(body.message?.trim() || "Please find the attached Purchase Order PDF.").replaceAll("<", "&lt;")}</p>`,
      attachments: [{ filename, content: pdfBytes, contentType: "application/pdf" }],
    });

    if (delivery.status === "sent" && body.markSent && po.header.status === "approved") {
      await runInOrgTx(db, p.orgId, (tx) =>
        runtime.procurement.markPurchaseOrderSent(tx, { entityId, poId }),
      );
    }

    return c.json({
      poNumber,
      provider: emailDelivery.provider,
      delivery,
    });
  });

  app.post("/purchase-orders/:id/create-bill-draft", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const raw = await c.req.json().catch(() => ({}));
    const body = z
      .object({
        billDate: FiscalDateSchema.default(todayFiscalDate()),
        defaultExpenseAccountId: z.string().uuid().optional(),
        lines: z
          .array(
            z.object({
              poLineId: z.string().uuid(),
              quantity: DecimalStringSchema,
              unitPriceTx: DecimalStringSchema.optional(),
              accountId: z.string().uuid().optional(),
              goodsReceiptLineId: z.string().uuid().optional(),
            }),
          )
          .optional(),
      })
      .parse(raw);

    const res = await runtime.procurementOrchestrator.createBillDraftFromPo({
      orgId: p.orgId,
      entityId,
      poId: c.req.param("id"),
      billDate: body.billDate,
      ...(body.defaultExpenseAccountId
        ? { defaultExpenseAccountId: body.defaultExpenseAccountId }
        : {}),
      sourceActor: "human",
      actorId: p.userId,
      sourceChannel: "web",
      ...(body.lines ? { lines: body.lines } : {}),
    });
    return c.json(res, 201);
  });

  // ---------------------------------------------------------------------------
  // Goods Receipts (GRN) & Returns to Vendor (RTV)
  // ---------------------------------------------------------------------------

  app.get("/receipts", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const purchaseOrderId = c.req.query("purchaseOrderId") || undefined;
    const typeRaw = c.req.query("receiptType");
    const receiptType = typeRaw ? GoodsReceiptTypeSchema.parse(typeRaw) : undefined;
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "100") || 100));

    const items = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.listGoodsReceipts(tx, entityId, {
        ...(purchaseOrderId ? { purchaseOrderId } : {}),
        ...(receiptType ? { receiptType } : {}),
        limit,
      }),
    );
    return c.json({ items });
  });

  app.get("/receipts/:id", (c) =>
    getOr404(
      c,
      (tx, entityId) => runtime.procurement.getGoodsReceipt(tx, entityId, c.req.param("id")),
      { code: "RECEIPT_NOT_FOUND", message: "Goods receipt not found." },
    ),
  );

  app.post("/receipts", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        purchaseOrderId: z.string().uuid(),
        receiptType: GoodsReceiptTypeSchema.default("receipt"),
        originalReceiptId: z.string().uuid().optional(),
        receiptDate: FiscalDateSchema,
        deliveryNoteNo: z.string().max(120).optional(),
        attachmentSha256: z.string().length(64).optional(),
        notes: z.string().max(1000).optional(),
        createCreditNoteDraft: z.boolean().optional(),
        lines: z
          .array(
            z.object({
              poLineId: z.string().uuid(),
              qtyReceived: DecimalStringSchema,
              qtyRejected: DecimalStringSchema.optional(),
              rejectionReason: z.string().max(500).optional(),
              notes: z.string().max(500).optional(),
            }),
          )
          .min(1),
      })
      .parse(await c.req.json());

    const created = await runtime.procurementOrchestrator.createGoodsReceipt({
      orgId: p.orgId,
      entityId,
      purchaseOrderId: body.purchaseOrderId,
      receiptType: body.receiptType,
      ...(body.originalReceiptId ? { originalReceiptId: body.originalReceiptId } : {}),
      receiptDate: body.receiptDate,
      ...(body.deliveryNoteNo ? { deliveryNoteNo: body.deliveryNoteNo } : {}),
      ...(body.attachmentSha256 ? { attachmentSha256: body.attachmentSha256 } : {}),
      ...(body.notes ? { notes: body.notes } : {}),
      receivedByUserId: p.userId,
      ...(body.createCreditNoteDraft !== undefined
        ? { createCreditNoteDraft: body.createCreditNoteDraft }
        : {}),
      lines: body.lines,
    });
    return c.json(created, 201);
  });

  // ---------------------------------------------------------------------------
  // 2-Way / 3-Way Bill Matching
  // ---------------------------------------------------------------------------

  app.get("/matching/draft/:draftId", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const links = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.getBillLinksForDraft(tx, entityId, c.req.param("draftId")),
    );
    const hasVarianceHold = links.some((l) => l.match_status === "variance_hold");
    return c.json({ links, hasVarianceHold });
  });

  app.post("/matching/draft/:draftId/link", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        links: z.array(BillPoLinkInputSchema).min(1),
      })
      .parse(await c.req.json());

    const result = await runtime.procurementOrchestrator.linkExistingDraftToPo({
      orgId: p.orgId,
      entityId,
      draftId: c.req.param("draftId"),
      links: body.links,
    });
    return c.json(result);
  });

  app.delete("/matching/draft/:draftId/links", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurement.clearBillLinksForDraft(tx, entityId, c.req.param("draftId")),
    );
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Milestone 2: Purchase Requisitions (PR)
  // ---------------------------------------------------------------------------

  app.get("/requisitions", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const statusRaw = c.req.query("status");
    const status = statusRaw ? PurchaseRequisitionStatusSchema.parse(statusRaw) : undefined;
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "100") || 100));

    const items = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurementSourcing.listRequisitions(tx, entityId, {
        ...(status ? { status } : {}),
        limit,
      }),
    );
    return c.json({ items });
  });

  app.get("/requisitions/:id", (c) =>
    getOr404(
      c,
      (tx, entityId) => runtime.procurementSourcing.getRequisition(tx, entityId, c.req.param("id")),
      { code: "PR_NOT_FOUND", message: "Purchase requisition not found." },
    ),
  );

  app.post("/requisitions", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = CreatePurchaseRequisitionInputSchema.parse(await c.req.json());

    const created = await runtime.procurementOrchestrator.createRequisition({
      orgId: p.orgId,
      entityId,
      requestDate: body.requestDate,
      ...(body.neededByDate ? { neededByDate: body.neededByDate } : {}),
      currency: body.currency,
      ...(body.fxRate ? { fxRate: body.fxRate } : {}),
      ...(body.department ? { department: body.department } : {}),
      ...(body.notes ? { notes: body.notes } : {}),
      requesterUserId: p.userId,
      createdByActor: `user:${p.userId}`,
      lines: body.lines,
    });
    return c.json(created, 201);
  });

  app.patch("/requisitions/:id", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const prId = c.req.param("id");
    const body = z
      .object({
        neededByDate: FiscalDateSchema.nullable().optional(),
        department: z.string().max(120).nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
        lines: z.array(PurchaseRequisitionLineInputSchema).min(1),
      })
      .parse(await c.req.json());

    const res = await runInOrgTx(db, p.orgId, async (tx) => {
      const entity = await tx
        .selectFrom("sys.entities")
        .select(["functional_currency_scale"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow();
      return runtime.procurementSourcing.updateRequisition(tx, {
        orgId: p.orgId,
        entityId,
        prId,
        neededByDate: body.neededByDate,
        department: body.department,
        notes: body.notes,
        functionalScale: entity.functional_currency_scale,
        lines: body.lines,
      });
    });
    return c.json(res);
  });

  app.post("/requisitions/:id/submit", (c) =>
    runAction(c, (tx, entityId) =>
      runtime.procurementSourcing.submitRequisition(tx, { entityId, prId: c.req.param("id") }),
    ),
  );

  app.post("/requisitions/:id/approve", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurementSourcing.approveRequisition(tx, {
        orgId: p.orgId,
        entityId,
        prId: c.req.param("id"),
        approverUserId: p.userId,
        approverRole: resolvePrincipalRbacRole(p, entityId),
      }),
    );
    return c.json(res);
  });

  app.post("/requisitions/:id/reject", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z.object({ reason: z.string().min(1).max(500) }).parse(await c.req.json());
    const res = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurementSourcing.rejectRequisition(tx, {
        entityId,
        prId: c.req.param("id"),
        reason: body.reason,
      }),
    );
    return c.json(res);
  });

  app.post("/requisitions/:id/cancel", (c) =>
    runActionWithReason(c, (tx, entityId, reason) =>
      runtime.procurementSourcing.cancelRequisition(tx, {
        entityId,
        prId: c.req.param("id"),
        ...(reason ? { reason } : {}),
      }),
    ),
  );

  app.post("/requisitions/convert-to-po", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = ConvertPrLinesToPoInputSchema.parse(await c.req.json());
    const created = await runtime.procurementOrchestrator.convertRequisitionsToPo({
      orgId: p.orgId,
      entityId,
      createdByUserId: p.userId,
      createdByActor: `user:${p.userId}`,
      payload: body,
    });
    return c.json(created, 201);
  });

  app.post("/requisitions/convert-to-rfq", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = ConvertPrLinesToRfqInputSchema.parse(await c.req.json());
    const created = await runtime.procurementOrchestrator.convertRequisitionsToRfq({
      orgId: p.orgId,
      entityId,
      createdByUserId: p.userId,
      createdByActor: `user:${p.userId}`,
      payload: body,
    });
    return c.json(created, 201);
  });

  // ---------------------------------------------------------------------------
  // Milestone 2: RFQs & Vendor Quotes
  // ---------------------------------------------------------------------------

  app.get("/rfqs", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const statusRaw = c.req.query("status");
    const status = statusRaw ? RfqStatusSchema.parse(statusRaw) : undefined;
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "100") || 100));

    const items = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurementSourcing.listRfqs(tx, entityId, {
        ...(status ? { status } : {}),
        limit,
      }),
    );
    return c.json({ items });
  });

  app.get("/rfqs/:id", (c) =>
    getOr404(
      c,
      (tx, entityId) => runtime.procurementSourcing.getRfq(tx, entityId, c.req.param("id")),
      { code: "RFQ_NOT_FOUND", message: "RFQ not found." },
    ),
  );

  app.post("/rfqs", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = CreateRfqInputSchema.parse(await c.req.json());
    const created = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurementSourcing.createRfq(tx, {
        orgId: p.orgId,
        entityId,
        title: body.title,
        issueDate: body.issueDate,
        dueDate: body.dueDate,
        currency: body.currency,
        notes: body.notes,
        createdByUserId: p.userId,
        createdByActor: `user:${p.userId}`,
        vendorIds: body.vendorIds,
        lines: body.lines,
      }),
    );
    return c.json(created, 201);
  });

  // Two status-transition routes share one handler body;
  // each route stays explicitly registered so it remains visible here.
  const rfqTransitionHandler =
    (status: "closed" | "cancelled") =>
    async (c: Context<ApiEnv, "/rfqs/:id/close" | "/rfqs/:id/cancel">) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const res = await runInOrgTx(db, p.orgId, (tx) =>
        runtime.procurementSourcing.closeOrCancelRfq(tx, {
          entityId,
          rfqId: c.req.param("id"),
          status,
        }),
      );
      return c.json(res);
    };

  app.post("/rfqs/:id/send", requirePermission("documents:write"), (c) =>
    runAction(c, (tx, entityId) =>
      runtime.procurementSourcing.markRfqSent(tx, { entityId, rfqId: c.req.param("id") }),
    ),
  );

  app.post("/rfqs/:id/close", requirePermission("documents:write"), rfqTransitionHandler("closed"));
  app.post(
    "/rfqs/:id/cancel",
    requirePermission("documents:write"),
    rfqTransitionHandler("cancelled"),
  );

  app.get("/rfqs/:id/pdf", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const vendorId = c.req.query("vendorId") || undefined;
    const { rfqNumber, pdfBytes } = await renderRfqPdf(runtime, {
      orgId: p.orgId,
      entityId,
      rfqId: c.req.param("id"),
      ...(vendorId ? { vendorId } : {}),
    });
    const safeName = `${rfqNumber}.pdf`.replace(/[^a-zA-Z0-9._-]/g, "_");
    return new Response(pdfBytes.buffer as ArrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeName}"`,
      },
    });
  });

  app.post("/rfqs/:id/email", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const rfqId = c.req.param("id");
    const body = z
      .object({
        to: z.string().email(),
        vendorId: z.string().uuid().optional(),
        message: z.string().max(2000).optional(),
        markSent: z.boolean().default(true),
      })
      .parse(await c.req.json());

    const rfq = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurementSourcing.getRfq(tx, entityId, rfqId),
    );
    if (!rfq) {
      return c.json({ code: "RFQ_NOT_FOUND", message: "RFQ not found." }, 404);
    }

    const { rfqNumber, pdfBytes } = await renderRfqPdf(runtime, {
      orgId: p.orgId,
      entityId,
      rfqId,
      ...(body.vendorId ? { vendorId: body.vendorId } : {}),
    });
    const filename = `${rfqNumber}.pdf`.replace(/[^a-zA-Z0-9._-]/g, "_");
    const note = body.message?.trim()
      ? `\n\n${body.message.trim()}`
      : "\n\nPlease find the attached Request for Quotation PDF.";

    const delivery = await emailDelivery.send({
      to: body.to,
      subject: `Request for Quotation ${rfqNumber}: ${rfq.header.title}`,
      text: `Request for Quotation ${rfqNumber} — ${rfq.header.title}${note}`,
      html: `<p><strong>Request for Quotation ${rfqNumber}</strong> — ${rfq.header.title.replaceAll("<", "&lt;")}</p><p>${(body.message?.trim() || "Please find the attached Request for Quotation PDF.").replaceAll("<", "&lt;")}</p>`,
      attachments: [{ filename, content: pdfBytes, contentType: "application/pdf" }],
    });

    if (delivery.status === "sent" && body.markSent && rfq.header.status === "draft") {
      await runInOrgTx(db, p.orgId, (tx) =>
        runtime.procurementSourcing.markRfqSent(tx, { entityId, rfqId }),
      );
    }

    return c.json({
      rfqNumber,
      provider: emailDelivery.provider,
      delivery,
    });
  });

  app.post("/rfqs/:id/quotes", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = CreateRfqQuoteInputSchema.parse(await c.req.json());
    const created = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.procurementSourcing.recordVendorQuote(tx, {
        orgId: p.orgId,
        entityId,
        rfqId: c.req.param("id"),
        vendorId: body.vendorId,
        quoteReference: body.quoteReference,
        quoteDate: body.quoteDate,
        validUntil: body.validUntil,
        currency: body.currency,
        paymentTermsDays: body.paymentTermsDays,
        attachmentSha256: body.attachmentSha256,
        notes: body.notes,
        createdByActor: `user:${p.userId}`,
        initialStatus: "submitted",
        lines: body.lines,
      }),
    );
    return c.json(created, 201);
  });

  app.get("/rfqs/:id/comparison", (c) =>
    getOr404(
      c,
      (tx, entityId) =>
        runtime.procurementSourcing.getRfqComparison(tx, entityId, c.req.param("id")),
      { code: "RFQ_NOT_FOUND", message: "RFQ not found." },
    ),
  );

  app.post("/rfqs/:id/award", requirePermission("documents:write"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = AwardRfqInputSchema.parse(await c.req.json());
    const result = await runtime.procurementOrchestrator.awardRfqToPurchaseOrders({
      orgId: p.orgId,
      entityId,
      rfqId: c.req.param("id"),
      createdByUserId: p.userId,
      createdByActor: `user:${p.userId}`,
      payload: body,
    });
    return c.json(result, 201);
  });

  return app;
}
