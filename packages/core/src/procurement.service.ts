import {
  type ApprovalDocType,
  type ApprovalRequiredRole,
  type ApprovalRuleInput,
  type BillMatchStatus,
  type BillPoLinkInput,
  type BudgetOverrunPolicy,
  type CurrencyCode,
  type DecimalString,
  type DraftWarning,
  type FiscalDate,
  type GoodsReceiptType,
  type MatchMode,
  newUuidV7,
  type ProcurementActorRole,
  type PurchaseOrderLineInput,
  type PurchaseOrderStatus,
  type TaxRegime,
  type VendorPriceTier,
} from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";
import Decimal from "decimal.js";
import { toDec2, toDec6 } from "./decimal-utils.ts";
import type { SequenceService } from "./sequences.service.ts";

export const APPROVAL_ROLE_RANK: Readonly<Record<ProcurementActorRole, number>> = {
  member: 1,
  accountant: 2,
  admin: 3,
  owner: 4,
};

export function approvalRoleSatisfies(
  actualRole: ProcurementActorRole,
  requiredRole: ProcurementActorRole,
): boolean {
  return APPROVAL_ROLE_RANK[actualRole] >= APPROVAL_ROLE_RANK[requiredRole];
}

/**
 * Shared PO/PR approval-status write: status + required-role stamp (plus
 * approver/timestamp when `approverUserId` is set). Only the table and row
 * id differ across the four workflow call sites (Ponytail Rung 2).
 */
export async function setApprovalStatus(
  tx: DbTx,
  table: "ops.purchase_orders" | "ops.purchase_requisitions",
  entityId: string,
  id: string,
  patch: {
    status: "pending_approval" | "approved";
    requiredRole: ApprovalRequiredRole;
    approverUserId?: string;
  },
): Promise<void> {
  const now = new Date();
  await tx
    .updateTable(table)
    .set({
      status: patch.status,
      required_approval_role: patch.requiredRole,
      updated_at: now,
      ...(patch.approverUserId
        ? { approved_by_user_id: patch.approverUserId, approved_at: now }
        : {}),
    })
    .where("entity_id", "=", entityId)
    .where("id", "=", id)
    .execute();
}

export class ProcurementDomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, statusCode = 422, details?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = "ProcurementDomainError";
    this.code = code;
    this.statusCode = statusCode;
    if (details) this.details = details;
  }
}

export interface ProcurementSettingsView {
  entityId: string;
  priceVariancePct: DecimalString;
  priceVarianceAbsBase: DecimalString;
  qtyVariancePct: DecimalString;
  maxOverReceiptPct: DecimalString;
  requireSod: boolean;
  budgetOverrunPolicy: BudgetOverrunPolicy;
}

export interface VendorCatalogLookupResult {
  catalogItemId: string;
  vendorId: string;
  itemId: string;
  vendorSku: string | null;
  currency: CurrencyCode;
  unitPrice: DecimalString;
  moq: DecimalString;
  leadTimeDays: number;
  isPreferred: boolean;
}

export interface EvaluateBillMatchResult {
  links: Array<{
    id: string;
    documentLineNo: number;
    purchaseOrderId: string;
    poLineId: string;
    goodsReceiptLineId: string | null;
    matchedQty: DecimalString;
    billedUnitPriceTx: DecimalString;
    poUnitPriceTx: DecimalString;
    priceVarianceTx: DecimalString;
    qtyVariance: DecimalString;
    matchStatus: BillMatchStatus;
  }>;
  hasVarianceHold: boolean;
  warnings: DraftWarning[];
}

function parsePriceTiers(raw: unknown): VendorPriceTier[] {
  const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(arr)) return [];
  const out: VendorPriceTier[] = [];
  for (const item of arr) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as Record<string, unknown>).minQty === "string" &&
      typeof (item as Record<string, unknown>).unitPrice === "string"
    ) {
      out.push({
        minQty: (item as Record<string, unknown>).minQty as DecimalString,
        unitPrice: (item as Record<string, unknown>).unitPrice as DecimalString,
      });
    }
  }
  return out;
}

export function resolveTieredUnitPrice(
  baseUnitPrice: DecimalString,
  tiers: readonly VendorPriceTier[],
  qty: DecimalString,
): DecimalString {
  const targetQty = new Decimal(qty);
  let bestQty = new Decimal(-1);
  let bestPrice = new Decimal(baseUnitPrice);

  for (const tier of tiers) {
    const tierMin = new Decimal(tier.minQty);
    if (tierMin.lte(targetQty) && tierMin.gt(bestQty)) {
      bestQty = tierMin;
      bestPrice = new Decimal(tier.unitPrice);
    }
  }
  return toDec6(bestPrice);
}

export class ProcurementService {
  constructor(private readonly sequences: SequenceService) {}

  // ---------------------------------------------------------------------------
  // 1. Settings & Approval Role Resolution
  // ---------------------------------------------------------------------------

  async getSettings(tx: DbTx, entityId: string): Promise<ProcurementSettingsView> {
    const row = await tx
      .selectFrom("ops.procurement_settings")
      .selectAll()
      .where("entity_id", "=", entityId)
      .executeTakeFirst();

    if (!row) {
      return {
        entityId,
        priceVariancePct: "0",
        priceVarianceAbsBase: "0",
        qtyVariancePct: "0",
        maxOverReceiptPct: "0",
        requireSod: true,
        budgetOverrunPolicy: "warn",
      };
    }

    return {
      entityId: row.entity_id,
      priceVariancePct: row.price_variance_pct,
      priceVarianceAbsBase: row.price_variance_abs_base,
      qtyVariancePct: row.qty_variance_pct,
      maxOverReceiptPct: row.max_over_receipt_pct,
      requireSod: row.require_sod,
      budgetOverrunPolicy: row.budget_overrun_policy as BudgetOverrunPolicy,
    };
  }

  async upsertSettings(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      priceVariancePct: DecimalString;
      priceVarianceAbsBase: DecimalString;
      qtyVariancePct: DecimalString;
      maxOverReceiptPct: DecimalString;
      requireSod: boolean;
      budgetOverrunPolicy: BudgetOverrunPolicy;
    },
  ): Promise<ProcurementSettingsView> {
    await tx
      .insertInto("ops.procurement_settings")
      .values({
        org_id: input.orgId,
        entity_id: input.entityId,
        price_variance_pct: new Decimal(input.priceVariancePct).toFixed(4),
        price_variance_abs_base: toDec6(input.priceVarianceAbsBase),
        qty_variance_pct: new Decimal(input.qtyVariancePct).toFixed(4),
        max_over_receipt_pct: new Decimal(input.maxOverReceiptPct).toFixed(4),
        require_sod: input.requireSod,
        budget_overrun_policy: input.budgetOverrunPolicy,
        updated_at: new Date(),
      })
      .onConflict((oc) =>
        oc.column("entity_id").doUpdateSet({
          price_variance_pct: new Decimal(input.priceVariancePct).toFixed(4),
          price_variance_abs_base: toDec6(input.priceVarianceAbsBase),
          qty_variance_pct: new Decimal(input.qtyVariancePct).toFixed(4),
          max_over_receipt_pct: new Decimal(input.maxOverReceiptPct).toFixed(4),
          require_sod: input.requireSod,
          budget_overrun_policy: input.budgetOverrunPolicy,
          updated_at: new Date(),
        }),
      )
      .execute();

    return this.getSettings(tx, input.entityId);
  }

  async resolveRequiredApprovalRole(
    tx: DbTx,
    entityId: string,
    docType: "purchase_requisition" | "purchase_order",
    amountBase: DecimalString,
  ): Promise<ApprovalRequiredRole> {
    const rules = await tx
      .selectFrom("ops.procurement_approval_rules")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("doc_type", "=", docType)
      .where("is_active", "=", true)
      .orderBy("min_amount_base", "asc")
      .execute();

    const amt = new Decimal(amountBase);
    let matchedRole: ApprovalRequiredRole = "accountant";
    for (const rule of rules) {
      const min = new Decimal(rule.min_amount_base);
      const max = rule.max_amount_base !== null ? new Decimal(rule.max_amount_base) : null;
      if (amt.gte(min) && (max === null || amt.lte(max))) {
        matchedRole = rule.required_role as ApprovalRequiredRole;
      }
    }
    return matchedRole;
  }

  async listApprovalRules(tx: DbTx, entityId: string, docType?: ApprovalDocType) {
    let q = tx
      .selectFrom("ops.procurement_approval_rules")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("is_active", "=", true);
    if (docType) q = q.where("doc_type", "=", docType);
    return q.orderBy("doc_type", "asc").orderBy("min_amount_base", "asc").execute();
  }

  async replaceApprovalRules(
    tx: DbTx,
    input: { orgId: string; entityId: string; rules: readonly ApprovalRuleInput[] },
  ) {
    for (const r of input.rules) {
      const min = new Decimal(r.minAmountBase);
      if (min.lt(0)) {
        throw new ProcurementDomainError(
          "INVALID_APPROVAL_RULE",
          "Approval rule minAmountBase must be >= 0.",
          422,
        );
      }
      if (r.maxAmountBase !== undefined && r.maxAmountBase !== null) {
        const max = new Decimal(r.maxAmountBase);
        if (max.lt(min)) {
          throw new ProcurementDomainError(
            "INVALID_APPROVAL_RULE",
            "Approval rule maxAmountBase must be >= minAmountBase.",
            422,
          );
        }
      }
    }

    await tx
      .deleteFrom("ops.procurement_approval_rules")
      .where("entity_id", "=", input.entityId)
      .execute();

    for (const r of input.rules) {
      await tx
        .insertInto("ops.procurement_approval_rules")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          doc_type: r.docType,
          min_amount_base: toDec6(r.minAmountBase),
          max_amount_base:
            r.maxAmountBase !== undefined && r.maxAmountBase !== null
              ? toDec6(r.maxAmountBase)
              : null,
          required_role: r.requiredRole,
          is_active: true,
        })
        .execute();
    }

    return this.listApprovalRules(tx, input.entityId);
  }

  /**
   * Soft-linked budget check against optional `ext.budgets` module records (`ops.module_records`).
   * Gracefully returns `{ enabled: false }` when `ext.budgets` is not enabled for the org.
   */
  async checkBudgetImpact(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      periodMonth: string;
      category: string;
      proposedAmountBase: DecimalString;
    },
  ): Promise<{
    enabled: boolean;
    matched: boolean;
    periodMonth: string;
    category: string;
    limitAmount?: DecimalString;
    currency?: string;
    committedBase?: DecimalString;
    billedBase?: DecimalString;
    proposedBase: DecimalString;
    projectedTotal?: DecimalString;
    remainingAfter?: DecimalString;
    exceeded: boolean;
    overrunPolicy: BudgetOverrunPolicy;
  }> {
    const settings = await this.getSettings(tx, input.entityId);
    const modRow = await tx
      .selectFrom("sys.org_modules")
      .select(["enabled"])
      .where("org_id", "=", input.orgId)
      .where("module_id", "=", "ext.budgets")
      .executeTakeFirst();

    const proposed = new Decimal(input.proposedAmountBase);
    if (!modRow?.enabled) {
      return {
        enabled: false,
        matched: false,
        periodMonth: input.periodMonth,
        category: input.category,
        proposedBase: toDec2(proposed),
        exceeded: false,
        overrunPolicy: settings.budgetOverrunPolicy,
      };
    }

    const normalizedCat = input.category.trim().toLowerCase();
    const budgetRecords = await tx
      .selectFrom("ops.module_records")
      .select(["data_jsonb"])
      .where("entity_id", "=", input.entityId)
      .where("module_id", "=", "ext.budgets")
      .where("record_type", "=", "budget_line")
      .where("deleted_at", "is", null)
      .execute();

    let matchedBudget: { limitAmount: string; currency: string } | null = null;
    for (const rec of budgetRecords) {
      const data = (
        typeof rec.data_jsonb === "string" ? JSON.parse(rec.data_jsonb) : rec.data_jsonb
      ) as Record<string, unknown>;
      if (
        String(data.periodMonth ?? "") === input.periodMonth &&
        String(data.category ?? "")
          .trim()
          .toLowerCase() === normalizedCat
      ) {
        matchedBudget = {
          limitAmount: String(data.limitAmount ?? "0"),
          currency: String(data.currency ?? "THB"),
        };
        break;
      }
    }

    if (!matchedBudget) {
      return {
        enabled: true,
        matched: false,
        periodMonth: input.periodMonth,
        category: input.category,
        proposedBase: toDec2(proposed),
        exceeded: false,
        overrunPolicy: settings.budgetOverrunPolicy,
      };
    }

    const periodStart = `${input.periodMonth}-01`;
    const [yr, mo] = input.periodMonth.split("-").map(Number);
    const lastDay = new Date(Date.UTC(yr!, mo!, 0)).getUTCDate();
    const periodEnd = `${input.periodMonth}-${String(lastDay).padStart(2, "0")}`;

    const poLines = await tx
      .selectFrom("ops.purchase_order_lines as pol")
      .innerJoin("ops.purchase_orders as po", (join) =>
        join
          .onRef("po.id", "=", "pol.purchase_order_id")
          .onRef("po.entity_id", "=", "pol.entity_id"),
      )
      .select([
        "pol.qty_ordered",
        "pol.qty_billed",
        "pol.unit_price_tx",
        "pol.budget_category",
        "po.fx_rate",
        "po.status",
      ])
      .where("po.entity_id", "=", input.entityId)
      .where("po.order_date", ">=", periodStart)
      .where("po.order_date", "<=", periodEnd)
      .where("po.status", "in", ["approved", "sent", "partially_received", "received", "closed"])
      .execute();

    let committed = new Decimal(0);
    let billed = new Decimal(0);
    for (const l of poLines) {
      if ((l.budget_category ?? "").trim().toLowerCase() !== normalizedCat) continue;
      const fx = new Decimal(l.fx_rate);
      const price = new Decimal(l.unit_price_tx);
      const billedQty = new Decimal(l.qty_billed);
      billed = billed.plus(billedQty.mul(price).mul(fx));
      if (l.status !== "closed") {
        const unbilledQty = Decimal.max(0, new Decimal(l.qty_ordered).minus(billedQty));
        committed = committed.plus(unbilledQty.mul(price).mul(fx));
      }
    }

    const limit = new Decimal(matchedBudget.limitAmount);
    const projected = committed.plus(billed).plus(proposed);
    const remaining = limit.minus(projected);
    const exceeded = projected.gt(limit);

    return {
      enabled: true,
      matched: true,
      periodMonth: input.periodMonth,
      category: input.category,
      limitAmount: toDec2(limit),
      currency: matchedBudget.currency,
      committedBase: toDec2(committed),
      billedBase: toDec2(billed),
      proposedBase: toDec2(proposed),
      projectedTotal: toDec2(projected),
      remainingAfter: toDec2(remaining),
      exceeded,
      overrunPolicy: settings.budgetOverrunPolicy,
    };
  }

  escalateApprovalRole(role: ApprovalRequiredRole): ApprovalRequiredRole {
    if (role === "accountant") return "admin";
    return "owner";
  }

  /**
   * Budget-category aggregation + check/escalate loop against `ext.budgets`,
   * shared by createPurchaseOrder/createRequisition; `lineAmountTx` selects
   * the per-flow amount field. Returns the (escalated) required role + warnings.
   */
  async applyBudgetImpact<TLine extends { budgetCategory: string | null }>(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      periodMonth: string;
      lines: readonly TLine[];
      lineAmountTx: (line: TLine) => DecimalString;
      fxRate: DecimalString;
      requiredRole: ApprovalRequiredRole;
    },
  ): Promise<{
    budgetWarnings: Array<Record<string, unknown>>;
    requiredRole: ApprovalRequiredRole;
  }> {
    const amountByCategory = new Map<string, Decimal>();
    for (const l of input.lines) {
      if (!l.budgetCategory) continue;
      const cat = l.budgetCategory.trim();
      if (!cat) continue;
      const prev = amountByCategory.get(cat) ?? new Decimal(0);
      amountByCategory.set(cat, prev.plus(new Decimal(input.lineAmountTx(l)).mul(input.fxRate)));
    }
    const budgetWarnings: Array<Record<string, unknown>> = [];
    let requiredRole = input.requiredRole;
    for (const [cat, amtBase] of amountByCategory.entries()) {
      const check = await this.checkBudgetImpact(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        periodMonth: input.periodMonth,
        category: cat,
        proposedAmountBase: toDec2(amtBase),
      });
      if (check.exceeded) {
        budgetWarnings.push(check);
        if (check.overrunPolicy === "escalate") {
          requiredRole = this.escalateApprovalRole(requiredRole);
        }
      }
    }
    return { budgetWarnings, requiredRole };
  }

  async getOverview(tx: DbTx, entityId: string) {
    const [pos, prs, rfqs, holds] = await Promise.all([
      tx
        .selectFrom("ops.purchase_orders as po")
        .innerJoin("ops.contacts as v", (join) =>
          join.onRef("v.id", "=", "po.vendor_id").onRef("v.entity_id", "=", "po.entity_id"),
        )
        .select([
          "po.id",
          "po.po_number",
          "po.status",
          "po.order_date",
          "po.currency",
          "po.grand_total_tx",
          "po.grand_total_base",
          "po.required_approval_role",
          "v.name as vendor_name",
        ])
        .where("po.entity_id", "=", entityId)
        .orderBy("po.order_date", "desc")
        .execute(),
      tx
        .selectFrom("ops.purchase_requisitions")
        .select([
          "id",
          "pr_number",
          "status",
          "request_date",
          "currency",
          "estimated_total_tx",
          "department",
          "required_approval_role",
        ])
        .where("entity_id", "=", entityId)
        .orderBy("request_date", "desc")
        .execute(),
      tx
        .selectFrom("ops.rfqs")
        .select(["id", "rfq_number", "title", "status", "due_date"])
        .where("entity_id", "=", entityId)
        .execute(),
      tx
        .selectFrom("ops.procurement_bill_links as pbl")
        .innerJoin("ops.purchase_orders as po", (join) =>
          join
            .onRef("po.id", "=", "pbl.purchase_order_id")
            .onRef("po.entity_id", "=", "pbl.entity_id"),
        )
        .select([
          "pbl.id",
          "pbl.draft_id",
          "po.po_number",
          "pbl.matched_qty",
          "pbl.price_variance_tx",
          "pbl.qty_variance",
        ])
        .where("pbl.entity_id", "=", entityId)
        .where("pbl.status", "=", "active")
        .where("pbl.match_status", "=", "variance_hold")
        .execute(),
    ]);

    const openPoStatuses = new Set(["approved", "sent", "partially_received", "received"]);
    const openPos = pos.filter((p) => openPoStatuses.has(p.status));
    let openCommittedBase = new Decimal(0);
    for (const p of openPos) {
      openCommittedBase = openCommittedBase.plus(p.grand_total_base);
    }

    const pendingPos = pos.filter((p) => p.status === "pending_approval");
    const pendingPrs = prs.filter((p) => p.status === "pending_approval");
    const openRfqs = rfqs.filter((r) => ["draft", "sent", "evaluating"].includes(r.status));
    const distinctHoldDrafts = new Set(holds.map((h) => h.draft_id).filter(Boolean));

    return {
      kpis: {
        openPoCount: openPos.length,
        openPoCommittedBase: toDec2(openCommittedBase),
        pendingPrApprovalsCount: pendingPrs.length,
        pendingPoApprovalsCount: pendingPos.length,
        openRfqCount: openRfqs.length,
        varianceHoldDraftCount: distinctHoldDrafts.size,
      },
      pendingRequisitions: pendingPrs.slice(0, 10),
      pendingPurchaseOrders: pendingPos.slice(0, 10),
      varianceHoldLinks: holds.slice(0, 10),
    };
  }

  /**
   * Distinct active users holding owner/admin/accountant roles in the org —
   * powers the SoD solo-owner fallback (self-approval allowed when <= 1).
   */
  async countActiveApproverUsers(tx: DbTx, orgId: string): Promise<number> {
    const rows = await tx
      .selectFrom("sys.org_memberships as om")
      .innerJoin("sys.org_membership_roles as omr", (join) =>
        join.onRef("omr.membership_id", "=", "om.id").onRef("omr.org_id", "=", "om.org_id"),
      )
      .innerJoin("sys.roles as r", (join) =>
        join.onRef("r.id", "=", "omr.role_id").onRef("r.org_id", "=", "omr.org_id"),
      )
      .select(["om.user_id"])
      .where("om.org_id", "=", orgId)
      .where("om.is_active", "=", true)
      .where("r.slug", "in", ["owner", "admin", "accountant"])
      .execute();
    return new Set(rows.map((row) => row.user_id)).size;
  }

  private async enforceSodOrSoloOwner(
    tx: DbTx,
    orgId: string,
    settings: ProcurementSettingsView,
    creatorUserId: string | null,
    approverUserId: string,
    approverRole: ProcurementActorRole,
  ): Promise<void> {
    if (!settings.requireSod || !creatorUserId || creatorUserId !== approverUserId) {
      return;
    }
    if (approverRole === "owner") {
      // Solo-owner fallback: allow self-approval only when the org has <= 1 active user with approver roles.
      const approverCount = await this.countActiveApproverUsers(tx, orgId);
      if (approverCount <= 1) {
        return;
      }
    }
    throw new ProcurementDomainError(
      "SOD_SELF_APPROVAL_FORBIDDEN",
      "Separation of duties prevents the creator from approving their own procurement document.",
      403,
    );
  }

  // ---------------------------------------------------------------------------
  // 2. Vendor Catalog & Price Lists
  // ---------------------------------------------------------------------------

  async listCatalogItems(
    tx: DbTx,
    entityId: string,
    opts?: { vendorId?: string; itemId?: string; includeInactive?: boolean },
  ) {
    let q = tx
      .selectFrom("ops.vendor_catalog_items as vc")
      .innerJoin("ops.contacts as c", (join) =>
        join.onRef("c.id", "=", "vc.vendor_id").onRef("c.entity_id", "=", "vc.entity_id"),
      )
      .innerJoin("ops.items as i", (join) =>
        join.onRef("i.id", "=", "vc.item_id").onRef("i.entity_id", "=", "vc.entity_id"),
      )
      .select([
        "vc.id",
        "vc.vendor_id",
        "c.name as vendor_name",
        "vc.item_id",
        "i.name as item_name",
        "i.sku as item_sku",
        "i.item_type",
        "vc.vendor_sku",
        "vc.currency",
        "vc.unit_price",
        "vc.moq",
        "vc.lead_time_days",
        "vc.effective_from",
        "vc.effective_to",
        "vc.is_preferred",
        "vc.price_tiers_jsonb",
        "vc.notes",
        "vc.is_active",
        "vc.created_at",
        "vc.updated_at",
      ])
      .where("vc.entity_id", "=", entityId);

    if (opts?.vendorId) q = q.where("vc.vendor_id", "=", opts.vendorId);
    if (opts?.itemId) q = q.where("vc.item_id", "=", opts.itemId);
    if (!opts?.includeInactive) q = q.where("vc.is_active", "=", true);

    return q.orderBy("i.name", "asc").orderBy("vc.is_preferred", "desc").execute();
  }

  async createCatalogItem(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      vendorId: string;
      itemId: string;
      vendorSku?: string | undefined;
      currency: CurrencyCode;
      unitPrice: DecimalString;
      moq?: DecimalString | undefined;
      leadTimeDays?: number | undefined;
      effectiveFrom?: FiscalDate | undefined;
      effectiveTo?: FiscalDate | undefined;
      isPreferred?: boolean | undefined;
      priceTiers?: readonly VendorPriceTier[] | undefined;
      notes?: string | undefined;
    },
  ): Promise<{ id: string }> {
    const id = newUuidV7();
    await tx
      .insertInto("ops.vendor_catalog_items")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        vendor_id: input.vendorId,
        item_id: input.itemId,
        vendor_sku: input.vendorSku ?? null,
        currency: input.currency,
        unit_price: toDec6(input.unitPrice),
        moq: toDec6(input.moq ?? "1"),
        lead_time_days: input.leadTimeDays ?? 0,
        effective_from: input.effectiveFrom ?? null,
        effective_to: input.effectiveTo ?? null,
        is_preferred: input.isPreferred ?? false,
        price_tiers_jsonb: JSON.stringify(input.priceTiers ?? []),
        notes: input.notes ?? null,
      })
      .execute();
    return { id };
  }

  async updateCatalogItem(
    tx: DbTx,
    input: {
      entityId: string;
      id: string;
      vendorSku?: string | null | undefined;
      currency?: CurrencyCode | undefined;
      unitPrice?: DecimalString | undefined;
      moq?: DecimalString | undefined;
      leadTimeDays?: number | undefined;
      effectiveFrom?: FiscalDate | null | undefined;
      effectiveTo?: FiscalDate | null | undefined;
      isPreferred?: boolean | undefined;
      priceTiers?: readonly VendorPriceTier[] | undefined;
      notes?: string | null | undefined;
      isActive?: boolean | undefined;
    },
  ): Promise<boolean> {
    const patch: Record<string, unknown> = { updated_at: new Date() };
    if (input.vendorSku !== undefined) patch.vendor_sku = input.vendorSku;
    if (input.currency !== undefined) patch.currency = input.currency;
    if (input.unitPrice !== undefined) patch.unit_price = toDec6(input.unitPrice);
    if (input.moq !== undefined) patch.moq = toDec6(input.moq);
    if (input.leadTimeDays !== undefined) patch.lead_time_days = input.leadTimeDays;
    if (input.effectiveFrom !== undefined) patch.effective_from = input.effectiveFrom;
    if (input.effectiveTo !== undefined) patch.effective_to = input.effectiveTo;
    if (input.isPreferred !== undefined) patch.is_preferred = input.isPreferred;
    if (input.priceTiers !== undefined) patch.price_tiers_jsonb = JSON.stringify(input.priceTiers);
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.isActive !== undefined) patch.is_active = input.isActive;

    const res = await tx
      .updateTable("ops.vendor_catalog_items")
      .set(patch)
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.id)
      .returning("id")
      .executeTakeFirst();
    return Boolean(res);
  }

  async deleteCatalogItem(tx: DbTx, entityId: string, id: string): Promise<boolean> {
    const res = await tx
      .deleteFrom("ops.vendor_catalog_items")
      .where("entity_id", "=", entityId)
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst();
    return Boolean(res);
  }

  async lookupVendorPrice(
    tx: DbTx,
    input: {
      entityId: string;
      itemId: string;
      vendorId?: string;
      qty?: DecimalString;
      asOfDate?: FiscalDate;
    },
  ): Promise<VendorCatalogLookupResult | null> {
    let q = tx
      .selectFrom("ops.vendor_catalog_items")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("item_id", "=", input.itemId)
      .where("is_active", "=", true);

    if (input.vendorId) {
      q = q.where("vendor_id", "=", input.vendorId);
    }

    const candidates = await q
      .orderBy("is_preferred", "desc")
      .orderBy("updated_at", "desc")
      .execute();

    const refDate = input.asOfDate ?? (new Date().toISOString().slice(0, 10) as FiscalDate);
    const valid = candidates.find(
      (c) =>
        (!c.effective_from || c.effective_from <= refDate) &&
        (!c.effective_to || c.effective_to >= refDate),
    );
    if (!valid) return null;

    const tiers = parsePriceTiers(valid.price_tiers_jsonb);
    const unitPrice = resolveTieredUnitPrice(
      valid.unit_price,
      tiers,
      input.qty ?? valid.moq ?? "1",
    );

    return {
      catalogItemId: valid.id,
      vendorId: valid.vendor_id,
      itemId: valid.item_id,
      vendorSku: valid.vendor_sku,
      currency: valid.currency as CurrencyCode,
      unitPrice,
      moq: valid.moq,
      leadTimeDays: valid.lead_time_days,
      isPreferred: valid.is_preferred,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Purchase Orders & Versioned Revisions
  // ---------------------------------------------------------------------------

  async listPurchaseOrders(
    tx: DbTx,
    entityId: string,
    opts?: { status?: PurchaseOrderStatus; vendorId?: string; limit?: number },
  ) {
    let q = tx
      .selectFrom("ops.purchase_orders as po")
      .innerJoin("ops.contacts as v", (join) =>
        join.onRef("v.id", "=", "po.vendor_id").onRef("v.entity_id", "=", "po.entity_id"),
      )
      .select([
        "po.id",
        "po.po_number",
        "po.revision_no",
        "po.status",
        "po.vendor_id",
        "v.name as vendor_name",
        "po.order_date",
        "po.expected_delivery_date",
        "po.currency",
        "po.fx_rate",
        "po.subtotal_tx",
        "po.estimated_tax_tx",
        "po.grand_total_tx",
        "po.grand_total_base",
        "po.required_approval_role",
        "po.created_by_user_id",
        "po.created_by_actor",
        "po.approved_by_user_id",
        "po.approved_at",
        "po.sent_at",
        "po.closed_at",
        "po.created_at",
        "po.updated_at",
      ])
      .where("po.entity_id", "=", entityId);

    if (opts?.status) q = q.where("po.status", "=", opts.status);
    if (opts?.vendorId) q = q.where("po.vendor_id", "=", opts.vendorId);

    return q
      .orderBy("po.order_date", "desc")
      .orderBy("po.created_at", "desc")
      .limit(opts?.limit ?? 100)
      .execute();
  }

  async getPurchaseOrder(tx: DbTx, entityId: string, poId: string) {
    const header = await tx
      .selectFrom("ops.purchase_orders as po")
      .innerJoin("ops.contacts as v", (join) =>
        join.onRef("v.id", "=", "po.vendor_id").onRef("v.entity_id", "=", "po.entity_id"),
      )
      .select([
        "po.id",
        "po.org_id",
        "po.entity_id",
        "po.po_number",
        "po.revision_no",
        "po.status",
        "po.vendor_id",
        "v.name as vendor_name",
        "v.name_local as vendor_name_local",
        "v.tax_id as vendor_tax_id",
        "v.sub_unit_code as vendor_branch_code",
        "v.legal_type as vendor_legal_type",
        "po.order_date",
        "po.expected_delivery_date",
        "po.currency",
        "po.fx_rate",
        "po.fx_rate_date",
        "po.fx_rate_source",
        "po.payment_terms_days",
        "po.payment_terms_label",
        "po.shipping_address",
        "po.notes",
        "po.subtotal_tx",
        "po.estimated_tax_tx",
        "po.grand_total_tx",
        "po.grand_total_base",
        "po.tax_regime",
        "po.pack_id",
        "po.pack_version",
        "po.created_by_user_id",
        "po.created_by_actor",
        "po.required_approval_role",
        "po.approved_by_user_id",
        "po.approved_at",
        "po.sent_at",
        "po.closed_at",
        "po.closed_reason",
        "po.cancelled_at",
        "po.cancelled_reason",
        "po.budget_warning_jsonb",
        "po.created_at",
        "po.updated_at",
      ])
      .where("po.entity_id", "=", entityId)
      .where("po.id", "=", poId)
      .executeTakeFirst();

    if (!header) return null;

    const [lines, revisions, receipts, billLinks] = await Promise.all([
      tx
        .selectFrom("ops.purchase_order_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("purchase_order_id", "=", poId)
        .orderBy("line_no", "asc")
        .execute(),
      tx
        .selectFrom("ops.purchase_order_revisions")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("purchase_order_id", "=", poId)
        .orderBy("revision_no", "desc")
        .execute(),
      tx
        .selectFrom("ops.goods_receipts")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("purchase_order_id", "=", poId)
        .orderBy("receipt_date", "desc")
        .execute(),
      tx
        .selectFrom("ops.procurement_bill_links")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("purchase_order_id", "=", poId)
        .where("status", "=", "active")
        .orderBy("created_at", "desc")
        .execute(),
    ]);

    return { header, lines, revisions, receipts, billLinks };
  }

  private async resolveDefaultMatchModes(
    tx: DbTx,
    entityId: string,
    lines: readonly PurchaseOrderLineInput[],
  ): Promise<Map<string, MatchMode>> {
    const itemIds = [...new Set(lines.map((l) => l.itemId).filter((x): x is string => Boolean(x)))];
    const map = new Map<string, MatchMode>();
    if (itemIds.length === 0) return map;

    const items = await tx
      .selectFrom("ops.items")
      .select(["id", "item_type"])
      .where("entity_id", "=", entityId)
      .where("id", "in", itemIds)
      .execute();

    for (const item of items) {
      map.set(item.id, item.item_type === "service" ? "two_way" : "three_way");
    }
    return map;
  }

  async createPurchaseOrder(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      vendorId: string;
      orderDate: FiscalDate;
      expectedDeliveryDate?: FiscalDate;
      currency: CurrencyCode;
      fxRate: DecimalString;
      fxRateDate: FiscalDate;
      fxRateSource: string;
      paymentTermsDays?: number;
      paymentTermsLabel?: string;
      shippingAddress?: string;
      notes?: string;
      taxRegime: TaxRegime;
      packId: string;
      packVersion: string;
      estimatedTaxTx: DecimalString;
      functionalScale: number;
      createdByUserId?: string;
      createdByActor: string;
      lines: readonly PurchaseOrderLineInput[];
    },
  ): Promise<{
    id: string;
    poNumber: string;
    grandTotalTx: DecimalString;
    grandTotalBase: DecimalString;
  }> {
    const vendor = await tx
      .selectFrom("ops.contacts")
      .select(["id", "contact_type", "payment_terms_days", "payment_terms_label"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.vendorId)
      .executeTakeFirst();

    if (!vendor) {
      throw new ProcurementDomainError("VENDOR_NOT_FOUND", "Vendor contact not found.", 404);
    }
    if (vendor.contact_type === "customer") {
      throw new ProcurementDomainError(
        "INVALID_VENDOR_CONTACT",
        "Contact is marked as customer-only and cannot be used on a Purchase Order.",
        422,
      );
    }

    const matchModeByItem = await this.resolveDefaultMatchModes(tx, input.entityId, input.lines);

    let subtotal = new Decimal(0);
    const preparedLines = input.lines.map((line, idx) => {
      const qty = new Decimal(line.qtyOrdered);
      const price = new Decimal(line.unitPriceTx);
      if (qty.lte(0)) {
        throw new ProcurementDomainError("INVALID_PO_QTY", "PO line quantity must be > 0.", 422);
      }
      if (price.lt(0)) {
        throw new ProcurementDomainError(
          "INVALID_PO_PRICE",
          "PO line unit price must be >= 0.",
          422,
        );
      }
      const lineAmount = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      subtotal = subtotal.plus(lineAmount);
      const matchMode: MatchMode =
        line.matchMode ??
        (line.itemId ? (matchModeByItem.get(line.itemId) ?? "three_way") : "three_way");
      return {
        id: newUuidV7(),
        lineNo: idx + 1, // financial-math-ok
        itemId: line.itemId ?? null,
        vendorSku: line.vendorSku ?? null,
        description: line.description,
        accountId: line.accountId ?? null,
        matchMode,
        qtyOrdered: toDec6(qty),
        unitPriceTx: toDec6(price),
        lineAmountTx: toDec2(lineAmount),
        taxPoint: line.taxPoint ?? "accrual",
        taxDeductibility: line.taxDeductibility ?? "deductible",
        isReverseCharge: line.isReverseCharge ?? false,
        explicitTaxRate: line.explicitTaxRate ?? null,
        whtIncomeType: line.whtIncomeType ?? null,
        budgetCategory: line.budgetCategory ?? null,
        requisitionLineId: line.requisitionLineId ?? null,
        rfqQuoteLineId: line.rfqQuoteLineId ?? null,
      };
    });

    const estTax = new Decimal(input.estimatedTaxTx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const grandTotalTx = subtotal.plus(estTax).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const grandTotalBase = grandTotalTx
      .mul(input.fxRate)
      .toDecimalPlaces(input.functionalScale, Decimal.ROUND_HALF_UP);

    let requiredRole = await this.resolveRequiredApprovalRole(
      tx,
      input.entityId,
      "purchase_order",
      grandTotalBase.toFixed(input.functionalScale),
    );

    // Optional soft-link budget check against ext.budgets when lines carry budgetCategory
    const budgetImpact = await this.applyBudgetImpact(tx, {
      orgId: input.orgId,
      entityId: input.entityId,
      periodMonth: input.orderDate.slice(0, 7),
      lines: preparedLines,
      lineAmountTx: (l) => l.lineAmountTx,
      fxRate: input.fxRate,
      requiredRole,
    });
    requiredRole = budgetImpact.requiredRole;
    const budgetWarnings = budgetImpact.budgetWarnings;

    const seq = await this.sequences.nextNumber(tx, {
      orgId: input.orgId,
      entityId: input.entityId,
      docType: "purchase_order",
      docDate: input.orderDate,
    });

    const poId = newUuidV7();
    const termsDays = input.paymentTermsDays ?? vendor.payment_terms_days ?? null;
    const termsLabel = input.paymentTermsLabel ?? vendor.payment_terms_label ?? null;

    await tx
      .insertInto("ops.purchase_orders")
      .values({
        id: poId,
        org_id: input.orgId,
        entity_id: input.entityId,
        po_number: seq.formatted,
        revision_no: 1,
        status: "draft",
        vendor_id: input.vendorId,
        order_date: input.orderDate,
        expected_delivery_date: input.expectedDeliveryDate ?? null,
        currency: input.currency,
        fx_rate: input.fxRate,
        fx_rate_date: input.fxRateDate,
        fx_rate_source: input.fxRateSource,
        payment_terms_days: termsDays,
        payment_terms_label: termsLabel,
        shipping_address: input.shippingAddress ?? null,
        notes: input.notes ?? null,
        subtotal_tx: subtotal.toFixed(2),
        estimated_tax_tx: estTax.toFixed(2),
        grand_total_tx: grandTotalTx.toFixed(2),
        grand_total_base: grandTotalBase.toFixed(input.functionalScale),
        tax_regime: input.taxRegime,
        pack_id: input.packId,
        pack_version: input.packVersion,
        created_by_user_id: input.createdByUserId ?? null,
        created_by_actor: input.createdByActor,
        required_approval_role: requiredRole,
        ...(budgetWarnings.length > 0
          ? { budget_warning_jsonb: JSON.stringify(budgetWarnings) }
          : {}),
      })
      .execute();

    for (const l of preparedLines) {
      await this.insertPurchaseOrderLine(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        purchaseOrderId: poId,
        line: l,
      });
    }

    await tx
      .insertInto("ops.purchase_order_revisions")
      .values({
        id: newUuidV7(),
        org_id: input.orgId,
        entity_id: input.entityId,
        purchase_order_id: poId,
        revision_no: 1,
        reason: "Initial draft",
        changed_by_user_id: input.createdByUserId ?? null,
        snapshot_jsonb: JSON.stringify({
          poNumber: seq.formatted,
          orderDate: input.orderDate,
          currency: input.currency,
          subtotalTx: subtotal.toFixed(2),
          estimatedTaxTx: estTax.toFixed(2),
          grandTotalTx: grandTotalTx.toFixed(2),
          lines: preparedLines,
        }),
      })
      .execute();

    return {
      id: poId,
      poNumber: seq.formatted,
      grandTotalTx: grandTotalTx.toFixed(2),
      grandTotalBase: grandTotalBase.toFixed(input.functionalScale),
    };
  }

  async updateOrRevisePurchaseOrder(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      poId: string;
      expectedDeliveryDate?: FiscalDate | null;
      paymentTermsDays?: number | null;
      paymentTermsLabel?: string | null;
      shippingAddress?: string | null;
      notes?: string | null;
      estimatedTaxTx: DecimalString;
      functionalScale: number;
      changedByUserId: string;
      revisionReason?: string;
      lines: readonly (PurchaseOrderLineInput & { id?: string | undefined })[];
    },
  ): Promise<{ revisionNo: number; status: PurchaseOrderStatus; reapprovalTriggered: boolean }> {
    const existing = await tx
      .selectFrom("ops.purchase_orders")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .forUpdate()
      .executeTakeFirst();

    if (!existing) {
      throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
    }

    const editableStatuses = new Set(["draft", "approved", "sent", "partially_received"]);
    if (!editableStatuses.has(existing.status)) {
      throw new ProcurementDomainError(
        "PO_NOT_EDITABLE",
        `Purchase order in status '${existing.status}' cannot be edited or revised.`,
        422,
      );
    }

    const isRevision = existing.status !== "draft";
    if (isRevision && !input.revisionReason?.trim()) {
      throw new ProcurementDomainError(
        "PO_REVISION_REASON_REQUIRED",
        "A revisionReason is required when amending an approved or sent Purchase Order.",
        422,
      );
    }

    const existingLines = await tx
      .selectFrom("ops.purchase_order_lines")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("purchase_order_id", "=", input.poId)
      .orderBy("line_no", "asc")
      .execute();

    const existingLineMap = new Map(existingLines.map((l) => [l.id, l]));
    const incomingIds = new Set(
      input.lines.map((l) => l.id).filter((x): x is string => Boolean(x)),
    );

    // Prevent removing lines that already have received or billed quantities.
    for (const oldLine of existingLines) {
      const hasProgress =
        new Decimal(oldLine.qty_received_net).gt(0) || new Decimal(oldLine.qty_billed).gt(0);
      if (hasProgress && !incomingIds.has(oldLine.id)) {
        throw new ProcurementDomainError(
          "PO_LINE_HAS_PROGRESS",
          `Cannot remove line #${oldLine.line_no} because goods have already been received or billed.`,
          422,
        );
      }
    }

    const matchModeByItem = await this.resolveDefaultMatchModes(tx, input.entityId, input.lines);

    let subtotal = new Decimal(0);
    const nextLines = input.lines.map((line, idx) => {
      const oldLine = line.id ? existingLineMap.get(line.id) : undefined;
      const qty = new Decimal(line.qtyOrdered);
      const price = new Decimal(line.unitPriceTx);
      if (qty.lte(0)) {
        throw new ProcurementDomainError("INVALID_PO_QTY", "PO line quantity must be > 0.", 422);
      }
      if (oldLine) {
        const minAllowed = Decimal.max(oldLine.qty_received_net, oldLine.qty_billed);
        if (qty.lt(minAllowed)) {
          throw new ProcurementDomainError(
            "PO_QTY_BELOW_EXECUTED",
            `Line #${oldLine.line_no} quantity (${qty.toFixed(2)}) cannot be reduced below received/billed quantity (${minAllowed.toFixed(2)}).`,
            422,
          );
        }
      }
      const lineAmount = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      subtotal = subtotal.plus(lineAmount);
      const matchMode: MatchMode =
        line.matchMode ??
        (oldLine?.match_mode as MatchMode | undefined) ??
        (line.itemId ? (matchModeByItem.get(line.itemId) ?? "three_way") : "three_way");

      return {
        id: oldLine?.id ?? newUuidV7(),
        isExisting: Boolean(oldLine),
        lineNo: idx + 1, // financial-math-ok
        itemId: line.itemId ?? null,
        vendorSku: line.vendorSku ?? null,
        description: line.description,
        accountId: line.accountId ?? null,
        matchMode,
        qtyOrdered: toDec6(qty),
        qtyReceivedNet: oldLine?.qty_received_net ?? "0.000000",
        qtyBilled: oldLine?.qty_billed ?? "0.000000",
        unitPriceTx: toDec6(price),
        lineAmountTx: toDec2(lineAmount),
        taxPoint: line.taxPoint ?? "accrual",
        taxDeductibility: line.taxDeductibility ?? "deductible",
        isReverseCharge: line.isReverseCharge ?? false,
        explicitTaxRate: line.explicitTaxRate ?? null,
        whtIncomeType: line.whtIncomeType ?? null,
        budgetCategory: line.budgetCategory ?? null,
        requisitionLineId: line.requisitionLineId ?? oldLine?.requisition_line_id ?? null,
        rfqQuoteLineId: line.rfqQuoteLineId ?? oldLine?.rfq_quote_line_id ?? null,
      };
    });

    // Delete removed (progress-free) lines, then upsert remaining/new lines.
    const toRemoveIds = existingLines.filter((l) => !incomingIds.has(l.id)).map((l) => l.id);
    if (toRemoveIds.length > 0) {
      await tx
        .deleteFrom("ops.purchase_order_lines")
        .where("entity_id", "=", input.entityId)
        .where("id", "in", toRemoveIds)
        .execute();
    }

    // Offset line_no temporarily if updating existing rows to avoid unique (purchase_order_id, line_no) collision.
    const keptIds = nextLines.filter((l) => l.isExisting).map((l) => l.id);
    for (let i = 0; i < keptIds.length; i++) {
      // financial-math-ok
      await tx
        .updateTable("ops.purchase_order_lines")
        .set({ line_no: 10000 + i }) // financial-math-ok
        .where("entity_id", "=", input.entityId)
        .where("id", "=", keptIds[i]!)
        .execute();
    }

    for (const l of nextLines) {
      if (l.isExisting) {
        await tx
          .updateTable("ops.purchase_order_lines")
          .set({
            line_no: l.lineNo,
            item_id: l.itemId,
            vendor_sku: l.vendorSku,
            description: l.description,
            account_id: l.accountId,
            match_mode: l.matchMode,
            qty_ordered: l.qtyOrdered,
            unit_price_tx: l.unitPriceTx,
            line_amount_tx: l.lineAmountTx,
            tax_point: l.taxPoint,
            tax_deductibility: l.taxDeductibility,
            is_reverse_charge: l.isReverseCharge,
            explicit_tax_rate: l.explicitTaxRate,
            wht_income_type: l.whtIncomeType,
            budget_category: l.budgetCategory,
          })
          .where("entity_id", "=", input.entityId)
          .where("id", "=", l.id)
          .execute();
      } else {
        await this.insertPurchaseOrderLine(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          purchaseOrderId: input.poId,
          line: l,
        });
      }
    }

    const estTax = new Decimal(input.estimatedTaxTx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const grandTotalTx = subtotal.plus(estTax).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const grandTotalBase = grandTotalTx
      .mul(existing.fx_rate)
      .toDecimalPlaces(input.functionalScale, Decimal.ROUND_HALF_UP);

    const oldTotalBase = new Decimal(existing.grand_total_base);
    const reapprovalTriggered = isRevision && grandTotalBase.gt(oldTotalBase);
    const nextRevisionNo = isRevision
      ? existing.revision_no + 1 // financial-math-ok
      : existing.revision_no;
    const nextStatus: PurchaseOrderStatus = reapprovalTriggered
      ? "pending_approval"
      : (existing.status as PurchaseOrderStatus);

    const requiredRole = await this.resolveRequiredApprovalRole(
      tx,
      input.entityId,
      "purchase_order",
      grandTotalBase.toFixed(input.functionalScale),
    );

    await tx
      .updateTable("ops.purchase_orders")
      .set({
        revision_no: nextRevisionNo,
        status: nextStatus,
        expected_delivery_date:
          input.expectedDeliveryDate !== undefined
            ? input.expectedDeliveryDate
            : existing.expected_delivery_date,
        payment_terms_days:
          input.paymentTermsDays !== undefined
            ? input.paymentTermsDays
            : existing.payment_terms_days,
        payment_terms_label:
          input.paymentTermsLabel !== undefined
            ? input.paymentTermsLabel
            : existing.payment_terms_label,
        shipping_address:
          input.shippingAddress !== undefined ? input.shippingAddress : existing.shipping_address,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        subtotal_tx: subtotal.toFixed(2),
        estimated_tax_tx: estTax.toFixed(2),
        grand_total_tx: grandTotalTx.toFixed(2),
        grand_total_base: grandTotalBase.toFixed(input.functionalScale),
        required_approval_role: requiredRole,
        ...(reapprovalTriggered ? { approved_by_user_id: null, approved_at: null } : {}),
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .execute();

    if (isRevision) {
      await tx
        .insertInto("ops.purchase_order_revisions")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          purchase_order_id: input.poId,
          revision_no: nextRevisionNo,
          reason: input.revisionReason ?? null,
          changed_by_user_id: input.changedByUserId,
          snapshot_jsonb: JSON.stringify({
            poNumber: existing.po_number,
            revisionNo: nextRevisionNo,
            subtotalTx: subtotal.toFixed(2),
            estimatedTaxTx: estTax.toFixed(2),
            grandTotalTx: grandTotalTx.toFixed(2),
            reapprovalTriggered,
            lines: nextLines,
          }),
        })
        .execute();
    } else {
      await tx
        .updateTable("ops.purchase_order_revisions")
        .set({
          snapshot_jsonb: JSON.stringify({
            poNumber: existing.po_number,
            revisionNo: 1,
            subtotalTx: subtotal.toFixed(2),
            estimatedTaxTx: estTax.toFixed(2),
            grandTotalTx: grandTotalTx.toFixed(2),
            lines: nextLines,
          }),
        })
        .where("entity_id", "=", input.entityId)
        .where("purchase_order_id", "=", input.poId)
        .where("revision_no", "=", 1)
        .execute();
    }

    return { revisionNo: nextRevisionNo, status: nextStatus, reapprovalTriggered };
  }

  async submitPurchaseOrder(tx: DbTx, input: { entityId: string; poId: string }) {
    const po = await tx
      .selectFrom("ops.purchase_orders")
      .select(["id", "status", "grand_total_base", "required_approval_role"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .forUpdate()
      .executeTakeFirst();

    if (!po) throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
    if (po.status !== "draft") {
      throw new ProcurementDomainError(
        "PO_INVALID_TRANSITION",
        `Only draft POs can be submitted (current status: ${po.status}).`,
        422,
      );
    }

    const bracketRole = await this.resolveRequiredApprovalRole(
      tx,
      input.entityId,
      "purchase_order",
      po.grand_total_base,
    );
    const existingRole = po.required_approval_role as ApprovalRequiredRole | null;
    const requiredRole: ApprovalRequiredRole =
      existingRole && APPROVAL_ROLE_RANK[existingRole] > APPROVAL_ROLE_RANK[bracketRole]
        ? existingRole
        : bracketRole;

    await setApprovalStatus(tx, "ops.purchase_orders", input.entityId, input.poId, {
      status: "pending_approval",
      requiredRole,
    });

    return { status: "pending_approval" as const, requiredApprovalRole: requiredRole };
  }

  async approvePurchaseOrder(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      poId: string;
      approverUserId: string;
      approverRole: ProcurementActorRole;
    },
  ) {
    const po = await tx
      .selectFrom("ops.purchase_orders")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .forUpdate()
      .executeTakeFirst();

    if (!po) throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
    if (po.status !== "pending_approval" && po.status !== "draft") {
      throw new ProcurementDomainError(
        "PO_INVALID_TRANSITION",
        `PO in status '${po.status}' cannot be approved.`,
        422,
      );
    }

    const requiredRole =
      (po.required_approval_role as ApprovalRequiredRole | null) ??
      (await this.resolveRequiredApprovalRole(
        tx,
        input.entityId,
        "purchase_order",
        po.grand_total_base,
      ));

    if (!approvalRoleSatisfies(input.approverRole, requiredRole)) {
      throw new ProcurementDomainError(
        "APPROVAL_ROLE_INSUFFICIENT",
        `Approving this Purchase Order requires role '${requiredRole}' or higher.`,
        403,
      );
    }

    const settings = await this.getSettings(tx, input.entityId);
    await this.enforceSodOrSoloOwner(
      tx,
      input.orgId,
      settings,
      po.created_by_user_id,
      input.approverUserId,
      input.approverRole,
    );

    await setApprovalStatus(tx, "ops.purchase_orders", input.entityId, input.poId, {
      status: "approved",
      requiredRole,
      approverUserId: input.approverUserId,
    });

    return { status: "approved" as const };
  }

  // Shared fetch-or-404 guard for the PO status-transition methods below: locks
  // the PO row (FOR UPDATE) and throws PO_NOT_FOUND when no such PO exists.
  private async fetchPoForUpdate(tx: DbTx, input: { entityId: string; poId: string }) {
    const po = await tx
      .selectFrom("ops.purchase_orders")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .forUpdate()
      .executeTakeFirst();
    if (!po) throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
    return po;
  }

  async markPurchaseOrderSent(tx: DbTx, input: { entityId: string; poId: string }) {
    const po = await this.fetchPoForUpdate(tx, input);
    if (po.status !== "approved") {
      throw new ProcurementDomainError(
        "PO_INVALID_TRANSITION",
        `Only approved POs can be marked as sent (current status: ${po.status}).`,
        422,
      );
    }

    await tx
      .updateTable("ops.purchase_orders")
      .set({ status: "sent", sent_at: new Date(), updated_at: new Date() })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .execute();

    return { status: "sent" as const };
  }

  async closePurchaseOrder(tx: DbTx, input: { entityId: string; poId: string; reason?: string }) {
    const po = await this.fetchPoForUpdate(tx, input);
    const closable = new Set(["approved", "sent", "partially_received", "received"]);
    if (!closable.has(po.status)) {
      throw new ProcurementDomainError(
        "PO_INVALID_TRANSITION",
        `PO in status '${po.status}' cannot be closed.`,
        422,
      );
    }

    await tx
      .updateTable("ops.purchase_orders")
      .set({
        status: "closed",
        closed_at: new Date(),
        closed_reason: input.reason ?? null,
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .execute();

    return { status: "closed" as const };
  }

  async cancelPurchaseOrder(tx: DbTx, input: { entityId: string; poId: string; reason?: string }) {
    const po = await this.fetchPoForUpdate(tx, input);
    if (po.status === "cancelled" || po.status === "closed") {
      throw new ProcurementDomainError(
        "PO_INVALID_TRANSITION",
        `PO in status '${po.status}' cannot be cancelled.`,
        422,
      );
    }

    const lines = await tx
      .selectFrom("ops.purchase_order_lines")
      .select(["qty_received_net", "qty_billed"])
      .where("entity_id", "=", input.entityId)
      .where("purchase_order_id", "=", input.poId)
      .execute();

    const hasActivity = lines.some(
      (l) => new Decimal(l.qty_received_net).gt(0) || new Decimal(l.qty_billed).gt(0),
    );
    if (hasActivity) {
      throw new ProcurementDomainError(
        "PO_HAS_RECEIPTS_OR_BILLS",
        "Cannot cancel a PO that has received goods or billed quantities. Use Short-Close instead.",
        422,
      );
    }

    await tx
      .updateTable("ops.purchase_orders")
      .set({
        status: "cancelled",
        cancelled_at: new Date(),
        cancelled_reason: input.reason ?? null,
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.poId)
      .execute();

    return { status: "cancelled" as const };
  }

  // ---------------------------------------------------------------------------
  // 4. Goods Receipts (GRN) & Return to Vendor (RTV)
  // ---------------------------------------------------------------------------

  async listGoodsReceipts(
    tx: DbTx,
    entityId: string,
    opts?: { purchaseOrderId?: string; receiptType?: GoodsReceiptType; limit?: number },
  ) {
    let q = tx
      .selectFrom("ops.goods_receipts as gr")
      .innerJoin("ops.purchase_orders as po", (join) =>
        join.onRef("po.id", "=", "gr.purchase_order_id").onRef("po.entity_id", "=", "gr.entity_id"),
      )
      .innerJoin("ops.contacts as v", (join) =>
        join.onRef("v.id", "=", "gr.vendor_id").onRef("v.entity_id", "=", "gr.entity_id"),
      )
      .select([
        "gr.id",
        "gr.receipt_number",
        "gr.receipt_type",
        "gr.purchase_order_id",
        "po.po_number",
        "gr.original_receipt_id",
        "gr.vendor_id",
        "v.name as vendor_name",
        "gr.receipt_date",
        "gr.delivery_note_no",
        "gr.status",
        "gr.notes",
        "gr.received_by_user_id",
        "gr.created_at",
      ])
      .where("gr.entity_id", "=", entityId);

    if (opts?.purchaseOrderId) q = q.where("gr.purchase_order_id", "=", opts.purchaseOrderId);
    if (opts?.receiptType) q = q.where("gr.receipt_type", "=", opts.receiptType);

    return q
      .orderBy("gr.receipt_date", "desc")
      .orderBy("gr.created_at", "desc")
      .limit(opts?.limit ?? 100)
      .execute();
  }

  async getGoodsReceipt(tx: DbTx, entityId: string, receiptId: string) {
    const header = await tx
      .selectFrom("ops.goods_receipts as gr")
      .innerJoin("ops.purchase_orders as po", (join) =>
        join.onRef("po.id", "=", "gr.purchase_order_id").onRef("po.entity_id", "=", "gr.entity_id"),
      )
      .innerJoin("ops.contacts as v", (join) =>
        join.onRef("v.id", "=", "gr.vendor_id").onRef("v.entity_id", "=", "gr.entity_id"),
      )
      .select([
        "gr.id",
        "gr.receipt_number",
        "gr.receipt_type",
        "gr.purchase_order_id",
        "po.po_number",
        "gr.original_receipt_id",
        "gr.vendor_id",
        "v.name as vendor_name",
        "gr.receipt_date",
        "gr.delivery_note_no",
        "gr.attachment_sha256",
        "gr.notes",
        "gr.status",
        "gr.received_by_user_id",
        "gr.created_at",
      ])
      .where("gr.entity_id", "=", entityId)
      .where("gr.id", "=", receiptId)
      .executeTakeFirst();

    if (!header) return null;

    const lines = await tx
      .selectFrom("ops.goods_receipt_lines as grl")
      .innerJoin("ops.purchase_order_lines as pol", (join) =>
        join.onRef("pol.id", "=", "grl.po_line_id").onRef("pol.entity_id", "=", "grl.entity_id"),
      )
      .select([
        "grl.id",
        "grl.line_no",
        "grl.po_line_id",
        "pol.line_no as po_line_no",
        "pol.description",
        "pol.qty_ordered",
        "pol.qty_received_net",
        "grl.qty_received",
        "grl.qty_rejected",
        "grl.rejection_reason",
        "grl.notes",
      ])
      .where("grl.entity_id", "=", entityId)
      .where("grl.goods_receipt_id", "=", receiptId)
      .orderBy("grl.line_no", "asc")
      .execute();

    return { header, lines };
  }

  async createGoodsReceipt(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      purchaseOrderId: string;
      receiptType: GoodsReceiptType;
      originalReceiptId?: string;
      receiptDate: FiscalDate;
      deliveryNoteNo?: string;
      attachmentSha256?: string;
      notes?: string;
      receivedByUserId: string;
      lines: readonly {
        poLineId: string;
        qtyReceived: DecimalString;
        qtyRejected?: DecimalString | undefined;
        rejectionReason?: string | undefined;
        notes?: string | undefined;
      }[];
    },
  ): Promise<{ id: string; receiptNumber: string; poStatus: PurchaseOrderStatus }> {
    const po = await tx
      .selectFrom("ops.purchase_orders")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.purchaseOrderId)
      .forUpdate()
      .executeTakeFirst();

    if (!po) throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
    const receivableStatuses = new Set(["approved", "sent", "partially_received", "received"]);
    if (!receivableStatuses.has(po.status)) {
      throw new ProcurementDomainError(
        "PO_NOT_RECEIVABLE",
        `Cannot record ${input.receiptType} against PO in status '${po.status}'.`,
        422,
      );
    }

    if (input.originalReceiptId) {
      const orig = await tx
        .selectFrom("ops.goods_receipts")
        .select(["id", "purchase_order_id", "receipt_type"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.originalReceiptId)
        .executeTakeFirst();
      if (!orig || orig.purchase_order_id !== po.id || orig.receipt_type !== "receipt") {
        throw new ProcurementDomainError(
          "INVALID_ORIGINAL_RECEIPT",
          "originalReceiptId must reference a posted goods receipt on the same Purchase Order.",
          422,
        );
      }
    }

    const poLines = await tx
      .selectFrom("ops.purchase_order_lines")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("purchase_order_id", "=", po.id)
      .forUpdate()
      .execute();

    const poLineMap = new Map(poLines.map((l) => [l.id, l]));
    const settings = await this.getSettings(tx, input.entityId);
    const overReceiptFactor = new Decimal(1).plus(new Decimal(settings.maxOverReceiptPct).div(100));

    const updatedNetByLine = new Map<string, Decimal>();
    for (const l of poLines) {
      updatedNetByLine.set(l.id, new Decimal(l.qty_received_net));
    }

    for (const reqLine of input.lines) {
      const poLine = poLineMap.get(reqLine.poLineId);
      if (!poLine) {
        throw new ProcurementDomainError(
          "PO_LINE_NOT_FOUND",
          `PO line ${reqLine.poLineId} does not belong to Purchase Order ${po.po_number}.`,
          422,
        );
      }
      const qtyRec = new Decimal(reqLine.qtyReceived);
      const qtyRej = new Decimal(reqLine.qtyRejected ?? "0");
      if (qtyRec.lt(0) || qtyRej.lt(0) || (qtyRec.eq(0) && qtyRej.eq(0))) {
        throw new ProcurementDomainError(
          "INVALID_RECEIPT_QTY",
          "Receipt line must have non-negative quantities with received or rejected > 0.",
          422,
        );
      }

      const currentNet = updatedNetByLine.get(poLine.id)!;
      if (input.receiptType === "receipt") {
        const nextNet = currentNet.plus(qtyRec);
        const maxAllowed = new Decimal(poLine.qty_ordered).mul(overReceiptFactor);
        if (nextNet.gt(maxAllowed)) {
          throw new ProcurementDomainError(
            "OVER_RECEIPT_EXCEEDED",
            `Line #${poLine.line_no} net received (${nextNet.toFixed(2)}) exceeds allowed limit (${maxAllowed.toFixed(2)}).`,
            422,
          );
        }
        updatedNetByLine.set(poLine.id, nextNet);
      } else {
        if (qtyRec.gt(currentNet)) {
          throw new ProcurementDomainError(
            "RETURN_EXCEEDS_RECEIVED",
            `Return quantity (${qtyRec.toFixed(2)}) exceeds net received quantity (${currentNet.toFixed(2)}) on line #${poLine.line_no}.`,
            422,
          );
        }
        updatedNetByLine.set(poLine.id, currentNet.minus(qtyRec));
      }
    }

    const seq = await this.sequences.nextNumber(tx, {
      orgId: input.orgId,
      entityId: input.entityId,
      docType: input.receiptType === "return" ? "goods_return" : "goods_receipt",
      docDate: input.receiptDate,
    });

    const receiptId = newUuidV7();
    await tx
      .insertInto("ops.goods_receipts")
      .values({
        id: receiptId,
        org_id: input.orgId,
        entity_id: input.entityId,
        receipt_number: seq.formatted,
        receipt_type: input.receiptType,
        purchase_order_id: po.id,
        original_receipt_id: input.originalReceiptId ?? null,
        vendor_id: po.vendor_id,
        receipt_date: input.receiptDate,
        delivery_note_no: input.deliveryNoteNo ?? null,
        attachment_sha256: input.attachmentSha256 ?? null,
        notes: input.notes ?? null,
        status: "posted",
        received_by_user_id: input.receivedByUserId,
      })
      .execute();

    for (let i = 0; i < input.lines.length; i++) {
      // financial-math-ok
      const reqLine = input.lines[i]!;
      await tx
        .insertInto("ops.goods_receipt_lines")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          goods_receipt_id: receiptId,
          line_no: i + 1, // financial-math-ok
          po_line_id: reqLine.poLineId,
          qty_received: toDec6(reqLine.qtyReceived),
          qty_rejected: toDec6(reqLine.qtyRejected ?? "0"),
          rejection_reason: reqLine.rejectionReason ?? null,
          notes: reqLine.notes ?? null,
        })
        .execute();
    }

    // Update qty_received_net on PO lines and compute new PO status.
    for (const [poLineId, nextNet] of updatedNetByLine.entries()) {
      await tx
        .updateTable("ops.purchase_order_lines")
        .set({ qty_received_net: toDec6(nextNet) })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", poLineId)
        .execute();
    }

    const receivingLines = poLines.filter((l) => l.match_mode === "three_way");
    const targetLines = receivingLines.length > 0 ? receivingLines : poLines;
    const allReceived =
      targetLines.length > 0 &&
      targetLines.every((l) => updatedNetByLine.get(l.id)!.gte(l.qty_ordered));
    const anyReceived = poLines.some((l) => updatedNetByLine.get(l.id)!.gt(0));

    let nextPoStatus: PurchaseOrderStatus;
    if (allReceived) {
      nextPoStatus = "received";
    } else if (anyReceived) {
      nextPoStatus = "partially_received";
    } else {
      nextPoStatus = po.sent_at ? "sent" : "approved";
    }

    await tx
      .updateTable("ops.purchase_orders")
      .set({ status: nextPoStatus, updated_at: new Date() })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", po.id)
      .execute();

    return { id: receiptId, receiptNumber: seq.formatted, poStatus: nextPoStatus };
  }

  // ---------------------------------------------------------------------------
  // 5. M:N 2-Way / 3-Way Vendor Bill Matching
  // ---------------------------------------------------------------------------

  async getBillLinksForDraft(tx: DbTx, entityId: string, draftId: string) {
    return tx
      .selectFrom("ops.procurement_bill_links as pbl")
      .innerJoin("ops.purchase_orders as po", (join) =>
        join
          .onRef("po.id", "=", "pbl.purchase_order_id")
          .onRef("po.entity_id", "=", "pbl.entity_id"),
      )
      .innerJoin("ops.purchase_order_lines as pol", (join) =>
        join.onRef("pol.id", "=", "pbl.po_line_id").onRef("pol.entity_id", "=", "pbl.entity_id"),
      )
      .select([
        "pbl.id",
        "pbl.draft_id",
        "pbl.commercial_document_id",
        "pbl.document_line_no",
        "pbl.purchase_order_id",
        "po.po_number",
        "pbl.po_line_id",
        "pol.line_no as po_line_no",
        "pol.description as po_line_description",
        "pol.match_mode",
        "pol.qty_ordered",
        "pol.qty_received_net",
        "pol.qty_billed",
        "pbl.goods_receipt_line_id",
        "pbl.matched_qty",
        "pbl.billed_unit_price_tx",
        "pbl.po_unit_price_tx",
        "pbl.price_variance_tx",
        "pbl.qty_variance",
        "pbl.match_status",
        "pbl.override_by_user_id",
        "pbl.override_reason",
        "pbl.override_at",
        "pbl.status",
      ])
      .where("pbl.entity_id", "=", entityId)
      .where("pbl.draft_id", "=", draftId)
      .where("pbl.status", "=", "active")
      .orderBy("pbl.document_line_no", "asc")
      .execute();
  }

  async clearBillLinksForDraft(tx: DbTx, entityId: string, draftId: string): Promise<void> {
    await tx
      .deleteFrom("ops.procurement_bill_links")
      .where("entity_id", "=", entityId)
      .where("draft_id", "=", draftId)
      .where("commercial_document_id", "is", null)
      .execute();
  }

  async evaluateAndLinkBillDraft(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      draftId: string;
      fxRate: DecimalString;
      links: readonly BillPoLinkInput[];
    },
  ): Promise<EvaluateBillMatchResult> {
    const settings = await this.getSettings(tx, input.entityId);

    // Replace existing unposted draft links.
    await this.clearBillLinksForDraft(tx, input.entityId, input.draftId);

    const poLineIds = [...new Set(input.links.map((l) => l.poLineId))];
    const poLines = await tx
      .selectFrom("ops.purchase_order_lines as pol")
      .innerJoin("ops.purchase_orders as po", (join) =>
        join
          .onRef("po.id", "=", "pol.purchase_order_id")
          .onRef("po.entity_id", "=", "pol.entity_id"),
      )
      .select([
        "pol.id",
        "pol.purchase_order_id",
        "po.po_number",
        "po.status as po_status",
        "pol.line_no",
        "pol.description",
        "pol.match_mode",
        "pol.qty_ordered",
        "pol.qty_received_net",
        "pol.qty_billed",
        "pol.unit_price_tx",
      ])
      .where("pol.entity_id", "=", input.entityId)
      .where("pol.id", "in", poLineIds)
      .execute();

    const poLineMap = new Map(poLines.map((l) => [l.id, l]));
    const cumulativeInBatch = new Map<string, Decimal>();

    const outLinks: EvaluateBillMatchResult["links"] = [];
    const warnings: DraftWarning[] = [];
    let hasVarianceHold = false;

    const priceTolPct = new Decimal(settings.priceVariancePct);
    const priceTolAbsBase = new Decimal(settings.priceVarianceAbsBase);
    const qtyTolPct = new Decimal(settings.qtyVariancePct);
    const fx = new Decimal(input.fxRate);

    for (const link of input.links) {
      const poLine = poLineMap.get(link.poLineId);
      if (!poLine || poLine.purchase_order_id !== link.purchaseOrderId) {
        throw new ProcurementDomainError(
          "PO_LINE_NOT_FOUND",
          `PO line ${link.poLineId} not found for Purchase Order ${link.purchaseOrderId}.`,
          422,
        );
      }
      if (poLine.po_status === "draft" || poLine.po_status === "cancelled") {
        throw new ProcurementDomainError(
          "PO_NOT_MATCHABLE",
          `Cannot match a Vendor Bill against PO ${poLine.po_number} in status '${poLine.po_status}'.`,
          422,
        );
      }

      const matchedQty = new Decimal(link.matchedQty);
      if (matchedQty.lte(0)) {
        throw new ProcurementDomainError("INVALID_MATCH_QTY", "matchedQty must be > 0.", 422);
      }
      const prevBatchQty = cumulativeInBatch.get(poLine.id) ?? new Decimal(0);
      cumulativeInBatch.set(poLine.id, prevBatchQty.plus(matchedQty));

      const ceilingSource =
        poLine.match_mode === "three_way"
          ? new Decimal(poLine.qty_received_net)
          : new Decimal(poLine.qty_ordered);
      const alreadyBilled = new Decimal(poLine.qty_billed).plus(prevBatchQty);
      const availableQty = Decimal.max(0, ceilingSource.minus(alreadyBilled));
      const qtyVariance = matchedQty.minus(availableQty);

      let qtyExceeded = false;
      if (qtyVariance.gt(0)) {
        if (availableQty.eq(0)) {
          qtyExceeded = true;
        } else {
          const pctOver = qtyVariance.div(availableQty).mul(100);
          if (pctOver.gt(qtyTolPct)) {
            qtyExceeded = true;
          }
        }
      }

      const billedPrice = new Decimal(link.billedUnitPriceTx);
      const poPrice = new Decimal(poLine.unit_price_tx);
      const priceDiffUnit = billedPrice.minus(poPrice);
      const priceVarianceTx = priceDiffUnit.mul(matchedQty);

      let priceExceeded = false;
      if (!priceDiffUnit.eq(0)) {
        const absDiffUnit = priceDiffUnit.abs();
        const pctExceeded = poPrice.eq(0)
          ? true
          : absDiffUnit.div(poPrice).mul(100).gt(priceTolPct);
        const absBaseExceeded = priceVarianceTx.abs().mul(fx).gt(priceTolAbsBase);
        if (pctExceeded && absBaseExceeded) {
          priceExceeded = true;
        }
      }

      const matchStatus: BillMatchStatus =
        qtyExceeded || priceExceeded ? "variance_hold" : "matched";

      if (matchStatus === "variance_hold") {
        hasVarianceHold = true;
        const reasons: string[] = [];
        if (qtyExceeded) {
          reasons.push(
            poLine.match_mode === "three_way" && new Decimal(poLine.qty_received_net).eq(0)
              ? `3-way match requires goods receipt first (received 0)`
              : `qty ${matchedQty.toFixed(2)} exceeds available ${availableQty.toFixed(2)} (${poLine.match_mode})`,
          );
        }
        if (priceExceeded) {
          reasons.push(
            `unit price ${billedPrice.toFixed(2)} vs PO ${poPrice.toFixed(2)} (variance ${priceVarianceTx.toFixed(2)})`,
          );
        }
        warnings.push({
          code: "PROCUREMENT_VARIANCE",
          field: `lines.${link.documentLineNo}`,
          message: `PO ${poLine.po_number} line #${poLine.line_no} variance: ${reasons.join("; ")}.`,
        });
      }

      const linkId = newUuidV7();
      await tx
        .insertInto("ops.procurement_bill_links")
        .values({
          id: linkId,
          org_id: input.orgId,
          entity_id: input.entityId,
          draft_id: input.draftId,
          commercial_document_id: null,
          document_line_no: link.documentLineNo,
          purchase_order_id: poLine.purchase_order_id,
          po_line_id: poLine.id,
          goods_receipt_line_id: link.goodsReceiptLineId ?? null,
          matched_qty: toDec6(matchedQty),
          billed_unit_price_tx: toDec6(billedPrice),
          po_unit_price_tx: toDec6(poPrice),
          price_variance_tx: toDec6(priceVarianceTx),
          qty_variance: toDec6(qtyVariance),
          match_status: matchStatus,
          status: "active",
        })
        .execute();

      outLinks.push({
        id: linkId,
        documentLineNo: link.documentLineNo,
        purchaseOrderId: poLine.purchase_order_id,
        poLineId: poLine.id,
        goodsReceiptLineId: link.goodsReceiptLineId ?? null,
        matchedQty: toDec6(matchedQty),
        billedUnitPriceTx: toDec6(billedPrice),
        poUnitPriceTx: toDec6(poPrice),
        priceVarianceTx: toDec6(priceVarianceTx),
        qtyVariance: toDec6(qtyVariance),
        matchStatus,
      });
    }

    return { links: outLinks, hasVarianceHold, warnings };
  }

  /**
   * Called atomically inside `PostingOrchestrator.approveAndPostDraft()` when posting a Vendor Bill.
   * Enforces variance hold unless an admin/owner provides an explicit `varianceOverrideReason`.
   */
  async commitBillLinksOnPost(
    tx: DbTx,
    input: {
      entityId: string;
      draftId: string;
      documentId: string;
      approverUserId: string;
      approverRole?: ProcurementActorRole;
      varianceOverrideReason?: string;
    },
  ): Promise<{ linkedCount: number; overriddenCount: number }> {
    const links = await tx
      .selectFrom("ops.procurement_bill_links")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("draft_id", "=", input.draftId)
      .where("status", "=", "active")
      .forUpdate()
      .execute();

    if (links.length === 0) {
      return { linkedCount: 0, overriddenCount: 0 };
    }

    const holds = links.filter((l) => l.match_status === "variance_hold");
    let overriddenCount = 0;

    if (holds.length > 0) {
      const canOverride = input.approverRole === "admin" || input.approverRole === "owner";
      const reason = input.varianceOverrideReason?.trim();
      if (!canOverride || !reason) {
        throw new ProcurementDomainError(
          "PROCUREMENT_VARIANCE_HOLD",
          "Vendor Bill has procurement match variances exceeding tolerance. An admin or owner must provide a varianceOverrideReason to post.",
          422,
          { holdLinkIds: holds.map((h) => h.id) },
        );
      }
      overriddenCount = holds.length;
    }

    const now = new Date();
    for (const link of links) {
      const isHold = link.match_status === "variance_hold";
      await tx
        .updateTable("ops.procurement_bill_links")
        .set({
          commercial_document_id: input.documentId,
          ...(isHold
            ? {
                match_status: "override_approved",
                override_by_user_id: input.approverUserId,
                override_reason: input.varianceOverrideReason?.trim() ?? null,
                override_at: now,
              }
            : {}),
          updated_at: now,
        })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", link.id)
        .execute();

      const poLine = await tx
        .selectFrom("ops.purchase_order_lines")
        .select(["id", "qty_billed"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", link.po_line_id)
        .forUpdate()
        .executeTakeFirst();

      if (poLine) {
        const nextBilled = new Decimal(poLine.qty_billed).plus(link.matched_qty);
        await tx
          .updateTable("ops.purchase_order_lines")
          .set({ qty_billed: toDec6(nextBilled) })
          .where("entity_id", "=", input.entityId)
          .where("id", "=", poLine.id)
          .execute();
      }
    }

    return { linkedCount: links.length, overriddenCount };
  }

  /**
   * Called atomically inside `PostingOrchestrator.voidDocument()` to release PO billed quantities.
   */
  async releaseBillLinksOnVoid(
    tx: DbTx,
    input: { entityId: string; documentId: string },
  ): Promise<number> {
    const links = await tx
      .selectFrom("ops.procurement_bill_links")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("commercial_document_id", "=", input.documentId)
      .where("status", "=", "active")
      .forUpdate()
      .execute();

    for (const link of links) {
      await tx
        .updateTable("ops.procurement_bill_links")
        .set({ status: "released", updated_at: new Date() })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", link.id)
        .execute();

      const poLine = await tx
        .selectFrom("ops.purchase_order_lines")
        .select(["id", "qty_billed"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", link.po_line_id)
        .forUpdate()
        .executeTakeFirst();

      if (poLine) {
        const nextBilled = Decimal.max(0, new Decimal(poLine.qty_billed).minus(link.matched_qty));
        await tx
          .updateTable("ops.purchase_order_lines")
          .set({ qty_billed: toDec6(nextBilled) })
          .where("entity_id", "=", input.entityId)
          .where("id", "=", poLine.id)
          .execute();
      }
    }

    return links.length;
  }

  private async insertPurchaseOrderLine(
    tx: DbTx,
    params: {
      orgId: string;
      entityId: string;
      purchaseOrderId: string;
      line: {
        id: string;
        lineNo: number;
        itemId: string | null;
        vendorSku: string | null;
        description: string;
        accountId: string | null;
        matchMode: MatchMode;
        qtyOrdered: DecimalString;
        unitPriceTx: DecimalString;
        lineAmountTx: DecimalString;
        taxPoint: string;
        taxDeductibility: string;
        isReverseCharge: boolean;
        explicitTaxRate: DecimalString | null;
        whtIncomeType: string | null;
        budgetCategory: string | null;
        requisitionLineId: string | null;
        rfqQuoteLineId: string | null;
      };
    },
  ): Promise<void> {
    await tx
      .insertInto("ops.purchase_order_lines")
      .values({
        id: params.line.id,
        org_id: params.orgId,
        entity_id: params.entityId,
        purchase_order_id: params.purchaseOrderId,
        line_no: params.line.lineNo,
        item_id: params.line.itemId,
        vendor_sku: params.line.vendorSku,
        description: params.line.description,
        account_id: params.line.accountId,
        match_mode: params.line.matchMode,
        qty_ordered: params.line.qtyOrdered,
        qty_received_net: "0.000000",
        qty_billed: "0.000000",
        unit_price_tx: params.line.unitPriceTx,
        line_amount_tx: params.line.lineAmountTx,
        tax_point: params.line.taxPoint,
        tax_deductibility: params.line.taxDeductibility,
        is_reverse_charge: params.line.isReverseCharge,
        explicit_tax_rate: params.line.explicitTaxRate,
        wht_income_type: params.line.whtIncomeType,
        budget_category: params.line.budgetCategory,
        requisition_line_id: params.line.requisitionLineId,
        rfq_quote_line_id: params.line.rfqQuoteLineId,
      })
      .execute();
  }
}
