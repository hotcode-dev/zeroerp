<script lang="ts">
  import type { ViewMode } from "#lib/i18n/index.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import { Checkbox } from "$lib/components/ui/checkbox";
  import * as Empty from "$lib/components/ui/empty";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import CheckCheckIcon from "@lucide/svelte/icons/check-check";
  import InboxIcon from "@lucide/svelte/icons/inbox";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import type { DraftEnvelope } from "@zeroerp/contracts";

  interface Props {
    drafts: DraftEnvelope[];
    excludedCount?: number;
    viewMode?: ViewMode;
    onBulkApprove: (selected: DraftEnvelope[]) => void;
  }

  const { drafts, excludedCount = 0, viewMode = "founder", onBulkApprove }: Props = $props();

  // Strictly filter to routine drafts with zero warnings on the client too (defense-in-depth with API 422)
  const eligible = $derived(
    drafts.filter((d) => d.riskTier === "routine" && d.warnings.length === 0),
  );

  let selectedIds = $state<string[]>([]);

  const allSelected = $derived(
    eligible.length > 0 && eligible.every((d) => selectedIds.includes(d.id)),
  );
  const someSelected = $derived(selectedIds.length > 0 && !allSelected);

  function toggle(id: string) {
    if (selectedIds.includes(id)) {
      selectedIds = selectedIds.filter((x) => x !== id);
    } else {
      selectedIds = [...selectedIds, id];
    }
  }

  function toggleAll() {
    if (allSelected) {
      selectedIds = [];
    } else {
      selectedIds = eligible.map((d) => d.id);
    }
  }

  function selectAll() {
    selectedIds = eligible.map((d) => d.id);
  }

  function submitBulk() {
    const picked = eligible.filter((d) => selectedIds.includes(d.id));
    if (picked.length > 0) {
      onBulkApprove(picked);
      selectedIds = [];
    }
  }
</script>

<Card.Root data-testid="bulk-approval-table">
  <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div class="flex flex-col gap-1">
      <div class="flex items-center gap-2">
        <Card.Title class="text-base">{workspace.t.inbox.routineTitle}</Card.Title>
        <Badge variant="success" class="font-numeric">{eligible.length}</Badge>
      </div>
      <Card.Description>
        {workspace.t.inbox.routineSubtitle}
      </Card.Description>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button
        id="bulk-select-all-btn"
        data-testid="bulk-select-all-btn"
        variant="outline"
        size="sm"
        disabled={eligible.length === 0}
        onclick={allSelected ? () => (selectedIds = []) : selectAll}
      >
        {allSelected ? workspace.t.inbox.clearSelection : workspace.t.inbox.selectAllRoutine}
      </Button>
      <Button
        id="bulk-approve-submit"
        size="sm"
        disabled={selectedIds.length === 0}
        onclick={submitBulk}
        data-testid="bulk-approve-submit"
      >
        <CheckCheckIcon data-icon="inline-start" />
        {workspace.t.inbox.bulkApprove} ({selectedIds.length})
      </Button>
    </div>
  </Card.Header>

  <Card.Content class="flex flex-col gap-4">
    {#if excludedCount > 0}
      <Alert.Root variant="warning" data-testid="bulk-excluded-notice">
        <ShieldAlertIcon />
        <Alert.Title>{workspace.t.inbox.highRiskIsolatedTitle}</Alert.Title>
        <Alert.Description>
          {excludedCount} {workspace.t.inbox.highRiskExcludedSuffix}
        </Alert.Description>
      </Alert.Root>
    {/if}

    {#if eligible.length === 0}
      <Empty.Root class="border border-dashed py-8">
        <Empty.Header>
          <Empty.Media variant="icon">
            <InboxIcon />
          </Empty.Media>
          <Empty.Title>{workspace.t.inbox.noRoutineTitle}</Empty.Title>
          <Empty.Description>
            {workspace.t.inbox.noRoutineDesc}
          </Empty.Description>
        </Empty.Header>
      </Empty.Root>
    {:else}
      <div class="overflow-x-auto rounded-lg border">
        <Table.Root>
          <Table.Header>
            <Table.Row class="bg-muted/40 hover:bg-muted/40">
              <Table.Head class="w-10">
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected}
                  onCheckedChange={toggleAll}
                  aria-label={workspace.t.inbox.selectAllRoutine}
                />
              </Table.Head>
              <Table.Head>{workspace.t.inbox.colDate}</Table.Head>
              <Table.Head>{workspace.t.inbox.colCounterparty}</Table.Head>
              <Table.Head>{workspace.t.inbox.colKind}</Table.Head>
              <Table.Head class="text-right">{workspace.t.inbox.colAmount}</Table.Head>
              {#if viewMode === "cpa"}
                <Table.Head>{workspace.t.inbox.colAccountId}</Table.Head>
                <Table.Head>{workspace.t.inbox.colSource}</Table.Head>
                <Table.Head class="text-right">{workspace.t.inbox.colVersion}</Table.Head>
              {/if}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each eligible as d (d.id)}
              {@const isChecked = selectedIds.includes(d.id)}
              <Table.Row
                data-testid={`bulk-row-${d.id}`}
                data-state={isChecked ? "selected" : undefined}
              >
                <Table.Cell>
                  <Checkbox
                    checked={isChecked}
                    onCheckedChange={() => toggle(d.id)}
                    aria-label={`Select draft ${d.id}`}
                  />
                </Table.Cell>
                <Table.Cell class="font-numeric text-muted-foreground text-xs">
                  {String(d.payload.docDate ?? "—")}
                </Table.Cell>
                <Table.Cell class="font-medium">
                  {String(d.payload.vendorName ?? d.payload.contactName ?? d.payload.contactId ?? "Unknown")}
                </Table.Cell>
                <Table.Cell>
                  <Badge variant="outline" class="font-mono text-[11px]">{d.kind}</Badge>
                </Table.Cell>
                <Table.Cell class="font-numeric text-right font-medium">
                  {String(d.payload.currency ?? "THB")} {formatMoneyDisplay(String(d.payload.amount ?? "0.00"))}
                </Table.Cell>
                {#if viewMode === "cpa"}
                  <Table.Cell class="font-numeric text-muted-foreground text-xs">
                    {String(d.payload.accountId ?? "—")}
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant="secondary" class="text-[11px]">{d.sourceChannel}</Badge>
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-muted-foreground text-right text-xs">
                    v{d.version}
                  </Table.Cell>
                {/if}
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
    {/if}
  </Card.Content>
</Card.Root>
