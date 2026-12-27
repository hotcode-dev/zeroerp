import type { Context, MiddlewareHandler } from "hono";
import type { ApiEnv } from "./auth.ts";

const KNOWN_DEV_DB_PASSWORDS = new Set([
  "zeroerp_postgres_dev",
  "zeroerp_migrator_dev",
  "zeroerp_app_dev",
  "zeroerp_mcp_dev",
  "zeroerp_worker_dev",
]);

const DB_URL_ENV_KEYS = [
  "DATABASE_URL",
  "DATABASE_MIGRATOR_URL",
  "DATABASE_MCP_URL",
  "DATABASE_WORKER_URL",
] as const;

export interface ProductionSecurityConfigInput {
  publicOrigin: string;
  cookieSecure: boolean;
  jwtSecret: string;
  pairingSecret: string;
}

export function isLocalhostOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * Validates that production or externally exposed ZeroERP deployments are not
 * running with insecure development defaults.
 *
 * Triggered when `NODE_ENV === "production"` OR `publicOrigin` is non-localhost.
 */
export function assertProductionSecurityConfig(
  config: ProductionSecurityConfigInput,
  env: Record<string, string | undefined> = process.env,
): void {
  const isProd = env.NODE_ENV === "production" || !isLocalhostOrigin(config.publicOrigin);
  if (!isProd) {
    return;
  }

  const violations: string[] = [];

  if (
    !config.jwtSecret ||
    config.jwtSecret.startsWith("dev-only-") ||
    config.jwtSecret.length < 32
  ) {
    violations.push(
      "ZEROERP_JWT_SECRET must be set to a random secret of at least 32 characters (not a dev-only default).",
    );
  }

  if (
    !config.pairingSecret ||
    config.pairingSecret.startsWith("dev-only-") ||
    config.pairingSecret.length < 32
  ) {
    violations.push(
      "ZEROERP_PAIRING_SECRET must be set to a random secret of at least 32 characters (not a dev-only default).",
    );
  }

  if (config.publicOrigin.toLowerCase().startsWith("https://") && !config.cookieSecure) {
    violations.push(
      "ZEROERP_COOKIE_SECURE must be set to 'true' when ZEROERP_PUBLIC_ORIGIN uses https://.",
    );
  }

  for (const key of DB_URL_ENV_KEYS) {
    const rawUrl = env[key];
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      const password = decodeURIComponent(parsed.password);
      if (KNOWN_DEV_DB_PASSWORDS.has(password)) {
        violations.push(
          `${key} is using a default development password; rotate it for production.`,
        );
      }
    } catch {
      // Malformed DB URLs will fail at connection time; do not mask them here.
    }
  }

  if (violations.length > 0) {
    throw new Error(
      `ZeroERP production security check failed:\n${violations.map((v) => `  - ${v}`).join("\n")}`,
    );
  }
}

export interface SecurityHeadersOptions {
  publicOrigin: string;
  tier2ModulesEnabled: boolean;
}

/**
 * Sets standard HTTP security headers on all responses without clobbering
 * route-specific headers (such as `Content-Security-Policy: sandbox` on file downloads).
 */
export function securityHeadersMiddleware(
  options: SecurityHeadersOptions,
): MiddlewareHandler<ApiEnv> {
  const isHttps = options.publicOrigin.toLowerCase().startsWith("https://");
  const spaCspParts = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    options.tier2ModulesEnabled ? "frame-src 'self' blob:" : "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  const spaCsp = spaCspParts.join("; ");
  const apiCsp = "default-src 'none'; frame-ancestors 'none'";

  return async (c, next) => {
    await next();
    const headers = c.res.headers;

    if (!headers.has("X-Content-Type-Options")) {
      headers.set("X-Content-Type-Options", "nosniff");
    }
    if (!headers.has("X-Frame-Options")) {
      headers.set("X-Frame-Options", "DENY");
    }
    if (!headers.has("Referrer-Policy")) {
      headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    }
    if (!headers.has("Permissions-Policy")) {
      headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
    }
    if (isHttps && !headers.has("Strict-Transport-Security")) {
      headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (!headers.has("Content-Security-Policy")) {
      const reqPath = c.req.path;
      const isApiOrMcp =
        reqPath.startsWith("/api/") || reqPath === "/mcp" || reqPath.startsWith("/mcp/");
      headers.set("Content-Security-Policy", isApiOrMcp ? apiCsp : spaCsp);
    }
  };
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Bounded in-memory sliding-window rate limiter.
 * Evicts expired buckets when the map grows past `maxKeys` to avoid unbounded memory growth.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxKeys: number;

  constructor(maxKeys = 10_000) {
    this.maxKeys = maxKeys;
  }

  consume(key: string, limit: number, windowMs: number, nowMs = Date.now()): RateLimitResult {
    const cutoff = nowMs - windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= limit) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    if (this.buckets.size > this.maxKeys) {
      this.prune(windowMs, nowMs);
    }

    return {
      allowed: true,
      remaining: Math.max(0, limit - active.length),
      retryAfterSec: 0,
    };
  }

  private prune(windowMs: number, nowMs: number): void {
    const cutoff = nowMs - windowMs;
    for (const [k, timestamps] of this.buckets) {
      const kept = timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, kept);
      }
    }
    // If still above cap under an active flood, drop oldest insertion-order entries.
    while (this.buckets.size > this.maxKeys) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey === undefined) break;
      this.buckets.delete(firstKey);
    }
  }
}

export interface AuthRateLimitOptions {
  trustProxy: boolean;
  windowMs?: number;
  loginMaxPerIp?: number;
  loginMaxPerEmail?: number;
  refreshMaxPerIp?: number;
  pairingMaxPerIp?: number;
  limiter?: SlidingWindowRateLimiter;
}

export function extractClientIp(c: Context<ApiEnv>, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header("x-forwarded-for");
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return realIp;
  }

  const env = c.env as { remoteAddress?: string } | undefined;
  if (env?.remoteAddress) {
    return env.remoteAddress;
  }

  return "direct";
}

function rateLimitExceededResponse(c: Context<ApiEnv>, retryAfterSec: number) {
  c.header("Retry-After", String(retryAfterSec));
  return c.json(
    {
      code: "RATE_LIMIT_EXCEEDED",
      message: "Too many requests. Please try again later.",
    },
    429,
  );
}

/**
 * Protects unauthenticated / sensitive auth endpoints against credential stuffing and token brute-forcing.
 */
export function authRateLimitMiddleware(options: AuthRateLimitOptions): MiddlewareHandler<ApiEnv> {
  const limiter = options.limiter ?? new SlidingWindowRateLimiter();
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const loginMaxPerIp = options.loginMaxPerIp ?? 15;
  const loginMaxPerEmail = options.loginMaxPerEmail ?? 10;
  const refreshMaxPerIp = options.refreshMaxPerIp ?? 30;
  const pairingMaxPerIp = options.pairingMaxPerIp ?? 20;

  return async (c, next) => {
    const method = c.req.method;
    const path = c.req.path;
    const ip = extractClientIp(c, options.trustProxy);

    if (path.startsWith("/api/v1/auth/invites/") && (method === "GET" || method === "POST")) {
      const res = limiter.consume(`invite:ip:${ip}`, pairingMaxPerIp, windowMs);
      if (!res.allowed) {
        return rateLimitExceededResponse(c, res.retryAfterSec);
      }
      return next();
    }

    if (path.startsWith("/api/v1/auth/sso/") && (method === "GET" || method === "POST")) {
      const maxForSso =
        path === "/api/v1/auth/sso/providers" ? refreshMaxPerIp * 2 : pairingMaxPerIp;
      const res = limiter.consume(`sso:${path}:ip:${ip}`, maxForSso, windowMs);
      if (!res.allowed) {
        return rateLimitExceededResponse(c, res.retryAfterSec);
      }
      return next();
    }

    if (method !== "POST") {
      return next();
    }

    if (path === "/api/v1/auth/login") {
      const ipRes = limiter.consume(`login:ip:${ip}`, loginMaxPerIp, windowMs);
      if (!ipRes.allowed) {
        return rateLimitExceededResponse(c, ipRes.retryAfterSec);
      }

      const contentType = c.req.header("content-type") ?? "";
      if (contentType.includes("application/json")) {
        try {
          const cloned = (await c.req.raw.clone().json()) as { email?: unknown };
          if (typeof cloned?.email === "string" && cloned.email.trim()) {
            const normalizedEmail = cloned.email.trim().toLowerCase();
            const emailRes = limiter.consume(
              `login:email:${normalizedEmail}`,
              loginMaxPerEmail,
              windowMs,
            );
            if (!emailRes.allowed) {
              return rateLimitExceededResponse(c, emailRes.retryAfterSec);
            }
          }
        } catch {
          // Malformed JSON will be handled by route validation.
        }
      }
      return next();
    }

    if (path === "/api/v1/auth/change-password") {
      const ipRes = limiter.consume(`change-password:ip:${ip}`, loginMaxPerIp, windowMs);
      if (!ipRes.allowed) {
        return rateLimitExceededResponse(c, ipRes.retryAfterSec);
      }
      return next();
    }

    if (path === "/api/v1/auth/refresh") {
      const res = limiter.consume(`refresh:ip:${ip}`, refreshMaxPerIp, windowMs);
      if (!res.allowed) {
        return rateLimitExceededResponse(c, res.retryAfterSec);
      }
      return next();
    }

    if (path.startsWith("/api/v1/auth/pair")) {
      const res = limiter.consume(`pair:ip:${ip}`, pairingMaxPerIp, windowMs);
      if (!res.allowed) {
        return rateLimitExceededResponse(c, res.retryAfterSec);
      }
      return next();
    }

    return next();
  };
}
