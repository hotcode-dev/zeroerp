import { describe, expect, test } from "bun:test";
import { SystemAccountRoleSchema } from "@zeroerp/contracts";
import {
  CONSOLIDATION_ACCOUNT_TREE,
  CONSOLIDATION_PACK_ACCOUNT_MAP,
  CONSOLIDATION_TREE_ID,
  GLOBAL_COA_TEMPLATE,
  THAI_COA_TEMPLATE,
} from "@zeroerp/contracts/server";

/**
 * Guard for task zf-hdz-cf3499b4 (Increment 3): the shared consolidation
 * account tree and the per-pack maps must stay derived from the frozen COA
 * templates (`coa-templates.ts`) and keep the collision-safe anchor rule —
 * role-first, explicit-code-second, identity-last.
 *
 * Code-first mapping would misclassify both same-code collisions:
 * Thai 3100 "Owner / Share Capital" (OWNER_EQUITY) vs Global 3100 "Retained
 * Earnings" (RETAINED_EARNINGS), and Thai 5100 "Cost of Services & Software"
 * vs Global 5100 "Operating Expenses". The pins below make any regression
 * (including a "helpful" reversion to code-first) fail loudly.
 */

const TH_MAP = CONSOLIDATION_PACK_ACCOUNT_MAP["pack.th"]!;
const GLOBAL_MAP = CONSOLIDATION_PACK_ACCOUNT_MAP["pack.global"]!;
const treeCodes = new Set(CONSOLIDATION_ACCOUNT_TREE.map((n) => n.code));

describe("Consolidation account tree: single source of truth + collision-safe anchors", () => {
  test("tree id is the pinned versioned constant disclosed in the API response", () => {
    expect(CONSOLIDATION_TREE_ID).toBe("group-coa-v1");
  });

  test("tree = 25 Global codes + 6 Thai-only codes = 31 nodes, code-ASC, unique", () => {
    expect(CONSOLIDATION_ACCOUNT_TREE).toHaveLength(31);
    const codes = CONSOLIDATION_ACCOUNT_TREE.map((n) => n.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual([...codes].sort());
    // Every Global template code is a node; the six Thai-only codes are too.
    for (const account of GLOBAL_COA_TEMPLATE.accounts) {
      expect(treeCodes.has(account.code)).toBe(true);
    }
    for (const code of ["2160", "2165", "2166", "5240", "5245", "5246"]) {
      expect(treeCodes.has(code)).toBe(true);
    }
  });

  test("node metadata is canonical: Global code space wins shared codes, Thai-only from the Thai template", () => {
    const globalByCode = new Map(GLOBAL_COA_TEMPLATE.accounts.map((a) => [a.code, a]));
    const thaiByCode = new Map(THAI_COA_TEMPLATE.accounts.map((a) => [a.code, a]));
    for (const node of CONSOLIDATION_ACCOUNT_TREE) {
      const source = globalByCode.get(node.code) ?? thaiByCode.get(node.code)!;
      expect(node.nameEn).toBe(source.nameEn);
      expect(node.accountType).toBe(source.accountType);
      expect(node.normalBalance).toBe(source.normalBalance);
    }
    // Collision pins: tree 3100 is Global's RETAINED_EARNINGS node, tree 5100
    // is Global's Operating Expenses node — never the Thai same-code account.
    expect(CONSOLIDATION_ACCOUNT_TREE.find((n) => n.code === "3100")!.nameEn).toBe(
      "Retained Earnings",
    );
    expect(CONSOLIDATION_ACCOUNT_TREE.find((n) => n.code === "5100")!.nameEn).toBe(
      "Operating Expenses",
    );
  });

  test("pack maps are total over the templates: 32 Thai + 25 Global entries, every target is a tree node", () => {
    expect(Object.keys(TH_MAP)).toHaveLength(32);
    expect(Object.keys(GLOBAL_MAP)).toHaveLength(25);
    for (const account of THAI_COA_TEMPLATE.accounts) {
      expect(TH_MAP[account.code]).toBeDefined();
      expect(treeCodes.has(TH_MAP[account.code]!)).toBe(true);
    }
    for (const account of GLOBAL_COA_TEMPLATE.accounts) {
      expect(GLOBAL_MAP[account.code]).toBeDefined();
      expect(treeCodes.has(GLOBAL_MAP[account.code]!)).toBe(true);
    }
  });

  test("role-first anchors: every role-bearing account maps onto the same-role Global account; all 22 roles covered", () => {
    const globalCodeByRole = new Map(
      GLOBAL_COA_TEMPLATE.accounts.filter((a) => a.systemRole).map((a) => [a.systemRole!, a.code]),
    );
    expect(globalCodeByRole.size).toBe(SystemAccountRoleSchema.options.length);
    for (const plan of [THAI_COA_TEMPLATE, GLOBAL_COA_TEMPLATE]) {
      const map = plan === THAI_COA_TEMPLATE ? TH_MAP : GLOBAL_MAP;
      for (const account of plan.accounts) {
        if (!account.systemRole) continue;
        expect(map[account.code]).toBe(globalCodeByRole.get(account.systemRole));
      }
    }
    // Collision pins (code-first would fail these):
    expect(TH_MAP["3100"]).toBe("3000"); // Thai OWNER_EQUITY → Global 3000, NOT Global 3100
    expect(GLOBAL_MAP["3100"]).toBe("3100"); // Global RETAINED_EARNINGS identity via role
  });

  test("explicit remaps preserve accountType + normalBalance (no P&L / balance-sheet reclassification)", () => {
    const thaiByCode = new Map(THAI_COA_TEMPLATE.accounts.map((a) => [a.code, a]));
    const nodeByCode = new Map(CONSOLIDATION_ACCOUNT_TREE.map((n) => [n.code, n]));
    const remaps: Array<[string, string]> = [
      ["4100", "4000"],
      ["4200", "4000"],
      ["5100", "5000"],
      ["5210", "5100"],
    ];
    for (const [sourceCode, targetCode] of remaps) {
      expect(TH_MAP[sourceCode]).toBe(targetCode);
      const source = thaiByCode.get(sourceCode)!;
      const target = nodeByCode.get(targetCode)!;
      expect(target.accountType).toBe(source.accountType);
      expect(target.normalBalance).toBe(source.normalBalance);
    }
    // Collision pin: Thai 5100 (Cost of Services) → 5000, NOT the same-code
    // Global 5100 (Operating Expenses); Thai 5210 takes 5100 explicitly.
  });

  test("identity fallback: Thai-only codes map to themselves and are absent from the Global template; Global roleless codes are identity", () => {
    const globalCodes = new Set(GLOBAL_COA_TEMPLATE.accounts.map((a) => a.code));
    for (const code of ["2160", "2165", "2166", "5240", "5245", "5246"]) {
      expect(TH_MAP[code]).toBe(code);
      expect(globalCodes.has(code)).toBe(false);
    }
    for (const code of ["4000", "5000", "5100"]) {
      expect(GLOBAL_MAP[code]).toBe(code);
    }
  });
});
