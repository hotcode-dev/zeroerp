<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Spinner } from "$lib/components/ui/spinner";
  import { workspace } from "$lib/state/workspace.svelte.ts";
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
      <Dialog.Title>{workspace.t.documents.editCorrect} · {docNumber}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.documents.editCorrectDesc}
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="correct-amount">{workspace.t.documents.correctedAmount}</Field.FieldLabel>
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
            {workspace.t.documents.previousPostedAmount}
            <span class="font-numeric">{currentAmount}</span>
          </Field.FieldDescription>
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="correct-reason">{workspace.t.documents.auditReason}</Field.FieldLabel>
          <Input
            id="correct-reason"
            name="reason"
            type="text"
            autocomplete="off"
            bind:value={reason}
            placeholder={workspace.t.documents.auditReasonPlaceholder}
            required
          />
          <Field.FieldDescription>
            {workspace.t.documents.auditReasonHint}
          </Field.FieldDescription>
        </Field.Field>
      </Field.FieldGroup>

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose} disabled={submitting}>
          {workspace.t.common.cancel}
        </Button>
        <Button type="submit" disabled={submitting || !correctedAmount.trim() || !reason.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.documents.reversing}
          {:else}
            <RotateCcwIcon data-icon="inline-start" />
            {workspace.t.documents.reverseAndReplace}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
