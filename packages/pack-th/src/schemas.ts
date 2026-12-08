import { z } from "zod";

/**
 * Validates a Thai 13-digit Tax ID / National ID using the standard Mod-11 check digit.
 */
export function isValidThaiTaxId(raw: string): boolean {
  if (!/^\d{13}$/.test(raw)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number.parseInt(raw[i]!, 10) * (13 - i);
  }
  const check = (11 - (sum % 11)) % 10;
  return check === Number.parseInt(raw[12]!, 10);
}

export const ThaiTaxIdSchema = z
  .string()
  .refine(isValidThaiTaxId, "Invalid 13-digit Thai Tax ID (Mod-11 checksum failed)")
  .meta({ id: "ThaiTaxId" });

export const ThaiBranchCodeSchema = z
  .string()
  .regex(/^\d{5}$/, "Thai branch code must be exactly 5 digits (e.g. 00000 for Head Office)")
  .meta({ id: "ThaiBranchCode" });

export const ThaiPartyExtensionSchema = z
  .object({
    taxId: ThaiTaxIdSchema.optional(),
    branchCode: ThaiBranchCodeSchema.default("00000"),
    isVatRegistered: z.boolean().optional(),
  })
  .meta({ id: "ThaiPartyExtension" });

export const ThaiDocumentExtensionSchema = z
  .object({
    branchCode: ThaiBranchCodeSchema.default("00000"),
    whtBookNo: z.string().min(1).optional(),
    vendorTaxInvoiceNo: z.string().min(1).optional(),
    vendorTaxInvoiceDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .meta({ id: "ThaiDocumentExtension" });
