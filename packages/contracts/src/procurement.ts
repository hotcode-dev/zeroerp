import { z } from "zod";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  TaxDeductibilitySchema,
  TaxPointSchema,
  UuidSchema,
} from "./primitives.ts";

export const MatchModeSchema = z.enum(["two_way", "three_way"]).meta({ id: "MatchMode" });
export type MatchMode = z.infer<typeof MatchModeSchema>;

export const BudgetOverrunPolicySchema = z
  .enum(["warn", "escalate"])
  .meta({ id: "BudgetOverrunPolicy" });
export type BudgetOverrunPolicy = z.infer<typeof BudgetOverrunPolicySchema>;

export const ApprovalDocTypeSchema = z
  .enum(["purchase_requisition", "purchase_order"])
  .meta({ id: "ApprovalDocType" });
export type ApprovalDocType = z.infer<typeof ApprovalDocTypeSchema>;

export const ApprovalRequiredRoleSchema = z
  .enum(["accountant", "admin", "owner"])
  .meta({ id: "ApprovalRequiredRole" });
export type ApprovalRequiredRole = z.infer<typeof ApprovalRequiredRoleSchema>;

export const ProcurementActorRoleSchema = z
  .enum(["member", "accountant", "admin", "owner"])
  .meta({ id: "ProcurementActorRole" });
export type ProcurementActorRole = z.infer<typeof ProcurementActorRoleSchema>;

export const PurchaseRequisitionStatusSchema = z
  .enum([
    "draft",
    "pending_approval",
    "approved",
    "partially_ordered",
    "ordered",
    "rejected",
    "cancelled",
  ])
  .meta({ id: "PurchaseRequisitionStatus" });
export type PurchaseRequisitionStatus = z.infer<typeof PurchaseRequisitionStatusSchema>;

export const RfqStatusSchema = z
  .enum(["draft", "sent", "evaluating", "awarded", "closed", "cancelled"])
  .meta({ id: "RfqStatus" });
export type RfqStatus = z.infer<typeof RfqStatusSchema>;

export const PurchaseOrderStatusSchema = z
  .enum([
    "draft",
    "pending_approval",
    "approved",
    "sent",
    "partially_received",
    "received",
    "closed",
    "cancelled",
  ])
  .meta({ id: "PurchaseOrderStatus" });
export type PurchaseOrderStatus = z.infer<typeof PurchaseOrderStatusSchema>;

export const GoodsReceiptTypeSchema = z
  .enum(["receipt", "return"])
  .meta({ id: "GoodsReceiptType" });
export type GoodsReceiptType = z.infer<typeof GoodsReceiptTypeSchema>;

export const BillMatchStatusSchema = z
  .enum(["matched", "variance_hold", "override_approved"])
  .meta({ id: "BillMatchStatus" });
export type BillMatchStatus = z.infer<typeof BillMatchStatusSchema>;

export const VendorPriceTierSchema = z
  .object({
    minQty: DecimalStringSchema,
    unitPrice: DecimalStringSchema,
  })
  .meta({ id: "VendorPriceTier" });
export type VendorPriceTier = z.infer<typeof VendorPriceTierSchema>;

export const ProcurementSettingsInputSchema = z
  .object({
    priceVariancePct: DecimalStringSchema.default("0"),
    priceVarianceAbsBase: DecimalStringSchema.default("0"),
    qtyVariancePct: DecimalStringSchema.default("0"),
    maxOverReceiptPct: DecimalStringSchema.default("0"),
    requireSod: z.boolean().default(true),
    budgetOverrunPolicy: BudgetOverrunPolicySchema.default("warn"),
  })
  .meta({ id: "ProcurementSettingsInput" });
export type ProcurementSettingsInput = z.infer<typeof ProcurementSettingsInputSchema>;

export const PurchaseOrderLineInputSchema = z
  .object({
    itemId: UuidSchema.optional(),
    vendorSku: z.string().max(120).optional(),
    description: z.string().min(1).max(500),
    accountId: UuidSchema.optional(),
    matchMode: MatchModeSchema.optional(),
    qtyOrdered: DecimalStringSchema,
    unitPriceTx: DecimalStringSchema,
    taxPoint: TaxPointSchema.optional(),
    taxDeductibility: TaxDeductibilitySchema.optional(),
    isReverseCharge: z.boolean().optional(),
    explicitTaxRate: DecimalStringSchema.optional(),
    whtIncomeType: z.string().max(80).optional(),
    budgetCategory: z.string().max(120).optional(),
    requisitionLineId: UuidSchema.optional(),
    rfqQuoteLineId: UuidSchema.optional(),
  })
  .meta({ id: "PurchaseOrderLineInput" });
export type PurchaseOrderLineInput = z.infer<typeof PurchaseOrderLineInputSchema>;

export const CreatePurchaseOrderInputSchema = z
  .object({
    vendorId: UuidSchema,
    orderDate: FiscalDateSchema,
    expectedDeliveryDate: FiscalDateSchema.optional(),
    currency: CurrencyCodeSchema,
    fxRate: DecimalStringSchema.optional(),
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
    paymentTermsLabel: z.string().max(120).optional(),
    shippingAddress: z.string().max(500).optional(),
    notes: z.string().max(2000).optional(),
    lines: z.array(PurchaseOrderLineInputSchema).min(1),
  })
  .meta({ id: "CreatePurchaseOrderInput" });
export type CreatePurchaseOrderInput = z.infer<typeof CreatePurchaseOrderInputSchema>;

export const BillPoLinkInputSchema = z
  .object({
    documentLineNo: z.number().int().min(1),
    purchaseOrderId: UuidSchema,
    poLineId: UuidSchema,
    goodsReceiptLineId: UuidSchema.optional(),
    matchedQty: DecimalStringSchema,
    billedUnitPriceTx: DecimalStringSchema,
  })
  .meta({ id: "BillPoLinkInput" });
export type BillPoLinkInput = z.infer<typeof BillPoLinkInputSchema>;
