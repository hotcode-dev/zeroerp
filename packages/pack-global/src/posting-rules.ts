import type { JournalEntryPlan, OpsDomainEvent } from "@zeroerp/contracts";
import {
  buildPostingPlanEngine,
  type LockedFxMap,
  type SystemAccountMap,
} from "@zeroerp/contracts/server";

/**
 * Pure deterministic `buildPostingPlan(event, accounts, fx)` for `@zeroerp/pack-global`.
 * Supports IFRS / US GAAP posting across `non_vat`, `sales_tax`, and `vat_registered` regimes.
 * Zero I/O — executes strictly in memory inside the posting transaction.
 *
 * Thin wrapper over the shared engine in `@zeroerp/contracts/server`. The global
 * policy regime-gates deferred output VAT, treats the `sales_tax` regime as
 * non-deductible on purchase bills, and guards `EntryReversed` with a dedicated error.
 */
export function buildGlobalPostingPlan(
  event: OpsDomainEvent,
  accounts: SystemAccountMap,
  fx: LockedFxMap,
): JournalEntryPlan {
  return buildPostingPlanEngine(event, accounts, fx, {
    sourceModule: "pack.global",
    gateDeferredOutputByTaxRegime: true,
    treatSalesTaxRegimeAsNonDeductible: true,
    entryReversedErrorMessage:
      "EntryReversed is executed directly via LedgerPostingService.reverseEntry()",
  });
}
