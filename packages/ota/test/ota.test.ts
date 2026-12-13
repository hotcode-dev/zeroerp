import { afterAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertValidOtaKey,
  createOtaRoutes,
  generateOtaKeyPair,
  LocalFsOtaStore,
  publishOtaBundle,
  verifyOtaManifestSignature,
} from "../src/index.ts";

describe("Phase 2B.4 — @zeroerp/ota (Ed25519 signing, OtaObjectStore & HTTP protocol)", () => {
  const storeDir = join(tmpdir(), `zeroerp-ota-test-${Date.now()}`);
  const store = new LocalFsOtaStore(storeDir);
  const keyV1 = generateOtaKeyPair("2026-q4");
  const keyV2 = generateOtaKeyPair("2027-q1");

  const publicKeys = [
    { kid: keyV1.kid, publicKey: keyV1.publicKeyPem },
    { kid: keyV2.kid, publicKey: keyV2.publicKeyPem },
  ];

  const otaApp = createOtaRoutes({
    store,
    publicKeys,
    publicOrigin: "https://ota.zeroerp.test",
    defaultChannel: "production",
  });

  afterAll(async () => {
    await rm(storeDir, { recursive: true, force: true });
  });

  test("rejects keys outside ota/ or containing path traversal", () => {
    expect(() => assertValidOtaKey("other/file.zip")).toThrow();
    expect(() => assertValidOtaKey("ota/../secret.txt")).toThrow();
    expect(assertValidOtaKey("ota/bundles/production/0.1.1.zip")).toBe(
      "ota/bundles/production/0.1.1.zip",
    );
  });

  test("publishes signed bundle, serves POST /latest for builtin & older web, and streams GET /bundles", async () => {
    const zipBytes = new TextEncoder().encode("PK\x03\x04mock-zip-bundle-v0.2.0");
    const manifest = await publishOtaBundle({
      store,
      zipBytes,
      channel: "production",
      version: "0.2.0",
      minNativeVersion: "0.1.0",
      kid: keyV1.kid,
      privateKeyPem: keyV1.privateKeyPem,
    });

    expect(verifyOtaManifestSignature(manifest, publicKeys)).toBe(true);

    // Fresh store install (version_name: "builtin", version_build: "0.1.0") -> receives 0.2.0
    const resFresh = await otaApp.request("/latest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "ios",
        version_build: "0.1.0",
        version_name: "builtin",
        app_id: "dev.hotcode.zeroerp",
      }),
    });
    expect(resFresh.status).toBe(200);
    const bodyFresh = (await resFresh.json()) as {
      version: string;
      url: string;
      checksum: string;
      manifest: { kid: string; version: string };
    };
    expect(bodyFresh.version).toBe("0.2.0");
    expect(bodyFresh.url).toBe("https://ota.zeroerp.test/api/ota/bundles/production/0.2.0.zip");
    expect(bodyFresh.checksum).toBe(manifest.sha256);
    expect(bodyFresh.manifest.kid).toBe("2026-q4");

    // Already on 0.2.0 -> up_to_date
    const resCurrent = await otaApp.request("/latest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "android",
        version_build: "0.1.0",
        version_name: "0.2.0",
        app_id: "dev.hotcode.zeroerp",
      }),
    });
    expect(resCurrent.status).toBe(200);
    expect(await resCurrent.json()).toEqual({ message: "up_to_date" });

    // Stream bundle with Content-Length & ETag
    const bundleRes = await otaApp.request("/bundles/production/0.2.0.zip");
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get("content-type")).toBe("application/zip");
    expect(bundleRes.headers.get("content-length")).toBe(String(zipBytes.byteLength));
    expect(bundleRes.headers.get("etag")).toBe('"production-0.2.0"');
    const streamed = new Uint8Array(await bundleRes.arrayBuffer());
    expect(streamed).toEqual(zipBytes);
  });

  test("supports zero-downtime key rotation (kid=2027-q1) and enforces minNativeVersion gate", async () => {
    const zipBytes = new TextEncoder().encode("PK\x03\x04mock-zip-bundle-v0.3.0");
    await publishOtaBundle({
      store,
      zipBytes,
      channel: "production",
      version: "0.3.0",
      minNativeVersion: "0.2.0",
      kid: keyV2.kid,
      privateKeyPem: keyV2.privateKeyPem,
    });

    // Old native binary 0.1.0 is gated -> up_to_date
    const resOldNative = await otaApp.request("/latest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "ios",
        version_build: "0.1.0",
        version_name: "0.2.0",
        app_id: "dev.hotcode.zeroerp",
      }),
    });
    expect(resOldNative.status).toBe(200);
    expect(await resOldNative.json()).toEqual({ message: "up_to_date" });

    // Eligible native binary 0.2.0 receives 0.3.0 signed by keyV2
    const resNewNative = await otaApp.request("/latest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "ios",
        version_build: "0.2.0",
        version_name: "0.2.0",
        app_id: "dev.hotcode.zeroerp",
      }),
    });
    expect(resNewNative.status).toBe(200);
    const body = (await resNewNative.json()) as { version: string; manifest: { kid: string } };
    expect(body.version).toBe("0.3.0");
    expect(body.manifest.kid).toBe("2027-q1");
  });

  test("rejects tampered latest.json with 503 OTA_MANIFEST_INVALID and blocks invalid bundle filenames", async () => {
    const raw = await store.getBytes("ota/channels/production/latest.json");
    const parsed = JSON.parse(new TextDecoder().decode(raw!)) as Record<string, unknown>;
    parsed.sha256 = "f".repeat(64);
    await store.putObject(
      "ota/channels/production/latest.json",
      new TextEncoder().encode(JSON.stringify(parsed)),
      "application/json",
    );

    const tamperedRes = await otaApp.request("/latest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "ios",
        version_build: "0.2.0",
        version_name: "0.2.0",
        app_id: "dev.hotcode.zeroerp",
      }),
    });
    expect(tamperedRes.status).toBe(503);

    const badFilename = await otaApp.request("/bundles/production/not-a-semver.zip");
    expect(badFilename.status).toBe(400);
  });
});
