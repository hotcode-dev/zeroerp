import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProcurementDomainError } from "@zeroerp/core";
import { procurementDomainErrorResponse } from "../src/middleware/error-response.ts";

type RouteContext = Parameters<typeof procurementDomainErrorResponse>[1];

interface RecordedCall {
  body: unknown;
  status: number | undefined;
}

// A minimal Hono-context stand-in that records c.json arguments — the helper's
// only interaction with the framework, so no Hono runtime is needed here.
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

describe("procurementDomainErrorResponse — shared ProcurementDomainError→JSON responder", () => {
  test("maps code, prefixed message and details when the error carries details", () => {
    // ProcurementDomainError prefixes Error.message with "CODE: " (see
    // packages/core/src/procurement.service.ts) — the wire shape mirrors that.
    const err = new ProcurementDomainError("PO_VARIANCE", "Variance exceeded.", 422, {
      pct: 12,
    });
    const { ctx, calls } = recordingContext();
    procurementDomainErrorResponse(err, ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      code: "PO_VARIANCE",
      message: "PO_VARIANCE: Variance exceeded.",
      details: { pct: 12 },
    });
    expect(calls[0]!.status).toBe(422);
  });

  test("omits the details key entirely when the error has no details", () => {
    const err = new ProcurementDomainError("PO_NOT_FOUND", "Not found.", 404);
    const { ctx, calls } = recordingContext();
    procurementDomainErrorResponse(err, ctx);
    const body = calls[0]!.body as Record<string, unknown>;
    expect(body).toEqual({ code: "PO_NOT_FOUND", message: "PO_NOT_FOUND: Not found." });
    expect(Object.hasOwn(body, "details")).toBe(false);
  });

  test("preserves every ProcurementDomainError status variant", () => {
    for (const status of [400, 403, 404, 422] as const) {
      const { ctx, calls } = recordingContext();
      procurementDomainErrorResponse(
        new ProcurementDomainError("ERR_CODE", `m${status}`, status),
        ctx,
      );
      expect(calls[0]!.status).toBe(status);
    }
  });

  test("defaults to status 422 when the error omits statusCode", () => {
    const { ctx, calls } = recordingContext();
    procurementDomainErrorResponse(new ProcurementDomainError("BAD", "no status given"), ctx);
    expect(calls[0]!.status).toBe(422);
  });
});

describe("dedupe guards — ProcurementDomainError→JSON mapping lives only in the shared helper", () => {
  const routeFiles = ["routes/approvals.ts", "routes/drafts.ts", "routes/procurement.ts"] as const;

  test("route files no longer inline the duplicated response shape", () => {
    // WHY: the 10-line block was deleted from all 3 routes; this locks the
    // dedupe against silent reintroduction (drift hazard).
    for (const rel of routeFiles) {
      const s = src(rel);
      expect(s).not.toContain("err.statusCode as 400 | 403 | 404 | 422");
      expect(s).not.toContain("...(err.details ? { details: err.details } : {})");
    }
  });

  test("each route file delegates to the shared helper exactly once", () => {
    const callRe = /procurementDomainErrorResponse\(err, c\)/g;
    for (const rel of routeFiles) {
      const s = src(rel);
      expect((s.match(callRe) ?? []).length).toBe(1);
    }
  });

  test("the helper is the single source of the canonical wire shape", () => {
    const s = src("middleware/error-response.ts");
    expect(
      (s.match(/\.\.\.\(err\.details \? \{ details: err\.details \} : \{\}\)/g) ?? []).length,
    ).toBe(1);
    expect((s.match(/err\.statusCode as 400 \| 403 \| 404 \| 422/g) ?? []).length).toBe(1);
  });

  test("out of scope: quotations.ts keeps its separate QuotationDomainError mapping", () => {
    // WHY: the task explicitly carved the QuotationDomainError×2 dedupe out;
    // this guards against drive-by edits into the sibling route.
    const s = src("routes/quotations.ts");
    expect(s).toContain("err instanceof QuotationDomainError");
    expect(s).toContain("err.httpStatus as 400 | 403 | 404 | 422");
  });
});
