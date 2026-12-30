import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeUnavailableResponse } from "../src/middleware/error-response.ts";

type RouteContext = Parameters<typeof runtimeUnavailableResponse>[0];

interface RecordedCall {
  body: unknown;
  status: number | undefined;
}

// A minimal Hono-context stand-in that records c.json arguments — the helper's
// only interaction with the framework, so no Hono runtime is needed here
// (same pattern as error-response-mapping.test.ts).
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

// The 46 `if (!runtime)` guards across 8 route files each inlined the same
// 503 body literal; they were extracted onto the shared
// runtimeUnavailableResponse helper (zf-hdz-60613f0d). These pins lock the
// deduped shape so the inline literals cannot silently creep back in.
const RUNTIME_GUARDED_FILES = {
  "routes/ledger.ts": 15,
  "routes/bank-accounts.ts": 14,
  "routes/connectors.ts": 5,
  "routes/reports.ts": 6,
  "routes/settlements.ts": 3,
  "routes/drafts.ts": 1,
  "routes/dashboard.ts": 1,
  "routes/consolidation.ts": 1,
} as const;

// Out-of-scope guard: these files guard DIFFERENT dependencies (sso/user/role/
// module services, not `runtime`) with a message-less `c.json({ code:
// "UNAVAILABLE" }, 503)` — a different wire contract. An over-broad dedupe
// that rewrites them must fail the suite.
const MESSAGE_LESS_503_FILES = {
  "routes/sso.ts": 10,
  "routes/users.ts": 8,
  "routes/roles.ts": 5,
  "routes/modules.ts": 2,
  "app.ts": 1,
} as const;

const INLINE_LITERAL_RE =
  /c\.json\(\{ code: "UNAVAILABLE", message: "Runtime unavailable\." \}, 503\)/g;
const HELPER_CALL_RE = /runtimeUnavailableResponse\(c\)/g;
const MESSAGE_LESS_LITERAL_RE = /c\.json\(\{ code: "UNAVAILABLE" \}, 503\)/g;

describe("runtimeUnavailableResponse — canonical 503 wire shape", () => {
  test("builds { code: UNAVAILABLE, message: Runtime unavailable. } with status 503", () => {
    const { ctx, calls } = recordingContext();
    const res = runtimeUnavailableResponse(ctx);
    expect(res).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ code: "UNAVAILABLE", message: "Runtime unavailable." });
    expect(calls[0]!.status).toBe(503);
  });
});

describe("runtime-unavailable dedupe — source shape", () => {
  test("no route file inlines the runtime-unavailable 503 literal anymore", () => {
    for (const rel of Object.keys(RUNTIME_GUARDED_FILES)) {
      expect((src(rel).match(INLINE_LITERAL_RE) ?? []).length, rel).toBe(0);
    }
  });

  test("each runtime-guarded route file delegates the expected number of times", () => {
    let total = 0;
    for (const [rel, expected] of Object.entries(RUNTIME_GUARDED_FILES)) {
      const count = (src(rel).match(HELPER_CALL_RE) ?? []).length;
      expect(count, rel).toBe(expected);
      total += count;
    }
    // The 46 sites are exactly the guards listed in the task evidence.
    expect(total).toBe(46);
  });

  test("every runtime-guarded route file imports the helper from error-response", () => {
    for (const rel of Object.keys(RUNTIME_GUARDED_FILES)) {
      expect(src(rel).includes('from "../middleware/error-response.ts"'), rel).toBe(true);
      expect(src(rel).includes("runtimeUnavailableResponse"), rel).toBe(true);
    }
  });

  test("the helper is the single source of the 503 wire shape", () => {
    const s = src("middleware/error-response.ts");
    // The c.json literal lives exactly once — inside the helper body itself.
    expect((s.match(INLINE_LITERAL_RE) ?? []).length).toBe(1);
  });

  test("out-of-scope message-less 503 guards are untouched (different wire contract)", () => {
    for (const [rel, expected] of Object.entries(MESSAGE_LESS_503_FILES)) {
      const count = (src(rel).match(MESSAGE_LESS_LITERAL_RE) ?? []).length;
      expect(count, rel).toBe(expected);
    }
  });
});
