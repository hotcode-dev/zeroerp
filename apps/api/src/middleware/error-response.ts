import type { LedgerErrorCode } from "@zeroerp/contracts";
import type { ProcurementDomainError } from "@zeroerp/core";
import type { LedgerDomainError } from "@zeroerp/ledger";
import type { StatementValidationError } from "@zeroerp/runtime";
import type { Context } from "hono";
import { z } from "zod";
import { UserRoleError } from "../services/user-role.service.ts";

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

/**
 * Maps any StatementValidationError to the canonical JSON error shape
 * ({ code, message, details spread at top level }) using the error's own
 * canonical `httpStatus` (404 | 409 | 422) set at every throw site.
 * Replaces the six divergent hand-rolled per-route variants that hardcoded,
 * collapsed or dropped the status/details mapping (Ponytail Rung 2).
 */
export function statementValidationErrorErrorResponse(
  err: StatementValidationError,
  c: Context,
): Response {
  return c.json({ code: err.code, message: err.message, ...(err.details ?? {}) }, err.httpStatus);
}

/**
 * Maps a message-prefixed validation Error to the canonical 422 JSON shape,
 * deriving the code from the text before the first ":" (the message-prefix ->
 * 422 family). `fallbackCode` preserves the existing `??` fallback for the
 * noUncheckedIndexedAccess `string | undefined` split result where callers
 * previously supplied one; other callers keep the bare `string | undefined`.
 */
export function messagePrefixValidationResponse(
  err: Error,
  c: Context,
  fallbackCode?: string,
): Response {
  return c.json({ code: err.message.split(":")[0] ?? fallbackCode, message: err.message }, 422);
}

/**
 * Maps an Error whose message starts with `code` (e.g. "PAYMENT_NOT_FOUND:
 * <id>") to the canonical not-found JSON shape ({ code, message }, 404) with
 * the prefix as the hardcoded code. Returns undefined when the message does
 * not carry the prefix, so route catch blocks can fall through to `throw err`.
 */
export function messagePrefixNotFoundResponse(
  err: unknown,
  code: string,
  c: Context,
): Response | undefined {
  if (err instanceof Error && err.message.startsWith(code)) {
    return c.json({ code, message: err.message }, 404);
  }
  return undefined;
}

/**
 * Builds the canonical runtime-unavailable 503 JSON shape
 * ({ code: "UNAVAILABLE", message: "Runtime unavailable." }). Route factories
 * accept `runtime: ZeroErpRuntime | null` and guard every handler with the
 * same inline c.json(...) literal; this keeps the wire format in one place.
 */
export function runtimeUnavailableResponse(c: Context): Response {
  return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
}

/**
 * Maps a UserRoleError/ZodError failure from the user-role route family to
 * the canonical JSON error shape ({ code, message } + status): UserRoleError
 * carries its own code/status; ZodError becomes VALIDATION_ERROR/400 with the
 * message passthrough. Anything else is rethrown so Hono's onError applies
 * its own fallback — mirrors the removed handleUserRoleError destructure.
 */
export function userRoleErrorResponse(err: unknown, c: Context): Response {
  if (err instanceof UserRoleError) {
    return c.json({ code: err.code, message: err.message }, err.status);
  }
  if (err instanceof z.ZodError) {
    return c.json({ code: "VALIDATION_ERROR", message: err.message }, 400);
  }
  throw err;
}

/**
 * Maps a LedgerDomainError to its canonical client-safe JSON shape — the
 * `structured` payload at 422 by default. Route families whose structured code
 * maps to a different status (PERIOD_CONCURRENT_POSTING and
 * CONSOLIDATION_SCOPE_MISMATCH → 409, LEDGER_PERIOD_NOT_FOUND → 404) pass a
 * `statusFor` code→status lookup; any code absent from the map falls through
 * to 422. Replaces the eleven inline `err instanceof LedgerDomainError` catch
 * blocks across the ledger route family (Ponytail Rung 2). webhooks.ts keeps
 * its own { status, body } contract; app.ts keeps its global onError fallback.
 */
export function ledgerDomainErrorResponse(
  err: LedgerDomainError,
  c: Context,
  statusFor?: Partial<Record<LedgerErrorCode, 404 | 409 | 422>>,
): Response {
  return c.json(err.structured, statusFor?.[err.structured.code] ?? 422);
}
