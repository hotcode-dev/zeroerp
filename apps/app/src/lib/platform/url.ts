export interface ServerUrlValidationResult {
  ok: true;
  origin: string;
}

export interface ServerUrlValidationError {
  ok: false;
  code: "EMPTY" | "INVALID_URL" | "HTTPS_REQUIRED" | "CREDENTIALS_FORBIDDEN" | "PATH_FORBIDDEN";
  message: string;
}

const DEV_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "10.0.2.2"]);

/**
 * Normalizes and validates a user-entered ZeroERP server URL for Server-URL-First mobile onboarding.
 * - Rejects non-HTTP(S) schemes, embedded credentials, and non-root paths/queries/hashes.
 * - Enforces `https://` unless `allowInsecureDevLocalhost` is true and host is localhost/127.0.0.1/10.0.2.2.
 * - Returns strictly the canonical origin (no trailing slash).
 */
export function normalizeAndValidateServerUrl(
  raw: string,
  opts: { allowInsecureDevLocalhost?: boolean } = {},
): ServerUrlValidationResult | ServerUrlValidationError {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, code: "EMPTY", message: "Please enter your ZeroERP server URL." };
  }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return {
      ok: false,
      code: "INVALID_URL",
      message: "Enter a valid URL such as https://erp.example.com.",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      code: "INVALID_URL",
      message: "Only https:// server URLs are supported.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: "CREDENTIALS_FORBIDDEN",
      message: "Server URL must not contain embedded credentials.",
    };
  }

  if (
    (parsed.pathname && parsed.pathname !== "/") ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    return {
      ok: false,
      code: "PATH_FORBIDDEN",
      message: "Enter only the server origin (e.g., https://erp.example.com) without a path.",
    };
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (parsed.protocol === "http:") {
    const devAllowed = Boolean(opts.allowInsecureDevLocalhost) && DEV_HTTP_HOSTS.has(hostLower);
    if (!devAllowed) {
      return {
        ok: false,
        code: "HTTPS_REQUIRED",
        message: "HTTPS is required for ZeroERP servers.",
      };
    }
  }

  return { ok: true, origin: parsed.origin };
}
