<script lang="ts">
  import type { Tier2HtmlJsPage } from "@zeroerp/contracts";
  import { authorizedFetch, getActiveEntityId } from "#lib/api/client.ts";
  import { isNativePlatform } from "#lib/platform/bridge.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import { mode } from "mode-watcher";
  import { onMount } from "svelte";

  export interface Tier2PluginHostContext {
    pluginId: string;
    entityId: string;
    locale: string;
    theme: "light" | "dark";
    apiFetch: (subpath: string, init?: RequestInit) => Promise<Response>;
  }

  export interface Tier2PluginModule {
    mount: (
      shadowRoot: ShadowRoot,
      host: Tier2PluginHostContext,
    ) => Promise<(() => void) | void> | (() => void) | void;
  }

  interface Props {
    pluginId: string;
    page: Tier2HtmlJsPage;
    /** Optional injectable importer for happy-dom unit tests where `import("blob:...")` is unavailable. */
    importModule?: (blobUrl: string) => Promise<Tier2PluginModule>;
  }

  const { pluginId, page, importModule }: Props = $props();

  let hostEl = $state<HTMLDivElement | null>(null);
  let errorMsg = $state("");
  let loading = $state(true);

  const SHADOW_TOKEN_CSS = `
:host {
  display: block;
  --zero-bg: #f8fafc;
  --zero-surface: #ffffff;
  --zero-border: #e2e8f0;
  --zero-ink: #0f172a;
  --zero-muted: #475569;
  --zero-accent: #1d4ed8;
  --zero-radius: 0.5rem;
  color: var(--zero-ink);
  font-family: system-ui, -apple-system, sans-serif;
}
:host([data-theme="dark"]) {
  --zero-bg: #0b1120;
  --zero-surface: #111827;
  --zero-border: #1e293b;
  --zero-ink: #f8fafc;
  --zero-muted: #94a3b8;
  --zero-accent: #3b82f6;
}
.z-card {
  background: var(--zero-surface);
  border: 1px solid var(--zero-border);
  border-radius: var(--zero-radius);
  padding: 1.25rem;
}
.z-title {
  margin: 0 0 0.5rem 0;
  font-size: 1.125rem;
  font-weight: 600;
}
.z-muted {
  margin: 0;
  color: var(--zero-muted);
  font-size: 0.875rem;
}
`;

  function assertSafePluginSubpath(basePrefix: string, rawPath: string): string {
    const trimmed = rawPath.trim();
    if (
      !trimmed ||
      trimmed.includes("\\") ||
      /%2e/i.test(trimmed) ||
      /%2f/i.test(trimmed) ||
      trimmed.startsWith("//") ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ) {
      throw new Error("Blocked unsafe Tier-2 plugin path.");
    }
    const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost";
    const resolved = new URL(trimmed, `${origin}${basePrefix}`);
    if (resolved.origin !== origin || !resolved.pathname.startsWith(basePrefix)) {
      throw new Error("Tier-2 plugin request escaped module prefix.");
    }
    return `${resolved.pathname}${resolved.search}`;
  }

  async function computeSriSha256(bytes: Uint8Array): Promise<string> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
    const arr = new Uint8Array(digest);
    let bin = "";
    for (let i = 0; i < arr.length; i++) {
      bin += String.fromCharCode(arr[i]!);
    }
    return `sha256-${btoa(bin)}`;
  }

  $effect(() => {
    if (hostEl) {
      hostEl.setAttribute("data-theme", mode.current === "dark" ? "dark" : "light");
    }
  });

  onMount(() => {
    let cleanup: (() => void) | void;
    let cancelled = false;

    void (async () => {
      if (isNativePlatform()) {
        errorMsg = workspace.t.common.tier2MobileBlocked;
        loading = false;
        return;
      }

      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(pluginId)) {
        errorMsg = "Invalid plugin identifier.";
        loading = false;
        return;
      }

      const modulePrefix = `/api/v1/m/${pluginId}/`;
      let safeEsmUrl: string;
      try {
        safeEsmUrl = assertSafePluginSubpath(modulePrefix, page.esmUrl);
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : "Invalid Tier-2 esmUrl.";
        loading = false;
        return;
      }

      try {
        const res = await authorizedFetch(safeEsmUrl);
        if (!res.ok) {
          errorMsg = `Failed to fetch Tier-2 plugin asset (HTTP ${res.status}).`;
          loading = false;
          return;
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const actualSri = await computeSriSha256(bytes);
        if (actualSri !== page.integritySha256) {
          errorMsg = workspace.t.common.tier2SriFailed;
          loading = false;
          return;
        }

        if (cancelled || !hostEl) return;

        const shadowRoot = hostEl.shadowRoot ?? hostEl.attachShadow({ mode: "open" });
        shadowRoot.innerHTML = "";
        if (
          typeof CSSStyleSheet !== "undefined" &&
          "replaceSync" in CSSStyleSheet.prototype &&
          "adoptedStyleSheets" in shadowRoot
        ) {
          try {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(SHADOW_TOKEN_CSS);
            shadowRoot.adoptedStyleSheets = [sheet];
          } catch {
            const style = document.createElement("style");
            style.textContent = SHADOW_TOKEN_CSS;
            shadowRoot.appendChild(style);
          }
        } else {
          const style = document.createElement("style");
          style.textContent = SHADOW_TOKEN_CSS;
          shadowRoot.appendChild(style);
        }

        const lockedEntityId = getActiveEntityId();
        const hostCtx: Tier2PluginHostContext = {
          pluginId,
          entityId: lockedEntityId,
          locale: workspace.locale,
          theme: mode.current === "dark" ? "dark" : "light",
          apiFetch: async (subpath: string, init?: RequestInit) => {
            const rel = subpath.replace(/^\/+/, "");
            const targetPath = assertSafePluginSubpath(modulePrefix, rel);
            const headers = new Headers(init?.headers);
            if (lockedEntityId) headers.set("X-ZeroERP-Entity-Id", lockedEntityId);
            return authorizedFetch(targetPath, { ...init, headers, entityId: lockedEntityId });
          },
        };

        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
        try {
          const loader =
            importModule ?? ((url: string) => import(/* @vite-ignore */ url) as Promise<Tier2PluginModule>);
          const mod = await loader(blobUrl);
          if (typeof mod?.mount !== "function") {
            throw new Error("Tier-2 plugin module does not export mount(shadowRoot, host).");
          }
          cleanup = await mod.mount(shadowRoot, hostCtx);
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      } catch (err) {
        if (!cancelled) {
          errorMsg = err instanceof Error ? err.message : "Tier-2 plugin failed to load.";
        }
      } finally {
        if (!cancelled) loading = false;
      }
    })();

    return () => {
      cancelled = true;
      if (typeof cleanup === "function") cleanup();
    };
  });
</script>

{#if errorMsg}
  <Alert.Root variant="destructive">
    <AlertCircleIcon />
    <Alert.Title>{workspace.t.common.error}</Alert.Title>
    <Alert.Description>{errorMsg}</Alert.Description>
  </Alert.Root>
{/if}

{#if loading && !errorMsg}
  <p class="text-muted-foreground text-sm">{workspace.t.common.loading}</p>
{/if}

<div bind:this={hostEl} data-zero-plugin-host={pluginId} class="w-full"></div>
