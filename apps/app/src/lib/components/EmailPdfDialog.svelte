<script lang="ts">
  import ModalShell from "#lib/components/ModalShell.svelte";
  import { Button } from "#lib/components/ui/button";
  import * as Field from "#lib/components/ui/field";
  import { Input } from "#lib/components/ui/input";
  import { Spinner } from "#lib/components/ui/spinner";
  import { Textarea } from "#lib/components/ui/textarea";
  import MailIcon from "@lucide/svelte/icons/mail";

  interface Props {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    title: string;
    description: string;
    recipientLabel?: string;
    recipientPlaceholder?: string;
    messagePlaceholder?: string;
    submitLabel?: string;
    to?: string;
    message?: string;
    sending?: boolean;
    onSubmit: () => void | Promise<void>;
  }

  let {
    open = $bindable(false),
    onOpenChange,
    title,
    description,
    recipientLabel = "Recipient Email",
    recipientPlaceholder = "recipient@example.com",
    messagePlaceholder = "Optional note included in the email body...",
    submitLabel = "Send PDF",
    to = $bindable(""),
    message = $bindable(""),
    sending = false,
    onSubmit,
  }: Props = $props();

  const uid = $props.id();
  const formId = `${uid}-email-pdf-form`;
  const toId = `${uid}-email-to`;
  const msgId = `${uid}-email-msg`;

  function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (sending || !to.trim()) return;
    void onSubmit();
  }
</script>

<ModalShell bind:open {onOpenChange} {title} {description} size="md">
  <form id={formId} class="flex flex-col gap-4" onsubmit={handleSubmit}>
    <Field.Field>
      <Field.FieldLabel for={toId}>{recipientLabel}</Field.FieldLabel>
      <Input
        id={toId}
        type="email"
        bind:value={to}
        required
        autocomplete="email"
        placeholder={recipientPlaceholder}
      />
    </Field.Field>

    <Field.Field>
      <Field.FieldLabel for={msgId}>Message (optional)</Field.FieldLabel>
      <Textarea
        id={msgId}
        bind:value={message}
        rows={3}
        placeholder={messagePlaceholder}
      />
    </Field.Field>
  </form>

  {#snippet footer()}
    <Button
      type="button"
      variant="outline"
      disabled={sending}
      onclick={() => {
        open = false;
        onOpenChange?.(false);
      }}
    >
      Cancel
    </Button>
    <Button type="submit" form={formId} disabled={sending || !to.trim()}>
      {#if sending}
        <Spinner data-icon="inline-start" />
        Sending…
      {:else}
        <MailIcon data-icon="inline-start" />
        {submitLabel}
      {/if}
    </Button>
  {/snippet}
</ModalShell>
