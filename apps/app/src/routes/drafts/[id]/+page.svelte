<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { DraftConflictApiError, StructuredLedgerApiError, apiFetch } from "#lib/api/client.ts";
  import ReceiptViewer from "$lib/components/ReceiptViewer.svelte";
  import StructuredErrorRecovery from "$lib/components/StructuredErrorRecovery.svelte";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import CheckIcon from "@lucide/svelte/icons/check";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SaveIcon from "@lucide/svelte/icons/save";
  import XIcon from "@lucide/svelte/icons/x";
  import type { DraftConflictDiff, DraftEnvelope, StructuredLedgerError } from "@zeroerp/contracts";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  let draft = $state<DraftEnvelope | null>(null);
  let loading = $state(true);
  let saving = $state(false);
  let approving = $state(false);
  let amount = $state("");
  let docDate = $state("");
  let description = $state("");
  let conflict = $state<DraftConflictDiff | null>(null);
  let ledgerError = $state<StructuredLedgerError | null>(null);

  async function load() {
    loading = true;
    try {
      const id = page.params.id;
      const d = await apiFetch<DraftEnvelope>(`/api/v1/drafts/${id}`);
      draft = d;
      amount = String(d.payload.amount ?? "");
      docDate = String(d.payload.docDate ?? "");
      description = String(d.payload.description ?? "");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  async function saveChanges(e: SubmitEvent) {
    e.preventDefault();
    if (!draft) return;
    conflict = null;
    saving = true;
    try {
      draft = await apiFetch<DraftEnvelope>(`/api/v1/drafts/${draft.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: draft.version,
          payload: { ...draft.payload, amount, docDate, description },
        }),
      });
      toast.success(`${workspace.t.toasts.revisionSavedPrefix} v${draft.version}`);
    } catch (err) {
      if (err instanceof DraftConflictApiError) {
        conflict = err.conflict;
        toast.warning(workspace.t.toasts.draftConflict);
      } else {
        toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
      }
    } finally {
      saving = false;
    }
  }

  async function approve() {
    if (!draft) return;
    conflict = null;
    ledgerError = null;
    approving = true;
    try {
      await apiFetch(`/api/v1/drafts/${draft.id}/approve`, {
        method: "POST",
        idempotencyKey: `detail-approve-${draft.id}-v${draft.version}`,
        body: JSON.stringify({
          expectedVersion: draft.version,
          contentSha256: draft.contentSha256,
        }),
      });
      toast.success(workspace.t.toasts.draftApprovedLedger);
      await goto("/inbox");
    } catch (err) {
      if (err instanceof DraftConflictApiError) conflict = err.conflict;
      else if (err instanceof StructuredLedgerApiError) ledgerError = err.structured;
      else toast.error(err instanceof Error ? err.message : workspace.t.toasts.approvalFailed);
    } finally {
      approving = false;
    }
  }

  async function rejectDraft() {
    if (!draft) return;
    try {
      await apiFetch(`/api/v1/drafts/${draft.id}/reject`, { method: "POST" });
      toast.info(workspace.t.inbox.draftRejectedToast);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.rejectFailed);
    }
  }

  async function restoreDraft() {
    if (!draft) return;
    try {
      draft = await apiFetch<DraftEnvelope>(`/api/v1/drafts/${draft.id}/restore`, {
        method: "POST",
      });
      toast.success(workspace.t.inbox.draftRestoredToast);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.restoreFailed);
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.draftDetail.title} · {workspace.t.appName}</title>
</svelte:head>

{#if loading}
  <div class="flex flex-col gap-6">
    <div class="flex items-center justify-between">
      <Skeleton class="h-8 w-64" />
      <Skeleton class="h-8 w-28" />
    </div>
    <div class="grid gap-6 lg:grid-cols-2">
      <Skeleton class="h-96 w-full rounded-xl" />
      <Skeleton class="h-96 w-full rounded-xl" />
    </div>
  </div>
{:else if draft}
  <div class="flex flex-col gap-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-col gap-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.draftDetail.title}</h1>
          <Badge variant="outline" class="font-mono text-xs">{draft.kind}</Badge>
          <Badge variant={draft.riskTier === "routine" ? "success" : "warning"}>
            {draft.riskTier === "routine"
              ? workspace.t.statuses.routine
              : workspace.t.statuses.needs_attention}
          </Badge>
          <Badge variant="secondary" class="font-numeric">v{draft.version}</Badge>
        </div>
        <p class="text-muted-foreground font-numeric text-xs">
          ID: {draft.id} · {workspace.t.inbox.sourcePrefix}: {draft.sourceChannel} · {draft.sourceActor}
        </p>
      </div>

      <Button href="/inbox" variant="outline" size="sm">
        <ArrowLeftIcon data-icon="inline-start" />
        {workspace.t.draftDetail.backToInbox}
      </Button>
    </div>

    <StructuredErrorRecovery
      {ledgerError}
      {conflict}
      onReloadDraft={load}
      onAction={(target) => {
        if (target === "open_period_picker") void goto("/ledger");
      }}
    />

    <div class="grid gap-6 lg:grid-cols-2">
      <ReceiptViewer
        srcUrl={draft.attachmentSha256 ? `/api/v1/attachments/${draft.attachmentSha256}` : undefined}
      />

      <Card.Root>
        <Card.Header>
          <Card.Title>{workspace.t.draftDetail.fieldsTitle}</Card.Title>
          <Card.Description>
            {workspace.t.draftDetail.fieldsDesc}
          </Card.Description>
        </Card.Header>

        <Card.Content>
          <form id="draft-editor-form" class="flex flex-col gap-4" onsubmit={saveChanges}>
            <Field.FieldGroup>
              <Field.Field>
                <Field.FieldLabel for="draft-date">{workspace.t.draftDetail.docDateLabel}</Field.FieldLabel>
                <Input
                  id="draft-date"
                  name="docDate"
                  type="date"
                  class="font-numeric"
                  bind:value={docDate}
                />
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="draft-amount">
                  {workspace.t.draftDetail.amountLabel} ({String(draft.payload.currency ?? "THB")})
                </Field.FieldLabel>
                <Input
                  id="draft-amount"
                  name="amount"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  spellcheck={false}
                  class="font-numeric"
                  bind:value={amount}
                />
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="draft-desc">{workspace.t.draftDetail.descLabel}</Field.FieldLabel>
                <Input
                  id="draft-desc"
                  name="description"
                  type="text"
                  autocomplete="off"
                  bind:value={description}
                  placeholder={workspace.t.draftDetail.descPlaceholder}
                />
              </Field.Field>
            </Field.FieldGroup>

            {#if workspace.viewMode === "cpa"}
              <Separator />
              <dl class="bg-muted/40 grid grid-cols-2 gap-3 rounded-lg border p-3 text-xs">
                <div>
                  <dt class="text-muted-foreground">{workspace.t.draftDetail.accountId}</dt>
                  <dd class="font-numeric mt-0.5 font-medium">
                    {String(draft.payload.accountId ?? workspace.t.inbox.unmapped)}
                  </dd>
                </div>
                <div>
                  <dt class="text-muted-foreground">{workspace.t.draftDetail.module}</dt>
                  <dd class="font-numeric mt-0.5 font-medium">{draft.moduleId}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-muted-foreground">{workspace.t.draftDetail.contentSha}</dt>
                  <dd class="font-numeric mt-0.5 truncate font-medium">{draft.contentSha256}</dd>
                </div>
              </dl>
            {/if}
          </form>
        </Card.Content>

        <Card.Footer class="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          {#if draft.status === "rejected"}
            <Button type="button" variant="outline" onclick={restoreDraft}>
              <RotateCcwIcon data-icon="inline-start" />
              {workspace.t.draftDetail.restoreDraft}
            </Button>
          {:else if draft.status === "pending"}
            <Button
              type="button"
              variant="ghost"
              onclick={rejectDraft}
              disabled={saving || approving}
            >
              <XIcon data-icon="inline-start" />
              {workspace.t.inbox.reject}
            </Button>
            <Button
              type="submit"
              form="draft-editor-form"
              variant="outline"
              disabled={saving || approving}
            >
              {#if saving}
                <Spinner data-icon="inline-start" />
                {workspace.t.common.saving}
              {:else}
                <SaveIcon data-icon="inline-start" />
                {workspace.t.draftDetail.saveRevision}
              {/if}
            </Button>
            <Button type="button" onclick={approve} disabled={saving || approving}>
              {#if approving}
                <Spinner data-icon="inline-start" />
                {workspace.t.documents.posting}
              {:else}
                <CheckIcon data-icon="inline-start" />
                {workspace.t.inbox.approve}
              {/if}
            </Button>
          {/if}
        </Card.Footer>
      </Card.Root>
    </div>
  </div>
{:else}
  <Card.Root>
    <Card.Content class="py-10 text-center">
      <p class="text-muted-foreground text-sm">{workspace.t.draftDetail.notFound}</p>
      <Button href="/inbox" variant="outline" size="sm" class="mt-4">
        <ArrowLeftIcon data-icon="inline-start" />
        {workspace.t.draftDetail.backToInbox}
      </Button>
    </Card.Content>
  </Card.Root>
{/if}
