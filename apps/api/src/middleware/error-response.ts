import type { ProcurementDomainError } from "@zeroerp/core";
import type { Context } from "hono";

/**
 * Maps a ProcurementDomainError to the canonical JSON error response shape
 * (code / message / optional details spread + status cast). Used by route-level
 * onError handlers and try/catch blocks to keep the wire format in sync.
 */
export function procurementDomainErrorResponse(err: ProcurementDomainError, c: Context): Response {
  return c.json(
    {
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    },
    err.statusCode as 400 | 403 | 404 | 422,
  );
}
