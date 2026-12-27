import { z } from "zod";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  TaxPointSchema,
  UuidSchema,
} from "./primitives.ts";

export const SalesQuotationStatusSchema = z
  .enum(["draft", "sent", "accepted", "declined", "expired", "converted", "cancelled"])
  .meta({ id: "SalesQuotationStatus" });
export type SalesQuotationStatus = z.infer<typeof SalesQuotationStatusSchema>;

export const SalesQuotationLineInputSchema = z
  .object({
    itemId: UuidSchema.optional(),
    accountId: UuidSchema.optional(),
    description: z.string().min(1).max(500),
    quantity: DecimalStringSchema,
    unitPriceTx: DecimalStringSchema,
    discountTx: DecimalStringSchema.optional(),
    taxPoint: TaxPointSchema.optional(),
  })
  .meta({ id: "SalesQuotationLineInput" });
export type SalesQuotationLineInput = z.infer<typeof SalesQuotationLineInputSchema>;

export const CreateSalesQuotationInputSchema = z
  .object({
    customerId: UuidSchema,
    issueDate: FiscalDateSchema,
    validUntil: FiscalDateSchema.optional(),
    currency: CurrencyCodeSchema,
    fxRate: DecimalStringSchema.optional(),
    taxRate: DecimalStringSchema.optional(),
    reference: z.string().max(120).optional(),
    paymentTerms: z.string().max(120).optional(),
    notes: z.string().max(2000).optional(),
    termsAndConditions: z.string().max(4000).optional(),
    lines: z.array(SalesQuotationLineInputSchema).min(1),
  })
  .meta({ id: "CreateSalesQuotationInput" });
export type CreateSalesQuotationInput = z.infer<typeof CreateSalesQuotationInputSchema>;

export const UpdateSalesQuotationInputSchema = z
  .object({
    customerId: UuidSchema.optional(),
    issueDate: FiscalDateSchema.optional(),
    validUntil: FiscalDateSchema.nullable().optional(),
    currency: CurrencyCodeSchema.optional(),
    fxRate: DecimalStringSchema.optional(),
    taxRate: DecimalStringSchema.optional(),
    reference: z.string().max(120).nullable().optional(),
    paymentTerms: z.string().max(120).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    termsAndConditions: z.string().max(4000).nullable().optional(),
    lines: z.array(SalesQuotationLineInputSchema).min(1).optional(),
  })
  .meta({ id: "UpdateSalesQuotationInput" });
export type UpdateSalesQuotationInput = z.infer<typeof UpdateSalesQuotationInputSchema>;

export const DeclineQuotationInputSchema = z
  .object({
    reason: z.string().max(500).optional(),
  })
  .meta({ id: "DeclineQuotationInput" });
export type DeclineQuotationInput = z.infer<typeof DeclineQuotationInputSchema>;

export const ConvertQuotationToInvoiceInputSchema = z
  .object({
    invoiceDate: FiscalDateSchema.optional(),
    defaultAccountId: UuidSchema.optional(),
    notes: z.string().max(1000).optional(),
  })
  .meta({ id: "ConvertQuotationToInvoiceInput" });
export type ConvertQuotationToInvoiceInput = z.infer<typeof ConvertQuotationToInvoiceInputSchema>;

export const EmailQuotationInputSchema = z
  .object({
    to: z.string().email(),
    message: z.string().max(2000).optional(),
    markSent: z.boolean().optional(),
  })
  .meta({ id: "EmailQuotationInput" });
export type EmailQuotationInput = z.infer<typeof EmailQuotationInputSchema>;
