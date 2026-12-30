import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { userRoleErrorResponse } from "../src/middleware/error-response.ts";
import { UserRoleError } from "../src/services/user-role.service.ts";

type RouteContext = Parameters<typeof userRoleErrorResponse>[1];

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

describe("userRoleErrorResponse — shared route error responder", () => {
  test("maps UserRoleError to the { code, message } wire shape with its own status", () => {
    const err = new UserRoleError("ROLE_NOT_FOUND", "Role not found.", 404);
    const { ctx, calls } = recordingContext();
    userRoleErrorResponse(err, ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ code: "ROLE_NOT_FOUND", message: "Role not found." });
    expect(calls[0]!.status).toBe(404);
  });

  test("preserves every UserRoleError status variant", () => {
    const statuses = [400, 401, 403, 404, 409] as const;
    for (const status of statuses) {
      const { ctx, calls } = recordingContext();
      userRoleErrorResponse(new UserRoleError("ERR_CODE", `message for ${status}`, status), ctx);
      expect(calls[0]!.status).toBe(status);
      expect(calls[0]!.body).toEqual({ code: "ERR_CODE", message: `message for ${status}` });
    }
  });

  test("defaults UserRoleError status to 400 when omitted", () => {
    const { ctx, calls } = recordingContext();
    userRoleErrorResponse(new UserRoleError("BAD_REQUEST", "no status given"), ctx);
    expect(calls[0]!.body).toEqual({ code: "BAD_REQUEST", message: "no status given" });
    expect(calls[0]!.status).toBe(400);
  });

  test("maps ZodError to VALIDATION_ERROR with status 400 and message passthrough", () => {
    const schema = z.object({ email: z.string().email() });
    const zodErr = schema.safeParse({ email: "not-an-email" }).error;
    expect(zodErr).toBeInstanceOf(z.ZodError);
    const { ctx, calls } = recordingContext();
    userRoleErrorResponse(zodErr!, ctx);
    expect(calls[0]!.status).toBe(400);
    expect(calls[0]!.body).toEqual({ code: "VALIDATION_ERROR", message: zodErr!.message });
  });

  test("rethrows unrelated errors unchanged (identity preserved)", () => {
    const { ctx } = recordingContext();
    const generic = new Error("boom");
    expect(() => userRoleErrorResponse(generic, ctx)).toThrow(generic);
    expect(() => userRoleErrorResponse(generic, ctx)).toThrow("boom");

    const thrown = "plain-string-failure";
    let caught: unknown = null;
    try {
      userRoleErrorResponse(thrown, ctx);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBe(thrown);
  });

  test("does not swallow non-Error, non-ZodError values", () => {
    const { ctx, calls } = recordingContext();
    expect(() => userRoleErrorResponse(null, ctx)).toThrow();
    expect(() => userRoleErrorResponse({ code: "fake" }, ctx)).toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("dedupe guards — the UserRoleError preamble lives only in the shared helper", () => {
  test("roles.ts and users.ts delegate to userRoleErrorResponse at every former site", () => {
    const roles = src("routes/roles.ts");
    expect((roles.match(/userRoleErrorResponse\(err, c\)/g) ?? []).length).toBe(3);
    expect(roles).not.toContain("handleUserRoleError");

    const users = src("routes/users.ts");
    expect((users.match(/userRoleErrorResponse\(err, c\)/g) ?? []).length).toBe(6);
    expect(users).not.toContain("handleUserRoleError");
  });

  test("the service no longer exports the dead handleUserRoleError responder", () => {
    expect(src("services/user-role.service.ts")).not.toContain("handleUserRoleError");
  });

  test("the helper is the single source of the user-role wire mapping", () => {
    const s = src("middleware/error-response.ts");
    expect((s.match(/export function userRoleErrorResponse/g) ?? []).length).toBe(1);
    expect((s.match(/err instanceof UserRoleError/g) ?? []).length).toBe(1);
    expect((s.match(/err instanceof z\.ZodError/g) ?? []).length).toBe(1);
  });
});
