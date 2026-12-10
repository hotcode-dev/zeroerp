<script lang="ts">
  import { StructuredLedgerApiError, apiFetch } from "#lib/api/client.ts";
  import LedgerAdminDialogs, {
    type LedgerAdminDialogMode,
  } from "$lib/components/LedgerAdminDialogs.svelte";
  import ManualJournalDialog, {
    type ManualJournalPayload,
  } from "$lib/components/ManualJournalDialog.svelte";
  import { Badge, type BadgeVariant } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Empty from "$lib/components/ui/empty";
  import { Input } from "$lib/components/ui/input";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Switch } from "$lib/components/ui/switch";
  import * as Table from "$lib/components/ui/table";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatDecimalUnits, formatMoneyDisplay, parseDecimalUnits } from "$lib/utils.js";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import BookOpenIcon from "@lucide/svelte/icons/book-open";
  import CalendarRangeIcon from "@lucide/svelte/icons/calendar-range";
  import CoinsIcon from "@lucide/svelte/icons/coins";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import LockIcon from "@lucide/svelte/icons/lock";
  import LockOpenIcon from "@lucide/svelte/icons/lock-open";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SearchIcon from "@lucide/svelte/icons/search";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface AccountRow {
    id: string;
    code: string;
    name_en: string;
    name_local: string | null;
    account_type: string;
    is_active: boolean;
  }

  interface PeriodRow {
    id: string;
    name: string;
    start_date: string;
    end_date: string;
    status: string;
  }

  interface JournalLineRow {
    id: string;
    account_id: string;
    tx_currency: string;
    base_debit: string;
    base_credit: string;
  }

  interface JournalEntryRow {
    id: string;
    entry_date: string;
    entry_type: string;
    source_type: string;
    posted_at: string;
    lines: JournalLineRow[];
  }

  interface FxRateRow {
    id: string;
    base_currency: string;
    quote_currency: string;
    rate_date: string;
    rate_type: string;
    rate: string;
    source: string;
  }

  let accounts = $state<AccountRow[]>([]);
  let periods = $state<PeriodRow[]>([]);
  let entries = $state<JournalEntryRow[]>([]);
  let fxRates = $state<FxRateRow[]>([]);
  let loading = $state(true);
  let search = $state("");
  let accountTypeFilter = $state("all");
  let showArchivedAccounts = $state(false);
  let journalDialogOpen = $state(false);
  let postingJournal = $state(false);
  let journalError = $state("");
  let adminDialogMode = $state<LedgerAdminDialogMode>(null);
  let busyId = $state("");

  const accountById = $derived(new Map(accounts.map((a) => [a.id, a])));

  const filteredAccounts = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((a) => {
      if (!showArchivedAccounts && !a.is_active) return false;
      if (accountTypeFilter !== "all" && a.account_type !== accountTypeFilter) return false;
      if (!q) return true;
      return (
        a.code.toLowerCase().includes(q) ||
        a.name_en.toLowerCase().includes(q) ||
        (a.name_local?.toLowerCase().includes(q) ?? false)
      );
    });
  });

  function periodVariant(status: string): BadgeVariant {
    if (status === "open") return "success";
    if (status === "soft_closed") return "warning";
    return "secondary";
  }

  function entryTotalDebit(entry: JournalEntryRow): string {
    let sum = 0n;
    for (const l of entry.lines) {
      sum += parseDecimalUnits(String(l.base_debit ?? "0")) ?? 0n;
    }
    return formatMoneyDisplay(formatDecimalUnits(sum));
  }

  function entryAccountSummary(entry: JournalEntryRow): string {
    const codes = entry.lines
      .map((l) => accountById.get(l.account_id)?.code)
      .filter((c): c is string => Boolean(c));
    return codes.length > 0
      ? codes.join(" / ")
      : `${entry.lines.length} ${workspace.locale === "th" ? "รายการ" : "lines"}`;
  }

  async function loadLedger() {
    try {
      const [aRes, pRes, eRes, fxRes] = await Promise.all([
        apiFetch<{ items: AccountRow[] }>("/api/v1/ledger/accounts"),
        apiFetch<{ items: PeriodRow[] }>("/api/v1/ledger/periods"),
        apiFetch<{ items: JournalEntryRow[] }>("/api/v1/ledger/entries?limit=25"),
        apiFetch<{ items: FxRateRow[] }>("/api/v1/ledger/fx-rates"),
      ]);
      accounts = aRes.items;
      periods = pRes.items;
      entries = eRes.items;
      fxRates = fxRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  async function toggleArchiveAccount(acct: AccountRow) {
    busyId = acct.id;
    const archiving = acct.is_active;
    try {
      await apiFetch(`/api/v1/ledger/accounts/${acct.id}`, {
        method: "PATCH",
        body: JSON.stringify({ archive: archiving }),
      });
      toast.success(
        archiving
          ? `${workspace.t.toasts.archivedPrefix} ${acct.code}`
          : `${workspace.t.toasts.restoredPrefix} ${acct.code}`,
      );
      await loadLedger();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      busyId = "";
    }
  }

  async function transitionPeriodStatus(period: PeriodRow, nextStatus: "soft_closed" | "locked") {
    busyId = period.id;
    try {
      await apiFetch(`/api/v1/ledger/periods/${period.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: nextStatus }),
      });
      toast.success(`${period.name}: ${translateCode(workspace.t, nextStatus)}`);
      await loadLedger();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.periodTransitionFailed);
    } finally {
      busyId = "";
    }
  }

  async function submitManualJournal(payload: ManualJournalPayload) {
    journalError = "";
    postingJournal = true;
    try {
      await apiFetch("/api/v1/ledger/manual-journals", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      toast.success(workspace.t.toasts.manualJournalPosted);
      journalDialogOpen = false;
      await loadLedger();
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        journalError = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        journalError = err instanceof Error ? err.message : "Failed to post journal entry.";
      }
    } finally {
      postingJournal = false;
    }
  }

  onMount(() => {
    void loadLedger();
  });
</script>

<svelte:head>
  <title>{workspace.t.ledger.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.ledger.title}</h1>
      <p class="text-muted-foreground text-sm">{workspace.t.ledger.subtitle}</p>
    </div>

    <Button
      size="sm"
      disabled={loading || accounts.length === 0}
      onclick={() => {
        journalError = "";
        journalDialogOpen = true;
      }}
    >
      <PlusIcon data-icon="inline-start" />
      {workspace.t.ledger.newManualJournal}
    </Button>
  </div>

  <!-- Recent Journal Entries -->
  <Card.Root>
    <Card.Header>
      <div class="flex items-center gap-2">
        <FileSpreadsheetIcon class="text-muted-foreground size-4" />
        <Card.Title class="text-base">{workspace.t.ledger.recentJournals}</Card.Title>
        <Badge variant="secondary" class="font-numeric">{entries.length}</Badge>
      </div>
      <Card.Description>
        {workspace.t.ledger.recentJournalsDesc}
      </Card.Description>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-9 w-full" />
          <Skeleton class="h-9 w-full" />
        </div>
      {:else if entries.length === 0}
        <Empty.Root class="border border-dashed py-8">
          <Empty.Header>
            <Empty.Media variant="icon">
              <FileSpreadsheetIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.ledger.noJournalsTitle}</Empty.Title>
            <Empty.Description>
              {workspace.t.ledger.noJournalsDesc}
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head class="w-32">{workspace.t.ledger.colEntryDate}</Table.Head>
                <Table.Head>{workspace.t.common.type}</Table.Head>
                <Table.Head>{workspace.t.ledger.colSource}</Table.Head>
                <Table.Head>{workspace.t.ledger.colAccounts}</Table.Head>
                <Table.Head class="text-right">
                  {workspace.t.ledger.colTotal} ({workspace.activeEntity?.functionalCurrency ?? "THB"})
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each entries as entry (entry.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric text-xs font-medium">
                    {entry.entry_date}
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant="outline">
                      {translateCode(workspace.t, entry.entry_type)}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground text-xs">{entry.source_type}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">
                    {entryAccountSummary(entry)}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right font-medium">
                    {entryTotalDebit(entry)}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <!-- Fiscal Periods -->
  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-2">
          <CalendarRangeIcon class="text-muted-foreground size-4" />
          <Card.Title class="text-base">{workspace.t.ledger.fiscalPeriods}</Card.Title>
          <Badge variant="secondary" class="font-numeric">{periods.length}</Badge>
        </div>
        <Card.Description>
          {workspace.t.ledger.fiscalPeriodsDesc}
        </Card.Description>
      </div>
      <Button variant="outline" size="xs" onclick={() => (adminDialogMode = "period")}>
        <PlusIcon data-icon="inline-start" />
        {workspace.t.ledger.newPeriod}
      </Button>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="grid gap-3 sm:grid-cols-3">
          <Skeleton class="h-24 w-full" />
          <Skeleton class="h-24 w-full" />
          <Skeleton class="h-24 w-full" />
        </div>
      {:else if periods.length === 0}
        <Empty.Root class="border border-dashed py-8">
          <Empty.Header>
            <Empty.Media variant="icon">
              <CalendarRangeIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.ledger.noPeriodsTitle}</Empty.Title>
            <Empty.Description>
              {workspace.t.ledger.noPeriodsDesc}
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {#each periods as p (p.id)}
            <div class="zero-surface-interactive bg-background flex flex-col gap-2 rounded-lg border p-3.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-sm">{p.name}</span>
                <Badge variant={periodVariant(p.status)}>
                  {#if p.status === "open"}
                    <LockOpenIcon data-icon="inline-start" />
                  {:else}
                    <LockIcon data-icon="inline-start" />
                  {/if}
                  {translateCode(workspace.t, p.status)}
                </Badge>
              </div>
              <div class="font-numeric text-muted-foreground text-xs">
                {p.start_date} – {p.end_date}
              </div>
              {#if p.status !== "locked"}
                <div class="flex flex-wrap gap-1.5 pt-1">
                  {#if p.status === "open"}
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busyId === p.id}
                      onclick={() => transitionPeriodStatus(p, "soft_closed")}
                    >
                      {workspace.t.ledger.softClose}
                    </Button>
                  {/if}
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={busyId === p.id}
                    onclick={() => transitionPeriodStatus(p, "locked")}
                  >
                    <LockIcon data-icon="inline-start" />
                    {workspace.t.ledger.lock}
                  </Button>
                </div>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <!-- FX Exchange Rates -->
  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-2">
          <CoinsIcon class="text-muted-foreground size-4" />
          <Card.Title class="text-base">{workspace.t.ledger.fxRatesTitle}</Card.Title>
          <Badge variant="secondary" class="font-numeric">{fxRates.length}</Badge>
        </div>
        <Card.Description>
          {workspace.t.ledger.fxRatesDesc}
        </Card.Description>
      </div>
      <Button variant="outline" size="xs" onclick={() => (adminDialogMode = "fx")}>
        <PlusIcon data-icon="inline-start" />
        {workspace.t.ledger.addFxRate}
      </Button>
    </Card.Header>

    <Card.Content>
      {#if fxRates.length === 0}
        <Empty.Root class="border border-dashed py-6">
          <Empty.Header>
            <Empty.Media variant="icon">
              <CoinsIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.ledger.noFxTitle}</Empty.Title>
            <Empty.Description>
              {workspace.t.ledger.noFxDesc}
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head>{workspace.t.ledger.colPair}</Table.Head>
                <Table.Head>{workspace.t.common.date}</Table.Head>
                <Table.Head>{workspace.t.common.type}</Table.Head>
                <Table.Head>{workspace.t.ledger.colSource}</Table.Head>
                <Table.Head class="text-right">{workspace.t.ledger.colRate}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each fxRates as fx (fx.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric font-medium">
                    {fx.base_currency}/{fx.quote_currency}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{fx.rate_date}</Table.Cell>
                  <Table.Cell class="text-muted-foreground text-xs">
                    {translateCode(workspace.t, fx.rate_type)}
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground text-xs">{fx.source}</Table.Cell>
                  <Table.Cell class="font-numeric text-right font-medium">{fx.rate}</Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <!-- Chart of Accounts -->
  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-2">
          <BookOpenIcon class="text-muted-foreground size-4" />
          <Card.Title class="text-base">{workspace.t.ledger.coaTitle}</Card.Title>
          <Badge variant="secondary" class="font-numeric">{filteredAccounts.length}</Badge>
        </div>
        <Card.Description>
          {workspace.t.ledger.coaDesc}
        </Card.Description>
      </div>
      <div class="flex shrink-0 items-center gap-3">
        <label class="flex min-h-11 items-center gap-2 text-xs font-medium sm:min-h-0">
          <Switch bind:checked={showArchivedAccounts} aria-label={workspace.t.common.showArchived} />
          <span class="whitespace-nowrap">{workspace.t.common.showArchived}</span>
        </label>
        <Button variant="outline" size="xs" class="shrink-0" onclick={() => (adminDialogMode = "account")}>
          <PlusIcon data-icon="inline-start" />
          {workspace.t.ledger.newAccount}
        </Button>
      </div>
    </Card.Header>

    <Card.Content class="flex flex-col gap-4">
      <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div class="relative w-full lg:max-w-xs">
          <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            type="search"
            bind:value={search}
            placeholder={workspace.t.ledger.filterAccountsPlaceholder}
            class="pl-9"
            aria-label={workspace.t.ledger.filterAccountsPlaceholder}
          />
        </div>

        <div class="max-w-full overflow-x-auto">
          <ToggleGroup.Root
            type="single"
            value={accountTypeFilter}
            onValueChange={(v) => {
              if (v) accountTypeFilter = v;
            }}
            size="sm"
            class="bg-muted flex-nowrap rounded-lg p-1"
            aria-label={workspace.t.ledger.accountClass}
          >
            <ToggleGroup.Item value="all" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">
              {workspace.t.common.all}
            </ToggleGroup.Item>
            <ToggleGroup.Item value="asset" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">
              {workspace.t.statuses.asset}
            </ToggleGroup.Item>
            <ToggleGroup.Item value="liability" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">
              {workspace.t.statuses.liability}
            </ToggleGroup.Item>
            <ToggleGroup.Item value="equity" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">
              {workspace.t.statuses.equity}
            </ToggleGroup.Item>
            <ToggleGroup.Item value="revenue" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">
              {workspace.t.statuses.revenue}
            </ToggleGroup.Item>
            <ToggleGroup.Item value="expense" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">
              {workspace.t.statuses.expense}
            </ToggleGroup.Item>
          </ToggleGroup.Root>
        </div>
      </div>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-9 w-full" />
          <Skeleton class="h-9 w-full" />
          <Skeleton class="h-9 w-full" />
        </div>
      {:else if filteredAccounts.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <BookOpenIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.ledger.noAccountsTitle}</Empty.Title>
            <Empty.Description>{workspace.t.ledger.noAccountsDesc}</Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head class="w-28">{workspace.t.ledger.colCode}</Table.Head>
                <Table.Head>{workspace.t.ledger.colNameEn}</Table.Head>
                <Table.Head>{workspace.t.ledger.colNameTh}</Table.Head>
                <Table.Head>{workspace.t.common.type}</Table.Head>
                <Table.Head>{workspace.t.common.status}</Table.Head>
                <Table.Head class="text-right">{workspace.t.common.actions}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredAccounts as a (a.id)}
                <Table.Row class={a.is_active ? "" : "opacity-65"}>
                  <Table.Cell class="font-numeric font-medium">{a.code}</Table.Cell>
                  <Table.Cell class="font-medium">{a.name_en}</Table.Cell>
                  <Table.Cell class="text-muted-foreground">{a.name_local ?? "—"}</Table.Cell>
                  <Table.Cell>
                    <Badge variant="outline">{translateCode(workspace.t, a.account_type)}</Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant={a.is_active ? "success" : "secondary"}>
                      {a.is_active ? workspace.t.common.active : workspace.t.common.archived}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busyId === a.id}
                      onclick={() => toggleArchiveAccount(a)}
                    >
                      {#if a.is_active}
                        <ArchiveIcon data-icon="inline-start" />
                        {workspace.t.common.archive}
                      {:else}
                        <RotateCcwIcon data-icon="inline-start" />
                        {workspace.t.common.restore}
                      {/if}
                    </Button>
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <ManualJournalDialog
    open={journalDialogOpen}
    {accounts}
    defaultCurrency={workspace.activeEntity?.functionalCurrency ?? "THB"}
    submitting={postingJournal}
    error={journalError}
    onClose={() => (journalDialogOpen = false)}
    onSubmit={submitManualJournal}
  />

  <LedgerAdminDialogs
    mode={adminDialogMode}
    defaultCurrency={workspace.activeEntity?.functionalCurrency ?? "THB"}
    onClose={() => (adminDialogMode = null)}
    onSuccess={loadLedger}
  />
</div>
