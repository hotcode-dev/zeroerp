import { describe, expect, it } from "vitest";

import { errMessage } from "../src/lib/utils.ts";

describe("errMessage (shared catch-block error-message extractor)", () => {
  it("returns err.message when the thrown value is an Error", () => {
    expect(errMessage(new Error("boom"), "fallback")).toBe("boom");
  });

  it("returns the fallback when the thrown value is not an Error", () => {
    expect(errMessage("plain string", "fallback")).toBe("fallback");
    expect(errMessage({ code: 500 }, "fallback")).toBe("fallback");
    expect(errMessage(null, "fallback")).toBe("fallback");
    expect(errMessage(undefined, "fallback")).toBe("fallback");
    expect(errMessage(42, "fallback")).toBe("fallback");
  });

  it("works for Error subclasses and preserves the original message", () => {
    class ApiError extends Error {
      constructor(
        message: string,
        readonly status: number,
      ) {
        super(message);
      }
    }
    expect(errMessage(new ApiError("not found", 404), "fallback")).toBe("not found");
  });

  it("returns an empty message when the Error itself has an empty message", () => {
    expect(errMessage(new Error(""), "fallback")).toBe("");
  });

  it("passes i18n-style fallback strings through unchanged", () => {
    const fallback = "toasts.loadFailed";
    expect(errMessage(new Error("server said no"), fallback)).toBe("server said no");
    expect(errMessage("thrown non-error", fallback)).toBe(fallback);
  });
});
