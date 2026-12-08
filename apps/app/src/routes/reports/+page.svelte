<script lang="ts">
import { apiFetch } from "#lib/api/client.ts";
import { onMount } from "svelte";

interface TbRow {
  code: string;
  nameEn: string;
  closingDebit: string;
  closingCredit: string;
}

let tbRows = $state<TbRow[]>([]);
let tbDigest = $state("");
let netIncome = $state("0.00");
let totalAssets = $state("0.00");
let taxMonth = $state(new Date().toISOString().slice(0, 7));

const statutoryReports = [
  { id: "pp30", label: "ภ.พ. 30 (PP30 VAT)" },
  { id: "pnd3", label: "ภ.ง.ด. 3 (PND3 WHT)" },
  { id: "pnd53", label: "ภ.ง.ด. 53 (PND53 WHT)" },
  { id: "pp36", label: "ภ.พ. 36 (Foreign Reverse Charge)" },
  { id: "amendments", label: "Prior-Period Amendments" },
];

onMount(async () => {
  const year = new Date().getUTCFullYear();
  const [tb, pnl, bs] = await Promise.all([
    apiFetch<{ rows: TbRow[]; sha256Digest: string }>(
      `/api/v1/ledger/trial-balance?fromDate=${year}-01-01&toDate=${year}-12-31`,
    ),
    apiFetch<{ netIncome: string }>(
      `/api/v1/ledger/pnl?fromDate=${year}-01-01&toDate=${year}-12-31`,
    ),
    apiFetch<{ totalAssets: string }>(`/api/v1/ledger/balance-sheet`),
  ]);
  tbRows = tb.rows;
  tbDigest = tb.sha256Digest;
  netIncome = pnl.netIncome;
  totalAssets = bs.totalAssets;
});
</script>

<div class="space-y-6">
  <h1 class="text-2xl font-bold">Financial Reports</h1>

  <div class="grid gap-4 sm:grid-cols-3">
    <div class="rounded-lg border p-4" style="background: var(--zero-surface); border-color: var(--zero-border);">
      <div class="text-xs" style="color: var(--zero-muted);">YTD Net Income</div>
      <div class="mt-1 font-mono text-xl font-bold">{netIncome}</div>
    </div>
    <div class="rounded-lg border p-4" style="background: var(--zero-surface); border-color: var(--zero-border);">
      <div class="text-xs" style="color: var(--zero-muted);">Total Assets</div>
      <div class="mt-1 font-mono text-xl font-bold">{totalAssets}</div>
    </div>
    <div class="rounded-lg border p-4" style="background: var(--zero-surface); border-color: var(--zero-border);">
      <div class="text-xs" style="color: var(--zero-muted);">Trial Balance SHA-256</div>
      <div class="mt-1 truncate font-mono text-xs">{tbDigest || "-"}</div>
    </div>
  </div>

  <section class="rounded-lg border p-4 space-y-3" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-base font-semibold">Thailand Statutory Tax Exports (Excel / CSV)</h2>
      <input
        type="month"
        bind:value={taxMonth}
        class="rounded border px-2 py-1 font-mono text-xs"
        style="border-color: var(--zero-border);"
      />
    </div>
    <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {#each statutoryReports as rep}
        <div class="flex items-center justify-between rounded border p-3 text-sm" style="border-color: var(--zero-border);">
          <span>{rep.label}</span>
          <div class="flex gap-2 text-xs">
            <a class="underline" href={`/api/v1/reports/statutory/${rep.id}?taxMonth=${taxMonth}&format=xlsx`}>
              .xlsx
            </a>
            <a class="underline" href={`/api/v1/reports/statutory/${rep.id}?taxMonth=${taxMonth}&format=csv`}>
              .csv
            </a>
          </div>
        </div>
      {/each}
    </div>
  </section>

  <section class="rounded-lg border p-4" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <h2 class="mb-3 text-base font-semibold">Trial Balance</h2>
    <table class="w-full text-left text-sm">
      <thead>
        <tr class="border-b text-xs uppercase" style="border-color: var(--zero-border); color: var(--zero-muted);">
          <th class="py-2">Code</th>
          <th class="py-2">Account</th>
          <th class="py-2 text-right">Closing DR</th>
          <th class="py-2 text-right">Closing CR</th>
        </tr>
      </thead>
      <tbody>
        {#each tbRows as r}
          <tr class="border-b" style="border-color: var(--zero-border);">
            <td class="py-2 font-mono">{r.code}</td>
            <td class="py-2">{r.nameEn}</td>
            <td class="py-2 text-right font-mono">{r.closingDebit}</td>
            <td class="py-2 text-right font-mono">{r.closingCredit}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </section>
</div>
