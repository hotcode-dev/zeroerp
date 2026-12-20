import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isTypstBinAvailable,
  TypstBinUnavailableError,
  TypstPdfRenderer,
} from "../src/typst-renderer.ts";

const MISSING_BIN = "/nonexistent/zeroerp-typst-unit-test";

function withTypstBin<T>(bin: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = process.env.TYPST_BIN;
  process.env.TYPST_BIN = bin;
  return Promise.resolve(fn()).finally(() => {
    if (prev === undefined) delete process.env.TYPST_BIN;
    else process.env.TYPST_BIN = prev;
  });
}

describe("TypstPdfRenderer binary availability", () => {
  test("render() rejects with a typed, actionable error when the Typst binary is missing", async () => {
    await withTypstBin(MISSING_BIN, async () => {
      const renderer = new TypstPdfRenderer();
      const rootDir = tmpdir();
      let caught: unknown;
      try {
        await renderer.render({
          templatePath: join(rootDir, "zeroerp-unit-test.typ"),
          rootDir,
          fontDirs: [],
          data: {},
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(TypstBinUnavailableError);
      const message = (caught as Error).message;
      // Actionable: names the resolved binary, the install path, and the TYPST_BIN override.
      expect(message).toContain(MISSING_BIN);
      expect(message).toContain("TYPST_BIN");
      expect(message.toLowerCase()).toContain("typst");
      expect((caught as TypstBinUnavailableError).bin).toBe(MISSING_BIN);
    });
  });

  test("isTypstBinAvailable() probes explicit paths directly and bare names via PATH", async () => {
    // Explicit paths containing "/" are checked on the filesystem.
    expect(isTypstBinAvailable(process.execPath)).toBe(true);
    expect(isTypstBinAvailable(MISSING_BIN)).toBe(false);
    // Bare names are looked up on PATH (exec(3)-style resolution).
    expect(isTypstBinAvailable("zeroerp-definitely-not-a-real-binary-xyz")).toBe(false);
    // Default resolution respects the TYPST_BIN override.
    await withTypstBin(MISSING_BIN, () => {
      expect(isTypstBinAvailable()).toBe(false);
    });
  });
});
