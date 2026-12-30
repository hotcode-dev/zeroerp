import { describe, expect, test } from "bun:test";
import { CONNECTOR_ENV_VAR_PATTERN } from "@zeroerp/contracts";
import {
  CONNECTOR_ENV_VAR_REGEX,
  ConnectorSyncError,
  computeConnectorLineFingerprint,
  validateConnectorConfigEnvVars,
} from "../src/connector-sync.service.ts";

describe("ConnectorSyncService unit helpers", () => {
  test("computeConnectorLineFingerprint is deterministic and shared across webhook and pull paths", () => {
    const fp1 = computeConnectorLineFingerprint("bank-1", "stripe", "txn_123");
    const fp2 = computeConnectorLineFingerprint("bank-1", "stripe", "txn_123");
    const fp3 = computeConnectorLineFingerprint("bank-1", "wise", "txn_123");
    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fp3);
    expect(fp1).toHaveLength(64);
  });

  test("validateConnectorConfigEnvVars allows ZEROERP_CONN_* and rejects arbitrary env names", () => {
    expect(() =>
      validateConnectorConfigEnvVars({
        apiKeyEnvVar: "ZEROERP_CONN_STRIPE_API_KEY",
        webhookSecretEnvVar: "ZEROERP_CONN_STRIPE_WEBHOOK_SECRET",
      }),
    ).not.toThrow();

    expect(() =>
      validateConnectorConfigEnvVars({
        apiKeyEnvVar: "DATABASE_URL",
      }),
    ).toThrow(ConnectorSyncError);
  });

  test("CONNECTOR_ENV_VAR_REGEX is the canonical @zeroerp/contracts pattern (drift gate)", () => {
    // Identity gate: runtime must reuse the single canonical pattern object,
    // not a re-declared local copy — a future allowlist change in contracts
    // propagates here automatically.
    expect(CONNECTOR_ENV_VAR_REGEX).toBe(CONNECTOR_ENV_VAR_PATTERN);
    expect(CONNECTOR_ENV_VAR_REGEX.source).toBe("^ZEROERP_CONN_[A-Z0-9_]+$");
  });

  test("validateConnectorConfigEnvVars error references the canonical pattern source", () => {
    expect(() => validateConnectorConfigEnvVars({ apiKeyEnvVar: "DATABASE_URL" })).toThrow(
      "must match ^ZEROERP_CONN_[A-Z0-9_]+$",
    );
  });
});
