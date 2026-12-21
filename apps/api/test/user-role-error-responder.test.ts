import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { handleUserRoleError, UserRoleError } from "../src/services/user-role.service.ts";

describe("handleUserRoleError — shared route error responder", () => {
  test("maps UserRoleError to { body, status } preserving code, message and status", () => {
    const err = new UserRoleError("ROLE_NOT_FOUND", "Role not found.", 404);
    expect(handleUserRoleError(err)).toEqual({
      body: { code: "ROLE_NOT_FOUND", message: "Role not found." },
      status: 404,
    });
  });

  test("preserves every UserRoleError status variant", () => {
    const statuses = [400, 401, 403, 404, 409] as const;
    for (const status of statuses) {
      const err = new UserRoleError("ERR_CODE", `message for ${status}`, status);
      const result = handleUserRoleError(err);
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ code: "ERR_CODE", message: `message for ${status}` });
    }
  });

  test("defaults UserRoleError status to 400 when omitted", () => {
    const err = new UserRoleError("BAD_REQUEST", "no status given");
    expect(handleUserRoleError(err)).toEqual({
      body: { code: "BAD_REQUEST", message: "no status given" },
      status: 400,
    });
  });

  test("maps ZodError to VALIDATION_ERROR with status 400 and message passthrough", () => {
    const schema = z.object({ email: z.string().email() });
    const zodErr = schema.safeParse({ email: "not-an-email" }).error;
    expect(zodErr).toBeInstanceOf(z.ZodError);
    const result = handleUserRoleError(zodErr!);
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ code: "VALIDATION_ERROR", message: zodErr!.message });
  });

  test("rethrows unrelated errors unchanged (identity preserved)", () => {
    const generic = new Error("boom");
    expect(() => handleUserRoleError(generic)).toThrow(generic);
    expect(() => handleUserRoleError(generic)).toThrow("boom");

    const thrown = "plain-string-failure";
    let caught: unknown = null;
    try {
      handleUserRoleError(thrown);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBe(thrown);
  });

  test("does not swallow non-Error, non-ZodError values", () => {
    expect(() => handleUserRoleError(null)).toThrow();
    expect(() => handleUserRoleError({ code: "fake" })).toThrow();
  });
});
