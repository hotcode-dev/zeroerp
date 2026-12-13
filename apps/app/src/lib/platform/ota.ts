import {
  canonicalizeOtaManifestPayload,
  isSemverGt,
  isSemverGte,
  type OtaPublicKeyEntry,
  type OtaReleaseManifest,
} from "@zeroerp/contracts";
import { getNativeVersion, getPlatform, getWebVersion, isNativePlatform } from "./bridge.ts";

export interface OtaVerifyOptions {
  pinnedKeys: readonly OtaPublicKeyEntry[];
  expectedChannel: string;
  nativeVersion: string;
  currentWebVersion: string;
  bundleUrl: string;
  allowHttpInDev?: boolean;
}

export interface OtaVerifyResult {
  ok: boolean;
  reason?: string;
}

export interface StagedOtaUpdate {
  version: string;
  bundleId: string;
  applyNow: () => Promise<void>;
}

const OTA_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

let fatalBootError = false;
let sentinelInstalled = false;
let lastOtaCheckAt = 0;

export function __resetOtaStateForTest(): void {
  fatalBootError = false;
  lastOtaCheckAt = 0;
}

export function __markFatalBootErrorForTest(): void {
  fatalBootError = true;
}

/**
 * Installs a lightweight boot-error sentinel on native mobile so broken OTA bundles
 * withhold `notifyAppReady()` and trigger `@capgo/capacitor-updater`'s 10s rollback.
 */
export function installBootErrorSentinel(): void {
  if (!isNativePlatform() || sentinelInstalled || typeof window === "undefined") return;
  sentinelInstalled = true;
  window.addEventListener("error", () => {
    fatalBootError = true;
  });
  window.addEventListener("unhandledrejection", () => {
    fatalBootError = true;
  });
}

/**
 * Calls `CapacitorUpdater.notifyAppReady()` strictly based on local JS/SvelteKit hydration health.
 * Zero network dependency: offline boots and `426 native` responses never cause false web-bundle reverts.
 */
export async function markBundleReady(): Promise<boolean> {
  if (!isNativePlatform() || fatalBootError) return false;
  try {
    const { CapacitorUpdater } = await import("@capgo/capacitor-updater");
    await CapacitorUpdater.notifyAppReady();
    return true;
  } catch {
    return false;
  }
}

function decodeBase64(raw: string): Uint8Array {
  const clean = raw.trim();
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Accepts either a 32-byte raw base64 Ed25519 public key or an SPKI PEM Ed25519 public key.
 */
export function parsePinnedEd25519PublicKey(keyStr: string): Uint8Array | null {
  try {
    const stripped = keyStr
      .replace(/-----BEGIN PUBLIC KEY-----/g, "")
      .replace(/-----END PUBLIC KEY-----/g, "")
      .replace(/\s+/g, "");
    const bytes = decodeBase64(stripped);
    if (bytes.length === 32) return bytes;
    if (bytes.length === 44) {
      for (let i = 0; i < ED25519_SPKI_PREFIX.length; i++) {
        if (bytes[i] !== ED25519_SPKI_PREFIX[i]) return null;
      }
      return bytes.slice(12);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Verifies an OTA manifest using lazy-loaded `@noble/ed25519` (universal iOS 14+ / Android WebView support)
 * and enforces channel match, `minNativeVersion`, monotonic semver, and HTTPS bundle URL.
 */
export async function verifyOtaManifest(
  manifest: OtaReleaseManifest,
  opts: OtaVerifyOptions,
): Promise<OtaVerifyResult> {
  const keyEntry = opts.pinnedKeys.find((k) => k.kid === manifest.kid);
  if (!keyEntry) {
    return { ok: false, reason: `Unknown OTA signing key id: ${manifest.kid}` };
  }

  const pubBytes = parsePinnedEd25519PublicKey(keyEntry.publicKey);
  if (!pubBytes) {
    return { ok: false, reason: "Invalid pinned Ed25519 public key format." };
  }

  let sigBytes: Uint8Array;
  try {
    sigBytes = decodeBase64(manifest.manifestSignature);
  } catch {
    return { ok: false, reason: "Malformed manifest signature base64." };
  }

  const canonical = canonicalizeOtaManifestPayload(manifest);
  const msgBytes = new TextEncoder().encode(canonical);

  const ed = await import("@noble/ed25519");
  const sigValid = await ed.verifyAsync(sigBytes, msgBytes, pubBytes).catch(() => false);
  if (!sigValid) {
    return { ok: false, reason: "Ed25519 manifest signature verification failed." };
  }

  if (manifest.channel !== opts.expectedChannel) {
    return {
      ok: false,
      reason: `Manifest channel '${manifest.channel}' does not match '${opts.expectedChannel}'.`,
    };
  }

  if (!isSemverGte(opts.nativeVersion, manifest.minNativeVersion)) {
    return {
      ok: false,
      reason: `Native version ${opts.nativeVersion} is below minNativeVersion ${manifest.minNativeVersion}.`,
    };
  }

  if (!isSemverGt(manifest.version, opts.currentWebVersion)) {
    return {
      ok: false,
      reason: `Incoming version ${manifest.version} is not newer than ${opts.currentWebVersion}.`,
    };
  }

  if (!opts.allowHttpInDev && !opts.bundleUrl.startsWith("https://")) {
    return { ok: false, reason: "OTA bundle URL must use https:// in release builds." };
  }

  return { ok: true };
}

function getPinnedKeysFromBuild(): OtaPublicKeyEntry[] {
  try {
    const raw =
      typeof __ZEROERP_OTA_PUBLIC_KEYS__ === "string" ? __ZEROERP_OTA_PUBLIC_KEYS__ : "[]";
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as OtaPublicKeyEntry[]) : [];
  } catch {
    return [];
  }
}

/**
 * Throttled background OTA check on native mobile:
 * 1. Fetches signed manifest from `__ZEROERP_OTA_URL__`.
 * 2. Verifies Ed25519 signature, channel, `minNativeVersion`, monotonic semver, and HTTPS URL.
 * 3. Downloads with Capgo native SHA-256 checksum check and schedules via `CapacitorUpdater.next()`.
 */
export async function checkAndStageOtaUpdate(
  opts: { force?: boolean } = {},
): Promise<StagedOtaUpdate | null> {
  if (!isNativePlatform()) return null;
  const otaUrl = typeof __ZEROERP_OTA_URL__ === "string" ? __ZEROERP_OTA_URL__.trim() : "";
  const pinnedKeys = getPinnedKeysFromBuild();
  if (!otaUrl || pinnedKeys.length === 0) return null;

  const now = Date.now();
  if (!opts.force && now - lastOtaCheckAt < OTA_CHECK_INTERVAL_MS) {
    return null;
  }
  lastOtaCheckAt = now;

  const expectedChannel =
    typeof __ZEROERP_OTA_CHANNEL__ === "string" && __ZEROERP_OTA_CHANNEL__.trim()
      ? __ZEROERP_OTA_CHANNEL__.trim()
      : "production";
  const nativeVersion = getNativeVersion() ?? "0.1.0";
  const currentWebVersion = getWebVersion();

  const { CapacitorUpdater } = await import("@capgo/capacitor-updater");
  const current = await CapacitorUpdater.current().catch(() => null);
  const activeBundleVersion = current?.bundle?.version || "builtin";

  const res = await fetch(otaUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      platform: getPlatform(),
      version_build: nativeVersion,
      version_name: activeBundleVersion,
      app_id: "dev.hotcode.zeroerp",
      defaultChannel: expectedChannel,
    }),
  });
  if (!res.ok) return null;

  const body = (await res.json().catch(() => null)) as {
    message?: string;
    url?: string;
    checksum?: string;
    version?: string;
    manifest?: OtaReleaseManifest;
  } | null;
  if (!body || body.message === "up_to_date" || !body.manifest || !body.url) {
    return null;
  }

  const verified = await verifyOtaManifest(body.manifest, {
    pinnedKeys,
    expectedChannel,
    nativeVersion,
    currentWebVersion,
    bundleUrl: body.url,
    allowHttpInDev: Boolean(import.meta.env?.DEV) || import.meta.env?.MODE === "development",
  });
  if (!verified.ok) return null;

  const bundle = await CapacitorUpdater.download({
    url: body.url,
    version: body.manifest.version,
    checksum: body.manifest.sha256,
  });
  await CapacitorUpdater.next({ id: bundle.id });

  return {
    version: body.manifest.version,
    bundleId: bundle.id,
    applyNow: async () => {
      await CapacitorUpdater.set({ id: bundle.id });
    },
  };
}
