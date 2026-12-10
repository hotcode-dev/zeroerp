<script lang="ts">
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertOctagonIcon from "@lucide/svelte/icons/alert-octagon";
  import GitCompareArrowsIcon from "@lucide/svelte/icons/git-compare-arrows";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import WrenchIcon from "@lucide/svelte/icons/wrench";
  import type { DraftConflictDiff, StructuredLedgerError } from "@zeroerp/contracts";

  interface Props {
    ledgerError?: StructuredLedgerError | null;
    conflict?: DraftConflictDiff | null;
    onAction?: (fixTarget: string) => void;
    onReloadDraft?: () => void;
  }

  const { ledgerError = null, conflict = null, onAction, onReloadDraft }: Props = $props();

  const ctaLabelByTarget = $derived<Record<string, string>>({
    open_period_picker: workspace.t.inbox.ctaOpenPeriod,
    fx_rate_input: workspace.t.inbox.ctaFxRate,
    account_mapper: workspace.t.inbox.ctaAccountMapper,
    draft_editor: workspace.t.inbox.ctaDraftEditor,
  });
</script>

{#if ledgerError || conflict}
  <div class="flex flex-col gap-3">
    {#if ledgerError}
      <Alert.Root variant="destructive" data-testid="structured-ledger-error">
        <AlertOctagonIcon />
        <Alert.Title class="flex flex-wrap items-center gap-2">
          <Badge variant="destructive" class="font-numeric">{ledgerError.code}</Badge>
          <span>{ledgerError.userMessage}</span>
        </Alert.Title>
        <Alert.Description class="mt-1 flex flex-col gap-3">
          <p>{ledgerError.recoveryHint}</p>
          {#if ledgerError.fixTarget !== "none" && onAction}
            <div>
              <Button
                size="sm"
                variant="destructive"
                onclick={() => onAction(ledgerError.fixTarget)}
                data-testid={`fix-target-${ledgerError.fixTarget}`}
              >
                <WrenchIcon data-icon="inline-start" />
                {ctaLabelByTarget[ledgerError.fixTarget] ?? workspace.t.inbox.ctaResolveIssue}
              </Button>
            </div>
          {/if}
        </Alert.Description>
      </Alert.Root>
    {/if}

    {#if conflict}
      <Alert.Root variant="warning" data-testid="draft-conflict-diff">
        <GitCompareArrowsIcon />
        <Alert.Title>
          {workspace.t.inbox.conflictTitle} (expected v{conflict.expectedVersion}, actual v{conflict.actualVersion})
        </Alert.Title>
        <Alert.Description class="mt-2 flex flex-col gap-3">
          <p class="text-xs">
            {workspace.t.inbox.conflictBody}
          </p>
          {#if conflict.diffs.length > 0}
            <ul class="bg-background/70 flex flex-col gap-1.5 rounded-md border p-2.5 font-mono text-xs">
              {#each conflict.diffs as d (d.field)}
                <li class="flex flex-wrap items-center gap-1.5">
                  <strong class="font-semibold">{d.field}:</strong>
                  <span class="line-through opacity-75">{JSON.stringify(d.expected)}</span>
                  <span aria-hidden="true">→</span>
                  <span class="font-semibold">{JSON.stringify(d.actual)}</span>
                </li>
              {/each}
            </ul>
          {/if}
          {#if onReloadDraft}
            <div>
              <Button size="sm" variant="outline" onclick={onReloadDraft}>
                <RefreshCwIcon data-icon="inline-start" />
                {workspace.t.inbox.reloadLatestDraft} (v{conflict.actualVersion})
              </Button>
            </div>
          {/if}
        </Alert.Description>
      </Alert.Root>
    {/if}
  </div>
{/if}
