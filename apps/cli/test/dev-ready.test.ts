import { describe, expect, test } from "bun:test";
import { DEMO_OWNER_EMAIL, DEMO_OWNER_PASSWORD } from "@zeroerp/db";
import { formatDevReadyBanner, resolveDevUrls } from "../src/index.ts";

describe("dev: ready banner (no DB or Docker required)", () => {
  test("resolveDevUrls returns default URLs when env is unset", () => {
    const saved = process.env.ZEROERP_PORT;
    delete process.env.ZEROERP_PORT;
    try {
      const urls = resolveDevUrls();
      expect(urls.spaUrl).toBe("http://localhost:5173");
      expect(urls.apiUrl).toBe("http://localhost:3000");
    } finally {
      if (saved !== undefined) process.env.ZEROERP_PORT = saved;
    }
  });

  test("resolveDevUrls honors ZEROERP_PORT; SPA port stays pinned", () => {
    const saved = process.env.ZEROERP_PORT;
    process.env.ZEROERP_PORT = "4100";
    try {
      const urls = resolveDevUrls();
      expect(urls.apiUrl).toBe("http://localhost:4100");
      expect(urls.spaUrl).toBe("http://localhost:5173");
    } finally {
      if (saved === undefined) delete process.env.ZEROERP_PORT;
      else process.env.ZEROERP_PORT = saved;
    }
  });

  test("formatDevReadyBanner notes the Vite port shift on 5173", () => {
    const banner = formatDevReadyBanner();
    expect(banner).toContain("5173");
    expect(banner).toMatch(/shift|busy|occupied/i);
  });

  test("formatDevReadyBanner includes the default API URL", () => {
    const saved = process.env.ZEROERP_PORT;
    delete process.env.ZEROERP_PORT;
    try {
      expect(formatDevReadyBanner()).toContain("http://localhost:3000");
    } finally {
      if (saved !== undefined) process.env.ZEROERP_PORT = saved;
    }
  });

  test("formatDevReadyBanner includes the SPA URL and demo credentials", () => {
    const banner = formatDevReadyBanner();
    expect(banner).toContain("http://localhost:5173");
    // Assert against the seed constants (not literals) so the test tracks the seed.
    expect(banner).toContain(DEMO_OWNER_EMAIL);
    expect(banner).toContain(DEMO_OWNER_PASSWORD);
  });
});
