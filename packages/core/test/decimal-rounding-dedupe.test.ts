import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as decimalUtils from "../src/decimal-utils.ts";
import { toDec2 as toDec2FromIndex, toDec6 as toDec6FromIndex } from "../src/index.ts";

// Source-inspection regression guards for the 2/6-decimal HALF_UP rounding
// dedupe (Ponytail Rung 2/3). 22 `.toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
// .toFixed(2)` chains plus 2 `.toDecimalPlaces(6, ...).toFixed(6)` chains
// across 10 files re-implemented the single-source toDec2/toDec6 helpers from
// packages/core/src/decimal-utils.ts inline — the decimal-utils docblock warns
// that rounding-mode/scale drift between such sites silently diverges
// financial totals. The core index now re-exports both helpers so packages/
// runtime and apps/api consume the one source. These pins lock the deduped
// shape so the inline duplicates cannot silently creep back, and guard the
// out-of-scope pack/connector/stub files (dependency inversion: they depend
// only on contracts/decimal.js/zod and must NOT import @zeroerp/core).
const SRC = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const ORCH = SRC("../../../packages/runtime/src/procurement.orchestrator.ts");
const COCKPIT = SRC("../../../packages/runtime/src/close-cockpit.service.ts");
const BUDGETS = SRC("../src/modules/budgets-module.ts");
const REIMB = SRC("../src/modules/reimbursements-module.ts");
const PARSER = SRC("../src/statement-parser.ts");
const XML = SRC("../src/statement-parser-xml.ts");
const QUOT_SVC = SRC("../src/quotations.service.ts");
const QUOT_PDF = SRC("../../../apps/api/src/services/quotation-pdf.service.ts");
const STAT_PDF = SRC("../../../apps/api/src/services/statutory-pdf.service.ts");
const PROC_PDF = SRC("../../../apps/api/src/services/procurement-pdf.service.ts");
const BANK_RECON = SRC("../../../packages/runtime/src/bank-reconciliation.service.ts");
const MCP_GATEWAY = SRC("../../../packages/runtime/src/mcp-gateway.ts");
const PACK_TH = SRC("../../../packages/pack-th/src/tax-calculator.ts");
const PACK_GLOBAL = SRC("../../../packages/pack-global/src/tax-calculator.ts");
const WISE = SRC("../../../packages/connectors/src/wise.connector.ts");
const STUB = SRC("../../../tests/conformance/pack-minimal.stub.ts");

const countOf = (src: string, needle: string): number => src.split(needle).length - 1;

const CHAIN2 = ".toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)";
const CHAIN6 = ".toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6)";
// Implicit-default construction: new Decimal(dbValue).toFixed(2|6) relies on
// decimal.js's global default rounding (Decimal.rounding === 4, and no
// Decimal.set( call exists in the repo) instead of the explicit HALF_UP chain.
const IMPLICIT_FMT = /new\s+Decimal\([^)]*\)\s*\.toFixed\([26]\)/;
const countRegex = (src: string, re: RegExp): number =>
  (src.match(new RegExp(re.source, "g")) ?? []).length;

describe("2/6-decimal HALF_UP rounding dedupe guards (single source)", () => {
  test("core index re-exports toDec2/toDec6 as the same function refs (no reimplementation)", () => {
    expect(toDec2FromIndex).toBe(decimalUtils.toDec2);
    expect(toDec6FromIndex).toBe(decimalUtils.toDec6);
    expect(toDec2FromIndex("1.235")).toBe("1.24");
    expect(toDec6FromIndex("1.2345678")).toBe("1.234568");
  });

  test("the inline 2/6-place chains are gone from all 10 refactored files", () => {
    for (const [name, src] of [
      ["procurement.orchestrator", ORCH],
      ["close-cockpit", COCKPIT],
      ["budgets-module", BUDGETS],
      ["reimbursements-module", REIMB],
      ["statement-parser-xml", XML],
      ["quotation-pdf", QUOT_PDF],
      ["statutory-pdf", STAT_PDF],
      ["procurement-pdf", PROC_PDF],
    ] as const) {
      expect(countOf(src, CHAIN2), `${name} CHAIN2`).toBe(0);
    }
    expect(countOf(PARSER, CHAIN6), "statement-parser CHAIN6").toBe(0);
    expect(countOf(QUOT_SVC, CHAIN6), "quotations.service CHAIN6").toBe(0);
  });

  test("toDec2 is the single source at all 22 former chain sites", () => {
    expect(countOf(ORCH, "toDec2(")).toBe(2);
    expect(countOf(COCKPIT, "toDec2(")).toBe(7);
    expect(countOf(BUDGETS, "toDec2(")).toBe(2);
    expect(countOf(REIMB, "toDec2(")).toBe(3);
    expect(countOf(XML, "toDec2(")).toBe(2);
    expect(countOf(QUOT_PDF, "toDec2(")).toBe(7);
    expect(countOf(STAT_PDF, "toDec2(")).toBe(1);
    expect(countOf(PROC_PDF, "toDec2(")).toBe(7);
  });

  test("toDec6 is the single source at the 2 former 6-place chain sites", () => {
    expect(countOf(PARSER, "toDec6(")).toBe(1);
    // quotations.service.ts already used toDec6/toDec2 elsewhere (lines built
    // from quotation math); pin only the newly deduped effective-unit-price call.
    expect(countOf(QUOT_SVC, "toDec6(netAmountDec.div(qtyDec))")).toBe(1);
  });

  test("implicit-default new Decimal().toFixed(2|6) sites use toDec2/toDec6", () => {
    // Second wave: DB-value formatting that relied on decimal.js's implicit
    // global default rounding instead of the explicit HALF_UP chain. It is
    // behaviorally identical today (Decimal.rounding defaults to 4 = HALF_UP
    // and no Decimal.set( call exists in the repo) but sits one
    // global-default change away from the silent drift the decimal-utils
    // docblock warns about. These files must keep zero such constructions.
    for (const [name, src] of [
      ["procurement-pdf", PROC_PDF],
      ["quotation-pdf", QUOT_PDF],
      ["bank-reconciliation", BANK_RECON],
      ["mcp-gateway", MCP_GATEWAY],
    ] as const) {
      expect(countRegex(src, IMPLICIT_FMT), `${name} implicit construction`).toBe(0);
    }
    // bank-reconciliation: 4 direct DB-value sites + 2 signedAllocTx abs
    // variants + 1 tier-3 suggestion site; mcp-gateway: 1 six-place site.
    expect(countOf(BANK_RECON, "toDec2(")).toBe(7);
    expect(countOf(MCP_GATEWAY, "toDec6(")).toBe(1);
    // Canonical single-source behavior on the one input class where the helper
    // differs from the implicit path: negative sub-half-unit tails (|x| < 0.005
    // at 2 places) normalize to unsigned zero; bare toFixed keeps "-0.00".
    // Such tails cannot occur in 2/6-scale DB numeric columns.
    expect(toDec2FromIndex("-0.004")).toBe("0.00");
  });

  test("runtime/api files import the helpers from @zeroerp/core", () => {
    const coreImport = /import\s*{[^}]*\btoDec2\b[^}]*}\s*from\s*"@zeroerp\/core"/;
    for (const src of [ORCH, COCKPIT, QUOT_PDF, STAT_PDF, PROC_PDF, BANK_RECON]) {
      expect(coreImport.test(src)).toBe(true);
    }
    const coreImport6 = /import\s*{[^}]*\btoDec6\b[^}]*}\s*from\s*"@zeroerp\/core"/;
    expect(coreImport6.test(MCP_GATEWAY)).toBe(true);
  });

  test("core files import the helpers from the relative decimal-utils module", () => {
    const relImport = /import\s*{[^}]*\btoDec[26]\b[^}]*}\s*from\s*"\.\.?\/decimal-utils\.ts"/;
    for (const src of [BUDGETS, REIMB, PARSER, XML, QUOT_SVC]) {
      expect(relImport.test(src)).toBe(true);
    }
  });

  test("out-of-scope: packs/connectors/stub keep inline chains and never import @zeroerp/core", () => {
    // Dependency inversion guard: pack-th/pack-global/wise.connector depend
    // only on contracts/decimal.js/zod — importing @zeroerp/core here would
    // invert the dependency graph (depcruise forbids it).
    for (const [name, src] of [
      ["pack-th/tax-calculator", PACK_TH],
      ["pack-global/tax-calculator", PACK_GLOBAL],
      ["wise.connector", WISE],
      ["pack-minimal.stub", STUB],
    ] as const) {
      expect(src.includes("@zeroerp/core"), name).toBe(false);
    }
    // The conformance stub keeps its own test-local rounding shape.
    expect(countOf(STUB, "toDecimalPlaces")).toBeGreaterThan(0);
  });
});
