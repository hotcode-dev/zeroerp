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

// Milestone 2: Purchase Requisitions (PR) & RFQs / Quotes

export const PurchaseRequisitionLineInputSchema = z
  .object({
    itemId: UuidSchema.optional(),
    preferredVendorId: UuidSchema.optional(),
    accountId: UuidSchema.optional(),
    description: z.string().min(1).max(500),
    qtyRequested: DecimalStringSchema,
    estimatedUnitPriceTx: DecimalStringSchema.default("0"),
    budgetCategory: z.string().max(120).optional(),
    neededByDate: FiscalDateSchema.optional(),
  })
  .meta({ id: "PurchaseRequisitionLineInput" });
export type PurchaseRequisitionLineInput = z.infer<typeof PurchaseRequisitionLineInputSchema>;

export const CreatePurchaseRequisitionInputSchema = z
  .object({
    requestDate: FiscalDateSchema,
    neededByDate: FiscalDateSchema.optional(),
    currency: CurrencyCodeSchema,
    fxRate: DecimalStringSchema.optional(),
    department: z.string().max(120).optional(),
    notes: z.string().max(2000).optional(),
    lines: z.array(PurchaseRequisitionLineInputSchema).min(1),
  })
  .meta({ id: "CreatePurchaseRequisitionInput" });
export type CreatePurchaseRequisitionInput = z.infer<typeof CreatePurchaseRequisitionInputSchema>;

export const RfqLineInputSchema = z
  .object({
    requisitionLineId: UuidSchema.optional(),
    itemId: UuidSchema.optional(),
    description: z.string().min(1).max(500),
    qtyRequested: DecimalStringSchema,
    targetUnitPriceTx: DecimalStringSchema.optional(),
    budgetCategory: z.string().max(120).optional(),
  })
  .meta({ id: "RfqLineInput" });
export type RfqLineInput = z.infer<typeof RfqLineInputSchema>;

export const CreateRfqInputSchema = z
  .object({
    title: z.string().min(1).max(200),
    issueDate: FiscalDateSchema,
    dueDate: FiscalDateSchema.optional(),
    currency: CurrencyCodeSchema,
    notes: z.string().max(2000).optional(),
    vendorIds: z.array(UuidSchema).min(1),
    lines: z.array(RfqLineInputSchema).min(1),
  })
  .meta({ id: "CreateRfqInput" });
export type CreateRfqInput = z.infer<typeof CreateRfqInputSchema>;

export const RfqQuoteLineInputSchema = z
  .object({
    rfqLineId: UuidSchema,
    unitPriceTx: DecimalStringSchema,
    qtyOffered: DecimalStringSchema,
    leadTimeDays: z.number().int().min(0).max(365).optional(),
    notes: z.string().max(500).optional(),
  })
  .meta({ id: "RfqQuoteLineInput" });
export type RfqQuoteLineInput = z.infer<typeof RfqQuoteLineInputSchema>;

export const CreateRfqQuoteInputSchema = z
  .object({
    vendorId: UuidSchema,
    quoteReference: z.string().max(120).optional(),
    quoteDate: FiscalDateSchema,
    validUntil: FiscalDateSchema.optional(),
    currency: CurrencyCodeSchema,
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
    attachmentSha256: z.string().length(64).optional(),
    notes: z.string().max(1000).optional(),
    lines: z.array(RfqQuoteLineInputSchema).min(1),
  })
  .meta({ id: "CreateRfqQuoteInput" });
export type CreateRfqQuoteInput = z.infer<typeof CreateRfqQuoteInputSchema>;

export const ConvertPrLinesToPoInputSchema = z
  .object({
    vendorId: UuidSchema,
    orderDate: FiscalDateSchema,
    expectedDeliveryDate: FiscalDateSchema.optional(),
    currency: CurrencyCodeSchema,
    fxRate: DecimalStringSchema.optional(),
    notes: z.string().max(2000).optional(),
    lines: z
      .array(
        z.object({
          requisitionLineId: UuidSchema,
          qtyOrdered: DecimalStringSchema,
          unitPriceTx: DecimalStringSchema.optional(),
          accountId: UuidSchema.optional(),
        }),
      )
      .min(1),
  })
  .meta({ id: "ConvertPrLinesToPoInput" });
export type ConvertPrLinesToPoInput = z.infer<typeof ConvertPrLinesToPoInputSchema>;

export const ConvertPrLinesToRfqInputSchema = z
  .object({
    title: z.string().min(1).max(200),
    issueDate: FiscalDateSchema,
    dueDate: FiscalDateSchema.optional(),
    currency: CurrencyCodeSchema,
    notes: z.string().max(2000).optional(),
    vendorIds: z.array(UuidSchema).min(1),
    lines: z
      .array(
        z.object({
          requisitionLineId: UuidSchema,
          qtyRequested: DecimalStringSchema.optional(),
          targetUnitPriceTx: DecimalStringSchema.optional(),
        }),
      )
      .min(1),
  })
  .meta({ id: "ConvertPrLinesToRfqInput" });
export type ConvertPrLinesToRfqInput = z.infer<typeof ConvertPrLinesToRfqInputSchema>;

export const AwardRfqInputSchema = z
  .object({
    orderDate: FiscalDateSchema,
    expectedDeliveryDate: FiscalDateSchema.optional(),
    notes: z.string().max(2000).optional(),
    awards: z
      .array(
        z.object({
          quoteLineId: UuidSchema,
          qtyAwarded: DecimalStringSchema.optional(),
        }),
      )
      .min(1),
  })
  .meta({ id: "AwardRfqInput" });
export type AwardRfqInput = z.infer<typeof AwardRfqInputSchema>;

// Milestone 3: Tiered Approval Rules & Budget Impact Checks

export const ApprovalRuleInputSchema = z
  .object({
    docType: ApprovalDocTypeSchema,
    minAmountBase: DecimalStringSchema,
    maxAmountBase: DecimalStringSchema.nullable().optional(),
    requiredRole: ApprovalRequiredRoleSchema,
  })
  .meta({ id: "ApprovalRuleInput" });
export type ApprovalRuleInput = z.infer<typeof ApprovalRuleInputSchema>;

export const ReplaceApprovalRulesInputSchema = z
  .object({
    rules: z.array(ApprovalRuleInputSchema),
  })
  .meta({ id: "ReplaceApprovalRulesInput" });
export type ReplaceApprovalRulesInput = z.infer<typeof ReplaceApprovalRulesInputSchema>;
