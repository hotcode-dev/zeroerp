import type { CapacitorConfig } from "@capacitor/cli";

const appId = process.env.ZEROERP_APP_ID?.trim() || "dev.hotcode.zeroerp";
const appName = process.env.ZEROERP_APP_NAME?.trim() || "ZeroERP";

const config: CapacitorConfig = {
  appId,
  appName,
  webDir: "../app/build",
  server: {
    androidScheme: "https",
    iosScheme: "capacitor",
  },
  plugins: {
    CapacitorUpdater: {
      // ZeroERP verifies Ed25519 manifests in apps/app/src/lib/platform/ota.ts
      // and passes verified SHA-256 checksums to CapacitorUpdater.download().
      autoUpdate: false,
      appReadyTimeout: 10000,
      statsUrl: "",
    },
  },
};

export default config;
