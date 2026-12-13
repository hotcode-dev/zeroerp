import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ENVELOPE_PREFIX = "v1";
const KEY_HEX_RE = /^[0-9a-f]{64}$/i;

function parseKeyHex(keyHex: string): Buffer {
  const trimmed = keyHex.trim();
  if (!KEY_HEX_RE.test(trimmed)) {
    throw new Error("ZEROERP_SECRETS_KEY must be a 64-character hex string (32 bytes).");
  }
  return Buffer.from(trimmed, "hex");
}

export function isValidSecretsKeyHex(keyHex: string | undefined): boolean {
  return typeof keyHex === "string" && KEY_HEX_RE.test(keyHex.trim());
}

/**
 * Encrypts a UTF-8 plaintext secret using AES-256-GCM.
 * Output format: `v1:<ivHex>:<authTagHex>:<ciphertextHex>`.
 */
export function encryptSecret(plaintext: string, keyHex: string): string {
  const key = parseKeyHex(keyHex);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`;
}

/**
 * Decrypts a `v1:<ivHex>:<authTagHex>:<ciphertextHex>` AES-256-GCM envelope.
 */
export function decryptSecret(envelope: string, keyHex: string): string {
  const key = parseKeyHex(keyHex);
  const parts = envelope.split(":");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) {
    throw new Error("Invalid encrypted secret envelope format.");
  }
  const iv = Buffer.from(parts[1]!, "hex");
  const authTag = Buffer.from(parts[2]!, "hex");
  const ciphertext = Buffer.from(parts[3]!, "hex");
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error("Invalid encrypted secret envelope parameters.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString("utf8");
}
