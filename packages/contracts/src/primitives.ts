import { uuidv7 } from "uuidv7";
import { z } from "zod";

const DECIMAL_RE = /^-?\d+(?:\.\d{1,10})?$/;
const FISCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODULE_SLUG_RE = /^[a-z][a-z0-9._-]{1,63}$/;

export const DecimalStringSchema = z
  .string()
  .regex(DECIMAL_RE, "Expected decimal string with up to 10 fractional digits")
  .meta({ id: "DecimalString" });
export type DecimalString = z.infer<typeof DecimalStringSchema>;

export const CurrencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}$/, "Expected 3-letter ISO 4217 currency code")
  .meta({ id: "CurrencyCode" });
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

export const FiscalDateSchema = z
  .string()
  .regex(FISCAL_DATE_RE, "Expected YYYY-MM-DD fiscal date")
  .refine((val) => {
    const [y, m, d] = val.split("-").map(Number);
    if (!y || !m || !d) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }, "Invalid calendar date")
  .meta({ id: "FiscalDate" });
export type FiscalDate = z.infer<typeof FiscalDateSchema>;

export const UuidSchema = z.string().regex(UUID_RE, "Expected UUID").meta({ id: "UUIDv7" });
export type UUIDv7 = z.infer<typeof UuidSchema>;

export function newUuidV7(): UUIDv7 {
  return uuidv7();
}

export const ModuleSlugSchema = z
  .string()
  .regex(MODULE_SLUG_RE, "Module id must be URL-safe single-segment slug (a-z, 0-9, ., _, -)")
  .meta({ id: "ModuleSlug" });
export type ModuleSlug = z.infer<typeof ModuleSlugSchema>;

export const FxRateTypeSchema = z
  .enum(["identity", "central_bank_buy", "central_bank_sell", "mid", "execution"])
  .meta({ id: "FxRateType" });
export type FxRateType = z.infer<typeof FxRateTypeSchema>;

export const ActorTypeSchema = z
  .enum(["human", "agent_mcp", "system_worker"])
  .meta({ id: "ActorType" });
export type ActorType = z.infer<typeof ActorTypeSchema>;

export const AuthSurfaceSchema = z
  .enum(["web_cookie", "jwt_bearer", "chat_paired", "mcp_token"])
  .meta({ id: "AuthSurface" });
export type AuthSurface = z.infer<typeof AuthSurfaceSchema>;

export const RbacRoleSchema = z
  .enum(["owner", "admin", "accountant", "member"])
  .meta({ id: "RbacRole" });
export type RbacRole = z.infer<typeof RbacRoleSchema>;

export const HumanPostingActorSchema = z
  .object({
    type: z.literal("human"),
    userId: UuidSchema,
    authSurface: z.enum(["web_cookie", "jwt_bearer", "chat_paired"]),
    sessionId: UuidSchema.optional(),
    chatBindingId: UuidSchema.optional(),
    externalMessageId: z.string().min(1).optional(),
  })
  .meta({ id: "HumanPostingActor" });
export type HumanPostingActor = z.infer<typeof HumanPostingActorSchema>;

export const SystemAccountRoleSchema = z
  .enum([
    "AR_CONTROL",
    "AP_CONTROL",
    "CASH_DEFAULT",
    "PAYOUT_CLEARING",
    "BANK_FEES_EXPENSE",
    "ADVANCE_DEPOSIT_LIABILITY",
    "VENDOR_ADVANCES",
    "FX_GAIN_REALIZED",
    "FX_LOSS_REALIZED",
    "FX_GAIN_UNREALIZED",
    "FX_LOSS_UNREALIZED",
    "ROUNDING_VARIANCE",
    "VAT_OUTPUT",
    "VAT_OUTPUT_DEFERRED",
    "VAT_INPUT",
    "VAT_INPUT_DEFERRED",
    "WHT_PAYABLE",
    "WHT_RECEIVABLE",
    "WHT_ABSORBED_EXPENSE",
    "OPENING_BALANCE_EQUITY",
    "OWNER_EQUITY",
    "RETAINED_EARNINGS",
  ])
  .meta({ id: "SystemAccountRole" });
export type SystemAccountRole = z.infer<typeof SystemAccountRoleSchema>;

export const TaxPointSchema = z.enum(["accrual", "cash"]).meta({ id: "TaxPoint" });
export type TaxPoint = z.infer<typeof TaxPointSchema>;

export const TaxDeductibilitySchema = z
  .enum(["deductible", "non_deductible", "exempt"])
  .meta({ id: "TaxDeductibility" });
export type TaxDeductibility = z.infer<typeof TaxDeductibilitySchema>;

export const TaxBorneBySchema = z
  .enum(["payee", "payer_one_time", "payer_recurring"])
  .meta({ id: "TaxBorneBy" });
export type TaxBorneBy = z.infer<typeof TaxBorneBySchema>;

export const CounterpartyLegalTypeSchema = z
  .enum(["individual", "corporate", "foreign_corporate"])
  .meta({ id: "CounterpartyLegalType" });
export type CounterpartyLegalType = z.infer<typeof CounterpartyLegalTypeSchema>;

export const TaxRegimeSchema = z
  .enum(["non_vat", "vat_registered", "sales_tax"])
  .meta({ id: "TaxRegime" });
export type TaxRegime = z.infer<typeof TaxRegimeSchema>;

export const TaxReportingActionSchema = z
  .enum(["normal", "prior_period_amendment"])
  .meta({ id: "TaxReportingAction" });
export type TaxReportingAction = z.infer<typeof TaxReportingActionSchema>;

export const JournalEntryTypeSchema = z
  .enum(["standard", "reversal", "opening_balance", "fx_revaluation", "closing"])
  .meta({ id: "JournalEntryType" });
export type JournalEntryType = z.infer<typeof JournalEntryTypeSchema>;

export const FiscalPeriodStatusSchema = z
  .enum(["open", "soft_closed", "locked"])
  .meta({ id: "FiscalPeriodStatus" });
export type FiscalPeriodStatus = z.infer<typeof FiscalPeriodStatusSchema>;

export const CommercialDocTypeSchema = z
  .enum(["invoice", "bill", "receipt", "credit_note", "debit_note", "advance_deposit"])
  .meta({ id: "CommercialDocType" });
export type CommercialDocType = z.infer<typeof CommercialDocTypeSchema>;
