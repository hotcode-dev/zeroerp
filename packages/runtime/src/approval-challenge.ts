import { createHash } from "node:crypto";
import type { McpConfirmationAction, McpConfirmationTargetKind } from "@zeroerp/contracts/server";
import type { ProcurementService, SalesQuotationService } from "@zeroerp/core";
import type { DbTx } from "@zeroerp/db";
import { canonicalJson } from "./drafts.service.ts";

export class ApprovalChallengeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus: 400 | 403 | 404 | 409 | 410 | 422 = 400,
  ) {
    super(message);
    this.name = "ApprovalChallengeError";
  }
}

const VALID_ACTIONS_BY_KIND: Record<McpConfirmationTargetKind, readonly McpConfirmationAction[]> = {
  draft: ["approve_draft"],
  quotation: ["send_quotation", "accept_quotation", "convert_quotation"],
  purchase_order: ["approve_po"],
};

export function validateChallengeTargetAction(
  targetKind: McpConfirmationTargetKind,
  action: McpConfirmationAction,
): void {
  if (!VALID_ACTIONS_BY_KIND[targetKind].includes(action)) {
    throw new ApprovalChallengeError(
      "INVALID_APPROVAL_ACTION",
      `Action '${action}' is not valid for targetKind '${targetKind}'. Allowed: ${VALID_ACTIONS_BY_KIND[targetKind].join(", ")}.`,
      400,
    );
  }
}

export function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function parseJsonObj(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

function parseJsonArray(raw: unknown): unknown[] {
  if (!raw) return [];
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(raw) ? raw : [];
}

export interface ChallengeTargetSnapshot {
  contentSha256: string;
  expectedVersion: number | null;
  summary: Record<string, unknown>;
  detail: Record<string, unknown>;
}

/**
 * Loads the target record inside `tx` (read-only SELECTs safe for both `zeroerp_mcp_ro_draft`
 * and `zeroerp_app`), validates that its current status permits `action`, and computes the
 * deterministic `contentSha256` hash used to prevent bait-and-switch between Step 1 & Step 2.
 */
export async function buildChallengeSnapshotInTx(
  tx: DbTx,
  input: {
    entityId: string;
    targetKind: McpConfirmationTargetKind;
    targetId: string;
    action: McpConfirmationAction;
    quotationsSvc: SalesQuotationService;
    procurementSvc: ProcurementService;
    allowTerminalStateForView?: boolean;
  },
): Promise<ChallengeTargetSnapshot> {
  validateChallengeTargetAction(input.targetKind, input.action);

  if (input.targetKind === "draft") {
    const row = await tx
      .selectFrom("sys.drafts")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.targetId)
      .executeTakeFirst();
    if (!row) {
      throw new ApprovalChallengeError("DRAFT_NOT_FOUND", "Draft not found.", 404);
    }
    if (!input.allowTerminalStateForView && row.status !== "pending") {
      throw new ApprovalChallengeError(
        "DRAFT_NOT_PENDING",
        `Draft is in status '${row.status}' and cannot be queued for approval.`,
        422,
      );
    }
    const payload = parseJsonObj(row.payload_jsonb);
    const warnings = parseJsonArray(row.warnings_jsonb);
    const contactId = typeof payload.contactId === "string" ? payload.contactId : null;
    let contactName: string | null = null;
    if (contactId) {
      const c = await tx
        .selectFrom("ops.contacts")
        .select(["name"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", contactId)
        .executeTakeFirst();
      contactName = c?.name ?? null;
    }

    const amount = String(
      payload.amount ?? payload.grossAmountTx ?? payload.grandTotalTx ?? "0.00",
    );
    const currency = String(payload.currency ?? "THB");
    const description =
      typeof payload.description === "string" ? payload.description : `${row.kind} draft`;

    return {
      contentSha256: row.content_sha256,
      expectedVersion: row.version,
      summary: {
        kind: row.kind,
        status: row.status,
        version: row.version,
        riskTier: row.risk_tier,
        warningCount: warnings.length,
        contactName,
        currency,
        amount,
        description,
        docDate: typeof payload.docDate === "string" ? payload.docDate : null,
      },
      detail: {
        id: row.id,
        kind: row.kind,
        moduleId: row.module_id,
        status: row.status,
        version: row.version,
        riskTier: row.risk_tier,
        warnings,
        contactName,
        payload,
      },
    };
  }

  if (input.targetKind === "quotation") {
    const detail = await input.quotationsSvc.getQuotation(tx, input.entityId, input.targetId);
    if (!detail) {
      throw new ApprovalChallengeError("QUOTATION_NOT_FOUND", "Quotation not found.", 404);
    }
    const { header, lines } = detail;
    if (!input.allowTerminalStateForView) {
      const allowedStatuses: Record<string, readonly string[]> = {
        send_quotation: ["draft"],
        accept_quotation: ["draft", "sent"],
        convert_quotation: ["draft", "sent", "accepted"],
      };
      if (!allowedStatuses[input.action]?.includes(header.status)) {
        throw new ApprovalChallengeError(
          "QUOTATION_INVALID_STATE",
          `Quotation ${header.quotation_number} is in status '${header.status}', which cannot perform '${input.action}'.`,
          422,
        );
      }
    }

    const contentSha256 = sha256Canonical({
      quotationNumber: header.quotation_number,
      status: header.status,
      customerId: header.customer_id,
      issueDate: String(header.issue_date),
      validUntil: header.valid_until ? String(header.valid_until) : null,
      currency: header.currency,
      subtotalTx: String(header.subtotal_tx),
      discountTotalTx: String(header.discount_total_tx),
      taxRate: String(header.tax_rate),
      estimatedTaxTx: String(header.estimated_tax_tx),
      grandTotalTx: String(header.grand_total_tx),
      reference: header.reference ?? null,
      paymentTerms: header.payment_terms ?? null,
      notes: header.notes ?? null,
      termsAndConditions: header.terms_and_conditions ?? null,
      lines: lines.map((l) => ({
        lineNo: l.line_no,
        itemId: l.item_id ?? null,
        accountId: l.account_id ?? null,
        description: l.description,
        quantity: String(l.quantity),
        unitPriceTx: String(l.unit_price_tx),
        discountTx: String(l.discount_tx),
        lineAmountTx: String(l.line_amount_tx),
        taxPoint: l.tax_point,
      })),
    });

    return {
      contentSha256,
      expectedVersion: null,
      summary: {
        docNumber: header.quotation_number,
        status: header.status,
        counterpartyName: header.customer_name,
        issueDate: String(header.issue_date),
        validUntil: header.valid_until ? String(header.valid_until) : null,
        currency: header.currency,
        subtotalTx: String(header.subtotal_tx),
        discountTotalTx: String(header.discount_total_tx),
        estimatedTaxTx: String(header.estimated_tax_tx),
        grandTotalTx: String(header.grand_total_tx),
        lineCount: lines.length,
        reference: header.reference ?? null,
      },
      detail: {
        header,
        lines,
      },
    };
  }

  // purchase_order
  const po = await input.procurementSvc.getPurchaseOrder(tx, input.entityId, input.targetId);
  if (!po) {
    throw new ApprovalChallengeError("PO_NOT_FOUND", "Purchase order not found.", 404);
  }
  const { header, lines } = po;
  if (
    !input.allowTerminalStateForView &&
    header.status !== "draft" &&
    header.status !== "pending_approval"
  ) {
    throw new ApprovalChallengeError(
      "PO_INVALID_STATE",
      `Purchase order ${header.po_number} is in status '${header.status}' and cannot be approved.`,
      422,
    );
  }

  const contentSha256 = sha256Canonical({
    poNumber: header.po_number,
    revisionNo: header.revision_no,
    status: header.status,
    vendorId: header.vendor_id,
    orderDate: String(header.order_date),
    expectedDeliveryDate: header.expected_delivery_date
      ? String(header.expected_delivery_date)
      : null,
    currency: header.currency,
    subtotalTx: String(header.subtotal_tx),
    estimatedTaxTx: String(header.estimated_tax_tx),
    grandTotalTx: String(header.grand_total_tx),
    notes: header.notes ?? null,
    lines: lines.map((l) => ({
      lineNo: l.line_no,
      itemId: l.item_id ?? null,
      description: l.description,
      qtyOrdered: String(l.qty_ordered),
      unitPriceTx: String(l.unit_price_tx),
      lineAmountTx: String(l.line_amount_tx),
    })),
  });

  return {
    contentSha256,
    expectedVersion: null,
    summary: {
      docNumber: header.po_number,
      revisionNo: header.revision_no,
      status: header.status,
      counterpartyName: header.vendor_name,
      orderDate: String(header.order_date),
      currency: header.currency,
      subtotalTx: String(header.subtotal_tx),
      estimatedTaxTx: String(header.estimated_tax_tx),
      grandTotalTx: String(header.grand_total_tx),
      lineCount: lines.length,
    },
    detail: {
      header,
      lines,
    },
  };
}
