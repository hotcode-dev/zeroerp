import { type CoaSeedPlan, THAI_COA_TEMPLATE } from "@zeroerp/contracts/server";

/**
 * Thai TFAC / NPAEs Chart of Accounts seed with bilingual labels (`nameEn`, `nameLocal`)
 * and all 22 `SystemAccountRole` bindings (VAT accounts start inactive in Non-VAT mode).
 *
 * Thin wrapper over the shared `THAI_COA_TEMPLATE` constant in `@zeroerp/contracts` —
 * the single source of truth also used by `@zeroerp/db` bootstrap/seed, so the
 * production and bootstrap seeding paths can never diverge.
 */
export function buildThaiCoaTemplate(): CoaSeedPlan {
  return THAI_COA_TEMPLATE;
}
