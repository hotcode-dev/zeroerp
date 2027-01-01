import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LedgerErrorCode } from "@zeroerp/contracts";
import { LedgerDomainError } from "@zeroerp/ledger";
import { ledgerDomainErrorResponse } from "../src/middleware/error-response.ts";

type RouteContext = Parameters<typeof ledgerDomainErrorResponse>[1];
type LedgerErrorArg = Parameters<typeof ledgerDomainErrorResponse>[0];

interface RecordedCall {
  body: unknown;
  status: number | undefined;
}

// A minimal Hono-context stand-in that records c.json arguments — the helper's
// only interaction with the framework, so no Hono runtime is needed here
// (same pattern as runtime-unavailable-dedupe.test.ts).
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

function domainError(code: LedgerErrorArg["structured"]["code"]): LedgerDomainError {
  return new LedgerDomainError({
    code,
    userMessage: "Fiscal period not found.",
    technicalDetail: `periodId=${code}`,
    recoveryHint: "Select an existing fiscal period.",
    fixTarget: "open_period_picker",
  });
}

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

// The 11 `if (err instanceof LedgerDomainError)` catch blocks — 8 byte-identical
// `c.json(err.structured, 422)` plus 3 code-mapped variants (specific code ->
// 409/404) — were extracted onto the shared ledgerDomainErrorResponse helper
// (zf-hdz-c9508069). These pins lock the deduped shape so the inline literals
// cannot silently creep back in.
const DEDUPE_FILES = {
  "routes/bank-accounts.ts": 3,
  "routes/drafts.ts": 1,
  "routes/ledger.ts": 3,
  "routes/reports.ts": 1,
  "routes/settlements.ts": 2,
  "routes/consolidation.ts": 1,
} as const;

// Out-of-scope guards with DIFFERENT contracts, left as-is by design (pinned
// below): webhooks.ts returns { status, body } (not a Response) from its
// worker handlers; app.ts is the global onError fallback for re-thrown errors.

const INLINE_422_RE = /c\.json\(err\.structured, 422\)/g;
const INLINE_VARIANT_RE = /const status = err\.structured\.code === /g;
const HELPER_CALL_RE = /ledgerDomainErrorResponse\(err, c/g;
const WEBHOOKS_BODY_RE = /return \{ status: 422, body: \{ ok: false, error: err\.structured \} \}/g;

describe("ledgerDomainErrorResponse — canonical wire shape", () => {
  test("defaults to the structured payload at 422 (the 8 identical sites)", () => {
    const { ctx, calls } = recordingContext();
    const err = domainError("LEDGER_PERIOD_NOT_FOUND");
    const res = ledgerDomainErrorResponse(err, ctx);
    expect(res).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual(err.structured);
    expect(calls[0]!.status).toBe(422);
  });

  test("statusFor maps the specific code and falls through to 422 otherwise", () => {
    // Mirrors the three former inline variants: a mapped code takes the mapped
    // status; any other code (including an unmapped one) keeps 422.
    const cases: {
      code: LedgerErrorCode;
      map: Partial<Record<LedgerErrorCode, 404 | 409 | 422>>;
      status: number;
    }[] = [
      {
        code: "PERIOD_CONCURRENT_POSTING" as const,
        map: { PERIOD_CONCURRENT_POSTING: 409 },
        status: 409,
      },
      {
        code: "CONSOLIDATION_SCOPE_MISMATCH" as const,
        map: { CONSOLIDATION_SCOPE_MISMATCH: 409 },
        status: 409,
      },
      {
        code: "LEDGER_PERIOD_NOT_FOUND" as const,
        map: { LEDGER_PERIOD_NOT_FOUND: 404 },
        status: 404,
      },
      // fall-through: the error's code is absent from the map
      {
        code: "LEDGER_PERIOD_NOT_FOUND" as const,
        map: { PERIOD_CONCURRENT_POSTING: 409 },
        status: 422,
      },
    ];
    for (const { code, map, status } of cases) {
      const { ctx, calls } = recordingContext();
      const err = domainError(code);
      ledgerDomainErrorResponse(err, ctx, map);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.body).toEqual(err.structured);
      expect(calls[0]!.status, code).toBe(status);
    }
  });

  test("the body is the structured payload itself, field-for-field", () => {
    const { ctx, calls } = recordingContext();
    const err = domainError("PERIOD_CONCURRENT_POSTING");
    ledgerDomainErrorResponse(err, ctx, { PERIOD_CONCURRENT_POSTING: 409 });
    expect(calls[0]!.body).toStrictEqual({
      code: "PERIOD_CONCURRENT_POSTING",
      userMessage: "Fiscal period not found.",
      technicalDetail: "periodId=PERIOD_CONCURRENT_POSTING",
      recoveryHint: "Select an existing fiscal period.",
      fixTarget: "open_period_picker",
    });
  });
});

describe("LedgerDomainError catch dedupe — source shape", () => {
  test("no deduped route file inlines the 422 literal or the status ternary anymore", () => {
    for (const rel of Object.keys(DEDUPE_FILES)) {
      const s = src(rel);
      expect((s.match(INLINE_422_RE) ?? []).length, rel).toBe(0);
      expect((s.match(INLINE_VARIANT_RE) ?? []).length, rel).toBe(0);
    }
  });

  test("each deduped route file delegates the expected number of times", () => {
    let total = 0;
    for (const [rel, expected] of Object.entries(DEDUPE_FILES)) {
      const count = (src(rel).match(HELPER_CALL_RE) ?? []).length;
      expect(count, rel).toBe(expected);
      total += count;
    }
    // The 11 sites are exactly the catch blocks listed in the task evidence.
    expect(total).toBe(11);
  });

  test("every deduped route file imports the helper from error-response", () => {
    for (const rel of Object.keys(DEDUPE_FILES)) {
      expect(src(rel).includes('from "../middleware/error-response.ts"'), rel).toBe(true);
      expect(src(rel).includes("ledgerDomainErrorResponse"), rel).toBe(true);
    }
  });

  test("the helper is the single source of the structured wire shape", () => {
    const s = src("middleware/error-response.ts");
    // The c.json(err.structured, ...) call lives exactly once — inside the
    // helper body itself.
    expect((s.match(/c\.json\(err\.structured/g) ?? []).length).toBe(1);
  });

  test("out-of-scope contracts are untouched (different response shapes)", () => {
    // webhooks.ts worker handlers return { status, body }, not a Response.
    const hooks = src("routes/webhooks.ts");
    expect((hooks.match(WEBHOOKS_BODY_RE) ?? []).length).toBe(1);
    expect(hooks.includes("ledgerDomainErrorResponse")).toBe(false);
    // app.ts keeps the global onError fallback for re-thrown domain errors.
    const app = src("app.ts");
    expect((app.match(INLINE_422_RE) ?? []).length).toBe(1);
    expect(app.includes("ledgerDomainErrorResponse")).toBe(false);
  });
});
