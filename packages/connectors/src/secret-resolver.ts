import { CONNECTOR_ENV_VAR_PATTERN } from "@zeroerp/contracts";

export { CONNECTOR_ENV_VAR_PATTERN };
export const MAX_CONNECTOR_RESPONSE_BYTES = 5 * 1024 * 1024;
export const CONNECTOR_HTTP_TIMEOUT_MS = 10_000;

export class ConnectorSecurityError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ConnectorSecurityError";
    this.code = code;
  }
}

export function assertAllowedEnvVarName(name: string): string {
  if (!CONNECTOR_ENV_VAR_PATTERN.test(name)) {
    throw new ConnectorSecurityError(
      "CONNECTOR_ENV_VAR_FORBIDDEN",
      `Environment variable '${name}' is not allowed; must match ${CONNECTOR_ENV_VAR_PATTERN.source}`,
    );
  }
  return name;
}

export function resolveConnectorSecrets(
  config: Readonly<Record<string, unknown>>,
  defaults: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const [secretKey, defaultEnvName] of Object.entries(defaults)) {
    const configKey = `${secretKey}EnvVar`;
    const candidate = config[configKey];
    const envName =
      typeof candidate === "string" && candidate.length > 0
        ? assertAllowedEnvVarName(candidate)
        : assertAllowedEnvVarName(defaultEnvName);
    const val = env[envName];
    if (typeof val === "string" && val.length > 0) {
      secrets[secretKey] = val;
    }
  }
  return secrets;
}

/**
 * SSRF-hardened JSON fetch: pins allowed origin, disables redirects, enforces 10s timeout
 * and 5 MB response size cap.
 */
export async function fetchPinnedJson(
  url: string,
  allowedOrigin: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const parsed = new URL(url);
  if (parsed.origin !== allowedOrigin) {
    throw new ConnectorSecurityError(
      "CONNECTOR_ORIGIN_FORBIDDEN",
      `Blocked request to unpinned origin '${parsed.origin}'; expected '${allowedOrigin}'`,
    );
  }
  const res = await fetchImpl(parsed.toString(), {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(CONNECTOR_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Connector upstream HTTP ${res.status}: ${res.statusText}`);
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_CONNECTOR_RESPONSE_BYTES) {
    throw new ConnectorSecurityError(
      "CONNECTOR_RESPONSE_TOO_LARGE",
      `Connector response exceeded ${MAX_CONNECTOR_RESPONSE_BYTES} bytes`,
    );
  }
  return JSON.parse(new TextDecoder("utf-8").decode(buf));
}
