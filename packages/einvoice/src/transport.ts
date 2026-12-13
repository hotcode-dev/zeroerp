import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { EInvoiceFormat, EInvoiceTransportPort } from "@zeroerp/contracts/server";

const MAX_RESPONSE_BYTES = 1024 * 1024; // 1 MiB

function isPrivateOrReservedIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower.startsWith("::ffff:")) {
    return isPrivateOrReservedIp(lower.slice(7));
  }
  if (isIP(lower) === 4) {
    const parts = lower.split(".").map((n) => Number.parseInt(n, 10));
    const [a = 0, b = 0] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (isIP(lower) === 6) {
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80")) return true;
    return false;
  }
  return true;
}

export async function assertSafeHttpsEndpoint(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("SSRF_BLOCKED: E-Invoice transport endpoint must use https://.");
  }
  const host = parsed.hostname;
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`SSRF_BLOCKED: Refusing private IP endpoint ${host}.`);
    }
    return parsed;
  }
  const records = await lookup(host, { all: true });
  if (records.length === 0) {
    throw new Error(`SSRF_BLOCKED: Unable to resolve host ${host}.`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`SSRF_BLOCKED: Host ${host} resolves to private IP ${rec.address}.`);
    }
  }
  return parsed;
}

export interface PeppolTransportConfig {
  endpointUrl?: string;
  bearerToken?: string;
  timeoutMs?: number;
}

/**
 * HTTPS PEPPOL / E-Invoice Access Point transport:
 * - Deterministic mock mode when `endpointUrl` is unset.
 * - Live mode enforces HTTPS-only, DNS private-IP rejection, `redirect: "error"`,
 *   15s timeout, and 1 MiB response cap.
 */
export class HttpPeppolAccessPointTransport implements EInvoiceTransportPort {
  readonly transportId: string;
  private readonly endpointUrl: string;
  private readonly bearerToken: string;
  private readonly timeoutMs: number;

  constructor(config: PeppolTransportConfig = {}) {
    this.endpointUrl = config.endpointUrl?.trim() ?? "";
    this.bearerToken = config.bearerToken?.trim() ?? "";
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.transportId = this.endpointUrl ? "peppol-http-ap" : "peppol-mock";
  }

  async submit(input: {
    idempotencyKey: string;
    format: EInvoiceFormat;
    xmlBytes: Uint8Array;
    pdfA3Bytes?: Uint8Array;
    recipientEndpointId?: string;
  }): Promise<{
    status: "submitted" | "accepted" | "rejected";
    transportRef: string;
    detail?: Record<string, unknown>;
  }> {
    if (!this.endpointUrl) {
      return {
        status: "submitted",
        transportRef: `mock-${input.format}-${input.idempotencyKey.slice(0, 12)}`,
        detail: {
          mode: "mock",
          recipientEndpointId: input.recipientEndpointId ?? null,
          xmlBytes: input.xmlBytes.byteLength,
        },
      };
    }

    const safeUrl = await assertSafeHttpsEndpoint(this.endpointUrl);
    const headers: Record<string, string> = {
      "Content-Type": "application/xml; charset=utf-8",
      "Idempotency-Key": input.idempotencyKey,
      "X-ZeroERP-EInvoice-Format": input.format,
    };
    if (this.bearerToken) {
      headers.Authorization = `Bearer ${this.bearerToken}`;
    }
    if (input.recipientEndpointId) {
      headers["X-Peppol-Recipient"] = input.recipientEndpointId;
    }

    const res = await fetch(safeUrl.toString(), {
      method: "POST",
      headers,
      body: Buffer.from(input.xmlBytes),
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > MAX_RESPONSE_BYTES) {
      throw new Error("E-Invoice Access Point response exceeded 1 MiB limit.");
    }
    const text = new TextDecoder().decode(buf);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text.slice(0, 500) };
    }

    const ref =
      typeof parsed.transportRef === "string"
        ? parsed.transportRef
        : typeof parsed.id === "string"
          ? parsed.id
          : `ap-${input.idempotencyKey.slice(0, 12)}`;

    if (!res.ok) {
      return {
        status: "rejected",
        transportRef: ref,
        detail: { httpStatus: res.status, ...parsed },
      };
    }
    const status = parsed.status === "accepted" ? "accepted" : "submitted";
    return { status, transportRef: ref, detail: parsed };
  }
}

export function createEInvoiceTransportFromEnv(): EInvoiceTransportPort {
  return new HttpPeppolAccessPointTransport({
    ...(process.env.ZEROERP_PEPPOL_AP_URL
      ? { endpointUrl: process.env.ZEROERP_PEPPOL_AP_URL }
      : {}),
    ...(process.env.ZEROERP_PEPPOL_AP_TOKEN
      ? { bearerToken: process.env.ZEROERP_PEPPOL_AP_TOKEN }
      : {}),
  });
}
