import { Capacitor } from "@capacitor/core";

export interface StoredTokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface TokenStore {
  getTokens(): Promise<StoredTokenPair | null>;
  setTokens(pair: StoredTokenPair): Promise<void>;
  clearTokens(): Promise<void>;
}

interface PlatformTestOverride {
  isNative?: boolean;
  platform?: "web" | "ios" | "android";
  nativeVersion?: string | null;
  serverUrl?: string;
  tokenStore?: TokenStore;
}

const SERVER_URL_KEY = "zeroerp_server_url";
const ACCESS_TOKEN_KEY = "access_token";
const REFRESH_TOKEN_KEY = "refresh_token";

let testOverride: PlatformTestOverride | null = null;
let cachedServerUrl = "";
let cachedNativeVersion: string | null = null;
let secureStorageConfigured = false;

export function __setPlatformTestOverride(override: PlatformTestOverride | null): void {
  testOverride = override;
  if (override && override.serverUrl !== undefined) {
    cachedServerUrl = override.serverUrl;
  } else if (override === null) {
    cachedServerUrl = "";
    cachedNativeVersion = null;
  }
}

export function isNativePlatform(): boolean {
  if (testOverride?.isNative !== undefined) return testOverride.isNative;
  return Capacitor.isNativePlatform();
}

export function getPlatform(): "web" | "ios" | "android" {
  if (testOverride?.platform) return testOverride.platform;
  const p = Capacitor.getPlatform();
  if (p === "ios" || p === "android") return p;
  return "web";
}

export function getWebVersion(): string {
  return typeof __ZEROERP_WEB_VERSION__ === "string" ? __ZEROERP_WEB_VERSION__ : "0.1.0";
}

export function getDefaultServerUrl(): string {
  return typeof __ZEROERP_DEFAULT_SERVER_URL__ === "string" ? __ZEROERP_DEFAULT_SERVER_URL__ : "";
}

export function getNativeVersion(): string | null {
  if (testOverride?.nativeVersion !== undefined) return testOverride.nativeVersion;
  return cachedNativeVersion;
}

export function getServerUrl(): string {
  if (!isNativePlatform()) return "";
  return cachedServerUrl;
}

export async function loadServerUrl(): Promise<string> {
  if (!isNativePlatform()) {
    cachedServerUrl = "";
    return "";
  }
  if (testOverride?.serverUrl !== undefined) {
    cachedServerUrl = testOverride.serverUrl;
    return cachedServerUrl;
  }
  const { Preferences } = await import("@capacitor/preferences");
  const { value } = await Preferences.get({ key: SERVER_URL_KEY });
  cachedServerUrl = (value ?? "").trim();
  return cachedServerUrl;
}

export async function setServerUrl(origin: string): Promise<void> {
  cachedServerUrl = origin.trim();
  if (!isNativePlatform() || testOverride) return;
  const { Preferences } = await import("@capacitor/preferences");
  await Preferences.set({ key: SERVER_URL_KEY, value: cachedServerUrl });
}

export async function clearServerUrl(): Promise<void> {
  cachedServerUrl = "";
  if (!isNativePlatform() || testOverride) return;
  const { Preferences } = await import("@capacitor/preferences");
  await Preferences.remove({ key: SERVER_URL_KEY });
}

async function getSecureStorage() {
  const { KeychainAccess, SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  if (!secureStorageConfigured) {
    await SecureStorage.setKeyPrefix("zeroerp_");
    await SecureStorage.setSynchronize(false);
    await SecureStorage.setDefaultKeychainAccess(KeychainAccess.afterFirstUnlockThisDeviceOnly);
    secureStorageConfigured = true;
  }
  // Wrap in a plain object so JS async-return thenable resolution never invokes Proxy.then() on Capacitor plugins.
  return { plugin: SecureStorage };
}

export const tokenStore: TokenStore = {
  async getTokens(): Promise<StoredTokenPair | null> {
    if (!isNativePlatform()) return null;
    if (testOverride?.tokenStore) return testOverride.tokenStore.getTokens();
    try {
      const { plugin } = await getSecureStorage();
      const accessToken = await plugin.get(ACCESS_TOKEN_KEY, false, false);
      const refreshToken = await plugin.get(REFRESH_TOKEN_KEY, false, false);
      if (typeof accessToken !== "string" || typeof refreshToken !== "string") {
        return null;
      }
      return { accessToken, refreshToken };
    } catch {
      // Recover cleanly from Android Keystore decryption failures (e.g., backup restore)
      return null;
    }
  },

  async setTokens(pair: StoredTokenPair): Promise<void> {
    if (!isNativePlatform()) return;
    if (testOverride?.tokenStore) return testOverride.tokenStore.setTokens(pair);
    const { plugin } = await getSecureStorage();
    await plugin.set(ACCESS_TOKEN_KEY, pair.accessToken, false, false);
    await plugin.set(REFRESH_TOKEN_KEY, pair.refreshToken, false, false);
  },

  async clearTokens(): Promise<void> {
    if (!isNativePlatform()) return;
    if (testOverride?.tokenStore) return testOverride.tokenStore.clearTokens();
    try {
      const { plugin } = await getSecureStorage();
      await plugin.remove(ACCESS_TOKEN_KEY, false);
      await plugin.remove(REFRESH_TOKEN_KEY, false);
    } catch {
      // Ignore missing-key errors during cleanup
    }
  },
};

/**
 * Bootstraps native mobile runtime state:
 * - Loads persisted `serverUrl` from Preferences.
 * - Reads native store binary version via `@capacitor/app`.
 * - Proactively clears orphaned iOS Keychain tokens if `serverUrl` is absent (fresh reinstall).
 */
export async function bootstrapNativePlatform(): Promise<void> {
  if (!isNativePlatform()) return;
  const url = await loadServerUrl();
  if (!url) {
    await tokenStore.clearTokens();
  }
  if (!testOverride) {
    try {
      const { App } = await import("@capacitor/app");
      const info = await App.getInfo();
      cachedNativeVersion = info.version || null;
    } catch {
      cachedNativeVersion = null;
    }
  }
}

export async function syncStatusBarTheme(isDark: boolean): Promise<void> {
  if (!isNativePlatform() || testOverride) return;
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    if (getPlatform() === "android") {
      await StatusBar.setOverlaysWebView({ overlay: false }).catch(() => undefined);
    }
    await StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light });
  } catch {
    // Non-fatal on unsupported platforms
  }
}

export async function registerAndroidBackButton(onBack: () => void): Promise<() => void> {
  if (!isNativePlatform() || getPlatform() !== "android" || testOverride) {
    return () => undefined;
  }
  const { App } = await import("@capacitor/app");
  const handle = await App.addListener("backButton", () => onBack());
  return () => {
    void handle.remove();
  };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to encode file for native share."));
    reader.onload = () => {
      const dataUrl = String(reader.result ?? "");
      const idx = dataUrl.indexOf(",");
      resolve(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl);
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * Saves a downloaded file via `<a download>` on Web, or writes to `Directory.Cache`
 * and opens the OS Share sheet on Capacitor iOS/Android.
 */
export async function saveOrShareBlob(blob: Blob, filename: string): Promise<string> {
  if (!isNativePlatform() || testOverride) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  }

  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_") || "zeroerp-export";
  const [{ Directory, Filesystem }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const base64 = await blobToBase64(blob);
  const written = await Filesystem.writeFile({
    path: safeName,
    data: base64,
    directory: Directory.Cache,
  });
  await Share.share({
    title: safeName,
    url: written.uri,
  });
  return safeName;
}

/**
 * Captures a receipt image using `@capacitor/camera` on native mobile.
 * Uses `photo.webPath` (never `photo.path`) to avoid `file://` CORS issues in WKWebView.
 * Returns `null` on Web (where `<input type="file" capture="environment">` is used).
 */
export async function captureReceiptPhoto(): Promise<File | null> {
  if (!isNativePlatform() || testOverride) return null;
  const { Camera, CameraResultType, CameraSource } = await import("@capacitor/camera");
  const photo = await Camera.getPhoto({
    quality: 85,
    resultType: CameraResultType.Uri,
    source: CameraSource.Prompt,
    allowEditing: false,
  });
  if (!photo.webPath) return null;
  const res = await fetch(photo.webPath);
  const blob = await res.blob();
  const ext = photo.format || "jpg";
  return new File([blob], `receipt-${Date.now()}.${ext}`, {
    type: blob.type || `image/${ext === "jpg" ? "jpeg" : ext}`,
  });
}

/**
 * Opens an OIDC SSO authorize URL (navigating on Web, or opening the system browser on Capacitor).
 */
export async function openSsoAuthorizeUrl(url: string): Promise<void> {
  if (!isNativePlatform() || testOverride) {
    window.location.href = url;
    return;
  }
  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url });
}

/**
 * Listens for `zeroerp://auth/callback?exchangeCode=...` deep links on Capacitor native mobile.
 * Returns a cleanup function (no-op on Web).
 */
export function registerSsoDeepLinkListener(
  onExchangeCode: (exchangeCode: string) => void | Promise<void>,
): () => void {
  if (!isNativePlatform() || testOverride) {
    return () => {};
  }
  let removeFn: (() => Promise<void>) | null = null;
  void import("@capacitor/app").then(async ({ App }) => {
    const handle = await App.addListener("appUrlOpen", async ({ url }) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "zeroerp:" || parsed.hostname !== "auth") return;
        const exchangeCode = parsed.searchParams.get("exchangeCode");
        if (!exchangeCode) return;
        try {
          const { Browser } = await import("@capacitor/browser");
          await Browser.close();
        } catch {
          // Browser may already be closed
        }
        await onExchangeCode(exchangeCode);
      } catch {
        // Ignore malformed deep links
      }
    });
    removeFn = () => handle.remove();
  });
  return () => {
    if (removeFn) void removeFn();
  };
}
