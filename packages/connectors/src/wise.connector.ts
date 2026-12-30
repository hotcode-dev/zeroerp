import {
  ConnectorEnvVarNameSchema,
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
} from "@zeroerp/contracts";
import type { ExternalConnector, NormalizedConnectorEvent } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import { z } from "zod";
import { fetchPinnedJson } from "./secret-resolver.ts";

const WISE_ORIGIN = "https://api.transferwise.com";

export const WiseConnectorConfigSchema = z.object({
  mode: z.enum(["live", "mock"]).optional(),
  apiKeyEnvVar: ConnectorEnvVarNameSchema.optional(),
  profileId: z.string().min(1).optional(),
  balanceId: z.string().min(1).optional(),
  currency: z.string().length(3).optional(),
});

function buildMockWiseEvents(
  currency: CurrencyCode,
  sinceDate?: FiscalDate,
): NormalizedConnectorEvent[] {
  const date = (sinceDate ?? "2026-12-06") as FiscalDate;
  return [
    {
      externalEventId: `wise_mock_001_${currency.toLowerCase()}`,
      eventDate: date,
      amountTx: "2500.00",
      currency,
      description: "Wise Transfer — Mock Client Wire",
      reference: "WISE-REF-001",
      rawPayload: { referenceNumber: `wise_mock_001_${currency.toLowerCase()}`, mock: true },
    },
    {
      externalEventId: `wise_mock_002_${currency.toLowerCase()}`,
      eventDate: date,
      amountTx: "-145.50",
      currency,
      description: "Wise Card — Mock Cloud Hosting",
      reference: "WISE-REF-002",
      feeTx: "1.25",
      rawPayload: { referenceNumber: `wise_mock_002_${currency.toLowerCase()}`, mock: true },
    },
  ];
}

export const wiseConnector: ExternalConnector = {
  moduleApiVersion: 1,
  connectorApiVersion: 1,
  id: "connector.wise",
  description: "Wise multi-currency business account statement and transfer sync.",
  translations: {
    th: {
      "module.description": "เชื่อมต่อบัญชีธุรกิจหลายสกุลเงิน Wise เพื่อดึงรายการเดินบัญชีและการโอนเงิน",
    },
  },
  packageName: "@zeroerp/connectors",
  version: "0.1.0",
  kind: "connector",
  provider: "wise",
  builtin: false,
  configSchema: WiseConnectorConfigSchema,

  async pullEvents(input) {
    const mode = input.config.mode;
    const apiKey = input.secrets.apiKey;
    const currency = (
      typeof input.config.currency === "string" ? input.config.currency.toUpperCase() : "USD"
    ) as CurrencyCode;

    if (mode === "mock" || !apiKey) {
      const events = buildMockWiseEvents(currency, input.sinceDate);
      return {
        events,
        nextCursor: {
          since: new Date().toISOString(),
          lastEventId: events.at(-1)?.externalEventId ?? null,
          mode: "mock",
        },
        hasMore: false,
      };
    }

    const profileId = String(input.config.profileId ?? "");
    const balanceId = String(input.config.balanceId ?? "");
    if (!profileId || !balanceId) {
      throw new Error("Wise live sync requires config.profileId and config.balanceId");
    }

    const intervalStart =
      typeof input.cursor.since === "string"
        ? input.cursor.since
        : input.sinceDate
          ? `${input.sinceDate}T00:00:00.000Z`
          : new Date(Date.now() - 30 * 86_400_000).toISOString(); // financial-math-ok
    const intervalEnd = new Date().toISOString();

    const url = new URL(
      `${WISE_ORIGIN}/v1/profiles/${encodeURIComponent(profileId)}/balance-statements/${encodeURIComponent(balanceId)}/statement.json`,
    );
    url.searchParams.set("currency", currency);
    url.searchParams.set("intervalStart", intervalStart);
    url.searchParams.set("intervalEnd", intervalEnd);
    url.searchParams.set("type", "COMPACT");

    const json = (await fetchPinnedJson(url.toString(), WISE_ORIGIN, {
      method: "GET",
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
      },
    })) as {
      transactions?: Array<{
        referenceNumber?: string;
        date?: string;
        amount?: { value?: number | string; currency?: string };
        totalFees?: { value?: number | string };
        details?: { description?: string; paymentReference?: string };
      }>;
    };

    const events: NormalizedConnectorEvent[] = [];
    for (const txn of json.transactions ?? []) {
      if (!txn.referenceNumber || !txn.date || txn.amount?.value === undefined) continue;
      const amt = new Decimal(txn.amount.value)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .toFixed(2);
      const feeVal =
        txn.totalFees?.value !== undefined
          ? new Decimal(txn.totalFees.value).abs()
          : new Decimal(0);
      const ccy = (txn.amount.currency ?? currency).toUpperCase() as CurrencyCode;
      events.push({
        externalEventId: txn.referenceNumber,
        eventDate: txn.date.slice(0, 10) as FiscalDate,
        amountTx: amt as DecimalString,
        currency: ccy,
        description: txn.details?.description ?? `Wise ${txn.referenceNumber}`,
        reference: txn.details?.paymentReference ?? txn.referenceNumber,
        ...(feeVal.gt(0) ? { feeTx: feeVal.toFixed(2) as DecimalString } : {}),
        rawPayload: txn as Record<string, unknown>,
      });
    }

    return {
      events,
      nextCursor: { since: intervalEnd },
      hasMore: false,
    };
  },
};
