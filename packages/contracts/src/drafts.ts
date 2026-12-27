import { z } from "zod";
import { ModuleSlugSchema, UuidSchema } from "./primitives.ts";

const DRAFT_KIND_RE = /^[a-z][a-z0-9._-]{1,63}\.[a-z][a-z0-9_]{1,63}$/;

export const DraftKindSchema = z
  .string()
  .regex(DRAFT_KIND_RE, "Draft kind must be namespaced as <moduleId>.<kind> (e.g. core.expense)")
  .meta({ id: "DraftKind" });
export type DraftKind = z.infer<typeof DraftKindSchema>;

export const CoreDraftKinds = [
  "core.expense",
  "core.invoice",
  "core.payment",
  "core.journal",
  "core.credit_note",
  "core.advance_deposit",
] as const;

export const DraftStatusSchema = z
  .enum(["pending", "posted", "rejected", "superseded", "module_disabled"])
  .meta({ id: "DraftStatus" });
export type DraftStatus = z.infer<typeof DraftStatusSchema>;

export const DraftRiskTierSchema = z
  .enum(["routine", "needs_attention"])
  .meta({ id: "DraftRiskTier" });
export type DraftRiskTier = z.infer<typeof DraftRiskTierSchema>;

export const DraftWarningCodeSchema = z
  .enum([
    "LOW_CONFIDENCE",
    "DUPLICATE_ATTACHMENT",
    "DUPLICATE_INVOICE_NO",
    "DUPLICATE_PAYMENT_PROOF",
    "POSSIBLE_CSV_DUPLICATE",
    "NEW_OR_CHANGED_BANK_ACCOUNT",
    "AMOUNT_OUTLIER",
    "MISSING_TAX_INVOICE",
    "MISSING_CONTACT",
    "UNVERIFIED_QR_FALLBACK",
    "PROCUREMENT_VARIANCE",
  ])
  .meta({ id: "DraftWarningCode" });
export type DraftWarningCode = z.infer<typeof DraftWarningCodeSchema>;

export const DraftWarningSchema = z
  .object({
    code: DraftWarningCodeSchema,
    message: z.string().min(1),
    field: z.string().optional(),
  })
  .meta({ id: "DraftWarning" });
export type DraftWarning = z.infer<typeof DraftWarningSchema>;

export const DraftEnvelopeSchema = z
  .object({
    id: UuidSchema,
    orgId: UuidSchema,
    entityId: UuidSchema,
    moduleId: ModuleSlugSchema,
    kind: DraftKindSchema,
    schemaVersion: z.number().int().positive(),
    version: z.number().int().positive(),
    status: DraftStatusSchema,
    riskTier: DraftRiskTierSchema,
    warnings: z.array(DraftWarningSchema),
    payload: z.record(z.string(), z.unknown()),
    contentSha256: z.string().length(64),
    sourceActor: z.string().min(1),
    sourceChannel: z.string().min(1),
    externalMessageId: z.string().optional(),
    attachmentSha256: z.string().length(64).optional(),
    idempotencyKey: z.string().optional(),
    committedRef: UuidSchema.optional(),
    expiresAt: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: "DraftEnvelope" });
export type DraftEnvelope = z.infer<typeof DraftEnvelopeSchema>;

export const DraftFieldDiffSchema = z
  .object({
    field: z.string().min(1),
    expected: z.unknown(),
    actual: z.unknown(),
  })
  .meta({ id: "DraftFieldDiff" });

export const DraftConflictDiffSchema = z
  .object({
    code: z.literal("DRAFT_VERSION_CONFLICT"),
    draftId: UuidSchema,
    expectedVersion: z.number().int().positive(),
    actualVersion: z.number().int().positive(),
    actualContentSha256: z.string().length(64),
    diffs: z.array(DraftFieldDiffSchema),
  })
  .meta({ id: "DraftConflictDiff" });
export type DraftConflictDiff = z.infer<typeof DraftConflictDiffSchema>;
