<script lang="ts">
import { ApiClientError, apiFetch } from "$lib/api/client.ts";
import { onMount } from "svelte";

interface OrgModuleRow {
  moduleId: string;
  version: string;
  kind: string;
  builtin: boolean;
  enabled: boolean;
  requires: Record<string, string>;
}

let modules = $state<OrgModuleRow[]>([]);
let moduleError = $state("");
let pairingToken = $state("");
let vatDate = $state(new Date().toISOString().slice(0, 10));
let vatTaxId = $state("");
let cutoverMsg = $state("");

async function loadModules() {
  const res = await apiFetch<{ items: OrgModuleRow[] }>("/api/v1/modules");
  modules = res.items;
}

onMount(() => {
  void loadModules();
});

async function toggle(m: OrgModuleRow, enableWithDependencies = false, cascadeDisable = false) {
  moduleError = "";
  try {
    await apiFetch(`/api/v1/modules/${m.moduleId}`, {
      method: "PATCH",
      body: JSON.stringify({
        enabled: !m.enabled,
        enableWithDependencies,
        cascadeDisable,
      }),
    });
    await loadModules();
  } catch (err) {
    if (err instanceof ApiClientError) {
      moduleError = `${err.code}: ${err.message}`;
    }
  }
}

async function issuePairingToken() {
  const res = await apiFetch<{ token: string }>("/api/v1/auth/chat-pairing/token", {
    method: "POST",
  });
  pairingToken = res.token;
}

async function registerVatCutover(e: SubmitEvent) {
  e.preventDefault();
  cutoverMsg = "";
  try {
    await apiFetch("/api/v1/entities/tax-registrations", {
      method: "POST",
      body: JSON.stringify({
        taxRegime: "vat_registered",
        effectiveFrom: vatDate,
        registrationNumber: vatTaxId || undefined,
        closePriorOpenEnded: true,
      }),
    });
    cutoverMsg = `Registered VAT 7% effective ${vatDate} and activated VAT accounts.`;
  } catch (err) {
    cutoverMsg = err instanceof Error ? err.message : "VAT registration failed";
  }
}
</script>

<div class="space-y-6">
  <h1 class="text-2xl font-bold">Workspace Settings</h1>

  <section class="rounded-lg border p-4 space-y-3" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <h2 class="text-base font-semibold">Module Manager</h2>
    {#if moduleError}
      <div class="rounded p-2 text-xs" style="background: var(--zero-danger-bg); color: var(--zero-danger-ink);">
        {moduleError}
      </div>
    {/if}
    <div class="divide-y" style="border-color: var(--zero-border);">
      {#each modules as m}
        <div class="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
          <div>
            <span class="font-mono font-semibold">{m.moduleId}</span>
            <span class="ml-2 text-xs" style="color: var(--zero-muted);">v{m.version} · {m.kind}</span>
            {#if Object.keys(m.requires).length > 0}
              <div class="text-xs" style="color: var(--zero-muted);">
                Requires: {Object.entries(m.requires).map(([k, v]) => `${k}@${v}`).join(", ")}
              </div>
            {/if}
          </div>
          <div>
            {#if m.builtin}
              <span class="rounded px-2 py-1 text-xs" style="background: var(--zero-bg); color: var(--zero-muted);">
                Built-in (Locked)
              </span>
            {:else}
              <button
                type="button"
                class="rounded border px-3 py-1 text-xs cursor-pointer"
                style="border-color: var(--zero-border);"
                onclick={() => toggle(m, !m.enabled, m.enabled)}
              >
                {m.enabled ? "Disable" : "Enable"}
              </button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </section>

  <section class="rounded-lg border p-4 space-y-3" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <h2 class="text-base font-semibold">Chat Pairing (Telegram / LINE)</h2>
    <button
      type="button"
      class="rounded px-3 py-1.5 text-sm font-medium cursor-pointer"
      style="background: var(--zero-accent); color: var(--zero-accent-ink);"
      onclick={issuePairingToken}
    >
      Generate 5-Minute Pairing Token
    </button>
    {#if pairingToken}
      <div class="rounded border p-3 font-mono text-xs break-all" style="background: var(--zero-bg);">
        /pair {pairingToken}
      </div>
    {/if}
  </section>

  <section class="rounded-lg border p-4 space-y-3" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <h2 class="text-base font-semibold">Mid-Year VAT 7% Cutover (Effective-Dated)</h2>
    <form class="flex flex-wrap items-end gap-3" onsubmit={registerVatCutover}>
      <label class="text-xs font-medium">
        Effective Date
        <input
          type="date"
          bind:value={vatDate}
          required
          class="mt-1 block rounded border px-2 py-1 font-mono text-sm"
          style="border-color: var(--zero-border);"
        />
      </label>
      <label class="text-xs font-medium">
        13-Digit Thai Tax ID
        <input
          type="text"
          bind:value={vatTaxId}
          placeholder="0105560000018"
          class="mt-1 block rounded border px-2 py-1 font-mono text-sm"
          style="border-color: var(--zero-border);"
        />
      </label>
      <button
        type="submit"
        class="rounded px-3 py-1.5 text-sm font-medium cursor-pointer"
        style="background: var(--zero-accent); color: var(--zero-accent-ink);"
      >
        Activate VAT 7%
      </button>
    </form>
    {#if cutoverMsg}
      <p class="text-xs" style="color: var(--zero-muted);">{cutoverMsg}</p>
    {/if}
  </section>
</div>
