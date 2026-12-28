/**
 * Defensive parser for `unknown` DB/JSONB columns (e.g. JSONB columns typed as
 * `unknown` by Kysely codegen). Returns `{}` for null/undefined/falsy values,
 * parse failures, and non-object JSON results; passes through already-object
 * values untouched.
 */
export function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}
