<script lang="ts">
import type { ViewMode } from "$lib/i18n/index.ts";
import type { DraftEnvelope } from "@zeroerp/contracts";

interface Props {
  drafts: DraftEnvelope[];
  excludedCount?: number;
  viewMode?: ViewMode;
  onBulkApprove: (selected: DraftEnvelope[]) => void;
}

const { drafts, excludedCount = 0, viewMode = "founder", onBulkApprove }: Props = $props();

// Strictly filter to routine drafts with zero warnings on the client too (defense-in-depth with API 422)
const eligible = $derived(
  drafts.filter((d) => d.riskTier === "routine" && d.warnings.length === 0),
);

let selectedIds = $state<string[]>([]);

function toggle(id: string) {
  if (selectedIds.includes(id)) {
    selectedIds = selectedIds.filter((x) => x !== id);
  } else {
    selectedIds = [...selectedIds, id];
  }
}

function selectAll() {
  selectedIds = eligible.map((d) => d.id);
}

function submitBulk() {
  const picked = eligible.filter((d) => selectedIds.includes(d.id));
  if (picked.length > 0) onBulkApprove(picked);
}
</script>

<section
  class="rounded-lg border p-4"
  style="background: var(--zero-surface); border-color: var(--zero-border);"
  data-testid="bulk-approval-table"
>
  <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
    <div>
      <h2 class="text-base font-semibold">Routine Drafts ({eligible.length})</h2>
      {#if excludedCount > 0}
        <p class="text-xs" style="color: var(--zero-warn-ink);" data-testid="bulk-excluded-notice">
          {excludedCount} needs_attention draft(s) excluded from Bulk Approve.
        </p>
      {/if}
    </div>
    <div class="flex gap-2">
      <button
        type="button"
        class="rounded border px-2.5 py-1 text-xs cursor-pointer"
        style="border-color: var(--zero-border);"
        onclick={selectAll}
      >
        Select All Routine
      </button>
      <button
        type="button"
        class="rounded px-3 py-1 text-xs font-medium cursor-pointer disabled:opacity-50"
        style="background: var(--zero-accent); color: var(--zero-accent-ink);"
        disabled={selectedIds.length === 0}
        onclick={submitBulk}
        data-testid="bulk-approve-submit"
      >
        Bulk Approve ({selectedIds.length})
      </button>
    </div>
  </div>

  {#if eligible.length === 0}
    <p class="text-sm" style="color: var(--zero-muted);">No routine drafts eligible for bulk approval.</p>
  {:else}
    <div class="overflow-x-auto">
      <table class="w-full text-left text-sm">
        <thead>
          <tr class="border-b text-xs uppercase" style="border-color: var(--zero-border); color: var(--zero-muted);">
            <th class="py-2 pr-2">Pick</th>
            <th class="py-2 pr-2">Date</th>
            <th class="py-2 pr-2">Counterparty</th>
            <th class="py-2 pr-2">Amount</th>
            {#if viewMode === "cpa"}
              <th class="py-2 pr-2">Account ID</th>
              <th class="py-2 pr-2">Version</th>
            {/if}
          </tr>
        </thead>
        <tbody>
          {#each eligible as d}
            <tr class="border-b" style="border-color: var(--zero-border);" data-testid={`bulk-row-${d.id}`}>
              <td class="py-2 pr-2">
                <input
                  type="checkbox"
                  checked={selectedIds.includes(d.id)}
                  onchange={() => toggle(d.id)}
                  aria-label={`Select draft ${d.id}`}
                />
              </td>
              <td class="py-2 pr-2 font-mono text-xs">{String(d.payload.docDate ?? "")}</td>
              <td class="py-2 pr-2">{String(d.payload.vendorName ?? d.payload.contactId ?? "Unknown")}</td>
              <td class="py-2 pr-2 font-mono">
                {String(d.payload.currency ?? "THB")} {String(d.payload.amount ?? "0.00")}
              </td>
              {#if viewMode === "cpa"}
                <td class="py-2 pr-2 font-mono text-xs">{String(d.payload.accountId ?? "-")}</td>
                <td class="py-2 pr-2 font-mono text-xs">v{d.version}</td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>
