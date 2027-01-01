import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PAYROLL_MODULE_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "modules",
  "payroll-module.ts",
);

const CORE_FIELDS_CONST = "const CompensationCoreFields = {";
const CORE_FIELDS_SPREAD = "...CompensationCoreFields,";
// The two byte-identical field definitions that used to be inlined in BOTH
// PayrollCompensationSchema and CreateCompensationInputSchema.
const PVD_DEFAULT_FIELD = 'pvdEmployerRate: RateDecimalSchema.default("0.00"),';
const SSO_SECTION_DEFAULT_FIELD = 'ssoSection: z.enum(["33", "none"]).default("33"),';
// PatchCompensationInputSchema keeps all-optional semantics (no defaults,
// no userId) — out of scope for the shared base, must survive verbatim.
// Pins are patch-schema-unique fields (currency/annualAllowances optional
// variants also occur in other schemas, so they are not pinned here).
const PATCH_OPTIONAL_FIELDS = [
  "baseSalaryMonthly: NonNegativeDecimalSchema.optional(),",
  "taxId13: ThaiTaxId13FieldSchema.optional(),",
  "ssoEnrolled: z.boolean().optional(),",
  'ssoSection: z.enum(["33", "none"]).optional(),',
  "pvdEmployeeRate: RateDecimalSchema.optional(),",
  "pvdEmployerRate: RateDecimalSchema.optional(),",
  "isActive: z.boolean().optional(),",
];

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-e9b90dd4: the canonical compensation field set
 * (userId, baseSalaryMonthly, currency, taxId13, ssoEnrolled, ssoSection,
 * pvdEmployeeRate, pvdEmployerRate) was defined byte-identically twice in
 * payroll-module.ts — PayrollCompensationSchema (stored record) and
 * CreateCompensationInputSchema (create input) — while
 * PatchCompensationInputSchema repeats an all-optional variant. Adding a
 * compensation attribute required lockstep edits across schemas: a drift
 * hazard for statutory payroll fields (taxId13, SSO, PVD).
 *
 * The 8 leading fields now live in one file-local const,
 * CompensationCoreFields, spread into both schemas; field order is preserved
 * (core fields, then annualAllowances, then isActive) so parsed-output key
 * order and zod error ordering are unchanged. PatchCompensationInputSchema
 * intentionally keeps its all-optional shape (no defaults, no userId) and
 * must not be forced onto the shared base. Field-level runtime assertions
 * (defaults + key order + produced-record round-trip) live in
 * packages/core/test/payroll.test.ts.
 */
describe("compensation field set single source of truth (zf-hdz-e9b90dd4)", () => {
  test("payroll module defines the shared core-fields const exactly once", () => {
    const src = readSource(PAYROLL_MODULE_SOURCE);
    expect(countLiteral(src, CORE_FIELDS_CONST)).toBe(1);
    // The stored schema stays exported with the same name (public contract).
    expect(src).toContain("export const PayrollCompensationSchema = z.object({");
  });

  test("both stored + create-input schemas spread the shared const; inline copies are gone", () => {
    const src = readSource(PAYROLL_MODULE_SOURCE);
    // Exactly two spread sites: PayrollCompensationSchema and
    // CreateCompensationInputSchema.
    expect(countLiteral(src, CORE_FIELDS_SPREAD)).toBe(2);
    // Removed content is absent: do not reintroduce the inline duplicates.
    expect(countLiteral(src, PVD_DEFAULT_FIELD)).toBe(1);
    expect(countLiteral(src, SSO_SECTION_DEFAULT_FIELD)).toBe(1);
  });

  test("out-of-scope patch schema keeps its all-optional semantics untouched", () => {
    // Scope guard: PatchCompensationInputSchema has no defaults and no
    // userId, so it cannot share CompensationCoreFields without changing
    // behavior; its optional variants must survive verbatim.
    const src = readSource(PAYROLL_MODULE_SOURCE);
    for (const field of PATCH_OPTIONAL_FIELDS) {
      expect(countLiteral(src, field), `patch optional field must survive: ${field}`).toBe(1);
    }
  });
});
