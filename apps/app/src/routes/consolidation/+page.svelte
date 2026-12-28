<script lang="ts">
  import { apiFetch, StructuredLedgerApiError } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import { Checkbox } from "$lib/components/ui/checkbox";
  import * as Empty from "$lib/components/ui/empty";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import * as Table from "$lib/components/ui/table";
  import * as Tabs from "$lib/components/ui/tabs";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import CheckIcon from "@lucide/svelte/icons/check";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import NetworkIcon from "@lucide/svelte/icons/network";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ConsolContribution {
    entityId: string;
    openingDebit: string;
    openingCredit: string;
    periodDebit: string;
    periodCredit: string;
    closingDebit: string;
    closingCredit: string;
  }

  interface ConsolTbRow {
    code: string;
    nameEn: string;
    accountType?: string;
    openingDebit: string;
    openingCredit: string;
    periodDebit: string;
    periodCredit: string;
    closingDebit: string;
    closingCredit: string;
    contributions: ConsolContribution[];
  }

  interface ConsolScopeEntity {
    entityId: string;
    legalName: string;
    functionalCurrency: string;
    activePackId: string;
  }

  interface ConsolTbResponse {
    fromDate: string;
    toDate: string;
    functionalCurrency: string;
    activePackId: string;
    entities: ConsolScopeEntity[];
    rows: ConsolTbRow[];
    sha256Digest: string;
  }

  interface ConsolPnl {
    revenue: ConsolTbRow[];
    expenses: ConsolTbRow[];
    totalRevenue: string;
    totalExpenses: string;
    netIncome: string;
  }

  interface ConsolBs {
    asOfDate: string;
    assets: ConsolTbRow[];
    liabilities: ConsolTbRow[];
    equity: ConsolTbRow[];
    totalAssets: string;
    totalLiabilities: string;
    totalEquity: string;
    currentEarnings: string;
  }

  interface ScopeExclusion {
    entityId: string;
    legalName?: string;
    reason: "NOT_IN_ORG" | "CURRENCY_MISMATCH" | "PACK_MISMATCH";
  }

  const currentYear = new Date().getUTCFullYear();
  let fromDate = $state(`${currentYear}-01-01`);
  let toDate = $state(`${currentYear}-12-31`);

  let selectedIds = $state<string[]>([]);
  let tb = $state<ConsolTbResponse | null>(null);
  let pnl = $state<ConsolPnl | null>(null);
  let bs = $state<ConsolBs | null>(null);
  let serverExclusions = $state<ScopeExclusion[] | null>(null);
  let loading = $state(false);
  let copiedDigest = $state(false);

  // Eligibility reference: the active entity (fallback: first accessible entity).
  // Increment 1 consolidates only same-currency / same-pack entities.
  const referenceEntity = $derived(
    workspace.entities.find((e) => e.id === workspace.selectedEntityId) ??
      workspace.entities[0] ??
      null,
  );

  function isEligible(e: { functionalCurrency: string; activePackId: string }): boolean {
    return (
      referenceEntity !== null &&
      e.functionalCurrency === referenceEntity.functionalCurrency &&
      e.activePackId === referenceEntity.activePackId
    );
  }

  const eligibleEntities = $derived(workspace.entities.filter(isEligible));

  const excludedEntities = $derived.by(() => {
    if (referenceEntity === null) return [];
    return workspace.entities
      .filter((e) => !isEligible(e))
      .map((e) => ({
        entityId: e.id,
        legalName: e.legalName,
        reason:
          e.functionalCurrency !== referenceEntity.functionalCurrency
            ? ("CURRENCY_MISMATCH" as const)
            : ("PACK_MISMATCH" as const),
      }));
  });

  function toggleEntity(id: string, checked: boolean) {
    selectedIds = checked ? [...selectedIds, id] : selectedIds.filter((x) => x !== id);
    serverExclusions = null;
  }

  function reasonLabel(reason: ScopeExclusion["reason"]): string {
    if (reason === "CURRENCY_MISMATCH") return workspace.t.consolidation.reasonCurrency;
    if (reason === "PACK_MISMATCH") return workspace.t.consolidation.reasonPack;
    return workspace.t.consolidation.reasonNotInOrg;
  }

  function entityLegalName(id: string): string {
    return workspace.entities.find((e) => e.id === id)?.legalName ?? id;
  }

  function contributionFor(row: ConsolTbRow, entityId: string): ConsolContribution | undefined {
    return row.contributions.find((x) => x.entityId === entityId);
  }

  async function copyDigest() {
    if (!tb?.sha256Digest) return;
    try {
      await navigator.clipboard.writeText(tb.sha256Digest);
      copiedDigest = true;
      toast.success(workspace.t.toasts.copiedDigest);
      setTimeout(() => {
        copiedDigest = false;
      }, 2000);
    } catch {
      toast.error(workspace.t.common.copyFailed);
    }
  }

  async function loadConsolidated() {
    if (selectedIds.length === 0 || loading) return;
    loading = true;
    serverExclusions = null;
    const idsParam = encodeURIComponent(selectedIds.join(","));
    try {
      const [tbRes, pnlRes, bsRes] = await Promise.all([
        apiFetch<ConsolTbResponse>(
          `/api/v1/ledger/consolidation/trial-balance?entityIds=${idsParam}&fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`,
        ),
        apiFetch<ConsolPnl>(
          `/api/v1/ledger/consolidation/pnl?entityIds=${idsParam}&fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`,
        ),
        apiFetch<ConsolBs>(
          `/api/v1/ledger/consolidation/balance-sheet?entityIds=${idsParam}&asOfDate=${encodeURIComponent(toDate)}`,
        ),
      ]);
      tb = tbRes;
      pnl = pnlRes;
      bs = bsRes;
    } catch (err) {
      if (
        err instanceof StructuredLedgerApiError &&
        err.structured.code === "CONSOLIDATION_SCOPE_MISMATCH"
      ) {
        const ctx = err.structured.context as { exclusions?: ScopeExclusion[] } | undefined;
        serverExclusions = ctx?.exclusions ?? [];
      } else {
        toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
      }
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    // Preselect the reference entity so the page is useful on arrival.
    if (referenceEntity && selectedIds.length === 0) {
      selectedIds = [referenceEntity.id];
    }
  });
</script>

<svelte:head>
  <title>{workspace.t.consolidation.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-1">
      <div class="flex items-center gap-2">
        <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.consolidation.title}</h1>
        <Badge variant="secondary">{workspace.t.consolidation.readOnlyBadge}</Badge>
      </div>
      <p class="text-muted-foreground text-sm">{workspace.t.consolidation.subtitle}</p>
    </div>

    <div class="flex flex-wrap items-end gap-2">
      <div class="flex flex-col gap-1">
        <Label for="consol-from" class="text-[11px]">{workspace.t.reports.fromLabel}</Label>
        <Input id="consol-from" type="date" bind:value={fromDate} class="font-numeric h-9 w-36 text-xs" />
      </div>
      <div class="flex flex-col gap-1">
        <Label for="consol-to" class="text-[11px]">{workspace.t.reports.toLabel}</Label>
        <Input id="consol-to" type="date" bind:value={toDate} class="font-numeric h-9 w-36 text-xs" />
      </div>
      <Button
        id="consolidation-load-btn"
        data-testid="consolidation-load-btn"
        variant="outline"
        size="sm"
        onclick={loadConsolidated}
        disabled={loading || selectedIds.length === 0}
      >
        <NetworkIcon data-icon="inline-start" class={loading ? "animate-spin" : ""} />
        {workspace.t.common.update}
      </Button>
    </div>
  </div>

  <!-- Entity multi-select (eligible) + excluded entities with reasons -->
  <Card.Root>
    <Card.Header>
      <Card.Title class="text-base">{workspace.t.consolidation.eligibleTitle}</Card.Title>
      <Card.Description>
        {referenceEntity
          ? `${referenceEntity.functionalCurrency} · ${referenceEntity.activePackId}`
          : "—"}
      </Card.Description>
    </Card.Header>
    <Card.Content class="flex flex-col gap-3">
      {#if workspace.entities.length === 0}
        <p class="text-muted-foreground text-sm">{workspace.t.consolidation.selectAtLeastOne}</p>
      {:else}
        <div class="grid gap-2 sm:grid-cols-2">
          {#each eligibleEntities as e (e.id)}
            <label
              class="flex cursor-pointer items-center gap-2 rounded border p-2 text-sm"
              for={`consol-entity-${e.id}`}
            >
              <Checkbox
                id={`consol-entity-${e.id}`}
                checked={selectedIds.includes(e.id)}
                onCheckedChange={(v) => toggleEntity(e.id, v === true)}
                aria-label={e.legalName}
              />
              <span class="font-medium">{e.legalName}</span>
              <Badge variant="outline" class="ml-auto font-numeric text-[11px]">
                {e.functionalCurrency} · {e.activePackId}
              </Badge>
            </label>
          {/each}
        </div>
      {/if}

      {#if excludedEntities.length > 0}
        <div class="bg-muted/30 flex flex-col gap-1.5 rounded border p-3">
          <div class="text-sm font-medium">{workspace.t.consolidation.excludedTitle}</div>
          {#each excludedEntities as x (x.entityId)}
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span class="font-medium">{x.legalName ?? x.entityId}</span>
              <Badge variant="destructive">{reasonLabel(x.reason)}</Badge>
            </div>
          {/each}
        </div>
      {/if}

      {#if serverExclusions !== null}
        <div class="bg-muted/30 flex flex-col gap-1.5 rounded border border-destructive/40 p-3">
          <div class="text-sm font-medium">{workspace.t.consolidation.excludedTitle}</div>
          {#each serverExclusions as x (x.entityId)}
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span class="font-medium">{x.legalName ?? entityLegalName(x.entityId)}</span>
              <Badge variant="destructive">{reasonLabel(x.reason)}</Badge>
            </div>
          {/each}
        </div>
      {/if}

      {#if selectedIds.length === 0}
        <p class="text-muted-foreground text-xs">{workspace.t.consolidation.selectAtLeastOne}</p>
      {/if}
    </Card.Content>
  </Card.Root>

  {#if tb && pnl && bs}
    <Tabs.Root value="tb" class="flex flex-col gap-4">
      <Tabs.List class="w-full sm:w-fit">
        <Tabs.Trigger value="tb" class="text-xs sm:text-sm">{workspace.t.reports.tabTb}</Tabs.Trigger>
        <Tabs.Trigger value="pnl" class="text-xs sm:text-sm">{workspace.t.reports.tabPnl}</Tabs.Trigger>
        <Tabs.Trigger value="bs" class="text-xs sm:text-sm">{workspace.t.reports.tabBs}</Tabs.Trigger>
      </Tabs.List>

      <Tabs.Content value="tb">
        <Card.Root>
          <Card.Header class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div class="flex items-center gap-2">
              <NetworkIcon class="text-muted-foreground size-4" />
              <Card.Title class="text-base">{workspace.t.reports.tabTb}</Card.Title>
              <Badge variant="secondary" class="font-numeric">
                {tb.rows.length} {workspace.t.reports.accountsUnit}
              </Badge>
            </div>
            <div class="flex min-w-0 items-center gap-2">
              <code
                class="font-numeric text-foreground min-w-0 flex-1 truncate text-xs font-medium"
                title={tb.sha256Digest}
              >
                {tb.sha256Digest || "—"}
              </code>
              <Button
                id="consolidation-copy-digest-btn"
                data-testid="consolidation-copy-digest-btn"
                variant="ghost"
                size="icon-xs"
                class="shrink-0"
                onclick={copyDigest}
                aria-label={workspace.t.common.copy}
              >
                {#if copiedDigest}
                  <CheckIcon />
                {:else}
                  <CopyIcon />
                {/if}
              </Button>
            </div>
          </Card.Header>
          <Card.Description>
            {workspace.t.reports.closingRangePrefix} {fromDate} – {toDate} ·
            {tb.functionalCurrency} · {tb.activePackId}
          </Card.Description>

          <Card.Content>
            {#if tb.rows.length === 0}
              <Empty.Root class="border border-dashed py-10">
                <Empty.Header>
                  <Empty.Media variant="icon">
                    <NetworkIcon />
                  </Empty.Media>
                  <Empty.Title>{workspace.t.reports.noTbTitle}</Empty.Title>
                  <Empty.Description>{workspace.t.reports.noTbDesc}</Empty.Description>
                </Empty.Header>
              </Empty.Root>
            {:else}
              <div class="overflow-x-auto rounded-lg border">
                <Table.Root>
                  <Table.Header>
                    <Table.Row class="bg-muted/40 hover:bg-muted/40">
                      <Table.Head class="w-28">{workspace.t.ledger.colCode}</Table.Head>
                      <Table.Head>{workspace.t.reports.colAccount}</Table.Head>
                      <Table.Head class="text-right">{workspace.t.consolidation.colOpeningDr}</Table.Head>
                      <Table.Head class="text-right">{workspace.t.consolidation.colOpeningCr}</Table.Head>
                      <Table.Head class="text-right">{workspace.t.reports.colPeriodDr}</Table.Head>
                      <Table.Head class="text-right">{workspace.t.reports.colPeriodCr}</Table.Head>
                      <Table.Head class="text-right">{workspace.t.reports.colClosingDr}</Table.Head>
                      <Table.Head class="text-right">{workspace.t.reports.colClosingCr}</Table.Head>
                      {#each tb.entities as ent (ent.entityId)}
                        <Table.Head class="text-right whitespace-nowrap">
                          {ent.legalName} · {workspace.t.reports.colClosingDr}
                        </Table.Head>
                        <Table.Head class="text-right whitespace-nowrap">
                          {ent.legalName} · {workspace.t.reports.colClosingCr}
                        </Table.Head>
                      {/each}
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {#each tb.rows as r (r.code)}
                      <Table.Row>
                        <Table.Cell class="font-numeric font-medium">{r.code}</Table.Cell>
                        <Table.Cell>{r.nameEn}</Table.Cell>
                        <Table.Cell class="font-numeric text-right">
                          {formatMoneyDisplay(r.openingDebit)}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-right">
                          {formatMoneyDisplay(r.openingCredit)}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-right">
                          {formatMoneyDisplay(r.periodDebit)}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-right">
                          {formatMoneyDisplay(r.periodCredit)}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-right">
                          {formatMoneyDisplay(r.closingDebit)}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-right">
                          {formatMoneyDisplay(r.closingCredit)}
                        </Table.Cell>
                        {#each tb.entities as ent (ent.entityId)}
                          {@const contrib = contributionFor(r, ent.entityId)}
                          <Table.Cell class="font-numeric text-right">
                            {contrib ? formatMoneyDisplay(contrib.closingDebit) : "—"}
                          </Table.Cell>
                          <Table.Cell class="font-numeric text-right">
                            {contrib ? formatMoneyDisplay(contrib.closingCredit) : "—"}
                          </Table.Cell>
                        {/each}
                      </Table.Row>
                    {/each}
                  </Table.Body>
                </Table.Root>
              </div>
            {/if}
          </Card.Content>
        </Card.Root>
      </Tabs.Content>

      <Tabs.Content value="pnl">
        <Card.Root>
          <Card.Header>
            <Card.Title class="text-base">
              {workspace.t.reports.tabPnl} ({fromDate} – {toDate})
            </Card.Title>
            <Card.Description>
              {workspace.t.reports.totalRevenue}
              <strong class="font-numeric">{formatMoneyDisplay(pnl.totalRevenue)}</strong>
              · {workspace.t.reports.totalExpenses}
              <strong class="font-numeric">{formatMoneyDisplay(pnl.totalExpenses)}</strong>
              · {workspace.t.reports.netIncome}
              <strong class="font-numeric">{formatMoneyDisplay(pnl.netIncome)}</strong>
            </Card.Description>
          </Card.Header>
          <Card.Content class="flex flex-col gap-4">
            <div class="overflow-x-auto rounded-lg border">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-muted/40 hover:bg-muted/40">
                    <Table.Head class="w-28">{workspace.t.ledger.colCode}</Table.Head>
                    <Table.Head>{workspace.t.reports.colAccount}</Table.Head>
                    <Table.Head>{workspace.t.reports.colClass}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.reports.colPeriodDr}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.reports.colPeriodCr}</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each [...pnl.revenue, ...pnl.expenses] as r (r.code)}
                    <Table.Row>
                      <Table.Cell class="font-numeric font-medium">{r.code}</Table.Cell>
                      <Table.Cell>{r.nameEn}</Table.Cell>
                      <Table.Cell>
                        <Badge variant="outline">
                          {r.accountType ? translateCode(workspace.t, r.accountType) : "—"}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell class="font-numeric text-right">
                        {formatMoneyDisplay(r.periodDebit)}
                      </Table.Cell>
                      <Table.Cell class="font-numeric text-right">
                        {formatMoneyDisplay(r.periodCredit)}
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          </Card.Content>
        </Card.Root>
      </Tabs.Content>

      <Tabs.Content value="bs">
        <Card.Root>
          <Card.Header>
            <Card.Title class="text-base">
              {workspace.t.reports.tabBs} ({workspace.t.reports.asOfPrefix} {bs.asOfDate})
            </Card.Title>
            <Card.Description>
              {workspace.t.reports.assetsLabel}
              <strong class="font-numeric">{formatMoneyDisplay(bs.totalAssets)}</strong>
              · {workspace.t.reports.liabilitiesLabel}
              <strong class="font-numeric">{formatMoneyDisplay(bs.totalLiabilities)}</strong>
              · {workspace.t.reports.equityLabel}
              <strong class="font-numeric">{formatMoneyDisplay(bs.totalEquity)}</strong>
            </Card.Description>
          </Card.Header>
          <Card.Content>
            <div class="overflow-x-auto rounded-lg border">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-muted/40 hover:bg-muted/40">
                    <Table.Head class="w-28">{workspace.t.ledger.colCode}</Table.Head>
                    <Table.Head>{workspace.t.reports.colAccount}</Table.Head>
                    <Table.Head>{workspace.t.reports.colClass}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.reports.colClosingDr}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.reports.colClosingCr}</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each [...bs.assets, ...bs.liabilities, ...bs.equity] as r (r.code)}
                    <Table.Row>
                      <Table.Cell class="font-numeric font-medium">{r.code}</Table.Cell>
                      <Table.Cell>{r.nameEn}</Table.Cell>
                      <Table.Cell>
                        <Badge variant="outline">
                          {r.accountType ? translateCode(workspace.t, r.accountType) : "—"}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell class="font-numeric text-right">
                        {formatMoneyDisplay(r.closingDebit)}
                      </Table.Cell>
                      <Table.Cell class="font-numeric text-right">
                        {formatMoneyDisplay(r.closingCredit)}
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          </Card.Content>
        </Card.Root>
      </Tabs.Content>
    </Tabs.Root>
  {:else if loading}
    <div class="flex flex-col gap-2.5">
      <div class="border-input h-24 animate-pulse rounded-lg border"></div>
      <div class="border-input h-64 animate-pulse rounded-lg border"></div>
    </div>
  {:else}
    <Empty.Root class="border border-dashed py-10">
      <Empty.Header>
        <Empty.Media variant="icon">
          <NetworkIcon />
        </Empty.Media>
        <Empty.Title>{workspace.t.consolidation.selectAtLeastOne}</Empty.Title>
        <Empty.Description>{workspace.t.reports.noTbDesc}</Empty.Description>
      </Empty.Header>
    </Empty.Root>
  {/if}
</div>
