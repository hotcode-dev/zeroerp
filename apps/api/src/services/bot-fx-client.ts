import type { FiscalDate } from "@zeroerp/contracts";
import type { CentralBankFxTransport } from "@zeroerp/runtime";

export type BotFxMode = "live" | "mock" | "disabled";

export interface BotFxClientOptions {
  mode?: BotFxMode;
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxBodyBytes?: number;
  fetchFn?: typeof fetch;
}

const BOT_ALLOWED_HOST = "gateway.api.bot.or.th";
const DEFAULT_BOT_BASE_URL = `https://${BOT_ALLOWED_HOST}/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/`;
const DEFAULT_TIMEOUT_MS = 2_500;
const DEFAULT_MAX_BODY_BYTES = 1_048_576; // 1 MB

function inclusiveCalendarDays(start: FiscalDate, end: FiscalDate): number {
  const [sy, sm, sd] = start.split("-").map((v) => Number.parseInt(v, 10));
  const [ey, em, ed] = end.split("-").map((v) => Number.parseInt(v, 10));
  const sMs = Date.UTC(sy!, sm! - 1, sd!);
  const eMs = Date.UTC(ey!, em! - 1, ed!);
  return Math.floor((eMs - sMs) / 86_400_000) + 1;
}

/**
 * Deterministic offline BOT v2 fixture payload for `ZEROERP_BOT_FX_MODE=mock`.
 * Emits Mon–Fri rates for USD, EUR, GBP, SGD, and JPY (quoted per 100 JPY per BOT convention).
 */
function buildMockBotV2Payload(startPeriod: FiscalDate, endPeriod: FiscalDate): unknown {
  const [sy, sm, sd] = startPeriod.split("-").map((v) => Number.parseInt(v, 10));
  const [ey, em, ed] = endPeriod.split("-").map((v) => Number.parseInt(v, 10));
  const cursor = new Date(Date.UTC(sy!, sm! - 1, sd!));
  const end = new Date(Date.UTC(ey!, em! - 1, ed!));

  const fixtures: ReadonlyArray<{
    currency_id: string;
    buying_transfer: string;
    selling: string;
  }> = [
    { currency_id: "USD", buying_transfer: "34.1250", selling: "34.4850" },
    { currency_id: "EUR", buying_transfer: "36.8500", selling: "37.5500" },
    { currency_id: "GBP", buying_transfer: "43.1000", selling: "43.9500" },
    { currency_id: "SGD", buying_transfer: "25.3200", selling: "25.8800" },
    // Per 100 JPY (BOT v2 convention; normalized /100 by @zeroerp/pack-th parser)
    { currency_id: "JPY", buying_transfer: "22.4500", selling: "23.1500" },
  ];

  const dataDetail: Array<Record<string, string>> = [];
  while (cursor <= end) {
    const dow = cursor.getUTCDay();
    if (dow >= 1 && dow <= 5) {
      const period = cursor.toISOString().slice(0, 10);
      for (const f of fixtures) {
        dataDetail.push({
          period,
          currency_id: f.currency_id,
          buying_transfer: f.buying_transfer,
          selling: f.selling,
        });
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return {
    result: {
      timestamp: new Date().toISOString(),
      data: {
        data_detail: dataDetail,
      },
    },
  };
}

export function resolveBotFxConfigFromEnv(): { mode: BotFxMode; apiKey: string } {
  const apiKey = (process.env.ZEROERP_BOT_API_KEY ?? "").trim();
  const explicit = (process.env.ZEROERP_BOT_FX_MODE ?? "").trim().toLowerCase();
  if (explicit === "live" || explicit === "mock" || explicit === "disabled") {
    return { mode: explicit, apiKey };
  }
  return { mode: apiKey.length > 0 ? "live" : "mock", apiKey };
}

/**
 * HTTPS client for Bank of Thailand (BOT) v2 `DAILY_AVG_EXG_RATE/`:
 * - Enforces `gateway.api.bot.or.th` host allowlist and rejects cross-host redirects.
 * - Enforces <= 31 inclusive days, 2,500 ms abort timeout, <= 1 MB response cap,
 *   and single-flight deduplication per period window.
 * - Supports `live | mock | disabled` modes for zero-credential local cold start.
 */
export class BotFxClient implements CentralBankFxTransport {
  readonly mode: BotFxMode;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxBodyBytes: number;
  private readonly fetchFn: typeof fetch;
  private readonly inFlight = new Map<string, Promise<unknown | null>>();

  constructor(options: BotFxClientOptions = {}) {
    const env = resolveBotFxConfigFromEnv();
    this.mode = options.mode ?? env.mode;
    this.apiKey = options.apiKey ?? env.apiKey;
    this.baseUrl = options.baseUrl ?? DEFAULT_BOT_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.fetchFn = options.fetchFn ?? fetch;

    if (this.mode === "live") {
      const parsed = new URL(this.baseUrl);
      if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== BOT_ALLOWED_HOST) {
        throw new Error(
          `BOT_FX_HOST_NOT_ALLOWED: BOT client only permits https://${BOT_ALLOWED_HOST}`,
        );
      }
    }
  }

  async fetchMonthlyPayload(input: {
    startPeriod: FiscalDate;
    endPeriod: FiscalDate;
  }): Promise<unknown | null> {
    if (this.mode === "disabled") {
      return null;
    }

    const days = inclusiveCalendarDays(input.startPeriod, input.endPeriod);
    if (days < 1 || days > 31) {
      throw new Error(
        `BOT_FX_WINDOW_INVALID: BOT v2 requires 1..31 inclusive days (got ${days} for ${input.startPeriod}..${input.endPeriod})`,
      );
    }

    if (this.mode === "mock") {
      return buildMockBotV2Payload(input.startPeriod, input.endPeriod);
    }

    if (!this.apiKey) {
      throw new Error("BOT_FX_API_KEY_MISSING: ZEROERP_BOT_API_KEY is required in live mode");
    }

    const key = `${input.startPeriod}:${input.endPeriod}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = this.executeLiveFetch(input.startPeriod, input.endPeriod).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async executeLiveFetch(startPeriod: FiscalDate, endPeriod: FiscalDate): Promise<unknown> {
    const url = new URL(this.baseUrl);
    url.searchParams.set("start_period", startPeriod);
    url.searchParams.set("end_period", endPeriod);

    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== BOT_ALLOWED_HOST) {
      throw new Error(`BOT_FX_HOST_NOT_ALLOWED: disallowed host ${url.hostname}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(url.toString(), {
        method: "GET",
        headers: {
          Authorization: this.apiKey,
          accept: "application/json",
        },
        redirect: "manual",
        signal: controller.signal,
      });

      // Reject cross-host or unexpected redirects
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location") ?? "";
        const targetHost = loc ? new URL(loc, url).hostname.toLowerCase() : "";
        throw new Error(
          `BOT_FX_REDIRECT_REJECTED: refused HTTP ${res.status} redirect to ${targetHost || "unknown"}`,
        );
      }

      if (!res.ok) {
        throw new Error(`BOT_FX_HTTP_ERROR: BOT v2 returned HTTP ${res.status}`);
      }

      const contentLenHeader = res.headers.get("content-length");
      if (contentLenHeader) {
        const declared = Number.parseInt(contentLenHeader, 10);
        if (Number.isFinite(declared) && declared > this.maxBodyBytes) {
          throw new Error(`BOT_FX_BODY_TOO_LARGE: response exceeded ${this.maxBodyBytes} byte cap`);
        }
      }

      // Stream-read with hard 1 MB cap
      const reader = res.body?.getReader();
      if (!reader) {
        const text = await res.text();
        if (new TextEncoder().encode(text).byteLength > this.maxBodyBytes) {
          throw new Error(`BOT_FX_BODY_TOO_LARGE: response exceeded ${this.maxBodyBytes} byte cap`);
        }
        return JSON.parse(text);
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > this.maxBodyBytes) {
          await reader.cancel();
          throw new Error(`BOT_FX_BODY_TOO_LARGE: response exceeded ${this.maxBodyBytes} byte cap`);
        }
        chunks.push(value);
      }

      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      const text = new TextDecoder("utf-8").decode(merged);
      return JSON.parse(text);
    } finally {
      clearTimeout(timer);
    }
  }
}
