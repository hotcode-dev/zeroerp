import {
  type CounterpartyLegalType,
  type CurrencyCode,
  type DecimalString,
  type DraftEnvelope,
  type FiscalDate,
  type ModuleSlug,
  newUuidV7,
  type UUIDv7,
} from "@zeroerp/contracts";
import type {
  McpConfirmationPort,
  McpGatewayPort,
  McpProcurementPort,
  McpQuotationPort,
  TrialBalanceRow,
} from "@zeroerp/contracts/server";
import {
  ContactService,
  computeQuotationTotals,
  ItemService,
  ProcurementService,
  ProcurementSourcingService,
  SalesQuotationService,
  SequenceService,
} from "@zeroerp/core";
import { runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import { AccountService, LedgerQueryService } from "@zeroerp/ledger";
import Decimal from "decimal.js";
import { buildChallengeSnapshotInTx } from "./approval-challenge.ts";
import {
  computeDraftContentSha256,
  computeFieldDiffs,
  DraftConflictError,
  type DraftService,
} from "./drafts.service.ts";

/**
 * Redacts sensitive Thai PII (13-digit National ID, bank account numbers) before
 * returning read projections to third-party LLM providers over MCP.
 */
export function maskTaxId(taxId: string | null): string | null {
  if (!taxId) return null;
  if (taxId.length <= 4) return "****";
  return `${"*".repeat(taxId.length - 4)}${taxId.slice(-4)}`;
}

/**
 * Strictly backed by the `zeroerp_mcp_ro_draft` pool with both `org_id` and `entity_id`
 * RLS enforced on every transaction. Never uses `zeroerp_app` or `zeroerp_ledger_writer`.
 */
export class DbMcpGateway implements McpGatewayPort {
  private readonly contacts = new ContactService();
  private readonly items = new ItemService();
  private readonly accounts = new AccountService();
  private readonly sequences = new SequenceService();
  private readonly procurementSvc = new ProcurementService(this.sequences);
  private readonly sourcingSvc = new ProcurementSourcingService(
    this.sequences,
    this.procurementSvc,
  );
  private readonly quotationsSvc = new SalesQuotationService(this.sequences);

  readonly procurement: McpProcurementPort = {
    listPurchaseOrders: async (opts) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const rows = await this.procurementSvc.listPurchaseOrders(tx, this.entityId, {
            ...(opts?.status ? { status: opts.status as never } : {}),
            ...(opts?.limit ? { limit: opts.limit } : {}),
          });
          return rows as unknown as Record<string, unknown>[];
        },
        { entityId: this.entityId },
      ),

    getPurchaseOrder: async (poId) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const res = await this.procurementSvc.getPurchaseOrder(tx, this.entityId, poId);
          return res as unknown as Record<string, unknown> | null;
        },
        { entityId: this.entityId },
      ),

    listGoodsReceipts: async (opts) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const rows = await this.procurementSvc.listGoodsReceipts(tx, this.entityId, {
            ...(opts?.purchaseOrderId ? { purchaseOrderId: opts.purchaseOrderId } : {}),
            ...(opts?.limit ? { limit: opts.limit } : {}),
          });
          return rows as unknown as Record<string, unknown>[];
        },
        { entityId: this.entityId },
      ),

    listVendorCatalog: async (opts) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const rows = await this.procurementSvc.listCatalogItems(tx, this.entityId, {
            ...(opts?.vendorId ? { vendorId: opts.vendorId } : {}),
            ...(opts?.itemId ? { itemId: opts.itemId } : {}),
          });
          return rows as unknown as Record<string, unknown>[];
        },
        { entityId: this.entityId },
      ),

    listPurchaseRequisitions: async (opts) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const rows = await this.sourcingSvc.listRequisitions(tx, this.entityId, {
            ...(opts?.status ? { status: opts.status as never } : {}),
            ...(opts?.limit ? { limit: opts.limit } : {}),
          });
          return rows as unknown as Record<string, unknown>[];
        },
        { entityId: this.entityId },
      ),

    listRfqs: async (opts) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const rows = await this.sourcingSvc.listRfqs(tx, this.entityId, {
            ...(opts?.status ? { status: opts.status as never } : {}),
            ...(opts?.limit ? { limit: opts.limit } : {}),
          });
          return rows as unknown as Record<string, unknown>[];
        },
        { entityId: this.entityId },
      ),

    getRfqComparison: async (rfqId) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const res = await this.sourcingSvc.getRfqComparison(tx, this.entityId, rfqId);
          return res as unknown as Record<string, unknown> | null;
        },
        { entityId: this.entityId },
      ),

    getBillMatchForDraft: async (draftId) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const rows = await this.procurementSvc.getBillLinksForDraft(tx, this.entityId, draftId);
          return rows as unknown as Record<string, unknown>[];
        },
        { entityId: this.entityId },
      ),

    draftPurchaseOrder: async (input) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const entity = await tx
            .selectFrom("sys.entities")
            .select(["active_pack_id", "functional_currency_scale"])
            .where("id", "=", this.entityId)
            .executeTakeFirstOrThrow();

          const poId = newUuidV7();
          const poNumber = `PO-AI-${poId.slice(-8).toUpperCase()}`;
          let subtotal = new Decimal(0);
          const prepared = input.lines.map((l, idx) => {
            const qty = new Decimal(l.qtyOrdered);
            const price = new Decimal(l.unitPriceTx);
            const amt = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            subtotal = subtotal.plus(amt);
            return {
              id: newUuidV7(),
              lineNo: idx + 1,
              ...l,
              qtyOrdered: qty.toFixed(6),
              unitPriceTx: price.toFixed(6),
              lineAmountTx: amt.toFixed(2),
            };
          });

          const totalTx = subtotal.toFixed(2);
          await tx
            .insertInto("ops.purchase_orders")
            .values({
              id: poId,
              org_id: this.orgId,
              entity_id: this.entityId,
              po_number: poNumber,
              revision_no: 1,
              status: "draft",
              vendor_id: input.vendorId,
              order_date: input.orderDate,
              expected_delivery_date: input.expectedDeliveryDate ?? null,
              currency: input.currency,
              fx_rate: "1",
              fx_rate_date: input.orderDate,
              fx_rate_source: "system",
              notes: input.notes ?? null,
              subtotal_tx: totalTx,
              estimated_tax_tx: "0.00",
              grand_total_tx: totalTx,
              grand_total_base: subtotal.toFixed(entity.functional_currency_scale),
              tax_regime: "non_vat",
              pack_id: entity.active_pack_id,
              pack_version: "0.1.0",
              created_by_actor: `agent_mcp:${this.apiKeyId}`,
            })
            .execute();

          for (const l of prepared) {
            await tx
              .insertInto("ops.purchase_order_lines")
              .values({
                id: l.id,
                org_id: this.orgId,
                entity_id: this.entityId,
                purchase_order_id: poId,
                line_no: l.lineNo,
                item_id: l.itemId ?? null,
                description: l.description,
                account_id: l.accountId ?? null,
                match_mode: l.matchMode ?? "three_way",
                qty_ordered: l.qtyOrdered,
                qty_received_net: "0.000000",
                qty_billed: "0.000000",
                unit_price_tx: l.unitPriceTx,
                line_amount_tx: l.lineAmountTx,
                budget_category: l.budgetCategory ?? null,
              })
              .execute();
          }

          return { id: poId, poNumber, grandTotalTx: totalTx };
        },
        { entityId: this.entityId },
      ),

    draftPurchaseRequisition: async (input) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const entity = await tx
            .selectFrom("sys.entities")
            .select(["functional_currency_scale"])
            .where("id", "=", this.entityId)
            .executeTakeFirstOrThrow();

          const prId = newUuidV7();
          const prNumber = `PR-AI-${prId.slice(-8).toUpperCase()}`;
          let total = new Decimal(0);
          const prepared = input.lines.map((l, idx) => {
            const qty = new Decimal(l.qtyRequested);
            const price = new Decimal(l.estimatedUnitPriceTx ?? "0");
            const amt = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            total = total.plus(amt);
            return {
              id: newUuidV7(),
              lineNo: idx + 1,
              ...l,
              qtyRequested: qty.toFixed(6),
              estimatedUnitPriceTx: price.toFixed(6),
              estimatedLineAmountTx: amt.toFixed(2),
            };
          });

          const totalTx = total.toFixed(2);
          await tx
            .insertInto("ops.purchase_requisitions")
            .values({
              id: prId,
              org_id: this.orgId,
              entity_id: this.entityId,
              pr_number: prNumber,
              status: "draft",
              created_by_actor: `agent_mcp:${this.apiKeyId}`,
              request_date: input.requestDate,
              needed_by_date: input.neededByDate ?? null,
              currency: input.currency,
              fx_rate: "1",
              estimated_total_tx: totalTx,
              estimated_total_base: total.toFixed(entity.functional_currency_scale),
              department: input.department ?? null,
              notes: input.notes ?? null,
            })
            .execute();

          for (const l of prepared) {
            await tx
              .insertInto("ops.purchase_requisition_lines")
              .values({
                id: l.id,
                org_id: this.orgId,
                entity_id: this.entityId,
                requisition_id: prId,
                line_no: l.lineNo,
                item_id: l.itemId ?? null,
                preferred_vendor_id: l.preferredVendorId ?? null,
                description: l.description,
                qty_requested: l.qtyRequested,
                qty_ordered: "0.000000",
                estimated_unit_price_tx: l.estimatedUnitPriceTx,
                estimated_line_amount_tx: l.estimatedLineAmountTx,
                budget_category: l.budgetCategory ?? null,
              })
              .execute();
          }

          return { id: prId, prNumber, estimatedTotalTx: totalTx };
        },
        { entityId: this.entityId },
      ),

    draftRfq: async (input) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const rfqId = newUuidV7();
          const rfqNumber = `RFQ-AI-${rfqId.slice(-8).toUpperCase()}`;

          await tx
            .insertInto("ops.rfqs")
            .values({
              id: rfqId,
              org_id: this.orgId,
              entity_id: this.entityId,
              rfq_number: rfqNumber,
              status: "draft",
              title: input.title.trim(),
              issue_date: input.issueDate,
              due_date: input.dueDate ?? null,
              currency: input.currency,
              notes: input.notes ?? null,
              created_by_user_id: null,
              created_by_actor: `agent_mcp:${this.apiKeyId}`,
            })
            .execute();

          for (const [idx, l] of input.lines.entries()) {
            const qty = new Decimal(l.qtyRequested);
            if (qty.lte(0)) throw new Error(`RFQ line ${idx + 1} qtyRequested must be > 0`);
            const targetPrice =
              l.targetUnitPriceTx !== undefined
                ? new Decimal(l.targetUnitPriceTx).toFixed(6)
                : null;
            await tx
              .insertInto("ops.rfq_lines")
              .values({
                id: newUuidV7(),
                org_id: this.orgId,
                entity_id: this.entityId,
                rfq_id: rfqId,
                line_no: idx + 1, // financial-math-ok
                requisition_line_id: l.requisitionLineId ?? null,
                item_id: l.itemId ?? null,
                description: l.description.trim(),
                qty_requested: qty.toFixed(6),
                target_unit_price_tx: targetPrice,
                budget_category: l.budgetCategory ?? null,
              })
              .execute();
          }

          const uniqueVendorIds = [...new Set(input.vendorIds ?? [])];
          for (const vendorId of uniqueVendorIds) {
            await tx
              .insertInto("ops.rfq_vendors")
              .values({
                id: newUuidV7(),
                org_id: this.orgId,
                entity_id: this.entityId,
                rfq_id: rfqId,
                vendor_id: vendorId,
                status: "invited",
              })
              .execute();
          }

          return {
            id: rfqId,
            rfqNumber,
            lineCount: input.lines.length,
            vendorCount: uniqueVendorIds.length,
          };
        },
        { entityId: this.entityId },
      ),

    draftRfqQuote: async (input) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const quoteId = newUuidV7();
          let total = new Decimal(0);
          const prepared = input.lines.map((l) => {
            const qty = new Decimal(l.qtyOffered);
            const price = new Decimal(l.unitPriceTx);
            const amt = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            total = total.plus(amt);
            return {
              id: newUuidV7(),
              rfqLineId: l.rfqLineId,
              qtyOffered: qty.toFixed(6),
              unitPriceTx: price.toFixed(6),
              lineAmountTx: amt.toFixed(2),
              leadTimeDays: l.leadTimeDays ?? null,
            };
          });

          await tx
            .insertInto("ops.rfq_quotes")
            .values({
              id: quoteId,
              org_id: this.orgId,
              entity_id: this.entityId,
              rfq_id: input.rfqId,
              vendor_id: input.vendorId,
              quote_reference: input.quoteReference ?? null,
              quote_date: input.quoteDate,
              currency: input.currency,
              total_tx: total.toFixed(2),
              status: "draft",
              notes: input.notes ?? null,
              created_by_actor: `agent_mcp:${this.apiKeyId}`,
            })
            .execute();

          for (const ql of prepared) {
            await tx
              .insertInto("ops.rfq_quote_lines")
              .values({
                id: ql.id,
                org_id: this.orgId,
                entity_id: this.entityId,
                quote_id: quoteId,
                rfq_line_id: ql.rfqLineId,
                qty_offered: ql.qtyOffered,
                unit_price_tx: ql.unitPriceTx,
                line_amount_tx: ql.lineAmountTx,
                lead_time_days: ql.leadTimeDays,
                is_awarded: false,
                awarded_qty: "0.000000",
              })
              .execute();
          }

          return { id: quoteId, totalTx: total.toFixed(2) };
        },
        { entityId: this.entityId },
      ),

    stageMatchedBillDraft: async (input) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const po = await this.procurementSvc.getPurchaseOrder(tx, this.entityId, input.poId);
          if (!po) throw new Error("PO_NOT_FOUND");
          const poLineMap = new Map(po.lines.map((l) => [l.id, l]));

          let total = new Decimal(0);
          const draftLines = input.lines.map((l) => {
            const poLine = poLineMap.get(l.poLineId);
            if (!poLine) throw new Error(`PO_LINE_NOT_FOUND: ${l.poLineId}`);
            const qty = new Decimal(l.quantity);
            const price = new Decimal(l.unitPriceTx);
            const amt = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            total = total.plus(amt);
            return {
              ...(poLine.item_id ? { itemId: poLine.item_id } : {}),
              description: poLine.description,
              accountId: l.accountId,
              quantity: qty.toFixed(6),
              unitPriceTx: price.toFixed(6),
              lineAmountTx: amt.toFixed(2),
              taxPoint: poLine.tax_point,
              taxDeductibility: poLine.tax_deductibility,
              isReverseCharge: poLine.is_reverse_charge,
            };
          });

          const payload: Record<string, unknown> = {
            contactId: po.header.vendor_id,
            docDate: input.billDate,
            taxDate: input.billDate,
            currency: po.header.currency,
            fxRate: po.header.fx_rate,
            amount: total.toFixed(2),
            description: `Vendor Bill for ${po.header.po_number}`,
            purchaseOrderId: po.header.id,
            poNumber: po.header.po_number,
            lines: draftLines,
          };

          const evaluated = await this.drafts.evaluateRisk(tx, {
            entityId: this.entityId,
            payload,
          });
          const draftId = newUuidV7();
          const sha = computeDraftContentSha256(payload);

          await tx
            .insertInto("sys.drafts")
            .values({
              id: draftId,
              org_id: this.orgId,
              entity_id: this.entityId,
              module_id: "core.invoicing",
              kind: "core.expense",
              schema_version: 1,
              version: 1,
              status: "pending",
              risk_tier: evaluated.riskTier,
              warnings_jsonb: JSON.stringify(evaluated.warnings),
              payload_jsonb: JSON.stringify(payload),
              content_sha256: sha,
              source_actor: "agent_mcp",
              source_channel: "mcp",
            })
            .execute();

          await tx
            .insertInto("sys.draft_revisions")
            .values({
              id: newUuidV7(),
              org_id: this.orgId,
              entity_id: this.entityId,
              draft_id: draftId,
              version: 1,
              actor_type: "agent_mcp",
              actor_id: this.apiKeyId,
              payload_jsonb: JSON.stringify(payload),
              content_sha256: sha,
            })
            .execute();

          const matchRes = await this.procurementSvc.evaluateAndLinkBillDraft(tx, {
            orgId: this.orgId,
            entityId: this.entityId,
            draftId,
            fxRate: po.header.fx_rate,
            links: input.lines.map((l, idx) => ({
              documentLineNo: idx + 1,
              purchaseOrderId: po.header.id,
              poLineId: l.poLineId,
              matchedQty: l.quantity,
              billedUnitPriceTx: l.unitPriceTx,
            })),
          });

          const allWarnings = [...evaluated.warnings, ...matchRes.warnings];
          if (matchRes.warnings.length > 0) {
            await tx
              .updateTable("sys.drafts")
              .set({
                warnings_jsonb: JSON.stringify(allWarnings),
                risk_tier: "needs_attention",
                updated_at: new Date(),
              })
              .where("id", "=", draftId)
              .execute();
          }

          return {
            draftId,
            hasVarianceHold: matchRes.hasVarianceHold,
            warningCount: allWarnings.length,
          };
        },
        { entityId: this.entityId },
      ),
  };

  readonly quotations: McpQuotationPort = {
    listQuotations: async (opts) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) =>
          (await this.quotationsSvc.listQuotations(tx, this.entityId, opts)) as Record<
            string,
            unknown
          >[],
        { entityId: this.entityId },
      ),

    getQuotation: async (quotationId) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) =>
          (await this.quotationsSvc.getQuotation(tx, this.entityId, quotationId)) as Record<
            string,
            unknown
          > | null,
        { entityId: this.entityId },
      ),

    draftQuotation: async (input) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const entity = await tx
            .selectFrom("sys.entities")
            .select(["functional_currency_scale"])
            .where("id", "=", this.entityId)
            .executeTakeFirstOrThrow();

          const customer = await tx
            .selectFrom("ops.contacts")
            .select(["id", "payment_terms_label", "payment_terms_days"])
            .where("entity_id", "=", this.entityId)
            .where("id", "=", input.customerId)
            .where("is_active", "=", true)
            .executeTakeFirst();

          if (!customer) throw new Error("CUSTOMER_NOT_FOUND");

          const computed = computeQuotationTotals({
            lines: input.lines.map((l) => ({
              ...(l.itemId ? { itemId: l.itemId } : {}),
              ...(l.accountId ? { accountId: l.accountId } : {}),
              description: l.description,
              quantity: l.quantity,
              unitPriceTx: l.unitPriceTx,
              ...(l.discountTx !== undefined ? { discountTx: l.discountTx } : {}),
              ...(l.taxPoint ? { taxPoint: l.taxPoint } : {}),
            })),
            taxRate: input.taxRate,
            fxRate: "1",
            functionalScale: entity.functional_currency_scale,
          });

          const quotationId = newUuidV7();
          const quotationNumber = `QT-AI-${quotationId.slice(-8).toUpperCase()}`;
          const defaultPaymentTerms =
            input.paymentTerms ??
            customer.payment_terms_label ??
            (customer.payment_terms_days !== null
              ? customer.payment_terms_days === 0
                ? "Due on Receipt"
                : `Net ${customer.payment_terms_days} days`
              : null);

          await tx
            .insertInto("ops.sales_quotations")
            .values({
              id: quotationId,
              org_id: this.orgId,
              entity_id: this.entityId,
              quotation_number: quotationNumber,
              status: "draft",
              customer_id: input.customerId,
              issue_date: input.issueDate,
              valid_until: input.validUntil ?? null,
              currency: input.currency,
              fx_rate: "1",
              subtotal_tx: computed.subtotalTx,
              discount_total_tx: computed.discountTotalTx,
              tax_rate: computed.taxRate,
              estimated_tax_tx: computed.estimatedTaxTx,
              grand_total_tx: computed.grandTotalTx,
              grand_total_base: computed.grandTotalBase,
              reference: input.reference ?? null,
              payment_terms: defaultPaymentTerms,
              notes: input.notes ?? null,
              terms_and_conditions: input.termsAndConditions ?? null,
              created_by_user_id: null,
              created_by_actor: `agent_mcp:${this.apiKeyId}`,
            })
            .execute();

          for (const line of computed.lines) {
            await tx
              .insertInto("ops.sales_quotation_lines")
              .values({
                id: line.id,
                org_id: this.orgId,
                entity_id: this.entityId,
                quotation_id: quotationId,
                line_no: line.lineNo,
                item_id: line.itemId,
                account_id: line.accountId,
                description: line.description,
                quantity: line.quantity,
                unit_price_tx: line.unitPriceTx,
                discount_tx: line.discountTx,
                line_amount_tx: line.lineAmountTx,
                tax_point: line.taxPoint,
              })
              .execute();
          }

          return { id: quotationId, quotationNumber, grandTotalTx: computed.grandTotalTx };
        },
        { entityId: this.entityId },
      ),
  };

  readonly confirmations: McpConfirmationPort = {
    requestConfirmation: async (input) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const snapshot = await buildChallengeSnapshotInTx(tx, {
            entityId: this.entityId,
            targetKind: input.targetKind,
            targetId: input.targetId,
            action: input.action,
            quotationsSvc: this.quotationsSvc,
            procurementSvc: this.procurementSvc,
          });

          const challengeId = newUuidV7();
          const ttlMinutes = Math.min(Math.max(input.ttlMinutes ?? 15, 5), 60);
          const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);

          await tx
            .insertInto("sys.mcp_approval_challenges")
            .values({
              id: challengeId,
              org_id: this.orgId,
              entity_id: this.entityId,
              target_kind: input.targetKind,
              target_id: input.targetId,
              action: input.action,
              content_sha256: snapshot.contentSha256,
              expected_version: snapshot.expectedVersion,
              summary_jsonb: JSON.stringify(snapshot.summary),
              requested_note: input.note?.trim() || null,
              status: "pending",
              initiated_by_actor: `agent_mcp:${this.apiKeyId}`,
              initiated_by_api_key_id: this.apiKeyId,
              expires_at: expiresAt,
            })
            .execute();

          return {
            id: challengeId,
            targetKind: input.targetKind,
            targetId: input.targetId,
            action: input.action,
            contentSha256: snapshot.contentSha256,
            expiresAt: expiresAt.toISOString(),
            summary: snapshot.summary,
          };
        },
        { entityId: this.entityId },
      ),

    getConfirmationStatus: async (challengeId) =>
      runInOrgTx(
        this.mcpDb,
        this.orgId,
        async (tx) => {
          const row = await tx
            .selectFrom("sys.mcp_approval_challenges")
            .select([
              "id",
              "target_kind",
              "target_id",
              "action",
              "status",
              "content_sha256",
              "expected_version",
              "summary_jsonb",
              "requested_note",
              "expires_at",
              "decided_at",
              "decision_note",
              "result_jsonb",
              "approved_by_name",
            ])
            .where("entity_id", "=", this.entityId)
            .where("id", "=", challengeId)
            .executeTakeFirst();

          if (!row) return null;

          const expiresAtDate =
            row.expires_at instanceof Date ? row.expires_at : new Date(String(row.expires_at));
          const effectiveStatus =
            row.status === "pending" && expiresAtDate.getTime() < Date.now()
              ? "expired"
              : (row.status as "pending" | "approved" | "rejected" | "expired");

          const parseObj = (val: unknown): Record<string, unknown> => {
            if (!val) return {};
            if (typeof val === "string") {
              try {
                return JSON.parse(val) as Record<string, unknown>;
              } catch {
                return {};
              }
            }
            return typeof val === "object" ? (val as Record<string, unknown>) : {};
          };

          return {
            id: row.id as UUIDv7,
            targetKind: row.target_kind as "draft" | "quotation" | "purchase_order",
            targetId: row.target_id as UUIDv7,
            action: row.action as
              | "approve_draft"
              | "send_quotation"
              | "accept_quotation"
              | "convert_quotation"
              | "approve_po",
            status: effectiveStatus,
            contentSha256: row.content_sha256,
            expectedVersion: row.expected_version,
            summary: parseObj(row.summary_jsonb),
            requestedNote: row.requested_note,
            expiresAt: expiresAtDate.toISOString(),
            decidedAt: row.decided_at
              ? row.decided_at instanceof Date
                ? row.decided_at.toISOString()
                : String(row.decided_at)
              : null,
            approvedByDisplayName: row.approved_by_name ?? null,
            decisionNote: row.decision_note,
            result: row.result_jsonb ? parseObj(row.result_jsonb) : null,
          };
        },
        { entityId: this.entityId },
      ),
  };

  constructor(
    private readonly mcpDb: ZeroErpKysely,
    private readonly drafts: DraftService,
    public readonly orgId: UUIDv7,
    public readonly entityId: UUIDv7,
    private readonly apiKeyId: string,
  ) {}

  async getEntity(): Promise<Record<string, unknown> | null> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const row = await tx
          .selectFrom("sys.entities")
          .select([
            "id",
            "legal_name",
            "legal_name_local",
            "legal_type",
            "timezone",
            "functional_currency",
            "functional_currency_scale",
            "active_pack_id",
            "branch_code",
            "is_active",
          ])
          .where("id", "=", this.entityId)
          .executeTakeFirst();
        return row ? { ...row } : null;
      },
      { entityId: this.entityId },
    );
  }

  async getTrialBalance(fromDate: FiscalDate, toDate: FiscalDate): Promise<TrialBalanceRow[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const res = await new LedgerQueryService(tx).getTrialBalance(
          this.entityId,
          fromDate,
          toDate,
        );
        return res.rows;
      },
      { entityId: this.entityId },
    );
  }

  async getPnl(fromDate: FiscalDate, toDate: FiscalDate): Promise<Record<string, unknown>> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const res = await new LedgerQueryService(tx).getProfitAndLoss(
          this.entityId,
          fromDate,
          toDate,
        );
        return res as unknown as Record<string, unknown>;
      },
      { entityId: this.entityId },
    );
  }

  async getBalanceSheet(asOfDate: FiscalDate): Promise<Record<string, unknown>> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const res = await new LedgerQueryService(tx).getBalanceSheet(this.entityId, asOfDate);
        return res as unknown as Record<string, unknown>;
      },
      { entityId: this.entityId },
    );
  }

  async listAccounts(input: { includeArchived?: boolean }): Promise<Record<string, unknown>[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        let q = tx
          .selectFrom("ledger.accounts")
          .select([
            "id",
            "code",
            "name_en",
            "name_local",
            "account_type",
            "normal_balance",
            "is_control_account",
            "is_active",
            "archived_at",
          ])
          .where("entity_id", "=", this.entityId);
        if (!input.includeArchived) {
          q = q.where("is_active", "=", true);
        }
        return q.orderBy("code", "asc").execute();
      },
      { entityId: this.entityId },
    );
  }

  async createAccount(input: {
    code: string;
    nameEn: string;
    nameLocal?: string;
    accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
    normalBalance: "debit" | "credit";
    isControlAccount?: boolean;
  }): Promise<{ id: UUIDv7 }> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        this.accounts.createAccount(tx, {
          orgId: this.orgId,
          entityId: this.entityId,
          ...input,
        }),
      { entityId: this.entityId },
    );
  }

  async setAccountArchived(accountId: UUIDv7, archived: boolean): Promise<{ ok: true }> {
    await runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        if (archived) {
          await this.accounts.softArchiveAccount(tx, this.entityId, accountId);
        } else {
          await this.accounts.restoreAccount(tx, this.entityId, accountId);
        }
      },
      { entityId: this.entityId },
    );
    return { ok: true };
  }

  async listJournalEntries(input: { limit: number }): Promise<Record<string, unknown>[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const entries = await tx
          .selectFrom("ledger.journal_entries")
          .select([
            "id",
            "entry_date",
            "entry_type",
            "source_module",
            "source_type",
            "reverses_entry_id",
            "posted_at",
          ])
          .where("entity_id", "=", this.entityId)
          .orderBy("entry_date", "desc")
          .orderBy("posted_at", "desc")
          .limit(safeLimit)
          .execute();
        if (entries.length === 0) return [];
        const lines = await tx
          .selectFrom("ledger.journal_lines")
          .select(["entry_id", "account_id", "tx_currency", "base_debit", "base_credit"])
          .where("entity_id", "=", this.entityId)
          .where(
            "entry_id",
            "in",
            entries.map((e) => e.id),
          )
          .execute();
        const byEntry = new Map<string, typeof lines>();
        for (const l of lines) {
          const list = byEntry.get(l.entry_id) ?? [];
          list.push(l);
          byEntry.set(l.entry_id, list);
        }
        return entries.map((e) => ({ ...e, lines: byEntry.get(e.id) ?? [] }));
      },
      { entityId: this.entityId },
    );
  }

  async listFiscalPeriods(): Promise<Record<string, unknown>[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        tx
          .selectFrom("ledger.fiscal_periods")
          .select(["id", "name", "start_date", "end_date", "status", "locked_at"])
          .where("entity_id", "=", this.entityId)
          .orderBy("start_date", "desc")
          .execute(),
      { entityId: this.entityId },
    );
  }

  async listFxRates(input: { limit: number }): Promise<Record<string, unknown>[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        tx
          .selectFrom("ledger.fx_rates")
          .select(["base_currency", "quote_currency", "rate_date", "rate_type", "rate", "source"])
          .where("entity_id", "=", this.entityId)
          .orderBy("rate_date", "desc")
          .limit(safeLimit)
          .execute(),
      { entityId: this.entityId },
    );
  }

  async listDocuments(input: {
    docType?: string;
    status?: string;
    limit: number;
  }): Promise<Record<string, unknown>[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        let q = tx
          .selectFrom("ops.commercial_documents")
          .select([
            "id",
            "doc_type",
            "doc_number",
            "status",
            "issue_date",
            "tax_date",
            "currency",
            "grand_total_tx",
            "open_balance_tx",
            "tax_regime",
          ])
          .where("entity_id", "=", this.entityId);
        if (input.docType) q = q.where("doc_type", "=", input.docType);
        if (input.status) q = q.where("status", "=", input.status);
        return q.orderBy("issue_date", "desc").limit(safeLimit).execute();
      },
      { entityId: this.entityId },
    );
  }

  async getDocument(documentId: UUIDv7): Promise<Record<string, unknown> | null> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const doc = await tx
          .selectFrom("ops.commercial_documents")
          .select([
            "id",
            "doc_type",
            "doc_number",
            "status",
            "issue_date",
            "tax_date",
            "currency",
            "fx_rate",
            "subtotal_tx",
            "tax_total_tx",
            "grand_total_tx",
            "open_balance_tx",
            "tax_regime",
            "journal_entry_id",
          ])
          .where("entity_id", "=", this.entityId)
          .where("id", "=", documentId)
          .executeTakeFirst();
        if (!doc) return null;
        const [lines, taxDocuments, taxLines] = await Promise.all([
          tx
            .selectFrom("ops.commercial_document_lines")
            .select(["line_no", "description", "account_id", "quantity", "line_amount_tx"])
            .where("entity_id", "=", this.entityId)
            .where("document_id", "=", documentId)
            .orderBy("line_no", "asc")
            .execute(),
          tx
            .selectFrom("ops.tax_documents")
            .select(["id", "doc_type", "doc_number", "status", "issue_date"])
            .where("entity_id", "=", this.entityId)
            .where("commercial_document_id", "=", documentId)
            .execute(),
          tx
            .selectFrom("ops.document_tax_lines")
            .select([
              "tax_type",
              "tax_rate",
              "taxable_base_base_ccy",
              "tax_amount_base_ccy",
              "tax_month",
            ])
            .where("entity_id", "=", this.entityId)
            .where("document_id", "=", documentId)
            .execute(),
        ]);
        return { document: doc, lines, taxDocuments, taxLines };
      },
      { entityId: this.entityId },
    );
  }

  async listSettlements(input: { limit: number }): Promise<Record<string, unknown>[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        tx
          .selectFrom("ops.payments")
          .select([
            "id",
            "direction",
            "contact_id",
            "payment_date",
            "currency",
            "gross_amount_tx",
            "bank_fee_tx",
            "wht_deducted_tx",
            "net_cash_tx",
            "journal_entry_id",
          ])
          .where("entity_id", "=", this.entityId)
          .orderBy("payment_date", "desc")
          .limit(safeLimit)
          .execute(),
      { entityId: this.entityId },
    );
  }

  async listBankAccounts(): Promise<Record<string, unknown>[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        tx
          .selectFrom("ops.bank_accounts as ba")
          .innerJoin("ledger.accounts as a", (join) =>
            join.onRef("a.entity_id", "=", "ba.entity_id").onRef("a.id", "=", "ba.gl_account_id"),
          )
          .select([
            "ba.id",
            "ba.name",
            "ba.institution_code",
            "ba.account_number_last4",
            "ba.currency",
            "ba.gl_account_id",
            "a.code as gl_account_code",
            "ba.preset_id",
            "ba.opening_balance_tx",
            "ba.opening_balance_date",
            "ba.is_active",
          ])
          .where("ba.entity_id", "=", this.entityId)
          .orderBy("a.code", "asc")
          .execute(),
      { entityId: this.entityId },
    );
  }

  async getReconciliationStatus(input: {
    bankAccountId?: UUIDv7;
    asOfDate?: FiscalDate;
  }): Promise<Record<string, unknown>[]> {
    const asOfDate = (input.asOfDate ?? new Date().toISOString().slice(0, 10)) as FiscalDate;
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const res = await sql<Record<string, unknown>>`
          SELECT
            ba.id AS bank_account_id,
            ba.name,
            ba.currency,
            ${asOfDate}::text AS as_of_date,
            (CASE WHEN ba.opening_balance_date <= ${asOfDate}::date THEN ba.opening_balance_tx ELSE 0 END
              + COALESCE((
                SELECT SUM(bsl.signed_amount_tx)
                FROM ops.bank_statement_lines bsl
                WHERE bsl.entity_id = ba.entity_id
                  AND bsl.bank_account_id = ba.id
                  AND bsl.status NOT IN ('ignored', 'rolled_back')
                  AND bsl.txn_date <= ${asOfDate}::date
              ), 0))::numeric(20,2)::text AS statement_closing_tx,
            COALESCE((
              SELECT SUM(jl.tx_debit - jl.tx_credit)
              FROM ledger.journal_lines jl
              JOIN ledger.journal_entries je
                ON je.entity_id = jl.entity_id AND je.id = jl.entry_id
              WHERE jl.entity_id = ba.entity_id
                AND jl.account_id = ba.gl_account_id
                AND jl.tx_currency = ba.currency
                AND jl.is_functional_adjustment = false
                AND je.entry_date <= ${asOfDate}::date
            ), 0)::numeric(20,2)::text AS ledger_cash_closing_tx,
            COALESCE((
              SELECT COUNT(*)
              FROM ops.bank_statement_lines bsl
              WHERE bsl.entity_id = ba.entity_id
                AND bsl.bank_account_id = ba.id
                AND bsl.status = 'unmatched'
                AND bsl.txn_date <= ${asOfDate}::date
            ), 0)::int AS unmatched_count,
            COALESCE((
              SELECT COUNT(*)
              FROM ops.bank_statement_lines bsl
              WHERE bsl.entity_id = ba.entity_id
                AND bsl.bank_account_id = ba.id
                AND bsl.status = 'partially_matched'
                AND bsl.txn_date <= ${asOfDate}::date
            ), 0)::int AS partially_matched_count,
            COALESCE((
              SELECT COUNT(*)
              FROM ops.bank_statement_lines bsl
              WHERE bsl.entity_id = ba.entity_id
                AND bsl.bank_account_id = ba.id
                AND bsl.status = 'matched'
                AND bsl.txn_date <= ${asOfDate}::date
            ), 0)::int AS matched_count
          FROM ops.bank_accounts ba
          WHERE ba.entity_id = ${this.entityId}::uuid
            AND (${input.bankAccountId ?? null}::uuid IS NULL OR ba.id = ${input.bankAccountId ?? null}::uuid)
          ORDER BY ba.created_at ASC
        `.execute(tx);
        return res.rows;
      },
      { entityId: this.entityId },
    );
  }

  async listTaxRegistrations(): Promise<Record<string, unknown>[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        tx
          .selectFrom("ops.entity_tax_registrations")
          .select([
            "id",
            "tax_regime",
            "effective_from",
            "effective_to",
            "branch_code",
            "registration_number",
          ])
          .where("entity_id", "=", this.entityId)
          .orderBy("effective_from", "desc")
          .execute(),
      { entityId: this.entityId },
    );
  }

  async listModules(): Promise<Record<string, unknown>[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        tx
          .selectFrom("sys.org_modules")
          .select(["module_id", "builtin", "enabled", "enabled_at"])
          .orderBy("module_id", "asc")
          .execute(),
      { entityId: this.entityId },
    );
  }

  async listPendingDrafts(input: {
    limit: number;
    includeRejected?: boolean;
  }): Promise<DraftEnvelope[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    const statuses: Array<"pending" | "rejected"> = input.includeRejected
      ? ["pending", "rejected"]
      : ["pending"];
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const rows = await tx
          .selectFrom("sys.drafts")
          .selectAll()
          .where("entity_id", "=", this.entityId)
          .where("status", "in", statuses)
          .orderBy("created_at", "desc")
          .limit(safeLimit)
          .execute();
        return rows.map((r) => this.drafts.toEnvelope(r));
      },
      { entityId: this.entityId },
    );
  }

  async getDraft(draftId: UUIDv7): Promise<DraftEnvelope | null> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const row = await tx
          .selectFrom("sys.drafts")
          .selectAll()
          .where("entity_id", "=", this.entityId)
          .where("id", "=", draftId)
          .executeTakeFirst();
        return row ? this.drafts.toEnvelope(row) : null;
      },
      { entityId: this.entityId },
    );
  }

  async searchContacts(input: {
    query?: string;
    limit: number;
    includeArchived?: boolean;
  }): Promise<Record<string, unknown>[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        let q = tx
          .selectFrom("ops.contacts")
          .select([
            "id",
            "contact_type",
            "legal_type",
            "name",
            "name_local",
            "tax_id",
            "bank_account_last4",
            "is_active",
          ])
          .where("entity_id", "=", this.entityId);
        if (!input.includeArchived) {
          q = q.where("is_active", "=", true);
        }
        if (input.query?.trim()) {
          q = q.where("name", "ilike", `%${input.query.trim()}%`);
        }
        const rows = await q.orderBy("name", "asc").limit(safeLimit).execute();

        return rows.map((r) => ({
          id: r.id,
          contactType: r.contact_type,
          legalType: r.legal_type,
          name: r.name,
          nameLocal: r.name_local,
          taxIdMasked: maskTaxId(r.tax_id),
          bankAccountLast4: r.bank_account_last4 ? `****${r.bank_account_last4}` : null,
          isActive: r.is_active,
        }));
      },
      { entityId: this.entityId },
    );
  }

  async createContact(input: {
    contactType: "customer" | "vendor" | "both";
    legalType: CounterpartyLegalType;
    name: string;
    nameLocal?: string;
    taxId?: string;
    subUnitCode?: string;
    bankCode?: string;
    bankAccountNo?: string;
  }): Promise<{ id: UUIDv7 }> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        this.contacts.createContact(tx, {
          orgId: this.orgId,
          entityId: this.entityId,
          ...input,
        }),
      { entityId: this.entityId },
    );
  }

  async updateContact(input: {
    contactId: UUIDv7;
    name?: string;
    nameLocal?: string;
    taxId?: string;
    subUnitCode?: string;
    isActive?: boolean;
  }): Promise<{ id: UUIDv7; ok: true }> {
    await runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const patch: Record<string, unknown> = {};
        if (input.name !== undefined) patch.name = input.name;
        if (input.nameLocal !== undefined) patch.name_local = input.nameLocal;
        if (input.taxId !== undefined) patch.tax_id = input.taxId;
        if (input.subUnitCode !== undefined) patch.sub_unit_code = input.subUnitCode;
        if (input.isActive !== undefined) patch.is_active = input.isActive;
        if (Object.keys(patch).length > 0) {
          await tx
            .updateTable("ops.contacts")
            .set(patch)
            .where("entity_id", "=", this.entityId)
            .where("id", "=", input.contactId)
            .execute();
        }
      },
      { entityId: this.entityId },
    );
    return { id: input.contactId, ok: true };
  }

  async listItems(input: { includeArchived?: boolean }): Promise<Record<string, unknown>[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        this.items.listItems(
          tx,
          this.entityId,
          input.includeArchived !== undefined ? { includeArchived: input.includeArchived } : {},
        ),
      { entityId: this.entityId },
    );
  }

  async createItem(input: {
    sku?: string;
    name: string;
    nameLocal?: string;
    defaultTaxPoint?: "accrual" | "cash";
    defaultAccountId?: UUIDv7;
    unitPrice?: DecimalString;
    currency?: CurrencyCode;
  }): Promise<{ id: UUIDv7 }> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      (tx) =>
        this.items.createItem(tx, {
          orgId: this.orgId,
          entityId: this.entityId,
          ...input,
        }),
      { entityId: this.entityId },
    );
  }

  async updateItem(input: {
    itemId: UUIDv7;
    name?: string;
    nameLocal?: string;
    defaultTaxPoint?: "accrual" | "cash";
    defaultAccountId?: UUIDv7;
    unitPrice?: DecimalString;
    isActive?: boolean;
  }): Promise<{ id: UUIDv7; ok: true }> {
    await runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const patch: Record<string, unknown> = {};
        if (input.name !== undefined) patch.name = input.name;
        if (input.nameLocal !== undefined) patch.name_local = input.nameLocal;
        if (input.defaultTaxPoint !== undefined) patch.default_tax_point = input.defaultTaxPoint;
        if (input.defaultAccountId !== undefined) patch.default_account_id = input.defaultAccountId;
        if (input.unitPrice !== undefined) patch.unit_price = input.unitPrice;
        if (input.isActive !== undefined) patch.is_active = input.isActive;
        if (Object.keys(patch).length > 0) {
          await tx
            .updateTable("ops.items")
            .set(patch)
            .where("entity_id", "=", this.entityId)
            .where("id", "=", input.itemId)
            .execute();
        }
      },
      { entityId: this.entityId },
    );
    return { id: input.itemId, ok: true };
  }

  async stageDraft(input: {
    moduleId: ModuleSlug;
    kind: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<DraftEnvelope> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const evaluated = await this.drafts.evaluateRisk(tx, {
          entityId: this.entityId,
          payload: input.payload,
        });
        const id = newUuidV7();
        const sha = computeDraftContentSha256(input.payload);
        const row = await tx
          .insertInto("sys.drafts")
          .values({
            id,
            org_id: this.orgId,
            entity_id: this.entityId,
            module_id: input.moduleId,
            kind: input.kind,
            schema_version: 1,
            version: 1,
            status: "pending",
            risk_tier: evaluated.riskTier,
            warnings_jsonb: JSON.stringify(evaluated.warnings),
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: sha,
            source_actor: "agent_mcp",
            source_channel: "mcp",
            idempotency_key: input.idempotencyKey ?? null,
          })
          .returningAll()
          .executeTakeFirstOrThrow();

        await tx
          .insertInto("sys.draft_revisions")
          .values({
            id: newUuidV7(),
            org_id: this.orgId,
            entity_id: this.entityId,
            draft_id: id,
            version: 1,
            actor_type: "agent_mcp",
            actor_id: this.apiKeyId,
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: sha,
          })
          .execute();

        return this.drafts.toEnvelope(row);
      },
      { entityId: this.entityId },
    );
  }

  async updateDraft(input: {
    draftId: UUIDv7;
    expectedVersion: number;
    payload: Record<string, unknown>;
  }): Promise<DraftEnvelope> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const current = await tx
          .selectFrom("sys.drafts")
          .selectAll()
          .where("entity_id", "=", this.entityId)
          .where("id", "=", input.draftId)
          .forUpdate()
          .executeTakeFirstOrThrow();

        const actualPayload = (
          typeof current.payload_jsonb === "string"
            ? JSON.parse(current.payload_jsonb)
            : current.payload_jsonb
        ) as Record<string, unknown>;

        if (current.version !== input.expectedVersion || current.status !== "pending") {
          throw new DraftConflictError({
            code: "DRAFT_VERSION_CONFLICT",
            draftId: input.draftId,
            expectedVersion: input.expectedVersion,
            actualVersion: current.version,
            actualContentSha256: current.content_sha256,
            diffs: computeFieldDiffs(input.payload, actualPayload),
          });
        }

        const nextVer = current.version + 1;
        const nextSha = computeDraftContentSha256(input.payload);
        const updated = await tx
          .updateTable("sys.drafts")
          .set({
            version: nextVer,
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: nextSha,
            updated_at: new Date(),
          })
          .where("id", "=", input.draftId)
          .where("version", "=", input.expectedVersion)
          .returningAll()
          .executeTakeFirstOrThrow();

        await tx
          .insertInto("sys.draft_revisions")
          .values({
            id: newUuidV7(),
            org_id: this.orgId,
            entity_id: this.entityId,
            draft_id: input.draftId,
            version: nextVer,
            actor_type: "agent_mcp",
            actor_id: this.apiKeyId,
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: nextSha,
            diff_summary_jsonb: JSON.stringify(computeFieldDiffs(actualPayload, input.payload)),
          })
          .execute();

        return this.drafts.toEnvelope(updated);
      },
      { entityId: this.entityId },
    );
  }

  async rejectDraft(draftId: UUIDv7): Promise<{ ok: true }> {
    await runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        await tx
          .updateTable("sys.drafts")
          .set({ status: "rejected", updated_at: new Date() })
          .where("entity_id", "=", this.entityId)
          .where("id", "=", draftId)
          .where("status", "=", "pending")
          .execute();
      },
      { entityId: this.entityId },
    );
    return { ok: true };
  }

  async restoreDraft(draftId: UUIDv7): Promise<DraftEnvelope | null> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const row = await tx
          .updateTable("sys.drafts")
          .set({ status: "pending", updated_at: new Date() })
          .where("entity_id", "=", this.entityId)
          .where("id", "=", draftId)
          .where("status", "=", "rejected")
          .returningAll()
          .executeTakeFirst();
        return row ? this.drafts.toEnvelope(row) : null;
      },
      { entityId: this.entityId },
    );
  }
}
