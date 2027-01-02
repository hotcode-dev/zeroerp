import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { StructuredLedgerApiError } from "./api/client.ts";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Error-message extraction for catch blocks: returns `err.message` when the
 * thrown value is an Error, otherwise the provided fallback string.
 */
export function errMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/**
 * Catch-block display-string mapping for API errors, single-sourced for all
 * apps/app sites: structured ledger errors render as
 * `${userMessage} ${recoveryHint}` (the client-side contract with the API's
 * StructuredLedgerError shape — change the format here only); everything
 * else delegates to errMessage (Error.message, or the provided fallback).
 */
export function structuredApiErrorMessage(err: unknown, fallback: string): string {
  return err instanceof StructuredLedgerApiError
    ? `${err.structured.userMessage} ${err.structured.recoveryHint}`
    : errMessage(err, fallback);
}

/**
 * Pure membership toggle: returns a new array with `item` removed if present,
 * otherwise appended. Never mutates the input list.
 */
export function toggleInList<T>(list: readonly T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/**
 * Pure string-based monetary display formatter (inserts thousands separators without float math).
 */
export function formatMoneyDisplay(value: string): string {
  const trimmed = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return value;
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = "0", decPart] = unsigned.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const formatted = decPart !== undefined ? `${grouped}.${decPart}` : grouped;
  return negative ? `-${formatted}` : formatted;
}

const DECIMAL_SCALE = 6;
const DECIMAL_SCALE_FACTOR = 10n ** BigInt(DECIMAL_SCALE);

/**
 * Parses a non-negative decimal string (up to 6 decimal places) into fixed-point BigInt micro-units.
 * Returns null if the string is invalid. Empty/whitespace strings parse as 0n.
 */
export function parseDecimalUnits(value: string): bigint | null {
  const trimmed = value.trim();
  if (!trimmed) return 0n;
  if (!/^\d+(?:\.\d{1,6})?$/.test(trimmed)) return null;
  const [intPart = "0", decPart = ""] = trimmed.split(".");
  const paddedDec = decPart.padEnd(DECIMAL_SCALE, "0");
  return BigInt(intPart) * DECIMAL_SCALE_FACTOR + BigInt(paddedDec);
}

/**
 * Formats fixed-point BigInt micro-units back to a plain decimal string (min 2 decimal places).
 */
export function formatDecimalUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / DECIMAL_SCALE_FACTOR;
  const fracRaw = (abs % DECIMAL_SCALE_FACTOR).toString().padStart(DECIMAL_SCALE, "0");
  const fracTrimmed = fracRaw.replace(/0+$/, "");
  const fracPart = fracTrimmed.length >= 2 ? fracTrimmed : fracRaw.slice(0, 2);
  return `${negative ? "-" : ""}${intPart.toString()}.${fracPart}`;
}

// biome-ignore lint/suspicious/noExplicitAny: standard shadcn-svelte helper type
export type WithoutChild<T> = T extends { child?: any } ? Omit<T, "child"> : T;
// biome-ignore lint/suspicious/noExplicitAny: standard shadcn-svelte helper type
export type WithoutChildren<T> = T extends { children?: any } ? Omit<T, "children"> : T;
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;
export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & { ref?: U | null };
