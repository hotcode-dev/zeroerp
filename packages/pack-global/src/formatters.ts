import type { DecimalString, FiscalDate } from "@zeroerp/contracts";
import Decimal from "decimal.js";

export function formatGlobalLegalDate(date: FiscalDate, locale: string): string {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat(locale || "en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    timeZone: "UTC",
  }).format(dt);
}

export function formatGlobalAmountInWords(
  amount: DecimalString,
  currency: string,
  _locale: string,
): string {
  const dec = new Decimal(amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return `${currency.toUpperCase()} ${dec.toFixed(2)}`;
}
