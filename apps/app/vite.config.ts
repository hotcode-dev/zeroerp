import { readFileSync } from "node:fs";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

export default defineConfig({
  define: {
    __ZEROERP_WEB_VERSION__: JSON.stringify(process.env.ZEROERP_WEB_VERSION ?? pkg.version),
    __ZEROERP_DEFAULT_SERVER_URL__: JSON.stringify(process.env.ZEROERP_DEFAULT_SERVER_URL ?? ""),
    __ZEROERP_OTA_URL__: JSON.stringify(process.env.ZEROERP_OTA_URL ?? ""),
    __ZEROERP_OTA_CHANNEL__: JSON.stringify(process.env.ZEROERP_OTA_CHANNEL ?? "production"),
    __ZEROERP_OTA_PUBLIC_KEYS__: JSON.stringify(process.env.ZEROERP_OTA_PUBLIC_KEYS ?? "[]"),
  },
  plugins: [
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess(),
      alias: {
        $lib: "src/lib",
      },
      adapter: adapter({
        pages: "build",
        assets: "build",
        fallback: "index.html",
        strict: false,
      }),
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3000",
      "/mcp": "http://localhost:3000",
      "/runtime-config.json": "http://localhost:3000",
    },
  },
});
