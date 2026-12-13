import { generateKeyPairSync, sign } from "node:crypto";
import { canonicalizeOtaManifestPayload, type OtaReleaseManifest } from "@zeroerp/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiFetch,
  authorizedFetch,
  ClientUpgradeRequiredError,
  setSessionExpiredHandler,
  signOutClient,
} from "#lib/api/client.ts";
import {
  __setPlatformTestOverride,
  type StoredTokenPair,
  type TokenStore,
} from "#lib/platform/bridge.ts";
import { __resetOtaStateForTest, verifyOtaManifest } from "#lib/platform/ota.ts";
import { normalizeAndValidateServerUrl } from "#lib/platform/url.ts";

function createMemoryTokenStore(initial: StoredTokenPair | null = null): TokenStore & {
  current: StoredTokenPair | null;
} {
  return {
    current: initial,
    async getTokens() {
      return this.current;
    },
    async setTokens(pair) {
      this.current = pair;
    },
    async clearTokens() {
      this.current = null;
    },
  };
}

describe("Phase 2B.2 — Server URL Validation", () => {
  it("normalizes bare hostnames and https URLs to canonical origin", () => {
    expect(normalizeAndValidateServerUrl("erp.acme.co")).toEqual({
      ok: true,
      origin: "https://erp.acme.co",
    });
    expect(normalizeAndValidateServerUrl("https://erp.acme.co/")).toEqual({
      ok: true,
      origin: "https://erp.acme.co",
    });
  });

  it("rejects http:// in release mode, allows localhost/10.0.2.2 only in dev mode", () => {
    const prodHttp = normalizeAndValidateServerUrl("http://erp.acme.co");
    expect(prodHttp.ok).toBe(false);
    if (!prodHttp.ok) expect(prodHttp.code).toBe("HTTPS_REQUIRED");

    const prodLocal = normalizeAndValidateServerUrl("http://localhost:3000");
    expect(prodLocal.ok).toBe(false);

    expect(
      normalizeAndValidateServerUrl("http://10.0.2.2:3000", { allowInsecureDevLocalhost: true }),
    ).toEqual({
      ok: true,
      origin: "http://10.0.2.2:3000",
    });
  });

  it("rejects non-HTTP schemes, embedded credentials, and non-root paths", () => {
    expect(normalizeAndValidateServerUrl("javascript:alert(1)").ok).toBe(false);
    const creds = normalizeAndValidateServerUrl("https://user:pass@erp.acme.co");
    expect(creds.ok).toBe(false);
    if (!creds.ok) expect(creds.code).toBe("CREDENTIALS_FORBIDDEN");

    const withPath = normalizeAndValidateServerUrl("https://erp.acme.co/api");
    expect(withPath.ok).toBe(false);
    if (!withPath.ok) expect(withPath.code).toBe("PATH_FORBIDDEN");
  });
});

describe("Phase 2B.2 — Native authorizedFetch & Single-Flight 401 Refresh", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __setPlatformTestOverride(null);
    setSessionExpiredHandler(null);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    __setPlatformTestOverride(null);
    setSessionExpiredHandler(null);
    vi.restoreAllMocks();
  });

  it("coalesces 3 concurrent 401 responses into 1 refresh request and retries all 3", async () => {
    const store = createMemoryTokenStore({ accessToken: "expired-at", refreshToken: "r1" });
    __setPlatformTestOverride({
      isNative: true,
      platform: "ios",
      nativeVersion: "0.2.0",
      serverUrl: "https://erp.acme.co",
      tokenStore: store,
    });

    let refreshCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );

      if (url === "https://erp.acme.co/api/v1/auth/refresh") {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(JSON.stringify({ accessToken: "fresh-at", refreshToken: "r2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      expect(url.startsWith("https://erp.acme.co/api/v1/")).toBe(true);
      expect(init?.credentials).toBe("omit");
      expect(headers.get("x-zeroerp-native-version")).toBe("0.2.0");

      if (headers.get("authorization") === "Bearer expired-at") {
        return new Response(JSON.stringify({ code: "UNAUTHORIZED" }), { status: 401 });
      }
      expect(headers.get("authorization")).toBe("Bearer fresh-at");
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const results = await Promise.all([
      apiFetch<{ ok: boolean }>("/api/v1/dashboard"),
      apiFetch<{ ok: boolean }>("/api/v1/drafts"),
      apiFetch<{ ok: boolean }>("/api/v1/modules"),
    ]);

    expect(refreshCount).toBe(1);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(store.current).toEqual({ accessToken: "fresh-at", refreshToken: "r2" });
  });

  it("discards in-flight refresh tokens when signOutClient() runs concurrently (authEpoch guard)", async () => {
    const store = createMemoryTokenStore({ accessToken: "old-at", refreshToken: "r1" });
    __setPlatformTestOverride({
      isNative: true,
      platform: "android",
      nativeVersion: "0.2.0",
      serverUrl: "https://erp.acme.co",
      tokenStore: store,
    });

    let resolveRefresh!: () => void;
    const refreshGate = new Promise<void>((r) => {
      resolveRefresh = r;
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/v1/auth/refresh")) {
        await refreshGate;
        return new Response(JSON.stringify({ accessToken: "stale-new-at", refreshToken: "r2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/auth/logout")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: "UNAUTHORIZED" }), { status: 401 });
    }) as typeof fetch;

    const reqPromise = authorizedFetch("/api/v1/drafts");
    await new Promise((r) => setTimeout(r, 5));
    await signOutClient();
    resolveRefresh();
    await reqPromise;

    expect(store.current).toBeNull();
  });

  it("rewrites openapi-fetch Request URL origin to serverUrl and forces credentials=omit on native", async () => {
    const store = createMemoryTokenStore({ accessToken: "valid-at", refreshToken: "r1" });
    __setPlatformTestOverride({
      isNative: true,
      platform: "ios",
      nativeVersion: "0.2.0",
      serverUrl: "https://erp.acme.co",
      tokenStore: store,
    });

    let seenReq: Request | null = null;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      seenReq = input as Request;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const localReq = new Request(`${window.location.origin}/api/v1/contacts?limit=10`, {
      method: "GET",
      credentials: "include",
    });
    const res = await authorizedFetch(localReq);
    expect(res.status).toBe(200);
    expect(seenReq).not.toBeNull();
    expect(seenReq!.url).toBe("https://erp.acme.co/api/v1/contacts?limit=10");
    expect(seenReq!.credentials).toBe("omit");
    expect(seenReq!.headers.get("authorization")).toBe("Bearer valid-at");
  });

  it("maps 426 CLIENT_UPGRADE_REQUIRED with upgradeTarget=native vs web", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          code: "CLIENT_UPGRADE_REQUIRED",
          upgradeTarget: "native",
          minVersion: "0.3.0",
          message: "Update from App Store",
        }),
        { status: 426, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      await apiFetch("/api/v1/auth/me");
      expect.unreachable("Expected 426 error");
    } catch (err) {
      expect(err).toBeInstanceOf(ClientUpgradeRequiredError);
      const upgradeErr = err as ClientUpgradeRequiredError;
      expect(upgradeErr.upgradeTarget).toBe("native");
      expect(upgradeErr.minVersion).toBe("0.3.0");
    }
  });
});

describe("Phase 2B.2 — OTA Ed25519 Manifest Verification (@noble/ed25519)", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();

  function makeSignedManifest(overrides: Partial<OtaReleaseManifest> = {}): OtaReleaseManifest {
    const payload = {
      schemaVersion: 1 as const,
      kid: "2026-q4",
      channel: "production",
      version: "0.2.0",
      minNativeVersion: "0.1.0",
      bundleKey: "ota/bundles/production/0.2.0.zip",
      sha256: "a".repeat(64),
      sizeBytes: 12345,
      releasedAt: "2026-12-13T12:00:00.000Z",
      ...overrides,
    };
    const canonical = canonicalizeOtaManifestPayload(payload);
    const sig = sign(null, Buffer.from(canonical, "utf8"), privateKey).toString("base64");
    return {
      ...payload,
      manifestSignature: overrides.manifestSignature ?? sig,
    };
  }

  beforeEach(() => {
    __resetOtaStateForTest();
  });

  it("accepts a valid Ed25519-signed manifest with SPKI PEM key", async () => {
    const manifest = makeSignedManifest();
    const res = await verifyOtaManifest(manifest, {
      pinnedKeys: [{ kid: "2026-q4", publicKey: publicKeyPem }],
      expectedChannel: "production",
      nativeVersion: "0.1.0",
      currentWebVersion: "0.1.0",
      bundleUrl: "https://ota.zeroerp.dev/ota/bundles/production/0.2.0.zip",
    });
    expect(res).toEqual({ ok: true });
  });

  it("rejects tampered manifest, wrong channel, downgrade, outdated native, and http URL", async () => {
    const manifest = makeSignedManifest();

    const tampered = await verifyOtaManifest(
      { ...manifest, sha256: "b".repeat(64) },
      {
        pinnedKeys: [{ kid: "2026-q4", publicKey: publicKeyPem }],
        expectedChannel: "production",
        nativeVersion: "0.1.0",
        currentWebVersion: "0.1.0",
        bundleUrl: "https://ota.zeroerp.dev/bundle.zip",
      },
    );
    expect(tampered.ok).toBe(false);

    const wrongChannel = await verifyOtaManifest(makeSignedManifest({ channel: "canary" }), {
      pinnedKeys: [{ kid: "2026-q4", publicKey: publicKeyPem }],
      expectedChannel: "production",
      nativeVersion: "0.1.0",
      currentWebVersion: "0.1.0",
      bundleUrl: "https://ota.zeroerp.dev/bundle.zip",
    });
    expect(wrongChannel.ok).toBe(false);

    const downgrade = await verifyOtaManifest(makeSignedManifest({ version: "0.1.0" }), {
      pinnedKeys: [{ kid: "2026-q4", publicKey: publicKeyPem }],
      expectedChannel: "production",
      nativeVersion: "0.1.0",
      currentWebVersion: "0.1.0",
      bundleUrl: "https://ota.zeroerp.dev/bundle.zip",
    });
    expect(downgrade.ok).toBe(false);

    const oldNative = await verifyOtaManifest(makeSignedManifest({ minNativeVersion: "0.5.0" }), {
      pinnedKeys: [{ kid: "2026-q4", publicKey: publicKeyPem }],
      expectedChannel: "production",
      nativeVersion: "0.1.0",
      currentWebVersion: "0.1.0",
      bundleUrl: "https://ota.zeroerp.dev/bundle.zip",
    });
    expect(oldNative.ok).toBe(false);

    const httpBundle = await verifyOtaManifest(manifest, {
      pinnedKeys: [{ kid: "2026-q4", publicKey: publicKeyPem }],
      expectedChannel: "production",
      nativeVersion: "0.1.0",
      currentWebVersion: "0.1.0",
      bundleUrl: "http://ota.zeroerp.dev/bundle.zip",
    });
    expect(httpBundle.ok).toBe(false);
  });
});
