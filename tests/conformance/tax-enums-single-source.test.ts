import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBankAccountRoutes } from "../../apps/api/src/routes/bank-accounts.ts";
import { createDraftRoutes } from "../../apps/api/src/routes/drafts.ts";
import { createSettlementRoutes } from "../../apps/api/src/routes/settlements.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DRAFTS_SOURCE = join(REPO_ROOT, "apps", "api", "src", "routes", "drafts.ts");
const SETTLEMENTS_SOURCE = join(REPO_ROOT, "apps", "api", "src", "routes", "settlements.ts");
const BANK_ACCOUNTS_SOURCE = join(REPO_ROOT, "apps", "api", "src", "routes", "bank-accounts.ts");
const SETTLEMENT_ALLOCATION_SOURCE = join(
  REPO_ROOT,
  "apps",
  "api",
  "src",
  "routes",
  "settlement-allocation.ts",
);
const PRIMITIVES_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "primitives.ts");
const CLIENT_DOCUMENTS_API = join(REPO_ROOT, "apps", "app", "src", "lib", "api", "documents.ts");

const PAYEE_ENUM = 'z.enum(["payee", "payer_one_time", "payer_recurring"])';
const TAX_POINT_ENUM = 'z.enum(["accrual", "cash"])';
const DEDUCTIBILITY_ENUM = 'z.enum(["deductible", "non_deductible", "exempt"])';
const TAX_BORNE_BY_REF = { $ref: "#/components/schemas/TaxBorneBy" };

/** Minimal structural view of an exported OpenAPI document (JSON round-trip). */
interface DocSchemaNode {
  type?: string;
  enum?: string[];
  $ref?: string;
  properties?: Record<string, DocSchemaNode>;
  items?: DocSchemaNode;
}

function docSchemas(doc: unknown): Record<string, DocSchemaNode> {
  // JSON round-trip erases the hono SchemaObject | ReferenceObject union so the
  // assertions below stay type-safe without casts on the exported document.
  const parsed = JSON.parse(JSON.stringify(doc)) as {
    components?: { schemas?: Record<string, DocSchemaNode> };
  };
  return parsed.components?.schemas ?? {};
}

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-47bcdd28: the nine inline tax-enum re-implementations
 * across the drafts, settlements and bank-accounts API routes were deleted and
 * replaced by the canonical @zeroerp/contracts schemas (TaxPointSchema,
 * TaxDeductibilitySchema, TaxBorneBySchema) — Ponytail Rung 2: single source
 * of truth. Re-inlining any literal would silently re-diverge the OpenAPI
 * registration from the runtime validation and from the canonical contract.
 *
 * The registered request bodies (PostSettlementRequest in settlements.ts,
 * ReconciliationSettleRequest in bank-accounts.ts) must keep referencing the
 * hoisted TaxBorneBy component ($ref) — asserted here against DB-less app
 * documents, the same artifact `bun run openapi:generate` feeds to the SPA
 * client codegen. The drafts payload schemas stay runtime-validation-only
 * (the registered PatchDraftRequest.payload is a generic record), so their
 * dedupe is pinned by source inspection plus the spec-neutrality assertion.
 */
describe("tax enums single source of truth (zf-hdz-47bcdd28)", () => {
  test("drafts.ts uses the canonical schemas; inline enums are gone", () => {
    const src = readSource(DRAFTS_SOURCE);
    // The canonical schemas are imported from the contracts package.
    expect(src).toContain("TaxPointSchema,");
    expect(src).toContain("TaxDeductibilitySchema,");
    expect(src).toContain("TaxBorneBySchema,");
    // Removed content is absent: do not reintroduce the inline re-implementations.
    expect(src, "inline tax enums were deleted; do not reintroduce them").not.toContain(
      TAX_POINT_ENUM,
    );
    expect(src).not.toContain(DEDUCTIBILITY_ENUM);
    expect(src).not.toContain(PAYEE_ENUM);
    // The five deduped field sites here keep their .optional() semantics.
    expect(countLiteral(src, "taxPoint: TaxPointSchema.optional()")).toBe(1);
    expect(countLiteral(src, "taxDeductibility: TaxDeductibilitySchema.optional()")).toBe(1);
    expect(countLiteral(src, "taxBorneBy: TaxBorneBySchema.optional()")).toBe(3);
  });

  test("settlements.ts routes its body-level taxBorneBy field through TaxBorneBySchema", () => {
    const src = readSource(SETTLEMENTS_SOURCE);
    expect(src).toContain("TaxBorneBySchema,");
    expect(src, "the inline payee enum was deleted; do not reintroduce it").not.toContain(
      PAYEE_ENUM,
    );
    // Body-level field only; the allocation-level field was hoisted to the
    // shared settlement-allocation.ts module (pinned below) by zf-hdz-8bc6a62c.
    expect(countLiteral(src, "taxBorneBy: TaxBorneBySchema.optional()")).toBe(1);
    // Kept adjacent structure: the body schema stays registered under its id.
    expect(src).toContain('.openapi("PostSettlementRequest")');
  });

  test("bank-accounts.ts routes its body-level taxBorneBy field through TaxBorneBySchema", () => {
    const src = readSource(BANK_ACCOUNTS_SOURCE);
    expect(src).toContain("TaxBorneBySchema,");
    expect(src, "the inline payee enum was deleted; do not reintroduce it").not.toContain(
      PAYEE_ENUM,
    );
    // Body-level field only; the allocation-level field was hoisted to the
    // shared settlement-allocation.ts module (pinned below) by zf-hdz-8bc6a62c.
    expect(countLiteral(src, "taxBorneBy: TaxBorneBySchema.optional()")).toBe(1);
    // Kept adjacent structure: the body schema stays registered under its id.
    expect(src).toContain('.openapi("ReconciliationSettleRequest")');
  });

  test("settlement-allocation.ts is the single source for the allocation taxBorneBy field", () => {
    const src = readSource(SETTLEMENT_ALLOCATION_SOURCE);
    // Canonical schema imported from the contracts package.
    expect(src).toContain('TaxBorneBySchema } from "@zeroerp/contracts"');
    expect(src, "the inline payee enum must not be re-inlined").not.toContain(PAYEE_ENUM);
    // The one allocation-level field site, still .optional().
    expect(countLiteral(src, "taxBorneBy: TaxBorneBySchema.optional()")).toBe(1);
    // Both settle request bodies reference the hoisted schema (no re-inline).
    expect(readSource(SETTLEMENTS_SOURCE)).toContain("SettlementAllocationRequestSchema,");
    expect(readSource(BANK_ACCOUNTS_SOURCE)).toContain("SettlementAllocationRequestSchema,");
  });

  test("contracts primitives keep the canonical definitions (single source)", () => {
    const src = readSource(PRIMITIVES_SOURCE);
    // Out-of-scope file untouched: the canonical enums + meta ids must survive
    // so every consumer (API routes, events, MCP tools) resolves one contract.
    expect(src).toContain('z.enum(["accrual", "cash"]).meta({ id: "TaxPoint" })');
    expect(src).toContain('.enum(["deductible", "non_deductible", "exempt"])');
    expect(src).toContain('.meta({ id: "TaxDeductibility" })');
    expect(src).toContain('.enum(["payee", "payer_one_time", "payer_recurring"])');
    expect(src).toContain('.meta({ id: "TaxBorneBy" })');
  });

  test("registered bodies reference the hoisted TaxBorneBy component (DB-less doc)", () => {
    const sSchemas = docSchemas(
      createSettlementRoutes(null).getOpenAPIDocument({
        openapi: "3.1.0",
        info: { title: "settlements", version: "1.0.0" },
      }),
    );
    const bSchemas = docSchemas(
      createBankAccountRoutes(null).getOpenAPIDocument({
        openapi: "3.1.0",
        info: { title: "bank-accounts", version: "1.0.0" },
      }),
    );
    // The hoisted component carries the canonical enum values.
    expect(sSchemas.TaxBorneBy).toEqual({
      type: "string",
      enum: ["payee", "payer_one_time", "payer_recurring"],
    });
    // PostSettlementRequest: body-level + allocation-level taxBorneBy.
    const psr = sSchemas.PostSettlementRequest;
    expect(psr?.properties?.taxBorneBy).toEqual(TAX_BORNE_BY_REF);
    expect(psr?.properties?.allocations?.items?.properties?.taxBorneBy).toEqual(TAX_BORNE_BY_REF);
    // ReconciliationSettleRequest: body-level + allocation-level taxBorneBy.
    const rsr = bSchemas.ReconciliationSettleRequest;
    expect(rsr?.properties?.taxBorneBy).toEqual(TAX_BORNE_BY_REF);
    expect(rsr?.properties?.allocations?.items?.properties?.taxBorneBy).toEqual(TAX_BORNE_BY_REF);
  });

  test("drafts PATCH payload stays spec-neutral (generic record, no tax fields)", () => {
    // The drafts payload schemas are runtime-validation-only; the registered
    // PatchDraftRequest.payload must stay a generic record so the dedupe does
    // not leak tax field structure into the OpenAPI document.
    const dSchemas = docSchemas(
      createDraftRoutes(null).getOpenAPIDocument({
        openapi: "3.1.0",
        info: { title: "drafts", version: "1.0.0" },
      }),
    );
    const payload = dSchemas.PatchDraftRequest?.properties?.payload;
    expect(payload?.properties).toBeUndefined();
    expect(payload?.$ref).toBeUndefined();
    // The drafts-only canonical enums must not appear in the registered doc.
    expect(dSchemas.TaxPoint).toBeUndefined();
    expect(dSchemas.TaxDeductibility).toBeUndefined();
  });

  test("out-of-scope consumer-side type unions remain untouched", () => {
    // Scope guard: the task covers only the zod re-implementations in the three
    // route files. The type-level string union in the SPA client API layer is
    // out of scope and must survive verbatim.
    const src = readSource(CLIENT_DOCUMENTS_API);
    expect(src).toContain('taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring";');
  });
});
