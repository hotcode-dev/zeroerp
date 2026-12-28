import type { DecimalString } from "@zeroerp/contracts";
import Decimal from "decimal.js";

export function toDec6(val: Decimal.Value): DecimalString {
  return new Decimal(val).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6);
}

export function toDec2(val: Decimal.Value): DecimalString {
  return new Decimal(val).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}
