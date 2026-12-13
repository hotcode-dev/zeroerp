import { z } from "zod";
import { ModuleSlugSchema, type RbacRole, RbacRoleSchema } from "./primitives.ts";

const RBAC_RANK: Readonly<Record<RbacRole, number>> = {
  member: 1,
  accountant: 2,
  admin: 3,
  owner: 4,
};

/** Returns true when `actualRole` meets or exceeds `minRole`. */
export function rbacRoleSatisfies(actualRole: RbacRole, minRole: RbacRole): boolean {
  return RBAC_RANK[actualRole] >= RBAC_RANK[minRole];
}

/**
 * Strict module-relative API path:
 * - Must begin with `/`
 * - Only URL-safe path/param characters (`a-z`, `A-Z`, `0-9`, `/`, `_`, `:`, `-`)
 * - Rejects `..`, `//`, `%`, query strings, fragments, and protocol prefixes.
 */
export const Tier1RelativePathSchema = z
  .string()
  .regex(
    /^\/[a-zA-Z0-9/._:-]*$/,
    "Relative path must start with '/' and contain only [a-zA-Z0-9/._:-]",
  )
  .refine((p) => !p.includes("..") && !p.includes("//"), "Path traversal ('..' or '//') disallowed")
  .meta({ id: "Tier1RelativePath" });
export type Tier1RelativePath = z.infer<typeof Tier1RelativePathSchema>;

export const ModuleNavSlotSchema = z
  .object({
    id: z.string().min(1),
    labelEn: z.string().min(1),
    labelLocal: z.string().min(1).optional(),
    href: Tier1RelativePathSchema,
    minRole: RbacRoleSchema.optional(),
  })
  .meta({ id: "ModuleNavSlot" });
export type ModuleNavSlot = z.infer<typeof ModuleNavSlotSchema>;

export const Tier1FieldOptionSchema = z.object({
  value: z.string(),
  labelEn: z.string().min(1),
  labelLocal: z.string().min(1).optional(),
});

export const Tier1FieldSchema = z
  .object({
    name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/, "Invalid field identifier"),
    labelEn: z.string().min(1),
    labelLocal: z.string().min(1).optional(),
    type: z.enum([
      "text",
      "textarea",
      "decimal",
      "integer",
      "date",
      "boolean",
      "select",
      "currency",
    ]),
    required: z.boolean().optional(),
    placeholder: z.string().optional(),
    defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
    options: z.array(Tier1FieldOptionSchema).optional(),
  })
  .meta({ id: "Tier1Field" });
export type Tier1Field = z.infer<typeof Tier1FieldSchema>;

export const Tier1SummaryCardSchema = z.object({
  key: z.string().min(1),
  labelEn: z.string().min(1),
  labelLocal: z.string().min(1).optional(),
  format: z.enum(["text", "decimal", "currency", "integer", "badge"]).optional(),
  currencyKey: z.string().min(1).optional(),
});

export const Tier1SummaryCardsBlockSchema = z
  .object({
    type: z.literal("summary_cards"),
    id: z.string().min(1),
    sourcePath: Tier1RelativePathSchema,
    cards: z.array(Tier1SummaryCardSchema).min(1),
  })
  .meta({ id: "Tier1SummaryCardsBlock" });
export type Tier1SummaryCardsBlock = z.infer<typeof Tier1SummaryCardsBlockSchema>;

export const Tier1TableColumnSchema = z.object({
  key: z.string().min(1),
  labelEn: z.string().min(1),
  labelLocal: z.string().min(1).optional(),
  format: z.enum(["text", "decimal", "currency", "integer", "date", "badge"]).optional(),
  currencyKey: z.string().min(1).optional(),
  align: z.enum(["left", "right"]).optional(),
});

export const Tier1CreateFormSchema = z.object({
  buttonLabelEn: z.string().min(1),
  buttonLabelLocal: z.string().min(1).optional(),
  titleEn: z.string().min(1),
  titleLocal: z.string().min(1).optional(),
  submitPath: Tier1RelativePathSchema,
  minRole: RbacRoleSchema.optional(),
  fields: z.array(Tier1FieldSchema).min(1),
});

export const Tier1DeleteActionSchema = z.object({
  pathTemplate: Tier1RelativePathSchema,
  minRole: RbacRoleSchema.optional(),
  confirmEn: z.string().min(1),
  confirmLocal: z.string().min(1).optional(),
});

export const Tier1TableBlockSchema = z
  .object({
    type: z.literal("table"),
    id: z.string().min(1),
    titleEn: z.string().min(1),
    titleLocal: z.string().min(1).optional(),
    sourcePath: Tier1RelativePathSchema,
    idKey: z.string().min(1).optional(),
    emptyMessageEn: z.string().optional(),
    emptyMessageLocal: z.string().optional(),
    columns: z.array(Tier1TableColumnSchema).min(1),
    createForm: Tier1CreateFormSchema.optional(),
    deleteAction: Tier1DeleteActionSchema.optional(),
  })
  .meta({ id: "Tier1TableBlock" });
export type Tier1TableBlock = z.infer<typeof Tier1TableBlockSchema>;

export const Tier1BlockSchema = z.discriminatedUnion("type", [
  Tier1SummaryCardsBlockSchema,
  Tier1TableBlockSchema,
]);
export type Tier1Block = z.infer<typeof Tier1BlockSchema>;

export const Tier1UiSchemaValidator = z
  .object({
    schemaVersion: z.literal(1),
    id: ModuleSlugSchema,
    titleEn: z.string().min(1),
    titleLocal: z.string().min(1).optional(),
    descriptionEn: z.string().optional(),
    descriptionLocal: z.string().optional(),
    minRole: RbacRoleSchema.optional(),
    blocks: z.array(Tier1BlockSchema).min(1),
  })
  .meta({ id: "Tier1UiSchema" });
export type Tier1UiSchema = z.infer<typeof Tier1UiSchemaValidator>;

export const Tier2HtmlJsPageSchema = z
  .object({
    id: ModuleSlugSchema,
    subpath: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-z0-9][a-z0-9/_-]*$/),
    labelEn: z.string().min(1),
    labelLocal: z.string().min(1).optional(),
    minRole: RbacRoleSchema.optional(),
    esmUrl: z.string().min(1),
    integritySha256: z.string().regex(/^sha256-[A-Za-z0-9+/]+=*$/),
  })
  .meta({ id: "Tier2HtmlJsPage" });
export type Tier2HtmlJsPage = z.infer<typeof Tier2HtmlJsPageSchema>;

export const ModuleUiManifestSchema = z
  .object({
    navItems: z.array(ModuleNavSlotSchema),
    tier1Schemas: z.array(Tier1UiSchemaValidator),
    tier2Pages: z.array(Tier2HtmlJsPageSchema).optional(),
  })
  .meta({ id: "ModuleUiManifest" });
export type ModuleUiManifest = z.infer<typeof ModuleUiManifestSchema>;
