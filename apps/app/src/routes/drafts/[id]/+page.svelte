<script lang="ts">
import { goto } from "$app/navigation";
import { page } from "$app/state";
import { DraftConflictApiError, StructuredLedgerApiError, apiFetch } from "$lib/api/client.ts";
import ReceiptViewer from "$lib/components/ReceiptViewer.svelte";
import StructuredErrorRecovery from "$lib/components/StructuredErrorRecovery.svelte";
import type { DraftConflictDiff, DraftEnvelope, StructuredLedgerError } from "@zeroerp/contracts";
import { onMount } from "svelte";

let draft = $state<DraftEnvelope | null>(null);
let amount = $state("");
let docDate = $state("");
let description = $state("");
let conflict = $state<DraftConflictDiff | null>(null);
let ledgerError = $state<StructuredLedgerError | null>(null);

async function load() {
  const id = page.params.id;
  const d = await apiFetch<DraftEnvelope>(`/api/v1/drafts/${id}`);
  draft = d;
  amount = String(d.payload.amount ?? "");
  docDate = String(d.payload.docDate ?? "");
  description = String(d.payload.description ?? "");
}

onMount(() => {
  void load();
});

async function saveChanges(e: SubmitEvent) {
  e.preventDefault();
  if (!draft) return;
  conflict = null;
  try {
    draft = await apiFetch<DraftEnvelope>(`/api/v1/drafts/${draft.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: draft.version,
        payload: { ...draft.payload, amount, docDate, description },
      }),
    });
  } catch (err) {
    if (err instanceof DraftConflictApiError) conflict = err.conflict;
  }
}

async function approve() {
  if (!draft) return;
  conflict = null;
  ledgerError = null;
  try {
    await apiFetch(`/api/v1/drafts/${draft.id}/approve`, {
      method: "POST",
      idempotencyKey: `detail-approve-${draft.id}-v${draft.version}`,
      body: JSON.stringify({
        expectedVersion: draft.version,
        contentSha256: draft.contentSha256,
      }),
    });
    await goto("/inbox");
  } catch (err) {
    if (err instanceof DraftConflictApiError) conflict = err.conflict;
    if (err instanceof StructuredLedgerApiError) ledgerError = err.structured;
  }
}
</script>

{#if draft}
  <div class="space-y-4">
    <div class="flex items-center justify-between">
      <h1 class="text-xl font-bold">Draft Review · {draft.kind} (v{draft.version})</h1>
      <a href="/inbox" class="text-sm underline">Back to Inbox</a>
    </div>

    <StructuredErrorRecovery {ledgerError} {conflict} onReloadDraft={load} />

    <div class="grid gap-6 lg:grid-cols-2">
      <ReceiptViewer
        srcUrl={draft.attachmentSha256 ? `/api/v1/attachments/${draft.attachmentSha256}` : undefined}
      />

      <form
        class="space-y-4 rounded-lg border p-5"
        style="background: var(--zero-surface); border-color: var(--zero-border);"
        onsubmit={saveChanges}
      >
        <h2 class="text-base font-semibold">Structured Ledger Fields</h2>
        <label class="block text-xs font-medium">
          Document Date
          <input
            type="date"
            bind:value={docDate}
            class="mt-1 w-full rounded border px-3 py-1.5 font-mono text-sm"
            style="border-color: var(--zero-border);"
          />
        </label>
        <label class="block text-xs font-medium">
          Amount ({String(draft.payload.currency ?? "THB")})
          <input
            type="text"
            bind:value={amount}
            class="mt-1 w-full rounded border px-3 py-1.5 font-mono text-sm"
            style="border-color: var(--zero-border);"
          />
        </label>
        <label class="block text-xs font-medium">
          Description
          <input
            type="text"
            bind:value={description}
            class="mt-1 w-full rounded border px-3 py-1.5 text-sm"
            style="border-color: var(--zero-border);"
          />
        </label>

        <div class="flex gap-2 pt-2">
          <button
            type="submit"
            class="rounded border px-3 py-1.5 text-sm cursor-pointer"
            style="border-color: var(--zero-border);"
          >
            Save Revision
          </button>
          <button
            type="button"
            class="rounded px-4 py-1.5 text-sm font-medium cursor-pointer"
            style="background: var(--zero-accent); color: var(--zero-accent-ink);"
            onclick={approve}
          >
            Approve &amp; Post
          </button>
        </div>
      </form>
    </div>
  </div>
{:else}
  <p class="text-sm" style="color: var(--zero-muted);">Loading draft…</p>
{/if}
