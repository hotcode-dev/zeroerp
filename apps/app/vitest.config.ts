import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    __ZEROERP_WEB_VERSION__: JSON.stringify("0.1.0"),
    __ZEROERP_DEFAULT_SERVER_URL__: JSON.stringify(""),
    __ZEROERP_OTA_URL__: JSON.stringify(""),
    __ZEROERP_OTA_CHANNEL__: JSON.stringify("production"),
    __ZEROERP_OTA_PUBLIC_KEYS__: JSON.stringify("[]"),
  },
  plugins: [svelte()],
  resolve: {
    conditions: ["browser"],
    alias: {
      $lib: fileURLToPath(new URL("./src/lib", import.meta.url)),
      "$app/navigation": fileURLToPath(new URL("./test/stubs/app-navigation.ts", import.meta.url)),
      "$app/state": fileURLToPath(new URL("./test/stubs/app-state.ts", import.meta.url)),
    },
  },
  test: {
    environment: "happy-dom",
    include: ["test/**/*.test.ts"],
  },
});
