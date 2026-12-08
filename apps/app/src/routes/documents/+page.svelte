<script lang="ts">
import { apiFetch } from "$lib/api/client.ts";
import EditCorrectDialog from "$lib/components/EditCorrectDialog.svelte";
import { onMount } from "svelte";

interface DocRow {
  id: string;
  doc_type: string;
  doc_number: string;
  status: string;
  issue_date: string;
  currency: string;
  grand_total_tx: string;
  open_balance_tx: string;
}

let docs = $state<DocRow[]>([]);
let printDoc = $state<DocRow | null>(null);
let editingDoc = $state<DocRow | null>(null);

async function load() {
  const res = await apiFetch<{ items: DocRow[] }>("/api/v1/documents");
  docs = res.items;
}

onMount(() => {
  void load();
});

async function submitEditCorrect(input: { correctedAmountTx: string; reason: string }) {
  if (!editingDoc) return;
  await apiFetch(`/api/v1/documents/${editingDoc.id}/edit-correct`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  editingDoc = null;
  await load();
}
</script>

<div class="space-y-6">
  <div class="no-print flex items-center justify-between">
    <h1 class="text-2xl font-bold">Commercial Documents</h1>
  </div>

  {#if printDoc}
    <section
      class="print-invoice rounded-lg border p-8"
      style="background: var(--zero-surface); border-color: var(--zero-border);"
    >
      <div class="flex justify-between">
        <div>
          <h2 class="text-2xl font-bold uppercase">{printDoc.doc_type}</h2>
          <p class="font-mono text-sm">{printDoc.doc_number}</p>
        </div>
        <div class="text-right text-sm">
          <div>Issue Date: {printDoc.issue_date}</div>
          <div>Status: {printDoc.status}</div>
        </div>
      </div>
      <div class="mt-6 border-t pt-4 text-right font-mono text-xl font-bold">
        Total Due: {printDoc.currency} {printDoc.grand_total_tx}
      </div>
      <div class="no-print mt-4 flex gap-2">
        <button
          type="button"
          class="rounded px-3 py-1.5 text-sm font-medium cursor-pointer"
          style="background: var(--zero-accent); color: var(--zero-accent-ink);"
          onclick={() => window.print()}
        >
          Print / Save PDF
        </button>
        <button
          type="button"
          class="rounded border px-3 py-1.5 text-sm cursor-pointer"
          onclick={() => (printDoc = null)}
        >
          Close Preview
        </button>
      </div>
    </section>
  {/if}

  <div class="no-print overflow-x-auto rounded-lg border" style="background: var(--zero-surface); border-color: var(--zero-border);">
    <table class="w-full text-left text-sm">
      <thead>
        <tr class="border-b text-xs uppercase" style="border-color: var(--zero-border); color: var(--zero-muted);">
          <th class="p-3">Number</th>
          <th class="p-3">Type</th>
          <th class="p-3">Issue Date</th>
          <th class="p-3">Status</th>
          <th class="p-3">Total</th>
          <th class="p-3">Open</th>
          <th class="p-3">Actions</th>
        </tr>
      </thead>
      <tbody>
        {#each docs as d}
          <tr class="border-b" style="border-color: var(--zero-border);">
            <td class="p-3 font-mono">{d.doc_number}</td>
            <td class="p-3">{d.doc_type}</td>
            <td class="p-3 font-mono text-xs">{d.issue_date}</td>
            <td class="p-3">{d.status}</td>
            <td class="p-3 font-mono">{d.currency} {d.grand_total_tx}</td>
            <td class="p-3 font-mono">{d.currency} {d.open_balance_tx}</td>
            <td class="p-3 flex gap-2 text-xs">
              <button type="button" class="underline cursor-pointer" onclick={() => (printDoc = d)}>
                Print
              </button>
              {#if d.status === "posted"}
                <button type="button" class="underline cursor-pointer" onclick={() => (editingDoc = d)}>
                  Edit &amp; Correct
                </button>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <EditCorrectDialog
    open={Boolean(editingDoc)}
    docNumber={editingDoc?.doc_number ?? ""}
    currentAmount={editingDoc?.grand_total_tx ?? "0.00"}
    onClose={() => (editingDoc = null)}
    onSubmit={submitEditCorrect}
  />
</div>
