/**
 * Escapes the five XML predefined entities in untrusted text before it is
 * interpolated into e-invoice XML (UBL/PEPPOL, ETDA CII) output.
 *
 * Ampersand is replaced first so the `&` introduced by the later replacements
 * (e.g. inside `&lt;`) is never double-escaped. Pure function, zero dependencies.
 */
export function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
