import type { DraftConflictDiff, StructuredLedgerError } from "@zeroerp/contracts";
import createClient from "openapi-fetch";
import {
  clearServerUrl,
  getNativeVersion,
  getServerUrl,
  getWebVersion,
  isNativePlatform,
  saveOrShareBlob,
  tokenStore,
} from "#lib/platform/bridge.ts";
import type { paths } from "./schema.d.ts";

export type UpgradeTarget = "web" | "native";

export function getWebClientVersionHeader(): string {
  return `web:${getWebVersion()}`;
}

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export class ClientUpgradeRequiredError extends ApiClientError {
  readonly upgradeTarget: UpgradeTarget;
  readonly minVersion: string | undefined;

  constructor(message: string, minVersion?: string, upgradeTarget: UpgradeTarget = "web") {
    super(426, "CLIENT_UPGRADE_REQUIRED", message, { minVersion, upgradeTarget });
    this.upgradeTarget = upgradeTarget;
    this.minVersion = minVersion;
  }
}

export class DraftConflictApiError extends ApiClientError {
  constructor(readonly conflict: DraftConflictDiff) {
    super(409, "DRAFT_VERSION_CONFLICT", "Draft version conflict", conflict);
  }
}

export class StructuredLedgerApiError extends ApiClientError {
  constructor(
    readonly structured: StructuredLedgerError,
    status = 422,
  ) {
    super(status, structured.code, structured.userMessage, structured);
  }
}

export interface RuntimeConfig {
  apiBaseUrl: string;
  publicOrigin: string;
  minWebVersion: string;
  aiMode: "mock" | "gemini";
}

const REFRESH_EXEMPT_PATHS = new Set([
  "/api/v1/auth/login",
  "/api/v1/auth/refresh",
  "/api/v1/auth/logout",
  "/api/v1/meta/compatibility",
]);

let activeEntityId = "";
let authEpoch = 0;
let activeRefresh: Promise<string | null> | null = null;
let sessionExpiredHandler: (() => void) | null = null;

export function setSessionExpiredHandler(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}

export function bumpAuthEpoch(): void {
  authEpoch += 1;
}

export function setActiveEntityId(id: string) {
  activeEntityId = id;
  if (typeof localStorage !== "undefined") {
    if (id) {
      localStorage.setItem("zeroerp_entity_id", id);
    } else {
      localStorage.removeItem("zeroerp_entity_id");
    }
  }
}

export function getActiveEntityId(): string {
  if (activeEntityId) return activeEntityId;
  if (typeof localStorage !== "undefined") {
    activeEntityId = localStorage.getItem("zeroerp_entity_id") ?? "";
  }
  return activeEntityId;
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (!isNativePlatform()) return path;
  const serverUrl = getServerUrl();
  if (!serverUrl) return path;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${serverUrl}${normalizedPath}`;
}

function extractPathname(input: RequestInfo | URL): string {
  try {
    if (input instanceof URL) return input.pathname;
    if (input instanceof Request) return new URL(input.url).pathname;
    if (/^https?:\/\//i.test(input)) return new URL(input).pathname;
    return input.split("?")[0] ?? input;
  } catch {
    return typeof input === "string" ? input : "";
  }
}

function rewriteRequestUrlForNative(req: Request): string {
  if (!isNativePlatform()) return req.url;
  const serverUrl = getServerUrl();
  if (!serverUrl) return req.url;
  try {
    const parsed = new URL(req.url);
    const localOrigin = typeof window !== "undefined" ? window.location.origin : "";
    if (localOrigin && parsed.origin === localOrigin) {
      return `${serverUrl}${parsed.pathname}${parsed.search}`;
    }
  } catch {
    // Keep original URL
  }
  return req.url;
}

function isBodyRewindable(body: BodyInit | null | undefined): boolean {
  if (body == null) return true;
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) {
    return false;
  }
  return true;
}

async function buildApiHeaders(
  init: RequestInit & { entityId?: string; idempotencyKey?: string } = {},
  accessTokenOverride?: string | null,
): Promise<Headers> {
  const headers = new Headers(init.headers);
  headers.set("X-ZeroERP-Client-Version", getWebClientVersionHeader());
  if (isNativePlatform()) {
    const nativeVer = getNativeVersion();
    if (nativeVer) {
      headers.set("X-ZeroERP-Native-Version", nativeVer);
    }
    if (!headers.has("authorization")) {
      const token =
        accessTokenOverride !== undefined
          ? accessTokenOverride
          : (await tokenStore.getTokens())?.accessToken;
      if (token) {
        headers.set("Authorization", `Bearer ${token}`);
      }
    } else if (accessTokenOverride) {
      headers.set("Authorization", `Bearer ${accessTokenOverride}`);
    }
  } else {
    headers.set("X-ZeroERP-CSRF", "1");
  }
  const eid = init.entityId ?? getActiveEntityId();
  if (eid && !headers.has("x-zeroerp-entity-id")) {
    headers.set("X-ZeroERP-Entity-Id", eid);
  }
  if (init.idempotencyKey) {
    headers.set("Idempotency-Key", init.idempotencyKey);
  }
  return headers;
}

async function refreshNativeTokensSingleFlight(): Promise<string | null> {
  if (activeRefresh) return activeRefresh;
  const capturedEpoch = authEpoch;
  activeRefresh = (async () => {
    try {
      const tokens = await tokenStore.getTokens();
      if (!tokens?.refreshToken) return null;
      const res = await fetch(resolveApiUrl("/api/v1/auth/refresh"), {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          "X-ZeroERP-Client-Version": getWebClientVersionHeader(),
          ...(getNativeVersion() ? { "X-ZeroERP-Native-Version": getNativeVersion()! } : {}),
        },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });
      if (!res.ok) return null;
      const rotated = (await res.json().catch(() => null)) as {
        accessToken?: string;
        refreshToken?: string;
      } | null;
      if (!rotated?.accessToken || !rotated?.refreshToken) return null;
      // Discard if logout or server switch happened while refresh was in flight
      if (capturedEpoch !== authEpoch) return null;
      await tokenStore.setTokens({
        accessToken: rotated.accessToken,
        refreshToken: rotated.refreshToken,
      });
      return rotated.accessToken;
    } catch {
      return null;
    } finally {
      activeRefresh = null;
    }
  })();
  return activeRefresh;
}

/**
 * Unified fetch wrapper shared by `apiFetch`, `apiDownload`, `loadRuntimeConfig`, and `createTypedApiClient`.
 * Handles dynamic native server URLs, `openapi-fetch` `Request` URL rewriting, split credentials,
 * and native-only single-flight `401` refresh with `authEpoch` race protection.
 */
export async function authorizedFetch(
  input: RequestInfo | URL,
  init: RequestInit & { entityId?: string; idempotencyKey?: string } = {},
): Promise<Response> {
  const native = isNativePlatform();
  const credentials: RequestCredentials = native ? "omit" : "include";
  const pathname = extractPathname(input);

  const execute = async (
    reqInput: RequestInfo | URL,
    reqInit: RequestInit & { entityId?: string; idempotencyKey?: string },
    accessTokenOverride?: string | null,
  ): Promise<Response> => {
    if (reqInput instanceof Request) {
      const rewrittenUrl = rewriteRequestUrlForNative(reqInput);
      const mergedHeaders = await buildApiHeaders(
        { ...reqInit, headers: reqInput.headers },
        accessTokenOverride,
      );
      const nextReq = new Request(rewrittenUrl, {
        method: reqInput.method,
        headers: mergedHeaders,
        body: reqInput.method !== "GET" && reqInput.method !== "HEAD" ? reqInput.body : null,
        credentials,
        signal: reqInit.signal ?? reqInput.signal,
      });
      return fetch(nextReq);
    }
    const url = reqInput instanceof URL ? reqInput.toString() : resolveApiUrl(reqInput);
    const headers = await buildApiHeaders(reqInit, accessTokenOverride);
    return fetch(url, {
      ...reqInit,
      credentials,
      headers,
    });
  };

  // Clone Request before initial send so a 401 retry does not fail with "Body has already been used"
  const canRetry =
    native &&
    !REFRESH_EXEMPT_PATHS.has(pathname) &&
    (input instanceof Request ? true : isBodyRewindable(init.body));
  const retryRequestClone = canRetry && input instanceof Request ? input.clone() : null;

  const firstRes = await execute(input, init);
  if (firstRes.status !== 401 || !canRetry) {
    return firstRes;
  }

  const nextAccessToken = await refreshNativeTokensSingleFlight();
  if (!nextAccessToken) {
    bumpAuthEpoch();
    await tokenStore.clearTokens();
    setActiveEntityId("");
    sessionExpiredHandler?.();
    return firstRes;
  }

  if (retryRequestClone) {
    return execute(retryRequestClone, init, nextAccessToken);
  }
  return execute(input, init, nextAccessToken);
}

/**
 * Signs out cleanly across both Web and Native:
 * - Best-effort POST `/api/v1/auth/logout` (revoking session family on the server).
 * - Bumps `authEpoch` so any in-flight refresh discards its tokens.
 * - Clears native `tokenStore`, in-memory + localStorage `activeEntityId`, and optionally `serverUrl`.
 */
export async function signOutClient(opts: { clearServer?: boolean } = {}): Promise<void> {
  try {
    if (!isNativePlatform() || getServerUrl()) {
      await authorizedFetch("/api/v1/auth/logout", { method: "POST" });
    }
  } catch {
    // Best-effort server revocation
  }
  bumpAuthEpoch();
  await tokenStore.clearTokens();
  setActiveEntityId("");
  if (opts.clearServer) {
    await clearServerUrl();
  }
}

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  const fallback: RuntimeConfig = {
    apiBaseUrl: "/api/v1",
    publicOrigin:
      isNativePlatform() && getServerUrl()
        ? getServerUrl()
        : typeof window !== "undefined"
          ? window.location.origin
          : "http://localhost:3000",
    minWebVersion: "0.1.0",
    aiMode: "mock",
  };
  if (isNativePlatform() && !getServerUrl()) {
    return fallback;
  }
  try {
    const res = await authorizedFetch("/runtime-config.json");
    if (res.ok) return (await res.json()) as RuntimeConfig;
  } catch {
    // Fallback to defaults
  }
  return fallback;
}

export function createTypedApiClient(baseUrl = "") {
  return createClient<paths>({
    baseUrl,
    fetch: (request) => authorizedFetch(request),
  });
}

function parseUpgradeTarget(raw: unknown): UpgradeTarget {
  return raw === "native" ? "native" : "web";
}

/**
 * General JSON fetch helper backed by `authorizedFetch`
 * with structured 426 / 409 DraftConflictDiff / 422 StructuredLedgerError mapping.
 */
export async function apiFetch<T>(
  path: string,
  init: RequestInit & { entityId?: string; idempotencyKey?: string } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const res = await authorizedFetch(path, { ...init, headers });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 426) {
    throw new ClientUpgradeRequiredError(
      String(data.message ?? "Client upgrade required. Reload page."),
      typeof data.minVersion === "string" ? data.minVersion : undefined,
      parseUpgradeTarget(data.upgradeTarget),
    );
  }
  if (res.status === 409 && data.code === "DRAFT_VERSION_CONFLICT") {
    throw new DraftConflictApiError(data as unknown as DraftConflictDiff);
  }
  if (res.status === 409 && typeof data.fixTarget === "string") {
    throw new StructuredLedgerApiError(data as unknown as StructuredLedgerError, 409);
  }
  if (res.status === 422 && typeof data.fixTarget === "string") {
    throw new StructuredLedgerApiError(data as unknown as StructuredLedgerError, 422);
  }
  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      String(data.code ?? "API_ERROR"),
      String(data.message ?? `Request failed with HTTP ${res.status}`),
      data,
    );
  }
  return data as T;
}

/**
 * Fetches a file from an authenticated ZeroERP API endpoint via `authorizedFetch`
 * and saves (Web) or shares via native OS share sheet (Capacitor iOS/Android).
 */
export async function apiDownload(
  path: string,
  fallbackFilename: string,
  init: RequestInit & { entityId?: string } = {},
): Promise<string> {
  const res = await authorizedFetch(path, init);

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 426) {
      throw new ClientUpgradeRequiredError(
        String(data.message ?? "Client upgrade required. Reload page."),
        typeof data.minVersion === "string" ? data.minVersion : undefined,
        parseUpgradeTarget(data.upgradeTarget),
      );
    }
    throw new ApiClientError(
      res.status,
      String(data.code ?? "API_ERROR"),
      String(data.message ?? `Download failed with HTTP ${res.status}`),
      data,
    );
  }

  const disposition = res.headers.get("content-disposition") ?? "";
  const match = /filename\*?=(?:UTF-8''|"?)([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ? decodeURIComponent(match[1]) : fallbackFilename;

  const blob = await res.blob();
  return saveOrShareBlob(blob, filename);
}
