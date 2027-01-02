import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reimbursementsModule } from "../../packages/core/src/modules/reimbursements-module.ts";
import {
  getThaiPayrollTaxTable,
  THAI_PAYROLL_TAX_TABLES,
} from "../../packages/core/src/modules/thai-payroll-calc.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const THAI_PAYROLL_CALC_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "modules",
  "thai-payroll-calc.ts",
);
const REIMBURSEMENTS_MODULE_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "modules",
  "reimbursements-module.ts",
);

// Site 1: the 12 scalar statutory fields shared byte-identically by the 2025
// and 2026 THAI_PAYROLL_TAX_TABLES entries (pitBrackets is pinned separately:
// both years intentionally reference the same THAI_2026_PIT_BRACKETS array —
// existing domain-data behavior, out of dedupe scope).
const EXPECTED_STATUTORY_FIELDS = {
  ssoFloor: "1650.00",
  ssoCeiling: "15000.00",
  ssoRate: "0.05",
  ssoAnnualAllowanceCap: "9000.00",
  maxExpenseDeduction: "100000.00",
  personalAllowance: "60000.00",
  spouseAllowanceCap: "60000.00",
  childAllowancePerChild: "30000.00",
  parentAllowanceCap: "120000.00",
  lifeInsuranceCap: "100000.00",
  pvdAnnualAllowanceCap: "500000.00",
  pvdGrossRatioCap: "0.15",
} as const;

// Site 2: the canonical my-claims column order (queue table inserts
// claimantName after expenseDate).
const EXPECTED_CLAIM_COLUMNS = [
  { key: "expenseDate", labelEn: "Date", labelLocal: "วันที่", format: "date" },
  { key: "category", labelEn: "Category", labelLocal: "หมวดหมู่", format: "text" },
  { key: "description", labelEn: "Description", labelLocal: "รายละเอียด", format: "text" },
  {
    key: "amountTx",
    labelEn: "Amount",
    labelLocal: "จำนวนเงิน",
    format: "currency",
    currencyKey: "currency",
    align: "right",
  },
  { key: "status", labelEn: "Status", labelLocal: "สถานะ", format: "badge" },
];
const EXPECTED_CLAIMANT_COLUMN = {
  key: "claimantName",
  labelEn: "Employee",
  labelLocal: "พนักงาน",
  format: "text",
};

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-d92e5200: three verified duplicate-logic sites in
 * packages/core/src/modules were single-sourced (Ponytail Rung 2):
 *
 * 1. THAI_PAYROLL_TAX_TABLES 2025/2026 entries repeated the same 13 statutory
 *    fields; they now spread one THAI_PAYROLL_BASE (year entries keep their
 *    taxYear override so future years can diverge per field). The 2025 entry
 *    referencing THAI_2026_PIT_BRACKETS is existing behavior and must not
 *    change — both years share the same bracket array reference.
 * 2. The my-claims and reimbursements-queue table configs repeated 5 identical
 *    column definitions; they now reference one set of CLAIM_*_COLUMN consts
 *    (the queue-only claimantName column stays inline in the queue table).
 * 3. The approve/reject handlers repeated a byte-identical ctx.storage.put
 *    block; it is now one file-local putClaimUpdate helper. The other
 *    ctx.storage.put call sites (POST /my-claims create) keep their own
 *    differing shapes and must survive untouched.
 *
 * All changes are behavior-preserving: statutory values, column order/labels,
 * and stored record shapes are pinned field-level below.
 */
describe("thai payroll tax tables + claim columns/put single source (zf-hdz-d92e5200)", () => {
  test("site 1: THAI_PAYROLL_BASE is defined once and both year entries spread it", () => {
    const src = readSource(THAI_PAYROLL_CALC_SOURCE);
    expect(
      countLiteral(src, 'const THAI_PAYROLL_BASE: Omit<ThaiPayrollTaxTable, "taxYear"> = {'),
    ).toBe(1);
    // The exported year-keyed Record keeps its public shape.
    expect(countLiteral(src, "export const THAI_PAYROLL_TAX_TABLES")).toBe(1);
    expect(countLiteral(src, "{ taxYear: 2025, ...THAI_PAYROLL_BASE }")).toBe(1);
    expect(countLiteral(src, "{ taxYear: 2026, ...THAI_PAYROLL_BASE }")).toBe(1);
    // The inlined per-year duplicates are gone: each statutory field literal
    // survives exactly once (in the base), and the bracket reference is held
    // once by the base (2025 keeps the 2026 brackets — existing behavior).
    expect(countLiteral(src, 'ssoAnnualAllowanceCap: "9000.00"')).toBe(1);
    expect(countLiteral(src, "pitBrackets: THAI_2026_PIT_BRACKETS")).toBe(1);
  });

  test("site 1 runtime: both tax years keep every statutory value and bracket reference", () => {
    const table2025 = THAI_PAYROLL_TAX_TABLES[2025]!;
    const table2026 = THAI_PAYROLL_TAX_TABLES[2026]!;
    for (const [year, table] of [
      [2025, table2025],
      [2026, table2026],
    ] as const) {
      expect(table.taxYear).toBe(year);
      for (const [field, value] of Object.entries(EXPECTED_STATUTORY_FIELDS)) {
        expect(
          (table as unknown as Record<string, unknown>)[field],
          `${year}.${field} must keep its statutory value`,
        ).toBe(value);
      }
    }
    // Existing behavior: both years reference the SAME bracket array
    // (THAI_2026_PIT_BRACKETS) — identity, not just deep equality.
    expect(table2025.pitBrackets).toBe(table2026.pitBrackets);
    expect(table2025.pitBrackets).toHaveLength(8);
    expect(table2025.pitBrackets[0]).toEqual({ upTo: "150000.00", rate: "0.00" });
    expect(table2025.pitBrackets.at(-1)).toEqual({ upTo: null, rate: "0.35" });
    // Fallback lookup semantics are unchanged.
    expect(getThaiPayrollTaxTable(2025)).toBe(table2025);
    expect(getThaiPayrollTaxTable(2026)).toBe(table2026);
    expect(getThaiPayrollTaxTable(2024)).toBe(table2026);
  });

  test("site 2: shared column consts are defined once and referenced by both tables", () => {
    const src = readSource(REIMBURSEMENTS_MODULE_SOURCE);
    for (const name of [
      "CLAIM_DATE_COLUMN",
      "CLAIM_CATEGORY_COLUMN",
      "CLAIM_DESCRIPTION_COLUMN",
      "CLAIM_AMOUNT_COLUMN",
      "CLAIM_STATUS_COLUMN",
    ]) {
      expect(countLiteral(src, `const ${name}: ClaimTableColumn = {`)).toBe(1);
      // 1 definition + 2 table references.
      expect(countLiteral(src, name)).toBe(3);
    }
    // The inlined per-table duplicates are gone.
    expect(countLiteral(src, 'key: "expenseDate"')).toBe(1);
    expect(countLiteral(src, 'key: "amountTx"')).toBe(1);
    expect(countLiteral(src, 'key: "status"')).toBe(1);
    // The queue-only claimantName column and both table ids survive.
    expect(countLiteral(src, 'key: "claimantName"')).toBe(1);
    expect(countLiteral(src, 'id: "my-claims-table"')).toBe(1);
    expect(countLiteral(src, 'id: "reimbursements-queue-table"')).toBe(1);
  });

  test("site 2 runtime: parsed screen configs keep the exact column order and values", () => {
    const tables = new Map<string, { columns: unknown[] }>();
    for (const screen of reimbursementsModule.ui?.tier1Schemas ?? []) {
      for (const block of screen.blocks) {
        if (block.type === "table") {
          tables.set(block.id, block as unknown as { columns: unknown[] });
        }
      }
    }
    const myClaims = tables.get("my-claims-table");
    const queue = tables.get("reimbursements-queue-table");
    expect(myClaims?.columns).toEqual(EXPECTED_CLAIM_COLUMNS);
    expect(queue?.columns).toEqual([
      EXPECTED_CLAIM_COLUMNS[0],
      EXPECTED_CLAIMANT_COLUMN,
      ...EXPECTED_CLAIM_COLUMNS.slice(1),
    ]);
  });

  test("site 3: putClaimUpdate is defined once and both decision handlers route through it", () => {
    const src = readSource(REIMBURSEMENTS_MODULE_SOURCE);
    expect(countLiteral(src, "const putClaimUpdate = (")).toBe(1);
    // approve + reject handlers = 2 call sites.
    expect(countLiteral(src, "await putClaimUpdate(existingRow, nextData)")).toBe(2);
    // The byte-identical inlined put payload now exists only inside the helper.
    expect(countLiteral(src, "recordId: existingRow.id")).toBe(1);
    // 2 remaining ctx.storage.put sites: the helper + the out-of-scope
    // POST /my-claims create (uniqueKey-style sortKey, must survive verbatim).
    expect(countLiteral(src, "ctx.storage.put({")).toBe(2);
    // The create site keeps its template-literal sortKey; the helper keeps
    // the conditional sortKey pass-through.
    expect(countLiteral(src, "sortKey: `")).toBe(1);
    expect(countLiteral(src, "sortKey: existingRow.sortKey }")).toBe(1);
  });
});
