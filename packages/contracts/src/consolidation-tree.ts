import { GLOBAL_COA_TEMPLATE, THAI_COA_TEMPLATE } from "./coa-templates.ts";
import type { CoaSeedAccount, CoaSeedPlan } from "./localization.ts";
import type { SystemAccountRole } from "./primitives.ts";

/**
 * Shared consolidation account tree — multi-entity consolidation Increment 3.
 *
 * Canonical group-level nodes onto which every localization pack's Chart of
 * Accounts is mapped, so entities on different packs (e.g. Thai + Global)
 * consolidate into one trial balance / P&L / balance sheet with no manual
 * re-coding. Pure data — no financial math — mirroring the `coa-templates.ts`
 * single-source-of-truth pattern: the tree and the per-pack maps are derived
 * at module load from `THAI_COA_TEMPLATE` / `GLOBAL_COA_TEMPLATE`, so they can
 * never drift from the seeding templates.
 *
 * Anchor rule (role-first, explicit-code-second, identity-last — evidence-based;
 * pinned by tests/conformance/consolidation-account-tree.test.ts): accounts
 * carrying a `systemRole` anchor by role onto the Global template account with
 * the same role, because code-first would misclassify both same-code
 * collisions — Thai 3100 "Owner / Share Capital" (OWNER_EQUITY) vs Global 3100
 * "Retained Earnings" (RETAINED_EARNINGS), and Thai 5100 "Cost of Services &
 * Software" vs Global 5100 "Operating Expenses". Roleless accounts resolve via
 * the explicit remap table below; anything unlisted falls back to identity
 * (the six Thai-only codes 2160/2165/2166/5240/5245/5246 become their own tree
 * nodes; Global's roleless 4000/5000/5100 are already tree nodes).
 */
export const CONSOLIDATION_TREE_ID = "group-coa-v1";

export interface ConsolidationAccountNode {
  code: string;
  nameEn: string;
  accountType: CoaSeedAccount["accountType"];
  normalBalance: CoaSeedAccount["normalBalance"];
}

/**
 * Explicit code-level anchors for roleless accounts. Every remap preserves
 * accountType + normalBalance (no P&L / balance-sheet reclassification):
 * 4100/4200 (Thai revenue) → 4000 (Global operating revenue);
 * 5100 (Thai cost of services) → 5000 (Global cost of goods & services);
 * 5210 (Thai operating expenses) → 5100 (Global operating expenses).
 */
const EXPLICIT_ACCOUNT_ANCHORS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "pack.th": {
    "4100": "4000",
    "4200": "4000",
    "5100": "5000",
    "5210": "5100",
  },
};

function buildPackAccountMap(
  packId: string,
  template: CoaSeedPlan,
): Readonly<Record<string, string>> {
  const globalCodeByRole = new Map<SystemAccountRole, string>();
  for (const account of GLOBAL_COA_TEMPLATE.accounts) {
    if (account.systemRole) globalCodeByRole.set(account.systemRole, account.code);
  }
  const explicit = EXPLICIT_ACCOUNT_ANCHORS[packId] ?? {};
  const map: Record<string, string> = {};
  for (const account of template.accounts) {
    map[account.code] =
      (account.systemRole ? globalCodeByRole.get(account.systemRole) : undefined) ??
      explicit[account.code] ??
      account.code;
  }
  return map;
}

/** Per-pack source account code → consolidation tree node code. Total for every code of the two built-in templates. */
export const CONSOLIDATION_PACK_ACCOUNT_MAP: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "pack.th": buildPackAccountMap("pack.th", THAI_COA_TEMPLATE),
  "pack.global": buildPackAccountMap("pack.global", GLOBAL_COA_TEMPLATE),
};

// Node metadata: the Global code space is canonical (it wins shared codes such
// as 3100/5100); Thai-only codes come from the Thai template.
const nodeSourceByCode = new Map<string, CoaSeedAccount>();
for (const account of [...GLOBAL_COA_TEMPLATE.accounts, ...THAI_COA_TEMPLATE.accounts]) {
  if (!nodeSourceByCode.has(account.code)) nodeSourceByCode.set(account.code, account);
}

// Tree = union of every mapped target code across both packs.
const treeCodes = new Set<string>();
for (const packMap of Object.values(CONSOLIDATION_PACK_ACCOUNT_MAP)) {
  for (const targetCode of Object.values(packMap)) treeCodes.add(targetCode);
}

/** Canonical group-level nodes, code-ASC (the consolidated trial-balance row order). */
export const CONSOLIDATION_ACCOUNT_TREE: readonly ConsolidationAccountNode[] = [...treeCodes]
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  .map((code) => {
    const source = nodeSourceByCode.get(code)!;
    return {
      code: source.code,
      nameEn: source.nameEn,
      accountType: source.accountType,
      normalBalance: source.normalBalance,
    };
  });
