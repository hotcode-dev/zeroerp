<script lang="ts">
  import type { ViewMode } from "#lib/i18n/index.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import { Separator } from "$lib/components/ui/separator";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { cn, formatMoneyDisplay } from "$lib/utils.js";
  import AlertTriangleIcon from "@lucide/svelte/icons/alert-triangle";
  import CheckIcon from "@lucide/svelte/icons/check";
  import EyeIcon from "@lucide/svelte/icons/eye";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import XIcon from "@lucide/svelte/icons/x";
  import type { DraftEnvelope } from "@zeroerp/contracts";

  interface Props {
    draft: DraftEnvelope;
    viewMode?: ViewMode;
    focused?: boolean;
    onApprove?: (draft: DraftEnvelope) => void;
    onReject?: (draft: DraftEnvelope) => void;
    onInspect?: (draft: DraftEnvelope) => void;
  }

  const {
    draft,
    viewMode = "founder",
    focused = false,
    onApprove,
    onReject,
    onInspect,
  }: Props = $props();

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

<Card.Root
  class={cn(
    "zero-surface-interactive",
    focused && "border-primary ring-primary/25 ring-2 transition-none",
  )}
  data-testid={`draft-card-${draft.id}`}
  data-risk-tier={draft.riskTier}
>
  <Card.Header class="pb-3">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex min-w-0 flex-col gap-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <Card.Title class="truncate text-base">{vendor}</Card.Title>
          <Badge variant={draft.riskTier === "routine" ? "success" : "warning"}>
            {draft.riskTier === "routine"
              ? workspace.t.statuses.routine
              : workspace.t.statuses.needs_attention}
          </Badge>
        </div>
        <Card.Description class="font-numeric text-xs">
          {draft.kind} · {docDate || workspace.t.common.noDate} · v{draft.version}
        </Card.Description>
      </div>

      <div class="flex flex-col items-end gap-0.5 text-right">
        <div class="font-numeric text-lg font-semibold tracking-tight">
          {currency} {formatMoneyDisplay(amount)}
        </div>
        {#if viewMode === "cpa"}
          <div class="font-numeric text-muted-foreground text-xs">
            {workspace.t.inbox.accountPrefix}: {String(draft.payload.accountId ?? workspace.t.inbox.unmapped)} · {workspace.t.inbox.sourcePrefix}: {draft.sourceChannel}
          </div>
        {/if}
      </div>
    </div>
  </Card.Header>

  {#if hasBankWarning || draft.warnings.length > 0}
    <Card.Content class="flex flex-col gap-2.5 pt-0 pb-3">
      {#if hasBankWarning}
        <Alert.Root variant="destructive">
          <ShieldAlertIcon />
          <Alert.Title>{workspace.t.inbox.bankAlertTitle}</Alert.Title>
          <Alert.Description>
            {workspace.t.inbox.bankAlertDesc}
          </Alert.Description>
        </Alert.Root>
      {/if}

      {#if draft.warnings.length > 0}
        <ul class="flex flex-col gap-1.5">
          {#each draft.warnings as w, idx (`${w.code}-${idx}`)}
            <li
              class="bg-warning-surface text-warning-ink border-warning/25 flex items-start gap-2 rounded-md border px-3 py-2 text-xs"
            >
              <AlertTriangleIcon class="mt-0.5 size-3.5 shrink-0" />
              <span>
                <strong class="font-mono font-semibold">{w.code}</strong>: {w.message}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </Card.Content>
  {/if}

  <Separator />

  <Card.Footer class="flex flex-wrap items-center justify-between gap-2 pt-3">
    <div class="flex flex-wrap items-center gap-2">
      {#if onApprove}
        <Button
          data-testid={`draft-approve-btn-${draft.id}`}
          size="sm"
          onclick={() => onApprove(draft)}
        >
          <CheckIcon data-icon="inline-start" />
          {workspace.t.inbox.approve}
        </Button>
      {/if}
      {#if onInspect}
        <Button
          data-testid={`draft-review-btn-${draft.id}`}
          size="sm"
          variant="outline"
          onclick={() => onInspect(draft)}
        >
          <EyeIcon data-icon="inline-start" />
          {workspace.t.inbox.review}
        </Button>
      {/if}
    </div>

    {#if onReject}
      <Button
        data-testid={`draft-reject-btn-${draft.id}`}
        size="sm"
        variant="ghost"
        class="text-destructive hover:text-destructive"
        onclick={() => onReject(draft)}
      >
        <XIcon data-icon="inline-start" />
        {workspace.t.inbox.reject}
      </Button>
    {/if}
  </Card.Footer>
</Card.Root>
