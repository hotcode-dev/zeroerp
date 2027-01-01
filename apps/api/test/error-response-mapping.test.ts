import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StatementValidationError } from "@zeroerp/runtime";
import {
  messagePrefixNotFoundResponse,
  messagePrefixValidationResponse,
  statementValidationErrorErrorResponse,
} from "../src/middleware/error-response.ts";

type RouteContext = Parameters<typeof statementValidationErrorErrorResponse>[1];

interface RecordedCall {
  body: unknown;
  status: number | undefined;
}

// A minimal Hono-context stand-in that records c.json arguments — the helpers'
// only interaction with the framework, so no Hono runtime is needed here
// (same pattern as procurement-error-response.test.ts).
function recordingContext(): { ctx: RouteContext; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const ctx = {
    json: (body: unknown, status?: number) => {
      calls.push({ body, status });
      return { body, status };
    },
  } as unknown as RouteContext;
  return { ctx, calls };
}

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

describe("statementValidationErrorErrorResponse — StatementValidationError family", () => {
  test("maps a 404 StatementValidationError to { code, message } with status 404", () => {
    const err = new StatementValidationError(
      "STATEMENT_IMPORT_NOT_FOUND",
      "Statement import not found.",
      404,
    );
    const { ctx, calls } = recordingContext();
    const res = statementValidationErrorErrorResponse(err, ctx);
    expect(res).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      code: "STATEMENT_IMPORT_NOT_FOUND",
      message: "Statement import not found.",
    });
    expect(calls[0]!.status).toBe(404);
  });

  test("spreads err.details at the top level and honors httpStatus 422", () => {
    const err = new StatementValidationError(
      "STATEMENT_PARSE_ERROR",
      "Statement CSV has 2 row validation error(s).",
      422,
      { errors: [{ row: 2 }] },
    );
    const { ctx, calls } = recordingContext();
    statementValidationErrorErrorResponse(err, ctx);
    expect(calls[0]!.body).toEqual({
      code: "STATEMENT_PARSE_ERROR",
      message: "Statement CSV has 2 row validation error(s).",
      errors: [{ row: 2 }],
    });
    expect(calls[0]!.status).toBe(422);
  });

  test("honors httpStatus 409 with details (duplicate-file family)", () => {
    const err = new StatementValidationError(
      "STATEMENT_IMPORT_DUPLICATE_FILE",
      "This statement file has already been imported for this bank account.",
      409,
      { existingImportId: "imp-1" },
    );
    const { ctx, calls } = recordingContext();
    statementValidationErrorErrorResponse(err, ctx);
    expect(calls[0]!.body).toEqual({
      code: "STATEMENT_IMPORT_DUPLICATE_FILE",
      message: "This statement file has already been imported for this bank account.",
      existingImportId: "imp-1",
    });
    expect(calls[0]!.status).toBe(409);
  });

  test("emits exactly { code, message } when the error carries no details", () => {
    const err = new StatementValidationError(
      "STATEMENT_PARSE_ERROR",
      "At least one reconciliation link is required",
      422,
    );
    const { ctx, calls } = recordingContext();
    statementValidationErrorErrorResponse(err, ctx);
    expect(calls[0]!.body).toEqual({
      code: "STATEMENT_PARSE_ERROR",
      message: "At least one reconciliation link is required",
    });
    // No stray `details`/undefined key: the wire shape stays { code, message }.
    expect(Object.keys(calls[0]!.body as Record<string, unknown>)).toEqual(["code", "message"]);
    expect(calls[0]!.status).toBe(422);
  });
});

describe("messagePrefixValidationResponse — message-prefix 422 family", () => {
  test("derives the code from the text before the first colon and keeps the full message", () => {
    const err = new Error("SETTLEMENT_PERIOD_CLOSED: period 2026-01 is locked");
    const { ctx, calls } = recordingContext();
    const res = messagePrefixValidationResponse(err, ctx);
    expect(res).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      code: "SETTLEMENT_PERIOD_CLOSED",
      message: "SETTLEMENT_PERIOD_CLOSED: period 2026-01 is locked",
    });
    expect(calls[0]!.status).toBe(422);
  });

  test("uses the whole message as the code when there is no colon", () => {
    // String.split always yields >=1 element, so index 0 is defined at runtime;
    // the noUncheckedIndexedAccess `string | undefined` is a type-level concern.
    const err = new Error("CLEARING_LOT_LOCKED");
    const { ctx, calls } = recordingContext();
    messagePrefixValidationResponse(err, ctx);
    expect(calls[0]!.body).toEqual({
      code: "CLEARING_LOT_LOCKED",
      message: "CLEARING_LOT_LOCKED",
    });
    expect(calls[0]!.status).toBe(422);
  });

  test("preserves the caller-supplied fallbackCode for the no-colon type edge", () => {
    // The `?? fallbackCode` at settlements.ts:212 pre-refactor is only
    // reachable at the type level (split()[0] is always defined at runtime);
    // the helper must keep the exact same expression semantics.
    const err = new Error("SETTLEMENT_PERIOD_CLOSED: locked");
    const { ctx, calls } = recordingContext();
    messagePrefixValidationResponse(err, ctx, "SETTLEMENT_VALIDATION_ERROR");
    expect(calls[0]!.body).toEqual({
      code: "SETTLEMENT_PERIOD_CLOSED",
      message: "SETTLEMENT_PERIOD_CLOSED: locked",
    });
    expect(calls[0]!.status).toBe(422);
  });
});

describe("messagePrefixNotFoundResponse — hardcoded-code 404 family", () => {
  test("maps a PAYMENT_NOT_FOUND-prefixed message to { code, message } with 404", () => {
    const err = new Error("PAYMENT_NOT_FOUND: 3f2b-abc");
    const { ctx, calls } = recordingContext();
    const res = messagePrefixNotFoundResponse(err, "PAYMENT_NOT_FOUND", ctx);
    expect(res).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      code: "PAYMENT_NOT_FOUND",
      message: "PAYMENT_NOT_FOUND: 3f2b-abc",
    });
    expect(calls[0]!.status).toBe(404);
  });

  test("maps a BANK_TRANSACTION_NOT_FOUND-prefixed message the same way", () => {
    const err = new Error("BANK_TRANSACTION_NOT_FOUND: je-9");
    const { ctx, calls } = recordingContext();
    messagePrefixNotFoundResponse(err, "BANK_TRANSACTION_NOT_FOUND", ctx);
    expect(calls[0]!.body).toEqual({
      code: "BANK_TRANSACTION_NOT_FOUND",
      message: "BANK_TRANSACTION_NOT_FOUND: je-9",
    });
    expect(calls[0]!.status).toBe(404);
  });

  test("returns undefined when the message does not carry the code prefix", () => {
    const { ctx, calls } = recordingContext();
    expect(
      messagePrefixNotFoundResponse(
        new Error("PAYMENT_PERIOD_CLOSED: x"),
        "PAYMENT_NOT_FOUND",
        ctx,
      ),
    ).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  test("returns undefined for non-Error values", () => {
    const { ctx, calls } = recordingContext();
    expect(
      messagePrefixNotFoundResponse("PAYMENT_NOT_FOUND: x", "PAYMENT_NOT_FOUND", ctx),
    ).toBeUndefined();
    expect(messagePrefixNotFoundResponse(undefined, "PAYMENT_NOT_FOUND", ctx)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe("dedupe guards — error->HTTP mapping preambles live only in the shared helpers", () => {
  test("bank-accounts.ts no longer inlines the SVE-404, split-code or prefix-404 blocks", () => {
    const s = src("routes/bank-accounts.ts");
    expect(s).not.toContain(
      "if (err instanceof StatementValidationError && err.httpStatus === 404)",
    );
    expect(s).not.toContain(
      'return c.json({ code: err.message.split(":")[0], message: err.message }, 422);',
    );
    expect(s).not.toContain('code: "BANK_TRANSACTION_NOT_FOUND", message: err.message }, 404');
  });

  test("settlements.ts no longer inlines the prefix-404, split-code or fallback blocks", () => {
    const s = src("routes/settlements.ts");
    expect(s).not.toContain(
      'if (err instanceof Error && err.message.startsWith("PAYMENT_NOT_FOUND"))',
    );
    expect(s).not.toContain(
      'return c.json({ code: err.message.split(":")[0], message: err.message }, 422);',
    );
    expect(s).not.toContain(
      'const code = err.message.split(":")[0] ?? "SETTLEMENT_VALIDATION_ERROR";',
    );
  });

  test("drafts.ts no longer inlines the split-code 422 block", () => {
    const s = src("routes/drafts.ts");
    expect(s).not.toContain(
      'return c.json({ code: err.message.split(":")[0], message: err.message }, 422);',
    );
  });

  test("each route file delegates to the shared helpers the expected number of times", () => {
    const bank = src("routes/bank-accounts.ts");
    // The 8 identical per-handler SVE try/catch guards + the 2 compound-guard
    // SVE branches were consolidated onto one per-factory app.onError (3
    // factories, mirroring the quotations.ts onError precedent); that onError
    // body now lives once in the file-local installStatementValidationErrorOnError
    // helper called by the three factories (zf-hdz-2f3913de), so the wire-shape
    // helper and the instanceof check each appear exactly once.
    expect((bank.match(/statementValidationErrorErrorResponse\(err, c\)/g) ?? []).length).toBe(1);
    // Consolidation pins: the SVE → wire mapping lives only in the single
    // helper-installed onError; the deleted guards must not creep back in.
    expect((bank.match(/app\.onError\(/g) ?? []).length).toBe(1);
    expect((bank.match(/err instanceof StatementValidationError/g) ?? []).length).toBe(1);
    expect((bank.match(/statementValidationErrorNotFoundResponse/g) ?? []).length).toBe(0);
    expect((bank.match(/messagePrefixValidationResponse\(err, c\)/g) ?? []).length).toBe(3);
    expect(
      (bank.match(/messagePrefixNotFoundResponse\(err, "BANK_TRANSACTION_NOT_FOUND", c\)/g) ?? [])
        .length,
    ).toBe(1);

    const settlements = src("routes/settlements.ts");
    expect(
      (
        settlements.match(
          /messagePrefixValidationResponse\(err, c, "SETTLEMENT_VALIDATION_ERROR"\)/g,
        ) ?? []
      ).length,
    ).toBe(1);
    expect((settlements.match(/messagePrefixValidationResponse\(err, c\)/g) ?? []).length).toBe(1);
    expect(
      (settlements.match(/messagePrefixNotFoundResponse\(err, "PAYMENT_NOT_FOUND", c\)/g) ?? [])
        .length,
    ).toBe(1);

    const drafts = src("routes/drafts.ts");
    expect((drafts.match(/messagePrefixValidationResponse\(err, c\)/g) ?? []).length).toBe(1);
  });

  test("the helpers are the single source of the canonical wire shapes", () => {
    const s = src("middleware/error-response.ts");
    expect((s.match(/err\.httpStatus/g) ?? []).length).toBe(1);
    expect((s.match(/err\.message\.split\(":"\)\[0\] \?\? fallbackCode/g) ?? []).length).toBe(1);
    expect((s.match(/err\.message\.startsWith\(code\)/g) ?? []).length).toBe(1);
  });
});
