<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Spinner } from "$lib/components/ui/spinner";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";

  interface Props {
    open: boolean;
    docNumber: string;
    currentAmount: string;
    submitting?: boolean;
    onClose: () => void;
    onSubmit: (input: { correctedAmountTx: string; reason: string }) => void | Promise<void>;
  }

  const {
    open,
    docNumber,
    currentAmount,
    submitting = false,
    onClose,
    onSubmit,
  }: Props = $props();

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
    void onSubmit({ correctedAmountTx: correctedAmount.trim(), reason: reason.trim() });
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Edit &amp; Correct {docNumber}</Dialog.Title>
      <Dialog.Description>
        Posts an offsetting immutable reversal entry and issues a clean replacement document while
        preserving full audit lineage.
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="correct-amount">Corrected Amount</Field.FieldLabel>
          <Input
            id="correct-amount"
            name="correctedAmount"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            spellcheck={false}
            class="font-numeric"
            bind:value={correctedAmount}
            required
          />
          <Field.FieldDescription>
            Previous posted amount: <span class="font-numeric">{currentAmount}</span>
          </Field.FieldDescription>
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="correct-reason">Audit Reason</Field.FieldLabel>
          <Input
            id="correct-reason"
            name="reason"
            type="text"
            autocomplete="off"
            bind:value={reason}
            placeholder="e.g. Miskeyed decimal digit…"
            required
          />
          <Field.FieldDescription>
            Recorded permanently on the reversal journal entry.
          </Field.FieldDescription>
        </Field.Field>
      </Field.FieldGroup>

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button type="submit" disabled={submitting || !correctedAmount.trim() || !reason.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            Reversing…
          {:else}
            <RotateCcwIcon data-icon="inline-start" />
            Reverse &amp; Replace
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
