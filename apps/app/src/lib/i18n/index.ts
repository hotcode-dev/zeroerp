import { en } from "./en.ts";
import { th } from "./th.ts";

export type Locale = "en" | "th";
export type ViewMode = "founder" | "cpa";

export function getDictionary(locale: Locale) {
  return locale === "th" ? th : en;
}
