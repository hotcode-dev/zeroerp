import { describe, expect, it } from "bun:test";
import { createApiApp } from "../src/app.ts";
import {
  assertProductionSecurityConfig,
  SlidingWindowRateLimiter,
} from "../src/middleware/security.ts";

const STRONG_JWT_SECRET = "a".repeat(48);
const STRONG_PAIRING_SECRET = "b".repeat(48);

describe("OSS launch security hardening", () => {
  describe("assertProductionSecurityConfig", () => {
    it("allows dev defaults on localhost when NODE_ENV is not production", () => {
      expect(() =>
        assertProductionSecurityConfig(
          {
            publicOrigin: "http://localhost:3000",
            cookieSecure: false,
            jwtSecret: "dev-only-jwt-secret-change-in-production",
            pairingSecret: "dev-only-pairing-secret-change-in-production",
          },
          {
            NODE_ENV: "development",
            DATABASE_URL: "postgres://zeroerp_app:zeroerp_app_dev@localhost:5432/zeroerp",
          },
        ),
      ).not.toThrow();
    });

    it("rejects dev secrets, insecure cookies, and dev DB passwords when NODE_ENV=production", () => {
      expect(() =>
        assertProductionSecurityConfig(
          {
            publicOrigin: "https://erp.example.com",
            cookieSecure: false,
            jwtSecret: "dev-only-jwt-secret-change-in-production",
            pairingSecret: "short",
          },
          {
            NODE_ENV: "production",
            DATABASE_URL: "postgres://zeroerp_app:zeroerp_app_dev@postgres:5432/zeroerp",
          },
        ),
      ).toThrow(
        /ZEROERP_JWT_SECRET[\s\S]*ZEROERP_PAIRING_SECRET[\s\S]*ZEROERP_COOKIE_SECURE[\s\S]*DATABASE_URL/,
      );
    });

    it("triggers production validation when publicOrigin is non-localhost even if NODE_ENV is unset", () => {
      expect(() =>
        assertProductionSecurityConfig(
          {
            publicOrigin: "https://erp.example.com",
            cookieSecure: true,
            jwtSecret: "dev-only-jwt-secret-change-in-production",
            pairingSecret: STRONG_PAIRING_SECRET,
          },
          {},
        ),
      ).toThrow(/ZEROERP_JWT_SECRET/);
    });

    it("passes in production with strong secrets, secure cookies, and rotated DB passwords", () => {
      expect(() =>
        assertProductionSecurityConfig(
          {
            publicOrigin: "https://erp.example.com",
            cookieSecure: true,
            jwtSecret: STRONG_JWT_SECRET,
            pairingSecret: STRONG_PAIRING_SECRET,
          },
          {
            NODE_ENV: "production",
            DATABASE_URL: "postgres://zeroerp_app:SuperStrongProdPass99@postgres:5432/zeroerp",
            DATABASE_MIGRATOR_URL:
              "postgres://zeroerp_migrator:AnotherStrongProdPass99@postgres:5432/zeroerp",
          },
        ),
      ).not.toThrow();
    });
  });

  describe("securityHeadersMiddleware", () => {
    it("sets standard security headers and API CSP on API responses", async () => {
      const { app } = createApiApp({
        runtime: null,
        config: { publicOrigin: "https://erp.example.com" },
      });

      const res = await app.request("/api/v1/health");
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
      expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(res.headers.get("Permissions-Policy")).toContain("camera=()");
      expect(res.headers.get("Strict-Transport-Security")).toBe(
        "max-age=31536000; includeSubDomains",
      );
      expect(res.headers.get("Content-Security-Policy")).toBe(
        "default-src 'none'; frame-ancestors 'none'",
      );
    });

    it("omits HSTS on non-HTTPS localhost origin", async () => {
      const { app } = createApiApp({
        runtime: null,
        config: { publicOrigin: "http://localhost:3000" },
      });

      const res = await app.request("/api/v1/health");
      expect(res.status).toBe(200);
      expect(res.headers.get("Strict-Transport-Security")).toBeNull();
    });
  });

  describe("authRateLimitMiddleware", () => {
    it("enforces per-IP and per-email login rate limits and ignores spoofed X-Forwarded-For when trustProxy=false", async () => {
      const { app } = createApiApp({
        runtime: null,
        config: {
          trustProxy: false,
          authRateLimit: {
            loginMaxPerIp: 2,
            loginMaxPerEmail: 5,
            windowMs: 60_000,
          },
        },
      });

      // Even with different X-Forwarded-For headers, trustProxy=false buckets by direct connection
      const makeReq = (xff: string, email: string) =>
        app.request("/api/v1/auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": xff,
          },
          body: JSON.stringify({ email, password: "wrong" }),
        });

      const r1 = await makeReq("1.1.1.1", "a@example.com");
      const r2 = await makeReq("2.2.2.2", "b@example.com");
      const r3 = await makeReq("3.3.3.3", "c@example.com");

      // r1 and r2 pass rate limit (500 because runtime is null in unit test, not 429)
      expect(r1.status).not.toBe(429);
      expect(r2.status).not.toBe(429);
      expect(r3.status).toBe(429);
      expect(r3.headers.get("Retry-After")).toBeTruthy();
      expect(await r3.json()).toMatchObject({ code: "RATE_LIMIT_EXCEEDED" });
    });

    it("enforces per-email rate limit across distinct proxy IPs when trustProxy=true", async () => {
      const { app } = createApiApp({
        runtime: null,
        config: {
          trustProxy: true,
          authRateLimit: {
            loginMaxPerIp: 10,
            loginMaxPerEmail: 2,
            windowMs: 60_000,
          },
        },
      });

      const makeReq = (xff: string) =>
        app.request("/api/v1/auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": xff,
          },
          body: JSON.stringify({ email: "Victim@Example.com", password: "wrong" }),
        });

      expect((await makeReq("10.0.0.1")).status).not.toBe(429);
      expect((await makeReq("10.0.0.2")).status).not.toBe(429);
      const r3 = await makeReq("10.0.0.3");
      expect(r3.status).toBe(429);
    });

    it("enforces refresh endpoint rate limit", async () => {
      const { app } = createApiApp({
        runtime: null,
        config: {
          trustProxy: true,
          authRateLimit: {
            refreshMaxPerIp: 1,
            windowMs: 60_000,
          },
        },
      });

      const makeReq = () =>
        app.request("/api/v1/auth/refresh", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.10",
          },
          body: JSON.stringify({ refreshToken: "tok" }),
        });

      expect((await makeReq()).status).not.toBe(429);
      expect((await makeReq()).status).toBe(429);
    });

    it("prunes expired keys when SlidingWindowRateLimiter exceeds maxKeys", () => {
      const limiter = new SlidingWindowRateLimiter(3);
      expect(limiter.consume("k1", 2, 1000, 100).allowed).toBe(true);
      expect(limiter.consume("k2", 2, 1000, 100).allowed).toBe(true);
      expect(limiter.consume("k3", 2, 1000, 100).allowed).toBe(true);
      expect(limiter.consume("k4", 2, 1000, 2000).allowed).toBe(true);
      // After window expires, k1 is allowed again
      expect(limiter.consume("k1", 2, 1000, 2000).allowed).toBe(true);
    });
  });
});
