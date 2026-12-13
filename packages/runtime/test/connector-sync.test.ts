import { describe, expect, test } from "bun:test";
import {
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
});
