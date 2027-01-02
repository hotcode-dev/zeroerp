/**
 * Sanitizes a delivery filename to the safe set [A-Za-z0-9._-] (Content-
 *-Disposition / email-attachment filename charset), replacing every other
 * character with "_". Single source — previously inlined at each filename
 * construction site in the procurement routes (Ponytail Rung 2).
 */
export function safeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * Builds the canonical inline PDF delivery Response — 200, application/pdf
 * body, inline Content-Disposition with the sanitized filename, optional
 * Cache-Control — shared by the procurement, quotation and statutory
 * tax-document PDF routes so the response shape + filename sanitization live
 * in one place. The documents.ts attachment download keeps its own
 * nosniff/CSP-sandbox contract and deliberately does not use this helper.
 */
export function inlinePdfResponse(
  bytes: Uint8Array,
  filename: string,
  opts: { cacheControl?: string } = {},
): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${safeFilename(filename)}"`,
      ...(opts.cacheControl ? { "Cache-Control": opts.cacheControl } : {}),
    },
  });
}
