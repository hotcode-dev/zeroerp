import { type CoaSeedPlan, GLOBAL_COA_TEMPLATE } from "@zeroerp/contracts/server";

/**
 * IFRS / US GAAP global Chart of Accounts covering all 22 `SystemAccountRole` bindings.
 * VAT accounts are marked `inactiveInNonVat: true`; `AccountService.seedCoa()` keeps
 * `VAT_OUTPUT` (2200 Sales Tax / Output VAT Payable) active for `sales_tax` entities.
 *
 * Thin wrapper over the shared `GLOBAL_COA_TEMPLATE` constant in `@zeroerp/contracts` —
 * the single source of truth also used by `@zeroerp/db` bootstrap/seed, so the
 * production and bootstrap seeding paths can never diverge.
 */
export function buildGlobalCoaTemplate(): CoaSeedPlan {
  return GLOBAL_COA_TEMPLATE;
}
