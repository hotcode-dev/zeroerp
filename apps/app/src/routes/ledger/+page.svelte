<script lang="ts">
import { apiFetch } from "$lib/api/client.ts";
import { onMount } from "svelte";

interface AccountRow {
  id: string;
  code: string;
  name_en: string;
  name_local: string | null;
  account_type: string;
  is_active: boolean;
}
interface PeriodRow {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  status: string;
}

let accounts = $state<AccountRow[]>([]);
let periods = $state<PeriodRow[]>([]);

onMount(async () => {
  const [aRes, pRes] = await Promise.all([
    apiFetch<{ items: AccountRow[] }>("/api/v1/ledger/accounts"),
    apiFetch<{ items: PeriodRow[] }>("/api/v1/ledger/periods"),
  ]);
  accounts = aRes.items;
  periods = pRes.items;
});
</script>

<div class="space-y-6">
  <h1 class="text-2xl font-bold">Chart of Accounts &amp; Fiscal Periods</h1>

  <section class="rounded-lg border p-4" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <h2 class="mb-3 text-base font-semibold">Fiscal Periods</h2>
    <div class="grid gap-2 sm:grid-cols-3">
      {#each periods as p}
        <div class="rounded border p-3 text-sm" style="border-color: var(--zero-border);">
          <div class="font-semibold">{p.name}</div>
          <div class="font-mono text-xs" style="color: var(--zero-muted);">{p.start_date} – {p.end_date}</div>
          <span class="mt-1 inline-block rounded px-2 py-0.5 text-xs uppercase" style="background: var(--zero-bg);">
            {p.status}
          </span>
        </div>
      {/each}
    </div>
  </section>

  <section class="rounded-lg border p-4" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <h2 class="mb-3 text-base font-semibold">Chart of Accounts ({accounts.length})</h2>
    <table class="w-full text-left text-sm">
      <thead>
        <tr class="border-b text-xs uppercase" style="border-color: var(--zero-border); color: var(--zero-muted);">
          <th class="py-2">Code</th>
          <th class="py-2">Name (EN)</th>
          <th class="py-2">Name (TH)</th>
          <th class="py-2">Type</th>
          <th class="py-2">Status</th>
        </tr>
      </thead>
      <tbody>
        {#each accounts as a}
          <tr class="border-b" style="border-color: var(--zero-border);">
            <td class="py-2 font-mono">{a.code}</td>
            <td class="py-2">{a.name_en}</td>
            <td class="py-2">{a.name_local ?? "-"}</td>
            <td class="py-2 capitalize">{a.account_type}</td>
            <td class="py-2 text-xs">{a.is_active ? "Active" : "Inactive"}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </section>
</div>
