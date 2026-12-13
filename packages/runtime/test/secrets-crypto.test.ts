import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret, isValidSecretsKeyHex } from "../src/index.ts";

describe("secrets-crypto (AES-256-GCM)", () => {
  const keyHex = randomBytes(32).toString("hex");

  it("encrypts and decrypts UTF-8 secrets with unique IVs", () => {
    const plaintext = JSON.stringify({ clientSecret: "gocspx-super-secret-value" });
    const c1 = encryptSecret(plaintext, keyHex);
    const c2 = encryptSecret(plaintext, keyHex);

    expect(c1.startsWith("v1:")).toBe(true);
    expect(c1).not.toBe(c2);
    expect(decryptSecret(c1, keyHex)).toBe(plaintext);
    expect(decryptSecret(c2, keyHex)).toBe(plaintext);
  });

  it("rejects tampered ciphertext and invalid keys", () => {
    const envelope = encryptSecret("secret", keyHex);
    const parts = envelope.split(":");
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:ff${parts[3]!.slice(2)}`;
    expect(() => decryptSecret(tampered, keyHex)).toThrow();

    const wrongKey = randomBytes(32).toString("hex");
    expect(() => decryptSecret(envelope, wrongKey)).toThrow();

    expect(isValidSecretsKeyHex(keyHex)).toBe(true);
    expect(isValidSecretsKeyHex("short")).toBe(false);
    expect(isValidSecretsKeyHex(undefined)).toBe(false);
  });
});
