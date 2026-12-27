import {
  type ApprovalRequiredRole,
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  newUuidV7,
  type ProcurementActorRole,
  type PurchaseRequisitionLineInput,
  type PurchaseRequisitionStatus,
  type RfqLineInput,
  type RfqQuoteLineInput,
  type RfqStatus,
} from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";
import Decimal from "decimal.js";
import { ProcurementDomainError, type ProcurementService } from "./procurement.service.ts";
import type { SequenceService } from "./sequences.service.ts";

const APPROVAL_ROLE_RANK: Readonly<Record<ProcurementActorRole, number>> = {
  member: 1,
  accountant: 2,
  admin: 3,
  owner: 4,
};

function toDec6(val: Decimal.Value): DecimalString {
  return new Decimal(val).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6);
}

function toDec2(val: Decimal.Value): DecimalString {
  return new Decimal(val).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

export interface RfqComparisonLine {
  rfqLineId: string;
  lineNo: number;
  description: string;
  qtyRequested: DecimalString;
  targetUnitPriceTx: DecimalString | null;
  requisitionLineId: string | null;
  lowestUnitPriceTx: DecimalString | null;
  fastestLeadTimeDays: number | null;
  quotes: Array<{
    quoteId: string;
    quoteLineId: string;
    vendorId: string;
    vendorName: string;
    currency: string;
    unitPriceTx: DecimalString;
    qtyOffered: DecimalString;
    lineAmountTx: DecimalString;
    leadTimeDays: number | null;
    isLowestPrice: boolean;
    isFastestLead: boolean;
    isAwarded: boolean;
    awardedQty: DecimalString;
  }>;
}

export class ProcurementSourcingService {
  constructor(
    private readonly sequences: SequenceService,
    private readonly procurement: ProcurementService,
  ) {}

  // ---------------------------------------------------------------------------
  // 1. Purchase Requisitions (PR)
  // ---------------------------------------------------------------------------

  async listRequisitions(
    tx: DbTx,
    entityId: string,
    opts?: { status?: PurchaseRequisitionStatus; limit?: number },
  ) {
    let q = tx
      .selectFrom("ops.purchase_requisitions")
      .selectAll()
      .where("entity_id", "=", entityId);

    if (opts?.status) q = q.where("status", "=", opts.status);

    return q
      .orderBy("request_date", "desc")
      .orderBy("created_at", "desc")
      .limit(opts?.limit ?? 100)
      .execute();
  }

  async getRequisition(tx: DbTx, entityId: string, prId: string) {
    const header = await tx
      .selectFrom("ops.purchase_requisitions")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", prId)
      .executeTakeFirst();

    if (!header) return null;

    const lines = await tx
      .selectFrom("ops.purchase_requisition_lines as prl")
      .leftJoin("ops.items as i", (join) =>
        join.onRef("i.id", "=", "prl.item_id").onRef("i.entity_id", "=", "prl.entity_id"),
      )
      .leftJoin("ops.contacts as v", (join) =>
        join
          .onRef("v.id", "=", "prl.preferred_vendor_id")
          .onRef("v.entity_id", "=", "prl.entity_id"),
      )
      .select([
        "prl.id",
        "prl.line_no",
        "prl.item_id",
        "i.name as item_name",
        "i.sku as item_sku",
        "prl.preferred_vendor_id",
        "v.name as preferred_vendor_name",
        "prl.account_id",
        "prl.description",
        "prl.qty_requested",
        "prl.qty_ordered",
        "prl.estimated_unit_price_tx",
        "prl.estimated_line_amount_tx",
        "prl.budget_category",
        "prl.needed_by_date",
      ])
      .where("prl.entity_id", "=", entityId)
      .where("prl.requisition_id", "=", prId)
      .orderBy("prl.line_no", "asc")
      .execute();

    return { header, lines };
  }

  async createRequisition(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      requestDate: FiscalDate;
      neededByDate?: FiscalDate | undefined;
      currency: CurrencyCode;
      fxRate: DecimalString;
      functionalScale: number;
      department?: string | undefined;
      notes?: string | undefined;
      requesterUserId?: string | undefined;
      createdByActor: string;
      lines: readonly PurchaseRequisitionLineInput[];
    },
  ): Promise<{ id: string; prNumber: string; estimatedTotalTx: DecimalString }> {
    let totalTx = new Decimal(0);
    const prepared = input.lines.map((l, idx) => {
      const qty = new Decimal(l.qtyRequested);
      const price = new Decimal(l.estimatedUnitPriceTx ?? "0");
      if (qty.lte(0)) {
        throw new ProcurementDomainError("INVALID_PR_QTY", "PR line quantity must be > 0.", 422);
      }
      if (price.lt(0)) {
        throw new ProcurementDomainError(
          "INVALID_PR_PRICE",
          "PR estimated unit price must be >= 0.",
          422,
        );
      }
      const amt = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      totalTx = totalTx.plus(amt);
      return {
        id: newUuidV7(),
        lineNo: idx + 1, // financial-math-ok
        itemId: l.itemId ?? null,
        preferredVendorId: l.preferredVendorId ?? null,
        accountId: l.accountId ?? null,
        description: l.description,
        qtyRequested: toDec6(qty),
        estimatedUnitPriceTx: toDec6(price),
        estimatedLineAmountTx: toDec2(amt),
        budgetCategory: l.budgetCategory ?? null,
        neededByDate: l.neededByDate ?? null,
      };
    });

    const totalBase = totalTx
      .mul(input.fxRate)
      .toDecimalPlaces(input.functionalScale, Decimal.ROUND_HALF_UP);

    let requiredRole = await this.procurement.resolveRequiredApprovalRole(
      tx,
      input.entityId,
      "purchase_requisition",
      totalBase.toFixed(input.functionalScale),
    );

    const periodMonth = input.requestDate.slice(0, 7);
    const amountByCategory = new Map<string, Decimal>();
    for (const l of prepared) {
      if (!l.budgetCategory) continue;
      const cat = l.budgetCategory.trim();
      if (!cat) continue;
      const prev = amountByCategory.get(cat) ?? new Decimal(0);
      amountByCategory.set(cat, prev.plus(new Decimal(l.estimatedLineAmountTx).mul(input.fxRate)));
    }
    const budgetWarnings: Array<Record<string, unknown>> = [];
    for (const [cat, amtBase] of amountByCategory.entries()) {
      const check = await this.procurement.checkBudgetImpact(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        periodMonth,
        category: cat,
        proposedAmountBase: toDec2(amtBase),
      });
      if (check.exceeded) {
        budgetWarnings.push(check);
        if (check.overrunPolicy === "escalate") {
          requiredRole = this.procurement.escalateApprovalRole(requiredRole);
        }
      }
    }

    const seq = await this.sequences.nextNumber(tx, {
      orgId: input.orgId,
      entityId: input.entityId,
      docType: "purchase_requisition",
      docDate: input.requestDate,
    });

    const prId = newUuidV7();
    await tx
      .insertInto("ops.purchase_requisitions")
      .values({
        id: prId,
        org_id: input.orgId,
        entity_id: input.entityId,
        pr_number: seq.formatted,
        status: "draft",
        requester_user_id: input.requesterUserId ?? null,
        created_by_actor: input.createdByActor,
        request_date: input.requestDate,
        needed_by_date: input.neededByDate ?? null,
        currency: input.currency,
        fx_rate: input.fxRate,
        estimated_total_tx: totalTx.toFixed(2),
        estimated_total_base: totalBase.toFixed(input.functionalScale),
        department: input.department ?? null,
        notes: input.notes ?? null,
        required_approval_role: requiredRole,
        ...(budgetWarnings.length > 0
          ? { budget_warning_jsonb: JSON.stringify(budgetWarnings) }
          : {}),
      })
      .execute();

    for (const l of prepared) {
      await tx
        .insertInto("ops.purchase_requisition_lines")
        .values({
          id: l.id,
          org_id: input.orgId,
          entity_id: input.entityId,
          requisition_id: prId,
          line_no: l.lineNo,
          item_id: l.itemId,
          preferred_vendor_id: l.preferredVendorId,
          account_id: l.accountId,
          description: l.description,
          qty_requested: l.qtyRequested,
          qty_ordered: "0.000000",
          estimated_unit_price_tx: l.estimatedUnitPriceTx,
          estimated_line_amount_tx: l.estimatedLineAmountTx,
          budget_category: l.budgetCategory,
          needed_by_date: l.neededByDate,
        })
        .execute();
    }

    return { id: prId, prNumber: seq.formatted, estimatedTotalTx: totalTx.toFixed(2) };
  }

  async updateRequisition(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      prId: string;
      neededByDate?: FiscalDate | null | undefined;
      department?: string | null | undefined;
      notes?: string | null | undefined;
      functionalScale: number;
      lines: readonly PurchaseRequisitionLineInput[];
    },
  ) {
    const existing = await tx
      .selectFrom("ops.purchase_requisitions")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .forUpdate()
      .executeTakeFirst();

    if (!existing) {
      throw new ProcurementDomainError("PR_NOT_FOUND", "Purchase requisition not found.", 404);
    }
    if (existing.status !== "draft") {
      throw new ProcurementDomainError(
        "PR_NOT_EDITABLE",
        `Only draft requisitions can be edited (current status: ${existing.status}).`,
        422,
      );
    }

    let totalTx = new Decimal(0);
    const prepared = input.lines.map((l, idx) => {
      const qty = new Decimal(l.qtyRequested);
      const price = new Decimal(l.estimatedUnitPriceTx ?? "0");
      if (qty.lte(0)) {
        throw new ProcurementDomainError("INVALID_PR_QTY", "PR line quantity must be > 0.", 422);
      }
      const amt = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      totalTx = totalTx.plus(amt);
      return {
        id: newUuidV7(),
        lineNo: idx + 1, // financial-math-ok
        itemId: l.itemId ?? null,
        preferredVendorId: l.preferredVendorId ?? null,
        accountId: l.accountId ?? null,
        description: l.description,
        qtyRequested: toDec6(qty),
        estimatedUnitPriceTx: toDec6(price),
        estimatedLineAmountTx: toDec2(amt),
        budgetCategory: l.budgetCategory ?? null,
        neededByDate: l.neededByDate ?? null,
      };
    });

    await tx
      .deleteFrom("ops.purchase_requisition_lines")
      .where("entity_id", "=", input.entityId)
      .where("requisition_id", "=", input.prId)
      .execute();

    for (const l of prepared) {
      await tx
        .insertInto("ops.purchase_requisition_lines")
        .values({
          id: l.id,
          org_id: input.orgId,
          entity_id: input.entityId,
          requisition_id: input.prId,
          line_no: l.lineNo,
          item_id: l.itemId,
          preferred_vendor_id: l.preferredVendorId,
          account_id: l.accountId,
          description: l.description,
          qty_requested: l.qtyRequested,
          qty_ordered: "0.000000",
          estimated_unit_price_tx: l.estimatedUnitPriceTx,
          estimated_line_amount_tx: l.estimatedLineAmountTx,
          budget_category: l.budgetCategory,
          needed_by_date: l.neededByDate,
        })
        .execute();
    }

    const totalBase = totalTx
      .mul(existing.fx_rate)
      .toDecimalPlaces(input.functionalScale, Decimal.ROUND_HALF_UP);
    const requiredRole = await this.procurement.resolveRequiredApprovalRole(
      tx,
      input.entityId,
      "purchase_requisition",
      totalBase.toFixed(input.functionalScale),
    );

    await tx
      .updateTable("ops.purchase_requisitions")
      .set({
        needed_by_date:
          input.neededByDate !== undefined ? input.neededByDate : existing.needed_by_date,
        department: input.department !== undefined ? input.department : existing.department,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        estimated_total_tx: totalTx.toFixed(2),
        estimated_total_base: totalBase.toFixed(input.functionalScale),
        required_approval_role: requiredRole,
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .execute();

    return { ok: true, estimatedTotalTx: totalTx.toFixed(2) };
  }

  async submitRequisition(tx: DbTx, input: { entityId: string; prId: string }) {
    const pr = await tx
      .selectFrom("ops.purchase_requisitions")
      .select(["id", "status", "estimated_total_base", "required_approval_role"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .forUpdate()
      .executeTakeFirst();

    if (!pr) throw new ProcurementDomainError("PR_NOT_FOUND", "Requisition not found.", 404);
    if (pr.status !== "draft") {
      throw new ProcurementDomainError(
        "PR_INVALID_TRANSITION",
        `Only draft requisitions can be submitted (status: ${pr.status}).`,
        422,
      );
    }

    const bracketRole = await this.procurement.resolveRequiredApprovalRole(
      tx,
      input.entityId,
      "purchase_requisition",
      pr.estimated_total_base,
    );
    const existingRole = pr.required_approval_role as ApprovalRequiredRole | null;
    const requiredRole: ApprovalRequiredRole =
      existingRole && APPROVAL_ROLE_RANK[existingRole] > APPROVAL_ROLE_RANK[bracketRole]
        ? existingRole
        : bracketRole;

    await tx
      .updateTable("ops.purchase_requisitions")
      .set({
        status: "pending_approval",
        required_approval_role: requiredRole,
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .execute();

    return { status: "pending_approval" as const, requiredApprovalRole: requiredRole };
  }

  async approveRequisition(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      prId: string;
      approverUserId: string;
      approverRole: ProcurementActorRole;
    },
  ) {
    const pr = await tx
      .selectFrom("ops.purchase_requisitions")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .forUpdate()
      .executeTakeFirst();

    if (!pr) throw new ProcurementDomainError("PR_NOT_FOUND", "Requisition not found.", 404);
    if (pr.status !== "pending_approval" && pr.status !== "draft") {
      throw new ProcurementDomainError(
        "PR_INVALID_TRANSITION",
        `Requisition in status '${pr.status}' cannot be approved.`,
        422,
      );
    }

    const requiredRole =
      (pr.required_approval_role as ApprovalRequiredRole | null) ??
      (await this.procurement.resolveRequiredApprovalRole(
        tx,
        input.entityId,
        "purchase_requisition",
        pr.estimated_total_base,
      ));

    if (APPROVAL_ROLE_RANK[input.approverRole] < APPROVAL_ROLE_RANK[requiredRole]) {
      throw new ProcurementDomainError(
        "APPROVAL_ROLE_INSUFFICIENT",
        `Approving this Purchase Requisition requires role '${requiredRole}' or higher.`,
        403,
      );
    }

    const settings = await this.procurement.getSettings(tx, input.entityId);
    if (
      settings.requireSod &&
      pr.requester_user_id &&
      pr.requester_user_id === input.approverUserId
    ) {
      let soloOwner = false;
      if (input.approverRole === "owner") {
        const approverRows = await tx
          .selectFrom("sys.org_memberships as om")
          .innerJoin("sys.org_membership_roles as omr", (join) =>
            join.onRef("omr.membership_id", "=", "om.id").onRef("omr.org_id", "=", "om.org_id"),
          )
          .innerJoin("sys.roles as r", (join) =>
            join.onRef("r.id", "=", "omr.role_id").onRef("r.org_id", "=", "omr.org_id"),
          )
          .select(["om.user_id"])
          .where("om.org_id", "=", input.orgId)
          .where("om.is_active", "=", true)
          .where("r.slug", "in", ["owner", "admin", "accountant"])
          .execute();
        soloOwner = new Set(approverRows.map((r) => r.user_id)).size <= 1;
      }
      if (!soloOwner) {
        throw new ProcurementDomainError(
          "SOD_SELF_APPROVAL_FORBIDDEN",
          "Separation of duties prevents the requester from approving their own Purchase Requisition.",
          403,
        );
      }
    }

    await tx
      .updateTable("ops.purchase_requisitions")
      .set({
        status: "approved",
        required_approval_role: requiredRole,
        approved_by_user_id: input.approverUserId,
        approved_at: new Date(),
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .execute();

    return { status: "approved" as const };
  }

  async rejectRequisition(tx: DbTx, input: { entityId: string; prId: string; reason: string }) {
    const pr = await tx
      .selectFrom("ops.purchase_requisitions")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .forUpdate()
      .executeTakeFirst();

    if (!pr) throw new ProcurementDomainError("PR_NOT_FOUND", "Requisition not found.", 404);
    if (pr.status !== "pending_approval") {
      throw new ProcurementDomainError(
        "PR_INVALID_TRANSITION",
        `Only pending_approval requisitions can be rejected (status: ${pr.status}).`,
        422,
      );
    }

    await tx
      .updateTable("ops.purchase_requisitions")
      .set({ status: "rejected", rejected_reason: input.reason, updated_at: new Date() })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .execute();

    return { status: "rejected" as const };
  }

  async cancelRequisition(tx: DbTx, input: { entityId: string; prId: string; reason?: string }) {
    const pr = await tx
      .selectFrom("ops.purchase_requisitions")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .forUpdate()
      .executeTakeFirst();

    if (!pr) throw new ProcurementDomainError("PR_NOT_FOUND", "Requisition not found.", 404);
    if (pr.status === "cancelled" || pr.status === "ordered") {
      throw new ProcurementDomainError(
        "PR_INVALID_TRANSITION",
        `Requisition in status '${pr.status}' cannot be cancelled.`,
        422,
      );
    }

    const lines = await tx
      .selectFrom("ops.purchase_requisition_lines")
      .select(["qty_ordered"])
      .where("entity_id", "=", input.entityId)
      .where("requisition_id", "=", input.prId)
      .execute();

    if (lines.some((l) => new Decimal(l.qty_ordered).gt(0))) {
      throw new ProcurementDomainError(
        "PR_ALREADY_PARTIALLY_ORDERED",
        "Cannot cancel a requisition that already has quantities ordered on Purchase Orders.",
        422,
      );
    }

    await tx
      .updateTable("ops.purchase_requisitions")
      .set({
        status: "cancelled",
        ...(input.reason ? { rejected_reason: input.reason } : {}),
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.prId)
      .execute();

    return { status: "cancelled" as const };
  }

  /**
   * Atomically increments `qty_ordered` on referenced PR lines and rolls up parent PR statuses
   * (`approved -> partially_ordered -> ordered`).
   */
  async recordRequisitionOrdering(
    tx: DbTx,
    input: {
      entityId: string;
      allocations: readonly { requisitionLineId: string; qtyOrdered: DecimalString }[];
    },
  ): Promise<void> {
    if (input.allocations.length === 0) return;

    const lineIds = [...new Set(input.allocations.map((a) => a.requisitionLineId))];
    const prLines = await tx
      .selectFrom("ops.purchase_requisition_lines as prl")
      .innerJoin("ops.purchase_requisitions as pr", (join) =>
        join.onRef("pr.id", "=", "prl.requisition_id").onRef("pr.entity_id", "=", "prl.entity_id"),
      )
      .select([
        "prl.id",
        "prl.requisition_id",
        "prl.line_no",
        "prl.qty_requested",
        "prl.qty_ordered",
        "pr.pr_number",
        "pr.status as pr_status",
      ])
      .where("prl.entity_id", "=", input.entityId)
      .where("prl.id", "in", lineIds)
      .forUpdate()
      .execute();

    const lineMap = new Map(prLines.map((l) => [l.id, l]));
    const updatedOrderedByLine = new Map<string, Decimal>();
    const affectedPrIds = new Set<string>();

    for (const alloc of input.allocations) {
      const prLine = lineMap.get(alloc.requisitionLineId);
      if (!prLine) {
        throw new ProcurementDomainError(
          "PR_LINE_NOT_FOUND",
          `Requisition line ${alloc.requisitionLineId} not found.`,
          422,
        );
      }
      if (prLine.pr_status !== "approved" && prLine.pr_status !== "partially_ordered") {
        throw new ProcurementDomainError(
          "PR_NOT_APPROVED",
          `Requisition ${prLine.pr_number} must be approved before ordering (status: ${prLine.pr_status}).`,
          422,
        );
      }

      const current = updatedOrderedByLine.get(prLine.id) ?? new Decimal(prLine.qty_ordered);
      const next = current.plus(alloc.qtyOrdered);
      if (next.gt(prLine.qty_requested)) {
        throw new ProcurementDomainError(
          "PR_OVER_ORDERED",
          `Ordering ${alloc.qtyOrdered} exceeds remaining un-ordered quantity on ${prLine.pr_number} line #${prLine.line_no}.`,
          422,
        );
      }
      updatedOrderedByLine.set(prLine.id, next);
      affectedPrIds.add(prLine.requisition_id);
    }

    for (const [id, nextQty] of updatedOrderedByLine.entries()) {
      await tx
        .updateTable("ops.purchase_requisition_lines")
        .set({ qty_ordered: toDec6(nextQty) })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", id)
        .execute();
    }

    for (const prId of affectedPrIds) {
      const allLines = await tx
        .selectFrom("ops.purchase_requisition_lines")
        .select(["qty_requested", "qty_ordered"])
        .where("entity_id", "=", input.entityId)
        .where("requisition_id", "=", prId)
        .execute();

      const allOrdered =
        allLines.length > 0 &&
        allLines.every((l) => new Decimal(l.qty_ordered).gte(l.qty_requested));
      const anyOrdered = allLines.some((l) => new Decimal(l.qty_ordered).gt(0));

      const nextStatus: PurchaseRequisitionStatus = allOrdered
        ? "ordered"
        : anyOrdered
          ? "partially_ordered"
          : "approved";

      await tx
        .updateTable("ops.purchase_requisitions")
        .set({ status: nextStatus, updated_at: new Date() })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", prId)
        .execute();
    }
  }

  // ---------------------------------------------------------------------------
  // 2. RFQs & Vendor Quote Comparison
  // ---------------------------------------------------------------------------

  async listRfqs(tx: DbTx, entityId: string, opts?: { status?: RfqStatus; limit?: number }) {
    let q = tx.selectFrom("ops.rfqs").selectAll().where("entity_id", "=", entityId);
    if (opts?.status) q = q.where("status", "=", opts.status);

    return q
      .orderBy("issue_date", "desc")
      .orderBy("created_at", "desc")
      .limit(opts?.limit ?? 100)
      .execute();
  }

  async getRfq(tx: DbTx, entityId: string, rfqId: string) {
    const header = await tx
      .selectFrom("ops.rfqs")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", rfqId)
      .executeTakeFirst();

    if (!header) return null;

    const [lines, vendors, quotes] = await Promise.all([
      tx
        .selectFrom("ops.rfq_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("rfq_id", "=", rfqId)
        .orderBy("line_no", "asc")
        .execute(),
      tx
        .selectFrom("ops.rfq_vendors as rv")
        .innerJoin("ops.contacts as v", (join) =>
          join.onRef("v.id", "=", "rv.vendor_id").onRef("v.entity_id", "=", "rv.entity_id"),
        )
        .select([
          "rv.id",
          "rv.vendor_id",
          "v.name as vendor_name",
          "v.name_local as vendor_name_local",
          "v.tax_id as vendor_tax_id",
          "rv.invited_at",
          "rv.sent_at",
          "rv.status",
        ])
        .where("rv.entity_id", "=", entityId)
        .where("rv.rfq_id", "=", rfqId)
        .orderBy("v.name", "asc")
        .execute(),
      tx
        .selectFrom("ops.rfq_quotes as rq")
        .innerJoin("ops.contacts as v", (join) =>
          join.onRef("v.id", "=", "rq.vendor_id").onRef("v.entity_id", "=", "rq.entity_id"),
        )
        .select([
          "rq.id",
          "rq.vendor_id",
          "v.name as vendor_name",
          "rq.quote_reference",
          "rq.quote_date",
          "rq.valid_until",
          "rq.currency",
          "rq.total_tx",
          "rq.payment_terms_days",
          "rq.attachment_sha256",
          "rq.status",
          "rq.notes",
          "rq.created_at",
        ])
        .where("rq.entity_id", "=", entityId)
        .where("rq.rfq_id", "=", rfqId)
        .orderBy("rq.created_at", "desc")
        .execute(),
    ]);

    const quoteIds = quotes.map((q) => q.id);
    const quoteLines =
      quoteIds.length > 0
        ? await tx
            .selectFrom("ops.rfq_quote_lines")
            .selectAll()
            .where("entity_id", "=", entityId)
            .where("quote_id", "in", quoteIds)
            .execute()
        : [];

    return { header, lines, vendors, quotes, quoteLines };
  }

  async createRfq(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      title: string;
      issueDate: FiscalDate;
      dueDate?: FiscalDate | undefined;
      currency: CurrencyCode;
      notes?: string | undefined;
      createdByUserId?: string | undefined;
      createdByActor: string;
      vendorIds: readonly string[];
      lines: readonly RfqLineInput[];
    },
  ): Promise<{ id: string; rfqNumber: string }> {
    const uniqueVendorIds = [...new Set(input.vendorIds)];
    const vendors = await tx
      .selectFrom("ops.contacts")
      .select(["id", "contact_type"])
      .where("entity_id", "=", input.entityId)
      .where("id", "in", uniqueVendorIds)
      .execute();

    if (vendors.length !== uniqueVendorIds.length) {
      throw new ProcurementDomainError(
        "VENDOR_NOT_FOUND",
        "One or more invited vendors were not found.",
        404,
      );
    }
    if (vendors.some((v) => v.contact_type === "customer")) {
      throw new ProcurementDomainError(
        "INVALID_VENDOR_CONTACT",
        "Customer-only contacts cannot be invited to an RFQ.",
        422,
      );
    }

    const seq = await this.sequences.nextNumber(tx, {
      orgId: input.orgId,
      entityId: input.entityId,
      docType: "rfq",
      docDate: input.issueDate,
    });

    const rfqId = newUuidV7();
    await tx
      .insertInto("ops.rfqs")
      .values({
        id: rfqId,
        org_id: input.orgId,
        entity_id: input.entityId,
        rfq_number: seq.formatted,
        status: "draft",
        title: input.title,
        issue_date: input.issueDate,
        due_date: input.dueDate ?? null,
        currency: input.currency,
        notes: input.notes ?? null,
        created_by_user_id: input.createdByUserId ?? null,
        created_by_actor: input.createdByActor,
      })
      .execute();

    for (let i = 0; i < input.lines.length; i++) {
      // financial-math-ok
      const line = input.lines[i]!;
      const qty = new Decimal(line.qtyRequested);
      if (qty.lte(0)) {
        throw new ProcurementDomainError("INVALID_RFQ_QTY", "RFQ line quantity must be > 0.", 422);
      }
      await tx
        .insertInto("ops.rfq_lines")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          rfq_id: rfqId,
          line_no: i + 1, // financial-math-ok
          requisition_line_id: line.requisitionLineId ?? null,
          item_id: line.itemId ?? null,
          description: line.description,
          qty_requested: toDec6(qty),
          target_unit_price_tx: line.targetUnitPriceTx ? toDec6(line.targetUnitPriceTx) : null,
          budget_category: line.budgetCategory ?? null,
        })
        .execute();
    }

    for (const vendorId of uniqueVendorIds) {
      await tx
        .insertInto("ops.rfq_vendors")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          rfq_id: rfqId,
          vendor_id: vendorId,
          status: "invited",
        })
        .execute();
    }

    return { id: rfqId, rfqNumber: seq.formatted };
  }

  async markRfqSent(tx: DbTx, input: { entityId: string; rfqId: string }) {
    const rfq = await tx
      .selectFrom("ops.rfqs")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.rfqId)
      .forUpdate()
      .executeTakeFirst();

    if (!rfq) throw new ProcurementDomainError("RFQ_NOT_FOUND", "RFQ not found.", 404);
    if (rfq.status !== "draft") {
      throw new ProcurementDomainError(
        "RFQ_INVALID_TRANSITION",
        `Only draft RFQs can be sent (status: ${rfq.status}).`,
        422,
      );
    }

    const now = new Date();
    await tx
      .updateTable("ops.rfqs")
      .set({ status: "sent", updated_at: now })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.rfqId)
      .execute();

    await tx
      .updateTable("ops.rfq_vendors")
      .set({ sent_at: now })
      .where("entity_id", "=", input.entityId)
      .where("rfq_id", "=", input.rfqId)
      .where("sent_at", "is", null)
      .execute();

    return { status: "sent" as const };
  }

  async recordVendorQuote(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      rfqId: string;
      vendorId: string;
      quoteReference?: string | undefined;
      quoteDate: FiscalDate;
      validUntil?: FiscalDate | undefined;
      currency: CurrencyCode;
      paymentTermsDays?: number | undefined;
      attachmentSha256?: string | undefined;
      notes?: string | undefined;
      createdByActor: string;
      initialStatus?: "draft" | "submitted";
      lines: readonly RfqQuoteLineInput[];
    },
  ): Promise<{ id: string; totalTx: DecimalString }> {
    const rfq = await tx
      .selectFrom("ops.rfqs")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.rfqId)
      .forUpdate()
      .executeTakeFirst();

    if (!rfq) throw new ProcurementDomainError("RFQ_NOT_FOUND", "RFQ not found.", 404);
    if (rfq.status === "closed" || rfq.status === "cancelled") {
      throw new ProcurementDomainError(
        "RFQ_NOT_ACCEPTING_QUOTES",
        `Cannot record quotes for RFQ in status '${rfq.status}'.`,
        422,
      );
    }

    const rfqLines = await tx
      .selectFrom("ops.rfq_lines")
      .select(["id"])
      .where("entity_id", "=", input.entityId)
      .where("rfq_id", "=", input.rfqId)
      .execute();
    const validLineIds = new Set(rfqLines.map((l) => l.id));

    let total = new Decimal(0);
    const preparedLines = input.lines.map((l) => {
      if (!validLineIds.has(l.rfqLineId)) {
        throw new ProcurementDomainError(
          "RFQ_LINE_NOT_FOUND",
          `RFQ line ${l.rfqLineId} does not belong to this RFQ.`,
          422,
        );
      }
      const qty = new Decimal(l.qtyOffered);
      const price = new Decimal(l.unitPriceTx);
      if (qty.lte(0) || price.lt(0)) {
        throw new ProcurementDomainError(
          "INVALID_QUOTE_LINE",
          "Quote line must have qtyOffered > 0 and unitPriceTx >= 0.",
          422,
        );
      }
      const amt = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      total = total.plus(amt);
      return {
        id: newUuidV7(),
        rfqLineId: l.rfqLineId,
        unitPriceTx: toDec6(price),
        qtyOffered: toDec6(qty),
        lineAmountTx: toDec2(amt),
        leadTimeDays: l.leadTimeDays ?? null,
        notes: l.notes ?? null,
      };
    });

    // Ensure vendor is registered on ops.rfq_vendors (invite automatically if added during quote capture)
    const invited = await tx
      .selectFrom("ops.rfq_vendors")
      .select(["id"])
      .where("entity_id", "=", input.entityId)
      .where("rfq_id", "=", input.rfqId)
      .where("vendor_id", "=", input.vendorId)
      .executeTakeFirst();

    if (!invited) {
      await tx
        .insertInto("ops.rfq_vendors")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          rfq_id: input.rfqId,
          vendor_id: input.vendorId,
          status: "quoted",
        })
        .execute();
    } else {
      await tx
        .updateTable("ops.rfq_vendors")
        .set({ status: "quoted" })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", invited.id)
        .execute();
    }

    const quoteId = newUuidV7();
    await tx
      .insertInto("ops.rfq_quotes")
      .values({
        id: quoteId,
        org_id: input.orgId,
        entity_id: input.entityId,
        rfq_id: input.rfqId,
        vendor_id: input.vendorId,
        quote_reference: input.quoteReference ?? null,
        quote_date: input.quoteDate,
        valid_until: input.validUntil ?? null,
        currency: input.currency,
        total_tx: total.toFixed(2),
        payment_terms_days: input.paymentTermsDays ?? null,
        attachment_sha256: input.attachmentSha256 ?? null,
        status: input.initialStatus ?? "submitted",
        notes: input.notes ?? null,
        created_by_actor: input.createdByActor,
      })
      .execute();

    for (const ql of preparedLines) {
      await tx
        .insertInto("ops.rfq_quote_lines")
        .values({
          id: ql.id,
          org_id: input.orgId,
          entity_id: input.entityId,
          quote_id: quoteId,
          rfq_line_id: ql.rfqLineId,
          unit_price_tx: ql.unitPriceTx,
          qty_offered: ql.qtyOffered,
          line_amount_tx: ql.lineAmountTx,
          lead_time_days: ql.leadTimeDays,
          is_awarded: false,
          awarded_qty: "0.000000",
          notes: ql.notes,
        })
        .execute();
    }

    if (rfq.status === "draft" || rfq.status === "sent") {
      await tx
        .updateTable("ops.rfqs")
        .set({ status: "evaluating", updated_at: new Date() })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.rfqId)
        .execute();
    }

    return { id: quoteId, totalTx: total.toFixed(2) };
  }

  async getRfqComparison(tx: DbTx, entityId: string, rfqId: string) {
    const rfq = await this.getRfq(tx, entityId, rfqId);
    if (!rfq) return null;

    const quoteById = new Map(rfq.quotes.map((q) => [q.id, q]));

    const comparisonLines: RfqComparisonLine[] = rfq.lines.map((line) => {
      const lineQuotes = rfq.quoteLines
        .filter((ql) => ql.rfq_line_id === line.id)
        .map((ql) => {
          const parentQuote = quoteById.get(ql.quote_id)!;
          return {
            quoteId: ql.quote_id,
            quoteLineId: ql.id,
            vendorId: parentQuote.vendor_id,
            vendorName: parentQuote.vendor_name,
            currency: parentQuote.currency,
            unitPriceTx: ql.unit_price_tx,
            qtyOffered: ql.qty_offered,
            lineAmountTx: ql.line_amount_tx,
            leadTimeDays: ql.lead_time_days,
            isAwarded: ql.is_awarded,
            awardedQty: ql.awarded_qty,
          };
        });

      let minPrice: Decimal | null = null;
      let minLead: number | null = null;
      for (const lq of lineQuotes) {
        const p = new Decimal(lq.unitPriceTx);
        if (minPrice === null || p.lt(minPrice)) minPrice = p;
        if (lq.leadTimeDays !== null && (minLead === null || lq.leadTimeDays < minLead)) {
          minLead = lq.leadTimeDays;
        }
      }

      return {
        rfqLineId: line.id,
        lineNo: line.line_no,
        description: line.description,
        qtyRequested: line.qty_requested,
        targetUnitPriceTx: line.target_unit_price_tx,
        requisitionLineId: line.requisition_line_id,
        lowestUnitPriceTx: minPrice ? toDec6(minPrice) : null,
        fastestLeadTimeDays: minLead,
        quotes: lineQuotes.map((lq) => ({
          ...lq,
          isLowestPrice: minPrice !== null && new Decimal(lq.unitPriceTx).eq(minPrice),
          isFastestLead: minLead !== null && lq.leadTimeDays === minLead,
        })),
      };
    });

    return {
      rfq: rfq.header,
      vendors: rfq.vendors,
      quotes: rfq.quotes,
      lines: comparisonLines,
    };
  }

  async closeOrCancelRfq(
    tx: DbTx,
    input: { entityId: string; rfqId: string; status: "closed" | "cancelled" },
  ) {
    const rfq = await tx
      .selectFrom("ops.rfqs")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.rfqId)
      .forUpdate()
      .executeTakeFirst();

    if (!rfq) throw new ProcurementDomainError("RFQ_NOT_FOUND", "RFQ not found.", 404);
    await tx
      .updateTable("ops.rfqs")
      .set({ status: input.status, updated_at: new Date() })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.rfqId)
      .execute();

    return { status: input.status };
  }
}
