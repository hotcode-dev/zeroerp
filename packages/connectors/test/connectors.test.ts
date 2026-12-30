import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { CONNECTOR_ENV_VAR_PATTERN } from "@zeroerp/contracts";
import {
  assertAllowedEnvVarName,
  CONNECTOR_ENV_VAR_PATTERN as CONNECTORS_ENV_VAR_PATTERN,
  ConnectorSecurityError,
  fetchPinnedJson,
  resolveConnectorSecrets,
  StripeConnectorConfigSchema,
  stripeConnector,
  stripeMinorToDecimal,
  verifyStripeWebhookSignature,
  WiseConnectorConfigSchema,
  wiseConnector,
} from "../src/index.ts";

describe("@zeroerp/connectors", () => {
  test("ZEROERP_CONN_* allowlist rejects arbitrary env vars (e.g. DATABASE_URL)", () => {
    expect(assertAllowedEnvVarName("ZEROERP_CONN_STRIPE_API_KEY")).toBe(
      "ZEROERP_CONN_STRIPE_API_KEY",
    );
    expect(() => assertAllowedEnvVarName("DATABASE_URL")).toThrow(ConnectorSecurityError);
    expect(() =>
      resolveConnectorSecrets(
        { apiKeyEnvVar: "DATABASE_URL" },
        { apiKey: "ZEROERP_CONN_STRIPE_API_KEY" },
        { DATABASE_URL: "postgres://secret" },
      ),
    ).toThrow(ConnectorSecurityError);
  });

  test("config schemas + re-export reuse the canonical @zeroerp/contracts pattern (drift gate)", () => {
    // The connectors package re-exports the SAME canonical pattern object from
    // @zeroerp/contracts — a local copy could not drift silently.
    expect(CONNECTORS_ENV_VAR_PATTERN).toBe(CONNECTOR_ENV_VAR_PATTERN);
    // Stripe/Wise config env-var fields reject arbitrary names with a
    // byte-identical zod message (no custom message on the shared schema).
    const stripeRes = StripeConnectorConfigSchema.safeParse({ apiKeyEnvVar: "DATABASE_URL" });
    expect(stripeRes.success).toBe(false);
    expect(stripeRes.error?.issues[0]?.message).toBe(
      "Invalid string: must match pattern /^ZEROERP_CONN_[A-Z0-9_]+$/",
    );
    const wiseRes = WiseConnectorConfigSchema.safeParse({ apiKeyEnvVar: "DATABASE_URL" });
    expect(wiseRes.success).toBe(false);
    expect(wiseRes.error?.issues[0]?.message).toBe(
      "Invalid string: must match pattern /^ZEROERP_CONN_[A-Z0-9_]+$/",
    );
    // Well-formed names still parse.
    expect(
      StripeConnectorConfigSchema.safeParse({ apiKeyEnvVar: "ZEROERP_CONN_STRIPE_API_KEY" })
        .success,
    ).toBe(true);
    expect(
      WiseConnectorConfigSchema.safeParse({ apiKeyEnvVar: "ZEROERP_CONN_WISE_API_KEY" }).success,
    ).toBe(true);
  });

  test("fetchPinnedJson blocks unpinned origins (SSRF guard)", async () => {
    await expect(
      fetchPinnedJson("https://169.254.169.254/latest/meta-data", "https://api.stripe.com", {}),
    ).rejects.toThrow(ConnectorSecurityError);
  });

  test("stripeMinorToDecimal handles 0, 2, and 3 decimal ISO-4217 currencies", () => {
    expect(stripeMinorToDecimal(10050, "USD")).toBe("100.50");
    expect(stripeMinorToDecimal(5000, "JPY")).toBe("5000.00");
    expect(stripeMinorToDecimal(1250, "KWD")).toBe("1.25");
  });

  test("Stripe webhook HMAC verification accepts valid signature and rejects stale replay (> 300s)", async () => {
    const secret = "whsec_test_12345";
    const body = JSON.stringify({
      id: "evt_1",
      type: "balance_transaction.created",
      data: {
        object: {
          id: "txn_live_1",
          object: "balance_transaction",
          currency: "usd",
          net: 9700,
          fee: 300,
          created: 1765000000,
          description: "Invoice #1",
        },
      },
    });
    const raw = new TextEncoder().encode(body).buffer;
    const nowSec = 1765000100;
    const sig = createHmac("sha256", secret).update(`${nowSec}.${body}`).digest("hex");

    expect(verifyStripeWebhookSignature(`t=${nowSec},v1=${sig}`, raw, secret, nowSec * 1000)).toBe(
      true,
    );
    // Stale replay (400s later) must fail
    expect(
      verifyStripeWebhookSignature(`t=${nowSec},v1=${sig}`, raw, secret, (nowSec + 400) * 1000),
    ).toBe(false);
    // Tampered signature must fail
    expect(
      verifyStripeWebhookSignature(`t=${nowSec},v1=${"0".repeat(64)}`, raw, secret, nowSec * 1000),
    ).toBe(false);

    const parsed = stripeConnector.parseWebhookEvent!(body);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.externalEventId).toBe("txn_live_1");
    expect(parsed[0]?.amountTx).toBe("97.00");
    expect(parsed[0]?.feeTx).toBe("3.00");
  });

  test("Stripe and Wise pullEvents work in deterministic mock mode without credentials", async () => {
    const stripeRes = await stripeConnector.pullEvents!({
      config: { currency: "USD" },
      secrets: {},
      cursor: {},
      sinceDate: "2026-12-05",
    });
    expect(stripeRes.events.length).toBe(2);
    expect(stripeRes.events[0]?.currency).toBe("USD");
    expect(stripeRes.hasMore).toBe(false);

    const wiseRes = await wiseConnector.pullEvents!({
      config: { currency: "EUR" },
      secrets: {},
      cursor: {},
      sinceDate: "2026-12-06",
    });
    expect(wiseRes.events.length).toBe(2);
    expect(wiseRes.events[0]?.currency).toBe("EUR");
    expect(wiseRes.events[1]?.amountTx).toBe("-145.50");
  });
});
