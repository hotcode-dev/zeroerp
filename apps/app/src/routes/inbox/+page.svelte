<script lang="ts">
import { goto } from "$app/navigation";
import { DraftConflictApiError, StructuredLedgerApiError, apiFetch } from "$lib/api/client.ts";
import BulkApprovalTable from "$lib/components/BulkApprovalTable.svelte";
import DraftCard from "$lib/components/DraftCard.svelte";
import StructuredErrorRecovery from "$lib/components/StructuredErrorRecovery.svelte";
import type { ViewMode } from "$lib/i18n/index.ts";
import type { DraftConflictDiff, DraftEnvelope, StructuredLedgerError } from "@zeroerp/contracts";
import { onMount } from "svelte";

let routine = $state<DraftEnvelope[]>([]);
let needsAttention = $state<DraftEnvelope[]>([]);
let viewMode = $state<ViewMode>("founder");
let ledgerError = $state<StructuredLedgerError | null>(null);
let conflict = $state<DraftConflictDiff | null>(null);
let statusBanner = $state("");

async function refresh() {
  const res = await apiFetch<{ routine: DraftEnvelope[]; needsAttention: DraftEnvelope[] }>(
    "/api/v1/drafts",
  );
  routine = res.routine;
  needsAttention = res.needsAttention;
}

onMount(() => {
  void refresh();
});

async function handleApprove(draft: DraftEnvelope) {
  ledgerError = null;
  conflict = null;
  try {
    const res = await apiFetch<{ docNumber: string }>(`/api/v1/drafts/${draft.id}/approve`, {
      method: "POST",
      idempotencyKey: `web-approve-${draft.id}-v${draft.version}`,
      body: JSON.stringify({
        expectedVersion: draft.version,
        contentSha256: draft.contentSha256,
      }),
    });
    statusBanner = `Posted ${res.docNumber}`;
    await refresh();
  } catch (err) {
    if (err instanceof DraftConflictApiError) {
      conflict = err.conflict;
    } else if (err instanceof StructuredLedgerApiError) {
      ledgerError = err.structured;
    }
  }
}

async function handleBulkApprove(selected: DraftEnvelope[]) {
  ledgerError = null;
  conflict = null;
  const res = await apiFetch<{
    succeeded: Array<{ docNumber: string }>;
    failed: Array<{ draftId: string; error: string }>;
  }>("/api/v1/drafts/bulk-approve", {
    method: "POST",
    body: JSON.stringify({
      items: selected.map((d) => ({
        draftId: d.id,
        expectedVersion: d.version,
        contentSha256: d.contentSha256,
      })),
    }),
  });
  statusBanner = `Bulk posted ${res.succeeded.length} draft(s); ${res.failed.length} failed.`;
  await refresh();
}

async function handleReject(draft: DraftEnvelope) {
  await apiFetch(`/api/v1/drafts/${draft.id}/reject`, { method: "POST" });
  await refresh();
}
</script>

<div class="space-y-6">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h1 class="text-2xl font-bold">Approval Inbox</h1>
    <button
      type="button"
      class="rounded border px-3 py-1 text-xs cursor-pointer"
      style="border-color: var(--zero-border);"
      onclick={() => (viewMode = viewMode === "founder" ? "cpa" : "founder")}
    >
      View: {viewMode === "founder" ? "Founder" : "CPA"}
    </button>
  </div>

  {#if statusBanner}
    <div class="rounded border p-3 text-sm" style="background: #dcfce7; color: #166534;">
      {statusBanner}
    </div>
  {/if}

  <StructuredErrorRecovery
    {ledgerError}
    {conflict}
    onReloadDraft={refresh}
    onAction={(target) => {
      if (target === "open_period_picker") void goto("/ledger");
    }}
  />

  <BulkApprovalTable
    drafts={routine}
    excludedCount={needsAttention.length}
    {viewMode}
    onBulkApprove={handleBulkApprove}
  />

  <section class="space-y-3">
    <h2 class="text-lg font-semibold">Needs Attention ({needsAttention.length})</h2>
    {#if needsAttention.length === 0}
      <p class="text-sm" style="color: var(--zero-muted);">No high-risk drafts pending review.</p>
    {:else}
      <div class="grid gap-3 md:grid-cols-2">
        {#each needsAttention as draft}
          <DraftCard
            {draft}
            {viewMode}
            onApprove={handleApprove}
            onReject={handleReject}
            onInspect={(d) => void goto(`/drafts/${d.id}`)}
          />
        {/each}
      </div>
    {/if}
  </section>
</div>
