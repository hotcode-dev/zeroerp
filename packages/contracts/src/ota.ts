export interface OtaPublicKeyEntry {
  kid: string;
  /** Raw 32-byte Ed25519 public key encoded as base64 or SPKI PEM string. */
  publicKey: string;
}

export interface OtaReleaseManifestPayload {
  schemaVersion: 1;
  kid: string;
  channel: string;
  version: string;
  minNativeVersion: string;
  bundleKey: string;
  sha256: string;
  sizeBytes: number;
  releasedAt: string;
}

export interface OtaReleaseManifest extends OtaReleaseManifestPayload {
  /** Base64-encoded Ed25519 signature over UTF-8 bytes of canonicalizeOtaManifestPayload(payload). */
  manifestSignature: string;
}

/**
 * Deterministic sorted-key compact JSON serialization over the 9 unsigned manifest fields.
 * Shared by `@zeroerp/ota` (signing & server verification) and `apps/app` (client verification).
 */
export function canonicalizeOtaManifestPayload(payload: OtaReleaseManifestPayload): string {
  return JSON.stringify({
    bundleKey: payload.bundleKey,
    channel: payload.channel,
    kid: payload.kid,
    minNativeVersion: payload.minNativeVersion,
    releasedAt: payload.releasedAt,
    schemaVersion: payload.schemaVersion,
    sha256: payload.sha256,
    sizeBytes: payload.sizeBytes,
    version: payload.version,
  });
}

/** Semver parser accepting `major.minor.patch` or `major.minor` (missing patch treated as 0). */
export function compareSemver(a: string, b: string): number | null {
  const ma = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(a.trim());
  const mb = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(b.trim());
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i++) {
    const na = Number.parseInt(ma[i] ?? "0", 10);
    const nb = Number.parseInt(mb[i] ?? "0", 10);
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return 0;
}

export function isSemverGt(a: string, b: string): boolean {
  const cmp = compareSemver(a, b);
  return cmp !== null && cmp > 0;
}

export function isSemverGte(a: string, b: string): boolean {
  const cmp = compareSemver(a, b);
  return cmp !== null && cmp >= 0;
}

export function isSemverLt(a: string, b: string): boolean {
  const cmp = compareSemver(a, b);
  return cmp !== null && cmp < 0;
}
