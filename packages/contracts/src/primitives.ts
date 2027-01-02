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

/**
 * Returns the `YYYY-MM-DD` fiscal date falling on `day` of the calendar month
 * following `taxMonth` (a `YYYY-MM` string). Month and day are zero-padded;
 * December rolls over to January of the next year.
 */
export function nextMonthDate(taxMonth: string, day: number): FiscalDate {
  const [yStr, mStr] = taxMonth.split("-");
  let year = Number.parseInt(yStr ?? "2026", 10);
  let month = Number.parseInt(mStr ?? "1", 10) + 1;
  if (month > 12) {
    year += 1;
    month = 1;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` as FiscalDate;
}

/**
 * Returns the `YYYY-MM-DD` fiscal date `days` days after `date`, rolling across
 * month and year boundaries (UTC calendar arithmetic). Used for due-date
 * defaults such as the net-30 term.
 */
export function addDaysToFiscalDate(date: FiscalDate, days: number): FiscalDate {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10) as FiscalDate;
}

/** Asia/Bangkok is UTC+7 year-round (no daylight saving time). */
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Canonical fiscal "today" (`YYYY-MM-DD`) in Asia/Bangkok — the default entity
 * timezone for pack.th (sys.entities.timezone). Raw-UTC "today" lands one day
 * early between Bangkok 00:00–06:59 (UTC 17:00–23:59), shifting tax-effective,
 * bill, price-validity, reconciliation and balance-sheet dates back a day.
 * Pass `nowMs` only for deterministic testing.
 */
export function todayFiscalDate(nowMs: number = Date.now()): FiscalDate {
  return new Date(nowMs + BANGKOK_UTC_OFFSET_MS).toISOString().slice(0, 10) as FiscalDate;
}

/**
 * Returns the true last calendar day number (28–31) of `month` (1–12) in
 * `year` — leap-year safe. Canonical single source for the last-day-of-month
 * arithmetic previously inlined as `new Date(Date.UTC(year, month, 0)).getUTCDate()`
 * across the db/runtime/core/api packages.
 */
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Returns the true last-day `YYYY-MM-DD` fiscal date of a `YYYY-MM` month key.
 * Canonical default end date for fiscal periods: a hardcoded `-28` left days
 * 29–31 of 30/31-day months (and Feb 29 in leap years) outside any period,
 * corrupting period closing/locking and FX period-end resolution.
 */
export function fiscalPeriodEnd(monthKey: string): FiscalDate {
  const [yStr, mStr] = monthKey.split("-");
  const year = Number.parseInt(yStr!, 10);
  const month = Number.parseInt(mStr!, 10);
  const lastDay = lastDayOfMonth(year, month);
  return `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}` as FiscalDate;
}

/**
 * Resolves a report date range to the current UTC year's Jan 1 – Dec 31
 * fiscal-year defaults, honouring caller-supplied `from`/`to` when present.
 * Canonical single source for the year-boundary defaults inlined across the
 * ledger and consolidation trial-balance / P&L routes.
 */
export function fiscalYearRange(from?: string, to?: string): { fromDate: string; toDate: string } {
  const year = new Date().getUTCFullYear();
  return { fromDate: from ?? `${year}-01-01`, toDate: to ?? `${year}-12-31` };
}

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

/**
 * Security boundary (docs/designs/zeroerp_v2a_global_launch_and_plugins.md):
 * connector config may only reference process env vars whose names match this
 * allowlist, preventing arbitrary env exfiltration (e.g. `DATABASE_URL`).
 * Single source of truth shared by @zeroerp/runtime sync-time validation and
 * @zeroerp/connectors config schemas + secret resolver. No custom zod message
 * so parse errors stay byte-identical to the former inline regexes.
 */
export const CONNECTOR_ENV_VAR_PATTERN = /^ZEROERP_CONN_[A-Z0-9_]+$/;
export const ConnectorEnvVarNameSchema = z
  .string()
  .regex(CONNECTOR_ENV_VAR_PATTERN)
  .meta({ id: "ConnectorEnvVarName" });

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

export const PermissionStringSchema = z
  .string()
  .refine(
    (v) => v === "*" || /^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*(?::(own|all))?$/.test(v),
    "Permission must be '*' or '<resource>:<action>[:own|:all]'",
  )
  .meta({ id: "PermissionString" });
export type PermissionString = z.infer<typeof PermissionStringSchema>;

export const CORE_PERMISSIONS = [
  "dashboard:read",
  "contacts:read",
  "contacts:write",
  "items:read",
  "items:write",
  "attachments:read",
  "attachments:write",
  "drafts:read",
  "drafts:write",
  "drafts:approve",
  "documents:read",
  "documents:write",
  "documents:approve",
  "settlements:read",
  "settlements:write",
  "bank:read",
  "bank:reconcile",
  "ledger:read",
  "ledger:write",
  "reports:read",
  "entities:manage",
  "modules:manage",
  "connectors:read",
  "connectors:manage",
  "connectors:sync",
  "api_keys:manage",
  "users:manage",
  "roles:manage",
] as const;

export type CorePermission = (typeof CORE_PERMISSIONS)[number];

export const ORG_SCOPED_PERMISSIONS: ReadonlySet<string> = new Set<CorePermission>([
  "entities:manage",
  "modules:manage",
  "users:manage",
  "roles:manage",
]);

export const PRESET_ROLE_DEFINITIONS = [
  {
    slug: "owner",
    name: "Owner",
    description: "Full unrestricted organization owner (immutable).",
    isSystem: true,
    isLocked: true,
    permissions: ["*"] as readonly PermissionString[],
  },
  {
    slug: "admin",
    name: "Admin",
    description: "Organization administrator with full operational and user management access.",
    isSystem: true,
    isLocked: false,
    permissions: [...CORE_PERMISSIONS] as readonly PermissionString[],
  },
  {
    slug: "accountant",
    name: "Accountant",
    description: "Full accounting, ledger, reconciliation, and statutory reporting access.",
    isSystem: true,
    isLocked: false,
    permissions: [
      "dashboard:read",
      "contacts:read",
      "contacts:write",
      "items:read",
      "items:write",
      "attachments:read",
      "attachments:write",
      "drafts:read",
      "drafts:write",
      "documents:read",
      "documents:write",
      "settlements:read",
      "settlements:write",
      "bank:read",
      "bank:reconcile",
      "ledger:read",
      "ledger:write",
      "reports:read",
      "connectors:read",
      "connectors:sync",
    ] as readonly PermissionString[],
  },
  {
    slug: "member",
    name: "Member",
    description: "Standard operational staff with read and draft-creation access.",
    isSystem: true,
    isLocked: false,
    permissions: [
      "dashboard:read",
      "contacts:read",
      "items:read",
      "attachments:read",
      "attachments:write",
      "drafts:read",
      "drafts:write",
      "documents:read",
      "settlements:read",
    ] as readonly PermissionString[],
  },
] as const;

export const RoleAssignmentSummarySchema = z
  .object({
    roleId: UuidSchema,
    roleSlug: z.string().min(1),
    roleName: z.string().min(1),
    entityId: UuidSchema.nullable(),
    permissions: z.array(PermissionStringSchema),
  })
  .meta({ id: "RoleAssignmentSummary" });
export type RoleAssignmentSummary = z.infer<typeof RoleAssignmentSummarySchema>;

/** Returns true when `granted` satisfies `required` (wildcard `*` satisfies all permissions). */
export function permissionsSatisfy(granted: readonly string[], required?: string): boolean {
  if (!required) return true;
  return granted.includes("*") || granted.includes(required);
}

export const ModuleSurfaceSchema = z
  .enum(["erp", "employee", "both"])
  .meta({ id: "ModuleSurface" });
export type ModuleSurface = z.infer<typeof ModuleSurfaceSchema>;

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

export const ContactTypeSchema = z.enum(["customer", "vendor", "both"]).meta({ id: "ContactType" });
export type ContactType = z.infer<typeof ContactTypeSchema>;

/**
 * Single source of the contact-create base field set (Ponytail Rung 2):
 * the API POST /contacts body (extends it with payment terms + ext), the
 * MCP create_contact tool inputSchema, the McpCreateContactInput port alias
 * and the core ContactService.createContact input all derive from here, so
 * adding a contact field updates every entrypoint at once. Validation
 * semantics are frozen: same optionality, same z.string().min(1) on name,
 * same enum refs as the pre-consolidation inline schemas.
 */
export const ContactCreateFieldsSchema = z
  .object({
    contactType: ContactTypeSchema,
    legalType: CounterpartyLegalTypeSchema,
    name: z.string().min(1),
    nameLocal: z.string().optional(),
    taxId: z.string().optional(),
    subUnitCode: z.string().optional(),
    bankCode: z.string().optional(),
    bankAccountNo: z.string().optional(),
  })
  .meta({ id: "ContactCreateFields" });
export type ContactCreateFields = z.infer<typeof ContactCreateFieldsSchema>;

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

export const ItemTypeSchema = z.enum(["goods", "service"]).meta({ id: "ItemType" });
export type ItemType = z.infer<typeof ItemTypeSchema>;

// Account-domain enums mirroring the ledger.accounts DB CHECK constraints
// (packages/db/migrations/0003_ledger_schema.sql) — single source of truth.
export const AccountTypeSchema = z
  .enum(["asset", "liability", "equity", "revenue", "expense"])
  .meta({ id: "AccountType" });
export type AccountType = z.infer<typeof AccountTypeSchema>;

export const NormalBalanceSchema = z.enum(["debit", "credit"]).meta({ id: "NormalBalance" });
export type NormalBalance = z.infer<typeof NormalBalanceSchema>;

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
