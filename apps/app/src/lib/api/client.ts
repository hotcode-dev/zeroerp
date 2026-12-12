import type { DraftConflictDiff, StructuredLedgerError } from "@zeroerp/contracts";
import createClient from "openapi-fetch";
import type { paths } from "./schema.d.ts";

export const WEB_CLIENT_VERSION = "web:0.1.0";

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
  constructor(message: string, minVersion?: string) {
    super(426, "CLIENT_UPGRADE_REQUIRED", message, { minVersion });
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

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const res = await fetch("/runtime-config.json");
    if (res.ok) return (await res.json()) as RuntimeConfig;
  } catch {
    // Fallback to same-origin defaults
  }
  return {
    apiBaseUrl: "/api/v1",
    publicOrigin: typeof window !== "undefined" ? window.location.origin : "http://localhost:3000",
    minWebVersion: "0.1.0",
    aiMode: "mock",
  };
}

let activeEntityId = "";

export function setActiveEntityId(id: string) {
  activeEntityId = id;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem("zeroerp_entity_id", id);
  }
}

export function getActiveEntityId(): string {
  if (activeEntityId) return activeEntityId;
  if (typeof localStorage !== "undefined") {
    activeEntityId = localStorage.getItem("zeroerp_entity_id") ?? "";
  }
  return activeEntityId;
}

export function createTypedApiClient(baseUrl = "") {
  const client = createClient<paths>({
    baseUrl,
    credentials: "include",
  });
  client.use({
    onRequest({ request }) {
      request.headers.set("X-ZeroERP-Client-Version", WEB_CLIENT_VERSION);
      request.headers.set("X-ZeroERP-CSRF", "1");
      const eid = getActiveEntityId();
      if (eid) request.headers.set("X-ZeroERP-Entity-Id", eid);
      return request;
    },
  });
  return client;
}

function buildApiHeaders(
  init: RequestInit & { entityId?: string; idempotencyKey?: string } = {},
): Headers {
  const headers = new Headers(init.headers);
  headers.set("X-ZeroERP-Client-Version", WEB_CLIENT_VERSION);
  headers.set("X-ZeroERP-CSRF", "1");
  const eid = init.entityId ?? getActiveEntityId();
  if (eid) headers.set("X-ZeroERP-Entity-Id", eid);
  if (init.idempotencyKey) headers.set("Idempotency-Key", init.idempotencyKey);
  return headers;
}

/**
 * General JSON fetch helper attaching ZeroERP CSRF, client version, and entity headers
 * with structured 426 / 409 DraftConflictDiff / 422 StructuredLedgerError mapping.
 */
export async function apiFetch<T>(
  path: string,
  init: RequestInit & { entityId?: string; idempotencyKey?: string } = {},
): Promise<T> {
  const headers = buildApiHeaders(init);
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 426) {
    throw new ClientUpgradeRequiredError(
      String(data.message ?? "Client upgrade required. Reload page."),
      typeof data.minVersion === "string" ? data.minVersion : undefined,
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
 * Fetches a file from an authenticated ZeroERP API endpoint with required
 * entity/client headers and triggers a browser download.
 */
export async function apiDownload(
  path: string,
  fallbackFilename: string,
  init: RequestInit & { entityId?: string } = {},
): Promise<string> {
  const headers = buildApiHeaders(init);
  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 426) {
      throw new ClientUpgradeRequiredError(
        String(data.message ?? "Client upgrade required. Reload page."),
        typeof data.minVersion === "string" ? data.minVersion : undefined,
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
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
