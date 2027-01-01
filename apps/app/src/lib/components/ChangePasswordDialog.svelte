<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { errMessage } from "#lib/utils.js";
  import * as Alert from "#lib/components/ui/alert";
  import { Button } from "#lib/components/ui/button";
  import * as Dialog from "#lib/components/ui/dialog";
  import * as Field from "#lib/components/ui/field";
  import { Input } from "#lib/components/ui/input";
  import { Spinner } from "#lib/components/ui/spinner";
  import { workspace } from "#lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import { toast } from "svelte-sonner";

  interface Props {
    open: boolean;
    onOpenChange: (next: boolean) => void;
  }

  let { open, onOpenChange }: Props = $props();

  let currentPassword = $state("");
  let newPassword = $state("");
  let confirmPassword = $state("");
  let submitting = $state(false);
  let formError = $state("");

  function resetForm() {
    currentPassword = "";
    newPassword = "";
    confirmPassword = "";
    formError = "";
  }

  function handleOpenChange(next: boolean) {
    if (!next) resetForm();
    onOpenChange(next);
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (submitting) return;
    formError = "";

    if (newPassword.length < 12) {
      formError = workspace.t.changePassword.tooShortError;
      return;
    }
    if (newPassword !== confirmPassword) {
      formError = workspace.t.changePassword.mismatchError;
      return;
    }
    if (newPassword === currentPassword) {
      formError = workspace.t.changePassword.samePasswordError;
      return;
    }

    submitting = true;
    try {
      const res = await apiFetch<{ ok: true; revokedOtherSessions: number }>(
        "/api/v1/auth/change-password",
        {
          method: "POST",
          body: JSON.stringify({
            currentPassword,
            newPassword,
          }),
        },
      );
      if (res.revokedOtherSessions > 0) {
        toast.success(
          `${workspace.t.changePassword.successWithRevokedPrefix} ${res.revokedOtherSessions} ${workspace.t.changePassword.successWithRevokedSuffix}`,
        );
      } else {
        toast.success(workspace.t.changePassword.success);
      }
      handleOpenChange(false);
    } catch (err) {
      formError = errMessage(err, workspace.t.toasts.updateFailed);
    } finally {
      submitting = false;
    }
  }
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.changePassword.title}</Dialog.Title>
      <Dialog.Description>{workspace.t.changePassword.description}</Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
      {#if formError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.changePassword.failedTitle}</Alert.Title>
          <Alert.Description>{formError}</Alert.Description>
        </Alert.Root>
      {/if}

      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="cp-current">
            {workspace.t.changePassword.currentPassword}
          </Field.FieldLabel>
          <Input
            id="cp-current"
            type="password"
            autocomplete="current-password"
            bind:value={currentPassword}
            required
          />
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="cp-new">
            {workspace.t.changePassword.newPassword}
          </Field.FieldLabel>
          <Input
            id="cp-new"
            type="password"
            autocomplete="new-password"
            minlength={12}
            maxlength={128}
            bind:value={newPassword}
            required
          />
          <Field.FieldDescription>{workspace.t.changePassword.minLengthHint}</Field.FieldDescription>
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="cp-confirm">
            {workspace.t.changePassword.confirmPassword}
          </Field.FieldLabel>
          <Input
            id="cp-confirm"
            type="password"
            autocomplete="new-password"
            minlength={12}
            maxlength={128}
            bind:value={confirmPassword}
            required
          />
        </Field.Field>
      </Field.FieldGroup>

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => handleOpenChange(false)}>
          {workspace.t.common.cancel}
        </Button>
        <Button
          id="change-password-submit-btn"
          data-testid="change-password-submit-btn"
          type="submit"
          disabled={submitting || !currentPassword || !newPassword || !confirmPassword}
        >
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.changePassword.submitting}
          {:else}
            {workspace.t.changePassword.submit}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
