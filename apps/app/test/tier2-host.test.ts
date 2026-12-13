import { createHash } from "node:crypto";
import { render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setPlatformTestOverride } from "#lib/platform/bridge.ts";
import ZeroModuleHost from "$lib/components/ZeroModuleHost.svelte";

describe("Phase 2C.4 — ZeroModuleHost (Tier-2 SRI, Shadow DOM & Mobile Refusal)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __setPlatformTestOverride(null);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    __setPlatformTestOverride(null);
    vi.restoreAllMocks();
  });

  it("refuses execution on native Capacitor mobile", async () => {
    __setPlatformTestOverride({ isNative: true, platform: "ios" });
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as typeof fetch;

    const { getByText } = render(ZeroModuleHost, {
      props: {
        moduleId: "ext.budgets",
        page: {
          id: "overview",
          subpath: "overview",
          labelEn: "Overview",
          esmUrl: "/api/v1/m/ext.budgets/assets/overview.js",
          integritySha256: "sha256-AAAA",
        },
      },
    });

    await waitFor(() => {
      expect(getByText(/Tier-2 web modules are disabled on mobile/i)).toBeTruthy();
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks execution when SHA-256 SRI digest does not match fetched ESM bytes", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response("export function mount() { window.__pwned = true; }", {
        status: 200,
        headers: { "content-type": "text/javascript; charset=utf-8" },
      });
    }) as typeof fetch;

    const importSpy = vi.fn();
    const { getByText } = render(ZeroModuleHost, {
      props: {
        moduleId: "ext.budgets",
        page: {
          id: "overview",
          subpath: "overview",
          labelEn: "Overview",
          esmUrl: "/api/v1/m/ext.budgets/assets/overview.js",
          integritySha256: "sha256-0000000000000000000000000000000000000000000=",
        },
        importModule: importSpy,
      },
    });

    await waitFor(() => {
      expect(getByText(/SHA-256 SRI/i)).toBeTruthy();
    });
    expect(importSpy).not.toHaveBeenCalled();
  });

  it("verifies SRI, mounts into Shadow DOM, and confines hostCtx.apiFetch to module prefix", async () => {
    const jsSource = "export async function mount(root) { root.innerHTML = '<p>OK</p>'; }";
    const sri = `sha256-${createHash("sha256").update(jsSource, "utf8").digest("base64")}`;

    globalThis.fetch = vi.fn(async () => {
      return new Response(jsSource, {
        status: 200,
        headers: { "content-type": "text/javascript; charset=utf-8" },
      });
    }) as typeof fetch;

    let mountedInShadow = false;
    let escapedRejected = false;
    const { container } = render(ZeroModuleHost, {
      props: {
        moduleId: "ext.budgets",
        page: {
          id: "overview",
          subpath: "overview",
          labelEn: "Overview",
          esmUrl: "/api/v1/m/ext.budgets/assets/overview.js",
          integritySha256: sri,
        },
        importModule: async () => ({
          async mount(
            shadowRoot: ShadowRoot,
            host: { apiFetch: (p: string) => Promise<Response> },
          ) {
            mountedInShadow = shadowRoot instanceof ShadowRoot;
            const el = document.createElement("div");
            el.textContent = "Tier2Mounted";
            shadowRoot.appendChild(el);
            try {
              await host.apiFetch("../../documents");
            } catch {
              escapedRejected = true;
            }
          },
        }),
      },
    });

    await waitFor(() => {
      expect(mountedInShadow).toBe(true);
    });
    expect(escapedRejected).toBe(true);
    const hostDiv = container.querySelector('[data-zero-module-host="ext.budgets"]');
    expect(hostDiv?.shadowRoot?.textContent).toContain("Tier2Mounted");
  });
});
