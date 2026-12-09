<script lang="ts">
  import { goto } from "$app/navigation";
  import { DraftConflictApiError, StructuredLedgerApiError, apiFetch } from "#lib/api/client.ts";
  import BulkApprovalTable from "$lib/components/BulkApprovalTable.svelte";
  import DraftCard from "$lib/components/DraftCard.svelte";
  import StructuredErrorRecovery from "$lib/components/StructuredErrorRecovery.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Empty from "$lib/components/ui/empty";
  import { Kbd } from "$lib/components/ui/kbd";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import CheckCircle2Icon from "@lucide/svelte/icons/check-circle-2";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import type { DraftConflictDiff, DraftEnvelope, StructuredLedgerError } from "@zeroerp/contracts";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  let routine = $state<DraftEnvelope[]>([]);
  let needsAttention = $state<DraftEnvelope[]>([]);
  let loading = $state(true);
  let refreshing = $state(false);
  let ledgerError = $state<StructuredLedgerError | null>(null);
  let conflict = $state<DraftConflictDiff | null>(null);
  let statusBanner = $state("");
  let focusedIndex = $state(-1);

  const totalPending = $derived(routine.length + needsAttention.length);

  async function refresh() {
    refreshing = true;
    try {
      const res = await apiFetch<{ routine: DraftEnvelope[]; needsAttention: DraftEnvelope[] }>(
        "/api/v1/drafts",
      );
      routine = res.routine;
      needsAttention = res.needsAttention;
      workspace.pendingDraftCount = res.routine.length + res.needsAttention.length;
      if (focusedIndex >= needsAttention.length) {
        focusedIndex = needsAttention.length - 1;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load drafts.");
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  onMount(() => {
    void refresh();
  });

  async function handleApprove(draft: DraftEnvelope) {
    ledgerError = null;
    conflict = null;
    try {
      const res = await apiFetch<{ docNumber: string }>(`/api/v1/drafts/${draft.id}/approve`, {
        method: "POST",
        idempotencyKey: `web-approve-${draft.id}-v${draft.version}`,
        body: JSON.stringify({
          expectedVersion: draft.version,
          contentSha256: draft.contentSha256,
        }),
      });
      statusBanner = `Posted ${res.docNumber}`;
      toast.success(`Posted ${res.docNumber}`);
      await refresh();
    } catch (err) {
      if (err instanceof DraftConflictApiError) {
        conflict = err.conflict;
        toast.warning("Draft was modified concurrently.");
      } else if (err instanceof StructuredLedgerApiError) {
        ledgerError = err.structured;
        toast.error(err.structured.userMessage);
      } else {
        toast.error(err instanceof Error ? err.message : "Approval failed.");
      }
    }
  }

  async function handleBulkApprove(selected: DraftEnvelope[]) {
    ledgerError = null;
    conflict = null;
    try {
      const res = await apiFetch<{
        succeeded: Array<{ docNumber: string }>;
        failed: Array<{ draftId: string; error: string }>;
      }>("/api/v1/drafts/bulk-approve", {
        method: "POST",
        body: JSON.stringify({
          items: selected.map((d) => ({
            draftId: d.id,
            expectedVersion: d.version,
            contentSha256: d.contentSha256,
          })),
        }),
      });
      statusBanner = `Bulk posted ${res.succeeded.length} draft(s); ${res.failed.length} failed.`;
      if (res.failed.length > 0) {
        toast.warning(statusBanner);
      } else {
        toast.success(`Posted ${res.succeeded.length} routine draft(s).`);
      }
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk approval failed.");
    }
  }

  async function handleReject(draft: DraftEnvelope) {
    try {
      await apiFetch(`/api/v1/drafts/${draft.id}/reject`, { method: "POST" });
      toast.info("Draft rejected.");
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Reject failed.");
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (needsAttention.length === 0) return;

    if (e.key === "j") {
      e.preventDefault();
      focusedIndex = Math.min(needsAttention.length - 1, focusedIndex + 1);
    } else if (e.key === "k") {
      e.preventDefault();
      focusedIndex = Math.max(0, focusedIndex <= 0 ? 0 : focusedIndex - 1);
    } else if (focusedIndex >= 0) {
      const current = needsAttention[focusedIndex];
      if (!current) return;
      if (e.key === "a") {
        e.preventDefault();
        void handleApprove(current);
      } else if (e.key === "e") {
        e.preventDefault();
        void goto(`/drafts/${current.id}`);
      } else if (e.key === "x") {
        e.preventDefault();
        void handleReject(current);
      }
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<svelte:head>
  <title>{workspace.t.inbox.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <!-- Header -->
  <div class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.inbox.title}</h1>
      <p class="text-muted-foreground text-sm">{workspace.t.inbox.subtitle}</p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <div class="text-muted-foreground hidden items-center gap-1.5 text-xs md:flex" aria-label="Keyboard triage shortcuts">
        <Kbd>j</Kbd><Kbd>k</Kbd><span>navigate</span>
        <Kbd>a</Kbd><span>approve</span>
        <Kbd>e</Kbd><span>inspect</span>
        <Kbd>x</Kbd><span>reject</span>
      </div>
      <Button variant="outline" size="sm" onclick={refresh} disabled={refreshing}>
        <RefreshCwIcon data-icon="inline-start" class={refreshing ? "animate-spin" : ""} />
        Refresh
      </Button>
    </div>
  </div>

  <!-- Summary KPI Row -->
  <div class="grid gap-4 sm:grid-cols-3">
    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">Total Pending</Card.Description>
        <Card.Title class="font-numeric text-2xl">{loading ? "—" : totalPending}</Card.Title>
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">Staged from AI, Telegram, LINE &amp; CSV imports</p>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">Routine Ready</Card.Description>
        <Card.Title class="font-numeric text-success text-2xl">
          {loading ? "—" : routine.length}
        </Card.Title>
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">Zero warnings · eligible for bulk posting</p>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">Needs Attention</Card.Description>
        <Card.Title class="font-numeric text-warning-ink text-2xl">
          {loading ? "—" : needsAttention.length}
        </Card.Title>
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">Isolated for individual human review</p>
      </Card.Content>
    </Card.Root>
  </div>

  {#if statusBanner}
    <Alert.Root variant="success">
      <CheckCircle2Icon />
      <Alert.Title>Ledger Posting Complete</Alert.Title>
      <Alert.Description>{statusBanner}</Alert.Description>
    </Alert.Root>
  {/if}

  <StructuredErrorRecovery
    {ledgerError}
    {conflict}
    onReloadDraft={refresh}
    onAction={(target) => {
      if (target === "open_period_picker") void goto("/ledger");
    }}
  />

  {#if loading}
    <Card.Root>
      <Card.Header>
        <Skeleton class="h-5 w-40" />
        <Skeleton class="h-4 w-72" />
      </Card.Header>
      <Card.Content class="flex flex-col gap-3">
        <Skeleton class="h-10 w-full" />
        <Skeleton class="h-10 w-full" />
      </Card.Content>
    </Card.Root>
  {:else}
    <BulkApprovalTable
      drafts={routine}
      excludedCount={needsAttention.length}
      viewMode={workspace.viewMode}
      onBulkApprove={handleBulkApprove}
    />

    <section class="flex flex-col gap-4" aria-labelledby="needs-attention-heading">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h2 id="needs-attention-heading" class="text-lg font-semibold tracking-tight">
            {workspace.t.inbox.needsAttentionTitle}
          </h2>
          <Badge variant={needsAttention.length > 0 ? "warning" : "secondary"} class="font-numeric">
            {needsAttention.length}
          </Badge>
        </div>
        <p class="text-muted-foreground text-xs">
          {workspace.t.inbox.needsAttentionSubtitle}
        </p>
      </div>

      {#if needsAttention.length === 0}
        <Empty.Root class="bg-card border">
          <Empty.Header>
            <Empty.Media variant="icon">
              <ShieldCheckIcon />
            </Empty.Media>
            <Empty.Title>All high-risk drafts cleared</Empty.Title>
            <Empty.Description>
              No high-risk drafts pending review. Flagged slips, new payee bank accounts, or FX
              anomalies will surface here.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="grid gap-4 md:grid-cols-2">
          {#each needsAttention as draft, index (draft.id)}
            <DraftCard
              {draft}
              viewMode={workspace.viewMode}
              focused={focusedIndex === index}
              onApprove={handleApprove}
              onReject={handleReject}
              onInspect={(d) => void goto(`/drafts/${d.id}`)}
            />
          {/each}
        </div>
      {/if}
    </section>
  {/if}
</div>
