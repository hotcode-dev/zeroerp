import type { DecimalString } from "@zeroerp/contracts";
import Decimal from "decimal.js";

export function toDec6(val: Decimal.Value): DecimalString {
  return new Decimal(val).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6);
}

export function toDec2(val: Decimal.Value): DecimalString {
  return new Decimal(val).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/**
 * Single source (Ponytail Rung 2) for the functional-currency base amount of a
 * posted commercial document: transaction-currency grand total × FX rate,
 * rounded HALF_UP to the entity's functional-currency scale. The byte-identical
 * Decimal chain was inlined 3x — the approve-draft and Edit & Correct
 * replacement writes (packages/runtime posting orchestrator) and the
 * credit-note route (apps/api) — so a rounding-mode/scale drift between sites
 * would silently diverge functional-currency totals between the draft-post and
 * credit-note paths. Pure: no DB access, no side effects.
 */
export function computeFunctionalBase(
  grandTotalTx: string,
  fxRate: string | number,
  scale: number,
): DecimalString {
  return new Decimal(grandTotalTx)
    .mul(fxRate)
    .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP)
    .toFixed(scale);
}
