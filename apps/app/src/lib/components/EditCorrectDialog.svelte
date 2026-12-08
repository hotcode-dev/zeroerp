<script lang="ts">
interface Props {
  open: boolean;
  docNumber: string;
  currentAmount: string;
  onClose: () => void;
  onSubmit: (input: { correctedAmountTx: string; reason: string }) => void;
}

const { open, docNumber, currentAmount, onClose, onSubmit }: Props = $props();
let correctedAmount = $state("");
let reason = $state("");

$effect(() => {
  if (open) {
    correctedAmount = currentAmount;
    reason = "";
  }
});

function handleSubmit(e: SubmitEvent) {
  e.preventDefault();
  if (!correctedAmount.trim() || !reason.trim()) return;
  onSubmit({ correctedAmountTx: correctedAmount.trim(), reason: reason.trim() });
}
</script>

{#if open}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
    <form
      class="w-full max-w-md rounded-lg border p-5 shadow-lg"
      style="background: var(--zero-surface); border-color: var(--zero-border);"
      onsubmit={handleSubmit}
    >
      <h3 class="text-base font-semibold">Edit &amp; Correct {docNumber}</h3>
      <p class="mt-1 text-xs" style="color: var(--zero-muted);">
        Posts an offsetting immutable reversal entry and creates a clean replacement document.
      </p>

      <label class="mt-4 block text-xs font-medium">
        Corrected Amount
        <input
          type="text"
          bind:value={correctedAmount}
          required
          class="mt-1 w-full rounded border px-3 py-1.5 font-mono text-sm"
          style="border-color: var(--zero-border);"
        />
      </label>

      <label class="mt-3 block text-xs font-medium">
        Audit Reason
        <input
          type="text"
          bind:value={reason}
          placeholder="e.g. Miskeyed decimal digit"
          required
          class="mt-1 w-full rounded border px-3 py-1.5 text-sm"
          style="border-color: var(--zero-border);"
        />
      </label>

      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="rounded border px-3 py-1.5 text-sm" onclick={onClose}>
          Cancel
        </button>
        <button
          type="submit"
          class="rounded px-3 py-1.5 text-sm font-medium"
          style="background: var(--zero-accent); color: var(--zero-accent-ink);"
        >
          Reverse &amp; Replace
        </button>
      </div>
    </form>
  </div>
{/if}
