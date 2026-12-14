import { createHmac, timingSafeEqual } from "node:crypto";
import type { CurrencyCode, DecimalString, FiscalDate } from "@zeroerp/contracts";
import type { ExternalConnector, NormalizedConnectorEvent } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import { z } from "zod";
import { fetchPinnedJson } from "./secret-resolver.ts";

const STRIPE_ORIGIN = "https://api.stripe.com";
const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

const ZERO_DECIMAL_CURRENCIES = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "UGX", "RWF"]);
const THREE_DECIMAL_CURRENCIES = new Set(["KWD", "BHD", "OMR", "JOD", "TND"]);

export function stripeMinorToDecimal(minorUnits: number | string, currency: string): DecimalString {
  const ccy = currency.toUpperCase();
  const exp = ZERO_DECIMAL_CURRENCIES.has(ccy) ? 0 : THREE_DECIMAL_CURRENCIES.has(ccy) ? 3 : 2;
  const divisor = new Decimal(10).pow(exp);
  return new Decimal(minorUnits)
    .div(divisor)
    .toDecimalPlaces(exp === 0 ? 2 : exp, Decimal.ROUND_HALF_UP)
    .toFixed(2);
}

function unixSecondsToFiscalDate(ts: number): FiscalDate {
  return new Date(ts * 1000).toISOString().slice(0, 10) as FiscalDate; // financial-math-ok
}

export const StripeConnectorConfigSchema = z.object({
  mode: z.enum(["live", "mock"]).optional(),
  apiKeyEnvVar: z
    .string()
    .regex(/^ZEROERP_CONN_[A-Z0-9_]+$/)
    .optional(),
  webhookSecretEnvVar: z
    .string()
    .regex(/^ZEROERP_CONN_[A-Z0-9_]+$/)
    .optional(),
  currency: z.string().length(3).optional(),
});

export function parseStripeSignatureHeader(header: string): {
  timestamp: number | null;
  v1Signatures: string[];
} {
  let timestamp: number | null = null;
  const v1Signatures: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "t" && v && /^\d+$/.test(v)) {
      timestamp = Number.parseInt(v, 10);
    } else if (k === "v1" && v) {
      v1Signatures.push(v);
    }
  }
  return { timestamp, v1Signatures };
}

export function verifyStripeWebhookSignature(
  signatureHeader: string | null,
  rawBody: ArrayBuffer,
  webhookSecret: string,
  nowMs: number = Date.now(),
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const { timestamp, v1Signatures } = parseStripeSignatureHeader(signatureHeader);
  if (timestamp === null || v1Signatures.length === 0) return false;

  const nowSec = Math.floor(nowMs / 1000); // financial-math-ok
  const ageSec = Math.abs(nowSec - timestamp); // financial-math-ok
  if (ageSec > STRIPE_WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }

  const payload = new TextDecoder("utf-8").decode(rawBody);
  const expectedHex = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");

  for (const sig of v1Signatures) {
    const actualBuf = Buffer.from(sig, "utf8");
    if (actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

function normalizeBalanceTransaction(
  txn: Record<string, unknown>,
): NormalizedConnectorEvent | null {
  const id = typeof txn.id === "string" ? txn.id : null;
  const currency =
    typeof txn.currency === "string" ? (txn.currency.toUpperCase() as CurrencyCode) : null;
  const net = typeof txn.net === "number" || typeof txn.net === "string" ? txn.net : null;
  const created = typeof txn.created === "number" ? txn.created : null;
  if (!id || !currency || net === null || created === null) return null;

  const fee = typeof txn.fee === "number" || typeof txn.fee === "string" ? txn.fee : 0;
  const feeDecimal = new Decimal(stripeMinorToDecimal(fee, currency));
  const description =
    typeof txn.description === "string" && txn.description.trim().length > 0
      ? txn.description.trim()
      : `Stripe ${typeof txn.type === "string" ? txn.type : "transaction"} ${id}`;

  return {
    externalEventId: id,
    eventDate: unixSecondsToFiscalDate(created),
    amountTx: stripeMinorToDecimal(net, currency),
    currency,
    description,
    reference: typeof txn.source === "string" ? txn.source : id,
    ...(feeDecimal.gt(0) ? { feeTx: feeDecimal.toFixed(2) } : {}),
    rawPayload: txn,
  };
}

function buildMockStripeEvents(
  currency: CurrencyCode,
  sinceDate?: FiscalDate,
): NormalizedConnectorEvent[] {
  const date = (sinceDate ?? "2026-12-05") as FiscalDate;
  return [
    {
      externalEventId: `txn_mock_stripe_001_${currency.toLowerCase()}`,
      eventDate: date,
      amountTx: "970.70",
      currency,
      description: "Stripe Charge — Mock SaaS Invoice #1001",
      reference: "ch_mock_1001",
      feeTx: "29.30",
      rawPayload: {
        id: `txn_mock_stripe_001_${currency.toLowerCase()}`,
        type: "charge",
        mock: true,
      },
    },
    {
      externalEventId: `txn_mock_stripe_002_${currency.toLowerCase()}`,
      eventDate: date,
      amountTx: "485.20",
      currency,
      description: "Stripe Charge — Mock SaaS Invoice #1002",
      reference: "ch_mock_1002",
      feeTx: "14.80",
      rawPayload: {
        id: `txn_mock_stripe_002_${currency.toLowerCase()}`,
        type: "charge",
        mock: true,
      },
    },
  ];
}

export const stripeConnector: ExternalConnector = {
  moduleApiVersion: 1,
  connectorApiVersion: 1,
  id: "connector.stripe",
  description:
    "Stripe payment gateway webhook and balance transaction sync for automatic reconciliation.",
  translations: {
    th: {
      "module.description": "เชื่อมต่อ Stripe webhook และดึงรายการธุรกรรมเพื่อกระทบยอดบัญชีอัตโนมัติ",
    },
  },
  packageName: "@zeroerp/connectors",
  version: "0.1.0",
  kind: "connector",
  provider: "stripe",
  builtin: false,
  configSchema: StripeConnectorConfigSchema,

  async verifyWebhook(req, rawBody, secrets) {
    const secret = secrets.webhookSecret ?? "";
    const sig = req.headers.get("stripe-signature");
    return verifyStripeWebhookSignature(sig, rawBody, secret);
  },

  parseWebhookEvent(rawBody: string): NormalizedConnectorEvent[] {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    const dataObj =
      parsed.data && typeof parsed.data === "object"
        ? ((parsed.data as Record<string, unknown>).object as Record<string, unknown> | undefined)
        : undefined;
    if (!dataObj) return [];

    // Support direct balance_transaction or charge/payout webhook objects
    if (dataObj.object === "balance_transaction") {
      const ev = normalizeBalanceTransaction(dataObj);
      return ev ? [ev] : [];
    }

    const id =
      typeof dataObj.balance_transaction === "string"
        ? dataObj.balance_transaction
        : typeof dataObj.id === "string"
          ? dataObj.id
          : typeof parsed.id === "string"
            ? parsed.id
            : null;
    const currency =
      typeof dataObj.currency === "string"
        ? (dataObj.currency.toUpperCase() as CurrencyCode)
        : null;
    const amountRaw =
      typeof dataObj.net === "number"
        ? dataObj.net
        : typeof dataObj.amount === "number"
          ? dataObj.amount
          : null;
    const created = typeof dataObj.created === "number" ? dataObj.created : null;
    if (!id || !currency || amountRaw === null || created === null) return [];

    const isOutflow = dataObj.object === "payout" || dataObj.object === "refund";
    const signedMinor = isOutflow ? new Decimal(amountRaw).neg().toString() : String(amountRaw);
    const description =
      typeof dataObj.description === "string" && dataObj.description.trim().length > 0
        ? dataObj.description.trim()
        : `Stripe ${String(parsed.type ?? dataObj.object ?? "event")} ${id}`;

    return [
      {
        externalEventId: id,
        eventDate: unixSecondsToFiscalDate(created),
        amountTx: stripeMinorToDecimal(signedMinor, currency),
        currency,
        description,
        reference: typeof dataObj.id === "string" ? dataObj.id : id,
        rawPayload: parsed,
      },
    ];
  },

  async pullEvents(input) {
    const mode = input.config.mode;
    const apiKey = input.secrets.apiKey;
    const currency = (
      typeof input.config.currency === "string" ? input.config.currency.toUpperCase() : "USD"
    ) as CurrencyCode;

    if (mode === "mock" || !apiKey) {
      const events = buildMockStripeEvents(currency, input.sinceDate);
      return {
        events,
        nextCursor: {
          lastEventId: events.at(-1)?.externalEventId ?? null,
          mode: "mock",
        },
        hasMore: false,
      };
    }

    const maxPages = Math.min(Math.max(input.maxPages ?? 5, 1), 20);
    let startingAfter =
      typeof input.cursor.startingAfter === "string" ? input.cursor.startingAfter : undefined;
    const events: NormalizedConnectorEvent[] = [];
    let hasMore = false;

    for (let page = 0; page < maxPages; page++) {
      // financial-math-ok
      const url = new URL(`${STRIPE_ORIGIN}/v1/balance_transactions`);
      url.searchParams.set("limit", "100");
      if (startingAfter) url.searchParams.set("starting_after", startingAfter);
      if (input.sinceDate) {
        const gte = Math.floor(Date.parse(`${input.sinceDate}T00:00:00Z`) / 1000); // financial-math-ok
        if (!Number.isNaN(gte)) url.searchParams.set("created[gte]", String(gte));
      }

      const json = (await fetchPinnedJson(url.toString(), STRIPE_ORIGIN, {
        method: "GET",
        headers: {
          authorization: `Bearer ${apiKey}`,
          accept: "application/json",
        },
      })) as { data?: Array<Record<string, unknown>>; has_more?: boolean };

      const batch = Array.isArray(json.data) ? json.data : [];
      for (const txn of batch) {
        const ev = normalizeBalanceTransaction(txn);
        if (ev) events.push(ev);
      }

      hasMore = Boolean(json.has_more);
      const last = batch.at(-1);
      if (last && typeof last.id === "string") {
        startingAfter = last.id;
      }
      if (!hasMore || batch.length === 0) break;
    }

    return {
      events,
      nextCursor: startingAfter ? { startingAfter } : { ...input.cursor },
      hasMore,
    };
  },
};
