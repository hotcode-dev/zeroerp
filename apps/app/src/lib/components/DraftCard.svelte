<script lang="ts">
import type { ViewMode } from "#lib/i18n/index.ts";
import type { DraftEnvelope } from "@zeroerp/contracts";

interface Props {
  draft: DraftEnvelope;
  viewMode?: ViewMode;
  onApprove?: (draft: DraftEnvelope) => void;
  onReject?: (draft: DraftEnvelope) => void;
  onInspect?: (draft: DraftEnvelope) => void;
}

const { draft, viewMode = "founder", onApprove, onReject, onInspect }: Props = $props();

const amount = $derived(String(draft.payload.amount ?? draft.payload.grandTotalTx ?? "0.00"));
const currency = $derived(String(draft.payload.currency ?? "THB"));
const vendor = $derived(
  String(
    draft.payload.vendorName ?? draft.payload.contactName ?? draft.payload.contactId ?? "Unknown",
  ),
);
const docDate = $derived(String(draft.payload.docDate ?? draft.payload.issueDate ?? ""));
const hasBankWarning = $derived(
  draft.warnings.some((w) => w.code === "NEW_OR_CHANGED_BANK_ACCOUNT"),
);
</script>

<article
  class="rounded-lg border p-4 shadow-xs"
  style="background: var(--zero-surface); border-color: var(--zero-border);"
  data-testid={`draft-card-${draft.id}`}
  data-risk-tier={draft.riskTier}
>
  <div class="flex flex-wrap items-start justify-between gap-2">
    <div>
      <div class="flex items-center gap-2">
        <span class="font-semibold text-base">{vendor}</span>
        <span
          class="rounded px-2 py-0.5 text-xs font-medium"
          style={draft.riskTier === "routine"
            ? "background: #dcfce7; color: #166534;"
            : "background: var(--zero-warn-bg); color: var(--zero-warn-ink);"}
        >
          {draft.riskTier === "routine" ? "Routine" : "Needs Attention"}
        </span>
      </div>
      <p class="mt-1 text-sm" style="color: var(--zero-muted);">
        {draft.kind} · {docDate || "No date"} · v{draft.version}
      </p>
    </div>

    <div class="text-right">
      <div class="font-mono text-lg font-bold">{currency} {amount}</div>
      {#if viewMode === "cpa"}
        <div class="mt-0.5 font-mono text-xs" style="color: var(--zero-muted);">
          Account: {String(draft.payload.accountId ?? "Unmapped")} · Source: {draft.sourceChannel}
        </div>
      {/if}
    </div>
  </div>

  {#if hasBankWarning}
    <div
      class="mt-3 rounded border px-3 py-2 text-xs font-medium"
      style="background: var(--zero-danger-bg); color: var(--zero-danger-ink); border-color: #fca5a5;"
    >
      Bank account alert: First-time or changed payee bank account detected. Verify before paying.
    </div>
  {/if}

  {#if draft.warnings.length > 0}
    <ul class="mt-3 space-y-1">
      {#each draft.warnings as w}
        <li
          class="rounded px-2.5 py-1 text-xs"
          style="background: var(--zero-warn-bg); color: var(--zero-warn-ink);"
        >
          <strong>{w.code}</strong>: {w.message}
        </li>
      {/each}
    </ul>
  {/if}

  <div class="mt-4 flex flex-wrap gap-2">
    {#if onApprove}
      <button
        type="button"
        class="rounded px-3 py-1.5 text-sm font-medium cursor-pointer"
        style="background: var(--zero-accent); color: var(--zero-accent-ink);"
        onclick={() => onApprove(draft)}
      >
        Approve &amp; Post
      </button>
    {/if}
    {#if onInspect}
      <button
        type="button"
        class="rounded border px-3 py-1.5 text-sm cursor-pointer"
        style="border-color: var(--zero-border);"
        onclick={() => onInspect(draft)}
      >
        Inspect
      </button>
    {/if}
    {#if onReject}
      <button
        type="button"
        class="rounded border px-3 py-1.5 text-sm cursor-pointer"
        style="border-color: var(--zero-border); color: var(--zero-danger-ink);"
        onclick={() => onReject(draft)}
      >
        Reject
      </button>
    {/if}
  </div>
</article>
