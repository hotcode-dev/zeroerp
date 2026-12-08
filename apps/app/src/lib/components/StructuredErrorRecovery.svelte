<script lang="ts">
import type { DraftConflictDiff, StructuredLedgerError } from "@zeroerp/contracts";

interface Props {
  ledgerError?: StructuredLedgerError | null;
  conflict?: DraftConflictDiff | null;
  onAction?: (fixTarget: string) => void;
  onReloadDraft?: () => void;
}

const { ledgerError = null, conflict = null, onAction, onReloadDraft }: Props = $props();

const ctaLabelByTarget: Record<string, string> = {
  open_period_picker: "Open Fiscal Period Settings",
  fx_rate_input: "Enter Exchange Rate",
  account_mapper: "Map Ledger Account",
  draft_editor: "Edit Draft Fields",
};
</script>

{#if ledgerError}
  <div
    class="rounded-lg border p-4"
    style="background: var(--zero-danger-bg); border-color: #fca5a5; color: var(--zero-danger-ink);"
    role="alert"
    data-testid="structured-ledger-error"
  >
    <div class="font-semibold text-sm">{ledgerError.code}: {ledgerError.userMessage}</div>
    <p class="mt-1 text-xs">{ledgerError.recoveryHint}</p>
    {#if ledgerError.fixTarget !== "none" && onAction}
      <button
        type="button"
        class="mt-3 rounded px-3 py-1.5 text-xs font-medium cursor-pointer"
        style="background: var(--zero-danger-ink); color: #ffffff;"
        onclick={() => onAction(ledgerError.fixTarget)}
        data-testid={`fix-target-${ledgerError.fixTarget}`}
      >
        {ctaLabelByTarget[ledgerError.fixTarget] ?? "Resolve Issue"}
      </button>
    {/if}
  </div>
{/if}

{#if conflict}
  <div
    class="rounded-lg border p-4"
    style="background: var(--zero-warn-bg); border-color: #fcd34d; color: var(--zero-warn-ink);"
    role="alert"
    data-testid="draft-conflict-diff"
  >
    <div class="font-semibold text-sm">
      Draft version conflict (expected v{conflict.expectedVersion}, actual v{conflict.actualVersion})
    </div>
    <ul class="mt-2 space-y-1 font-mono text-xs">
      {#each conflict.diffs as d}
        <li>
          <strong>{d.field}</strong>: {JSON.stringify(d.expected)} -&gt; {JSON.stringify(d.actual)}
        </li>
      {/each}
    </ul>
    {#if onReloadDraft}
      <button
        type="button"
        class="mt-3 rounded px-3 py-1.5 text-xs font-medium cursor-pointer"
        style="background: var(--zero-warn-ink); color: #ffffff;"
        onclick={onReloadDraft}
      >
        Reload Latest Draft (v{conflict.actualVersion})
      </button>
    {/if}
  </div>
{/if}
