import { readFile } from "node:fs/promises";
import type { OtaReleaseManifest } from "@zeroerp/contracts";
import {
  generateOtaKeyPair,
  parseOtaPublicKeysJson,
  sha256Hex,
  signOtaManifest,
  verifyOtaManifestSignature,
} from "./signing.ts";
import { createOtaStoreFromEnv, type OtaObjectStore } from "./store.ts";

export interface PublishOtaBundleInput {
  store: OtaObjectStore;
  zipBytes: Uint8Array;
  channel: string;
  version: string;
  minNativeVersion: string;
  kid: string;
  privateKeyPem: string;
  releasedAt?: string;
}

export async function publishOtaBundle(input: PublishOtaBundleInput): Promise<OtaReleaseManifest> {
  const bundleKey = `ota/bundles/${input.channel}/${input.version}.zip`;
  const sha256 = sha256Hex(input.zipBytes);
  const manifest = signOtaManifest(
    {
      schemaVersion: 1,
      kid: input.kid,
      channel: input.channel,
      version: input.version,
      minNativeVersion: input.minNativeVersion,
      bundleKey,
      sha256,
      sizeBytes: input.zipBytes.byteLength,
      releasedAt: input.releasedAt ?? new Date().toISOString(),
    },
    input.privateKeyPem,
  );

  // Upload immutable bundle first, then atomically update channel latest.json pointer
  await input.store.putObject(bundleKey, input.zipBytes, "application/zip");
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  await input.store.putObject(
    `ota/channels/${input.channel}/latest.json`,
    manifestBytes,
    "application/json",
  );
  return manifest;
}

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "keygen") {
    const kid = getArg(args, "--kid") ?? `key-${new Date().toISOString().slice(0, 10)}`;
    const kp = generateOtaKeyPair(kid);
    console.log(JSON.stringify(kp, null, 2));
    return;
  }

  if (cmd === "publish") {
    const zipPath = getArg(args, "--zip");
    const channel = getArg(args, "--channel") ?? "production";
    const version = getArg(args, "--version");
    const minNativeVersion = getArg(args, "--min-native") ?? "0.1.0";
    const kid = getArg(args, "--kid");
    const privateKeyPem = process.env.ZEROERP_OTA_PRIVATE_KEY;

    if (!zipPath || !version || !kid || !privateKeyPem) {
      console.error(
        "Usage: bun packages/ota/src/cli.ts publish --zip <bundle.zip> --version <semver> --kid <kid> [--channel production] [--min-native 0.1.0] (requires ZEROERP_OTA_PRIVATE_KEY)",
      );
      process.exit(1);
    }

    const zipBytes = new Uint8Array(await readFile(zipPath));
    const store = createOtaStoreFromEnv();
    const manifest = await publishOtaBundle({
      store,
      zipBytes,
      channel,
      version,
      minNativeVersion,
      kid,
      privateKeyPem,
    });
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  if (cmd === "verify") {
    const manifestPath = getArg(args, "--manifest");
    const keys = parseOtaPublicKeysJson(process.env.ZEROERP_OTA_PUBLIC_KEYS);
    if (!manifestPath || keys.length === 0) {
      console.error(
        "Usage: bun packages/ota/src/cli.ts verify --manifest <latest.json> (requires ZEROERP_OTA_PUBLIC_KEYS)",
      );
      process.exit(1);
    }
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as OtaReleaseManifest;
    const ok = verifyOtaManifestSignature(manifest, keys);
    if (!ok) {
      console.error("OTA manifest signature verification FAILED.");
      process.exit(1);
    }
    console.log(
      `Verified OTA manifest ${manifest.channel}@${manifest.version} (kid=${manifest.kid})`,
    );
    return;
  }

  console.error("Commands: keygen | publish | verify");
  process.exit(1);
}

if (import.meta.main) {
  await main();
}
