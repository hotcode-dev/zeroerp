import { en, type I18nDict } from "./en.ts";
import { th } from "./th.ts";

export type Locale = "en" | "th";
export type ViewMode = "founder" | "cpa" | "employee";

export function getDictionary(locale: Locale): I18nDict {
  return locale === "th" ? th : en;
}

export function translateCode(t: I18nDict, raw: string): string {
  const key = raw.trim().toLowerCase() as keyof I18nDict["statuses"];
  if (key in t.statuses) {
    return t.statuses[key];
  }
  return raw.replaceAll("_", " ");
}
