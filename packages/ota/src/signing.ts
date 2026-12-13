import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import {
  canonicalizeOtaManifestPayload,
  type OtaPublicKeyEntry,
  type OtaReleaseManifest,
  type OtaReleaseManifestPayload,
} from "@zeroerp/contracts";

export interface GeneratedOtaKeyPair {
  kid: string;
  publicKeyPem: string;
  privateKeyPem: string;
}

export function generateOtaKeyPair(kid: string): GeneratedOtaKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    kid,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function signOtaManifest(
  payload: OtaReleaseManifestPayload,
  privateKeyPem: string,
): OtaReleaseManifest {
  const canonical = canonicalizeOtaManifestPayload(payload);
  const keyObj = createPrivateKey(privateKeyPem);
  const sig = sign(null, Buffer.from(canonical, "utf8"), keyObj).toString("base64");
  return {
    ...payload,
    manifestSignature: sig,
  };
}

const ED25519_SPKI_PREFIX = Buffer.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

function toPublicKeyObject(publicKeyStr: string) {
  const trimmed = publicKeyStr.trim();
  if (trimmed.includes("BEGIN PUBLIC KEY")) {
    return createPublicKey(trimmed);
  }
  const raw = Buffer.from(trimmed, "base64");
  if (raw.length === 32) {
    return createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
  }
  return createPublicKey({ key: raw, format: "der", type: "spki" });
}

export function verifyOtaManifestSignature(
  manifest: OtaReleaseManifest,
  publicKeys: readonly OtaPublicKeyEntry[],
): boolean {
  const entry = publicKeys.find((k) => k.kid === manifest.kid);
  if (!entry) return false;
  try {
    const keyObj = toPublicKeyObject(entry.publicKey);
    const canonical = canonicalizeOtaManifestPayload(manifest);
    const sig = Buffer.from(manifest.manifestSignature, "base64");
    return verify(null, Buffer.from(canonical, "utf8"), keyObj, sig);
  } catch {
    return false;
  }
}

export function parseOtaPublicKeysJson(raw: string | undefined): OtaPublicKeyEntry[] {
  if (!raw?.trim()) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (x): x is OtaPublicKeyEntry =>
      typeof x === "object" &&
      x !== null &&
      typeof (x as OtaPublicKeyEntry).kid === "string" &&
      typeof (x as OtaPublicKeyEntry).publicKey === "string",
  );
}
