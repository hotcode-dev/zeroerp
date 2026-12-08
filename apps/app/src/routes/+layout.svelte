<script lang="ts">
import "../app.css";
import { goto } from "$app/navigation";
import { page } from "$app/state";
import {
  apiFetch,
  getActiveEntityId,
  loadRuntimeConfig,
  setActiveEntityId,
} from "#lib/api/client.ts";
import { type Locale, type ViewMode, getDictionary } from "#lib/i18n/index.ts";
import { onMount } from "svelte";

const { children } = $props();

let locale = $state<Locale>("en");
let viewMode = $state<ViewMode>("founder");
let entities = $state<Array<{ id: string; legalName: string; functionalCurrency: string }>>([]);
let selectedEntityId = $state("");
let userEmail = $state("");
let upgradeRequired = $state("");

const t = $derived(getDictionary(locale));

onMount(async () => {
  await loadRuntimeConfig();
  try {
    const me = await apiFetch<{
      user: { email: string };
      locale: Locale;
      defaultView: ViewMode;
      entities: Array<{ id: string; legalName: string; functionalCurrency: string }>;
    }>("/api/v1/auth/me");
    userEmail = me.user.email;
    locale = me.locale;
    viewMode = me.defaultView;
    entities = me.entities;
    const stored = getActiveEntityId();
    selectedEntityId = entities.find((e) => e.id === stored)?.id ?? entities[0]?.id ?? "";
    if (selectedEntityId) setActiveEntityId(selectedEntityId);
  } catch {
    if (page.url.pathname !== "/login") {
      await goto("/login");
    }
  }
});

function onEntityChange(e: Event) {
  const val = (e.currentTarget as HTMLSelectElement).value;
  selectedEntityId = val;
  setActiveEntityId(val);
  window.location.reload();
}

async function toggleViewMode() {
  viewMode = viewMode === "founder" ? "cpa" : "founder";
  await apiFetch("/api/v1/auth/preferences", {
    method: "PATCH",
    body: JSON.stringify({ defaultView: viewMode }),
  }).catch(() => undefined);
}

async function toggleLocale() {
  locale = locale === "en" ? "th" : "en";
  await apiFetch("/api/v1/auth/preferences", {
    method: "PATCH",
    body: JSON.stringify({ locale }),
  }).catch(() => undefined);
}

async function logout() {
  await apiFetch("/api/v1/auth/logout", { method: "POST" }).catch(() => undefined);
  await goto("/login");
}
</script>

{#if upgradeRequired}
  <div class="bg-red-700 p-3 text-center text-sm text-white">
    {upgradeRequired}
    <button class="ml-3 underline" onclick={() => window.location.reload()}>Reload</button>
  </div>
{/if}

<div class="min-h-screen flex flex-col">
  {#if page.url.pathname !== "/login"}
    <nav
      class="no-print border-b px-4 py-3 flex flex-wrap items-center justify-between gap-3"
      style="background: var(--zero-surface); border-color: var(--zero-border);"
    >
      <div class="flex items-center gap-5">
        <a href="/inbox" class="font-bold text-lg tracking-tight">{t.appName}</a>
        <div class="flex gap-4 text-sm">
          <a href="/inbox" class="hover:underline">{t.nav.inbox}</a>
          <a href="/documents" class="hover:underline">{t.nav.documents}</a>
          <a href="/ledger" class="hover:underline">{t.nav.ledger}</a>
          <a href="/reports" class="hover:underline">{t.nav.reports}</a>
          <a href="/settings" class="hover:underline">{t.nav.settings}</a>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 text-xs">
        {#if entities.length > 0}
          <select
            value={selectedEntityId}
            onchange={onEntityChange}
            class="rounded border px-2 py-1"
            style="border-color: var(--zero-border);"
            aria-label="Active Entity"
          >
            {#each entities as ent}
              <option value={ent.id}>{ent.legalName} ({ent.functionalCurrency})</option>
            {/each}
          </select>
        {/if}

        <button
          type="button"
          class="rounded border px-2 py-1 cursor-pointer"
          style="border-color: var(--zero-border);"
          onclick={toggleViewMode}
        >
          {viewMode === "founder" ? t.views.founder : t.views.cpa}
        </button>

        <button
          type="button"
          class="rounded border px-2 py-1 cursor-pointer uppercase"
          style="border-color: var(--zero-border);"
          onclick={toggleLocale}
        >
          {locale}
        </button>

        {#if userEmail}
          <button
            type="button"
            class="rounded border px-2 py-1 cursor-pointer"
            style="border-color: var(--zero-border);"
            onclick={logout}
          >
            {t.nav.logout}
          </button>
        {/if}
      </div>
    </nav>
  {/if}

  <main class="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">
    {@render children()}
  </main>
</div>
