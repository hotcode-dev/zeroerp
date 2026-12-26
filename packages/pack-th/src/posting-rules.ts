import type { JournalEntryPlan, OpsDomainEvent } from "@zeroerp/contracts";
import {
  buildPostingPlanEngine,
  type LockedFxMap,
  type SystemAccountMap,
} from "@zeroerp/contracts/server";

/**
 * Pure deterministic `buildPostingPlan(event, accounts, fx)` for `@zeroerp/pack-th`.
 * Zero I/O — executes strictly in memory inside the posting transaction.
 *
 * Thin wrapper over the shared engine in `@zeroerp/contracts/server`. The Thai
 * policy defers output VAT for any cash-timing line (no regime gate), absorbs
 * purchase-bill tax only when every line is explicitly non-deductible, and lets
 * `EntryReversed` fall through to the generic unsupported-event error.
 */
export function buildThaiPostingPlan(
  event: OpsDomainEvent,
  accounts: SystemAccountMap,
  fx: LockedFxMap,
): JournalEntryPlan {
  return buildPostingPlanEngine(event, accounts, fx, {
    sourceModule: "pack.th",
  });
}
