<script lang="ts">
  import { apiDownload, apiFetch, StructuredLedgerApiError } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge, type BadgeVariant } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Select from "$lib/components/ui/select";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Table from "$lib/components/ui/table";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import CalendarCheckIcon from "@lucide/svelte/icons/calendar-check";
  import CheckCircle2Icon from "@lucide/svelte/icons/check-circle-2";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import LandmarkIcon from "@lucide/svelte/icons/landmark";
  import LockIcon from "@lucide/svelte/icons/lock";
  import LockOpenIcon from "@lucide/svelte/icons/lock-open";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface AgingBuckets {
    current: string;
    days1To30: string;
    days31To60: string;
    days61To90: string;
    days90Plus: string;
    totalBase: string;
    openCount: number;
  }

  interface DashboardPeriod {
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    status: "open" | "soft_closed" | "locked";
  }

  interface DashboardBankAccount {
    bankAccountId: string;
    name: string;
    institutionCode: string;
    currency: string;
    glAccountId: string;
    glAccountCode: string;
    ledgerBalanceTx: string;
    statementClosingTx: string;
    unmatchedCount: number;
    inTransitBookCount: number;
    inTransitBookTx: string;
    varianceTx: string;
  }

  interface TaxReminder {
    id: string;
    code: string;
    titleEn: string;
    titleLocal?: string;
    dueDate: string;
    amountBase: string;
    itemCount: number;
    severity: "info" | "action_required";
  }

  interface DashboardSummary {
    mode: "day0" | "active";
    entityId: string;
    legalName: string;
    functionalCurrency: string;
    taxRegime: "non_vat" | "vat_registered";
    activePeriod: DashboardPeriod | null;
    periods: DashboardPeriod[];
    bankAccounts: DashboardBankAccount[];
    arAging: AgingBuckets;
    apAging: AgingBuckets;
    taxReminders: TaxReminder[];
    readiness: {
      pendingDraftsCount: number;
      unmatchedStatementLinesCount: number;
      maxBankVarianceTx: string;
      watchdogOk: boolean;
      periodSnapshotToken: string;
      isNilMonth: boolean;
      canSoftClose: boolean;
      canLock: boolean;
      lastBackupVerifiedAt: string | null;
    };
  }

  let summary = $state<DashboardSummary | null>(null);
  let selectedPeriodId = $state("");
  let loading = $state(true);
  let transitioning = $state(false);
  let downloadingPack = $state(false);
  let nilMonthConfirmed = $state(false);
  let lockDialogOpen = $state(false);
  let actionError = $state("");

  function periodVariant(status: string): BadgeVariant {
    if (status === "open") return "success";
    if (status === "soft_closed") return "warning";
    return "secondary";
  }

  async function loadSummary(periodId?: string) {
    loading = true;
    actionError = "";
    try {
      const qs = periodId ? `?periodId=${encodeURIComponent(periodId)}` : "";
      const res = await apiFetch<DashboardSummary>(`/api/v1/dashboard/summary${qs}`);
      summary = res;
      selectedPeriodId = res.activePeriod?.id ?? "";
      nilMonthConfirmed = false;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  async function transitionActivePeriod(nextStatus: "open" | "soft_closed" | "locked") {
    if (!summary?.activePeriod || transitioning) return;
    actionError = "";
    transitioning = true;
    const period = summary.activePeriod;
    try {
      await apiFetch(`/api/v1/ledger/periods/${period.id}/status`, {
        method: "POST",
        body: JSON.stringify({
          status: nextStatus,
          ...(nextStatus === "locked"
            ? { expectedPeriodSnapshotToken: summary.readiness.periodSnapshotToken }
            : {}),
          ...(summary.readiness.isNilMonth ? { nilMonthConfirmed } : {}),
        }),
      });
      toast.success(`${period.name}: ${translateCode(workspace.t, nextStatus)}`);
      lockDialogOpen = false;
      await loadSummary(period.id);
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        if (err.structured.code === "PERIOD_CONCURRENT_POSTING") {
          toast.error(workspace.t.cockpit.concurrentConflictToast);
          lockDialogOpen = false;
          await loadSummary(period.id);
          return;
        }
        actionError = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        actionError = err instanceof Error ? err.message : workspace.t.toasts.periodTransitionFailed;
      }
      toast.error(actionError);
    } finally {
      transitioning = false;
    }
  }

  async function downloadCpaPack() {
    if (!summary?.activePeriod || downloadingPack) return;
    downloadingPack = true;
    try {
      const filename = await apiDownload(
        `/api/v1/reports/cpa-pack?periodId=${encodeURIComponent(summary.activePeriod.id)}`,
        `zeroerp-cpa-pack-${summary.activePeriod.name}.zip`,
        { entityId: workspace.selectedEntityId || undefined },
      );
      toast.success(`${workspace.t.toasts.downloadedPrefix} ${filename}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.downloadFailed);
    } finally {
      downloadingPack = false;
    }
  }

  onMount(() => {
    void loadSummary();
  });
</script>

<svelte:head>
  <title>{workspace.t.cockpit.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <!-- Header & Period Picker -->
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <div class="flex flex-wrap items-center gap-2">
        <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.cockpit.title}</h1>
        {#if summary}
          <Badge variant="outline">{translateCode(workspace.t, summary.taxRegime)}</Badge>
          {#if summary.activePeriod}
            <Badge variant={periodVariant(summary.activePeriod.status)}>
              {translateCode(workspace.t, summary.activePeriod.status)}
            </Badge>
          {/if}
        {/if}
      </div>
      <p class="text-muted-foreground text-sm">{workspace.t.cockpit.subtitle}</p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      {#if summary && summary.periods.length > 0}
        <Select.Root
          type="single"
          value={selectedPeriodId}
          onValueChange={(v) => {
            if (v && v !== selectedPeriodId) {
              selectedPeriodId = v;
              void loadSummary(v);
            }
          }}
        >
          <Select.Trigger
            id="cockpit-period-select"
            data-testid="cockpit-period-select"
            class="h-9 w-44 text-xs"
            aria-label={workspace.t.cockpit.periodLabel}
          >
            {summary.periods.find((p) => p.id === selectedPeriodId)?.name ??
              workspace.t.cockpit.periodLabel}
          </Select.Trigger>
          <Select.Content>
            {#each summary.periods as p (p.id)}
              <Select.Item value={p.id} label={p.name}>
                {p.name} ({translateCode(workspace.t, p.status)})
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      {/if}
      <Button
        id="cockpit-refresh-btn"
        data-testid="cockpit-refresh-btn"
        variant="outline"
        size="sm"
        disabled={loading}
        onclick={() => void loadSummary(selectedPeriodId || undefined)}
      >
        <RefreshCwIcon data-icon="inline-start" class={loading ? "animate-spin" : ""} />
        {workspace.t.common.refresh}
      </Button>
    </div>
  </div>

  {#if loading && !summary}
    <div class="grid gap-4 sm:grid-cols-4">
      <Skeleton class="h-24 w-full" />
      <Skeleton class="h-24 w-full" />
      <Skeleton class="h-24 w-full" />
      <Skeleton class="h-24 w-full" />
    </div>
    <Skeleton class="h-56 w-full" />
  {:else if summary}
    <!-- Advisory Backup Verification Banner (non-blocking) -->
    {#if summary.readiness.lastBackupVerifiedAt}
      <div
        class="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-2 text-xs text-emerald-800 dark:text-emerald-300"
      >
        <ShieldCheckIcon class="size-4 shrink-0" />
        <span>
          {workspace.t.cockpit.backupVerifiedPrefix}
          <strong class="font-numeric">{summary.readiness.lastBackupVerifiedAt}</strong>
        </span>
      </div>
    {:else}
      <div
        class="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-300"
      >
        <ShieldAlertIcon class="size-4 shrink-0" />
        <span>{workspace.t.cockpit.backupUnverifiedAdvisory}</span>
      </div>
    {/if}

    {#if actionError}
      <Alert.Root variant="destructive">
        <AlertCircleIcon />
        <Alert.Title>{workspace.t.common.error}</Alert.Title>
        <Alert.Description>{actionError}</Alert.Description>
      </Alert.Root>
    {/if}

    <!-- Day-0 Setup Guidance -->
    {#if summary.mode === "day0"}
      <Card.Root class="border-dashed">
        <Card.Header>
          <Card.Title class="text-base">{workspace.t.cockpit.day0Title}</Card.Title>
          <Card.Description>{workspace.t.cockpit.day0Desc}</Card.Description>
        </Card.Header>
        <Card.Content class="flex flex-wrap gap-2">
          <Button
            id="cockpit-day0-add-bank-btn"
            data-testid="cockpit-day0-add-bank-btn"
            size="sm"
            href="/reconciliation"
          >
            <LandmarkIcon data-icon="inline-start" />
            {workspace.t.cockpit.day0AddBank}
          </Button>
          <Button
            id="cockpit-day0-open-inbox-btn"
            data-testid="cockpit-day0-open-inbox-btn"
            variant="outline"
            size="sm"
            href="/inbox"
          >
            {workspace.t.cockpit.day0OpenInbox}
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
          <Button
            id="cockpit-day0-open-ledger-btn"
            data-testid="cockpit-day0-open-ledger-btn"
            variant="outline"
            size="sm"
            href="/ledger"
          >
            {workspace.t.cockpit.day0OpenLedger}
          </Button>
        </Card.Content>
      </Card.Root>
    {/if}

    <!-- Close Readiness Gates & Period Lifecycle -->
    <Card.Root>
      <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <CalendarCheckIcon class="text-muted-foreground size-4" />
            <Card.Title class="text-base">{workspace.t.cockpit.readinessTitle}</Card.Title>
            {#if summary.readiness.isNilMonth}
              <Badge variant="outline">{workspace.t.cockpit.nilMonthBadge}</Badge>
            {/if}
          </div>
          <Card.Description>{workspace.t.cockpit.readinessDesc}</Card.Description>
        </div>

        {#if summary.activePeriod}
          <div class="flex flex-wrap items-center gap-2">
            {#if summary.activePeriod.status === "open"}
              <Button
                id="cockpit-soft-close-btn"
                data-testid="cockpit-soft-close-btn"
                size="sm"
                disabled={transitioning ||
                  !summary.readiness.canSoftClose ||
                  (summary.readiness.isNilMonth && !nilMonthConfirmed)}
                onclick={() => void transitionActivePeriod("soft_closed")}
              >
                {#if transitioning}
                  <Spinner data-icon="inline-start" />
                {/if}
                {workspace.t.cockpit.softCloseAction}
              </Button>
            {:else if summary.activePeriod.status === "soft_closed"}
              <Button
                id="cockpit-reopen-btn"
                data-testid="cockpit-reopen-btn"
                variant="outline"
                size="sm"
                disabled={transitioning}
                onclick={() => void transitionActivePeriod("open")}
              >
                <LockOpenIcon data-icon="inline-start" />
                {workspace.t.cockpit.reopenAction}
              </Button>
              <Button
                id="cockpit-download-cpa-pack-btn"
                data-testid="cockpit-download-cpa-pack-btn"
                variant="outline"
                size="sm"
                disabled={downloadingPack}
                onclick={downloadCpaPack}
              >
                <DownloadIcon data-icon="inline-start" />
                {workspace.t.cockpit.downloadCpaPack}
              </Button>
              <Button
                id="cockpit-finalize-lock-btn"
                data-testid="cockpit-finalize-lock-btn"
                size="sm"
                disabled={transitioning ||
                  !summary.readiness.canLock ||
                  (summary.readiness.isNilMonth && !nilMonthConfirmed)}
                onclick={() => (lockDialogOpen = true)}
              >
                <LockIcon data-icon="inline-start" />
                {workspace.t.cockpit.finalizeLockAction}
              </Button>
            {:else}
              <Button
                id="cockpit-download-cpa-pack-btn"
                data-testid="cockpit-download-cpa-pack-btn"
                variant="outline"
                size="sm"
                disabled={downloadingPack}
                onclick={downloadCpaPack}
              >
                <DownloadIcon data-icon="inline-start" />
                {workspace.t.cockpit.downloadCpaPack}
              </Button>
            {/if}
          </div>
        {/if}
      </Card.Header>

      <Card.Content class="flex flex-col gap-4">
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div class="bg-muted/30 flex flex-col gap-1 rounded-lg border p-3">
            <span class="text-muted-foreground text-xs">{workspace.t.cockpit.pendingDrafts}</span>
            <div class="flex items-center justify-between">
              <span class="font-numeric text-xl font-semibold">
                {summary.readiness.pendingDraftsCount}
              </span>
              <Badge variant={summary.readiness.pendingDraftsCount === 0 ? "success" : "warning"}>
                {summary.readiness.pendingDraftsCount === 0
                  ? workspace.t.cockpit.watchdogPass
                  : workspace.t.cockpit.watchdogAttention}
              </Badge>
            </div>
          </div>

          <div class="bg-muted/30 flex flex-col gap-1 rounded-lg border p-3">
            <span class="text-muted-foreground text-xs">
              {workspace.t.cockpit.unmatchedBankLines}
            </span>
            <div class="flex items-center justify-between">
              <span class="font-numeric text-xl font-semibold">
                {summary.readiness.unmatchedStatementLinesCount}
              </span>
              <Badge
                variant={summary.readiness.unmatchedStatementLinesCount === 0
                  ? "success"
                  : "warning"}
              >
                {summary.readiness.unmatchedStatementLinesCount === 0
                  ? workspace.t.cockpit.watchdogPass
                  : workspace.t.cockpit.watchdogAttention}
              </Badge>
            </div>
          </div>

          <div class="bg-muted/30 flex flex-col gap-1 rounded-lg border p-3">
            <span class="text-muted-foreground text-xs">
              {workspace.t.cockpit.maxBankVariance}
            </span>
            <div class="flex items-center justify-between">
              <span class="font-numeric text-xl font-semibold">
                {summary.readiness.maxBankVarianceTx}
              </span>
              <Badge
                variant={summary.readiness.maxBankVarianceTx === "0.00" ? "success" : "destructive"}
              >
                {summary.readiness.maxBankVarianceTx === "0.00"
                  ? workspace.t.cockpit.watchdogPass
                  : workspace.t.cockpit.watchdogAttention}
              </Badge>
            </div>
          </div>

          <div class="bg-muted/30 flex flex-col gap-1 rounded-lg border p-3">
            <span class="text-muted-foreground text-xs">{workspace.t.cockpit.watchdogStatus}</span>
            <div class="flex items-center justify-between">
              <span class="text-sm font-semibold">
                {summary.readiness.watchdogOk
                  ? workspace.t.cockpit.watchdogPass
                  : workspace.t.cockpit.watchdogAttention}
              </span>
              {#if summary.readiness.watchdogOk}
                <CheckCircle2Icon class="size-5 text-emerald-600" />
              {:else}
                <AlertCircleIcon class="text-destructive size-5" />
              {/if}
            </div>
          </div>
        </div>

        {#if summary.readiness.isNilMonth && summary.activePeriod && summary.activePeriod.status !== "locked"}
          <label
            class="bg-muted/40 flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-xs font-medium"
          >
            <input
              id="nil-month-confirm"
              type="checkbox"
              bind:checked={nilMonthConfirmed}
              class="accent-primary size-4 rounded"
            />
            <div class="flex flex-col">
              <span>{workspace.t.cockpit.nilMonthConfirmLabel}</span>
              <span class="text-muted-foreground font-normal">
                {workspace.t.cockpit.nilMonthHint}
              </span>
            </div>
          </label>
        {/if}
      </Card.Content>
    </Card.Root>

    <!-- Bank Accounts Reconciliation Summary -->
    {#if summary.bankAccounts.length > 0}
      <Card.Root>
        <Card.Header class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <Card.Title class="text-base">{workspace.t.cockpit.bankAccountsTitle}</Card.Title>
            <Card.Description>{workspace.t.cockpit.bankAccountsDesc}</Card.Description>
          </div>
          <Button variant="outline" size="xs" href="/reconciliation">
            {workspace.t.cockpit.goReconcile}
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
        </Card.Header>
        <Card.Content>
          <div class="overflow-x-auto rounded-lg border">
            <Table.Root>
              <Table.Header>
                <Table.Row class="bg-muted/40 hover:bg-muted/40">
                  <Table.Head>{workspace.t.reconciliation.accountName}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.cockpit.colLedgerBal}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.cockpit.colStmtClosing}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.cockpit.colUnmatched}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.cockpit.colInTransit}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.cockpit.colVariance}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each summary.bankAccounts as ba (ba.bankAccountId)}
                  <Table.Row>
                    <Table.Cell class="font-medium">
                      <div class="flex items-center gap-2">
                        <span>{ba.name}</span>
                        <Badge variant="outline" class="font-numeric text-[11px]">
                          {ba.glAccountCode} · {ba.currency}
                        </Badge>
                      </div>
                    </Table.Cell>
                    <Table.Cell class="font-numeric text-right">
                      {formatMoneyDisplay(ba.ledgerBalanceTx)}
                    </Table.Cell>
                    <Table.Cell class="font-numeric text-right">
                      {formatMoneyDisplay(ba.statementClosingTx)}
                    </Table.Cell>
                    <Table.Cell class="font-numeric text-right">{ba.unmatchedCount}</Table.Cell>
                    <Table.Cell class="font-numeric text-right">
                      {ba.inTransitBookCount}
                    </Table.Cell>
                    <Table.Cell class="font-numeric text-right">
                      <Badge variant={ba.varianceTx === "0.00" ? "success" : "destructive"}>
                        {ba.varianceTx}
                      </Badge>
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>
        </Card.Content>
      </Card.Root>
    {/if}

    <!-- Tax Reminders & AR/AP Aging -->
    <div class="grid gap-6 lg:grid-cols-2">
      <!-- Statutory Filing Reminders -->
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{workspace.t.cockpit.taxRemindersTitle}</Card.Title>
          <Card.Description>{workspace.t.cockpit.taxRemindersDesc}</Card.Description>
        </Card.Header>
        <Card.Content class="flex flex-col gap-2.5">
          {#each summary.taxReminders as rem (rem.id)}
            <div class="bg-muted/20 flex items-center justify-between gap-3 rounded-lg border p-3">
              <div class="flex min-w-0 flex-col gap-0.5">
                <div class="flex items-center gap-2">
                  <Badge variant={rem.severity === "action_required" ? "warning" : "secondary"}>
                    {rem.code}
                  </Badge>
                  <span class="truncate text-sm font-medium">
                    {workspace.locale === "th" && rem.titleLocal ? rem.titleLocal : rem.titleEn}
                  </span>
                </div>
                <span class="text-muted-foreground font-numeric text-xs">
                  {workspace.t.cockpit.dueLabel}: {rem.dueDate} · {rem.itemCount}
                  {workspace.t.cockpit.itemsUnit}
                </span>
              </div>
              <div class="text-right">
                <div class="font-numeric text-sm font-semibold">
                  {summary.functionalCurrency}
                  {formatMoneyDisplay(rem.amountBase)}
                </div>
                <span class="text-muted-foreground text-[11px]">
                  {rem.severity === "action_required"
                    ? workspace.t.cockpit.actionRequired
                    : workspace.t.cockpit.noTaxDue}
                </span>
              </div>
            </div>
          {/each}
        </Card.Content>
      </Card.Root>

      <!-- AR & AP Aging -->
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{workspace.t.cockpit.agingTitle}</Card.Title>
          <Card.Description>{workspace.t.cockpit.agingDesc}</Card.Description>
        </Card.Header>
        <Card.Content class="flex flex-col gap-4">
          {#each [
            { label: workspace.t.cockpit.arAgingLabel, data: summary.arAging },
            { label: workspace.t.cockpit.apAgingLabel, data: summary.apAging },
          ] as row (row.label)}
            <div class="flex flex-col gap-2 rounded-lg border p-3">
              <div class="flex items-center justify-between text-xs font-medium">
                <span>{row.label} ({row.data.openCount})</span>
                <span class="font-numeric font-semibold">
                  {summary.functionalCurrency}
                  {formatMoneyDisplay(row.data.totalBase)}
                </span>
              </div>
              <div class="grid grid-cols-5 gap-1.5 text-center text-[11px]">
                <div class="bg-muted/40 rounded p-1.5">
                  <div class="text-muted-foreground">{workspace.t.cockpit.bucketCurrent}</div>
                  <div class="font-numeric font-medium">{formatMoneyDisplay(row.data.current)}</div>
                </div>
                <div class="bg-muted/40 rounded p-1.5">
                  <div class="text-muted-foreground">{workspace.t.cockpit.bucket1To30}</div>
                  <div class="font-numeric font-medium">
                    {formatMoneyDisplay(row.data.days1To30)}
                  </div>
                </div>
                <div class="bg-muted/40 rounded p-1.5">
                  <div class="text-muted-foreground">{workspace.t.cockpit.bucket31To60}</div>
                  <div class="font-numeric font-medium">
                    {formatMoneyDisplay(row.data.days31To60)}
                  </div>
                </div>
                <div class="bg-muted/40 rounded p-1.5">
                  <div class="text-muted-foreground">{workspace.t.cockpit.bucket61To90}</div>
                  <div class="font-numeric font-medium">
                    {formatMoneyDisplay(row.data.days61To90)}
                  </div>
                </div>
                <div class="bg-muted/40 rounded p-1.5">
                  <div class="text-muted-foreground">{workspace.t.cockpit.bucket90Plus}</div>
                  <div class="font-numeric font-medium">
                    {formatMoneyDisplay(row.data.days90Plus)}
                  </div>
                </div>
              </div>
            </div>
          {/each}
        </Card.Content>
      </Card.Root>
    </div>

    <!-- Permanent Lock Confirmation Dialog -->
    <Dialog.Root
      open={lockDialogOpen}
      onOpenChange={(next) => {
        if (!next) lockDialogOpen = false;
      }}
    >
      <Dialog.Content class="sm:max-w-md">
        <Dialog.Header>
          <Dialog.Title>{workspace.t.cockpit.lockDialogTitle}</Dialog.Title>
          <Dialog.Description>{workspace.t.cockpit.lockDialogDesc}</Dialog.Description>
        </Dialog.Header>
        <div class="flex flex-col gap-3 text-xs">
          {#if summary.activePeriod}
            <div class="bg-muted/40 rounded-md border px-3 py-2 font-mono">
              {summary.activePeriod.name} · {workspace.t.ledger.snapshotTokenLabel}:
              {summary.readiness.periodSnapshotToken}
            </div>
          {/if}
          {#if summary.readiness.lastBackupVerifiedAt}
            <p class="text-emerald-700 dark:text-emerald-300">
              {workspace.t.cockpit.backupVerifiedPrefix}
              {summary.readiness.lastBackupVerifiedAt}
            </p>
          {:else}
            <p class="text-amber-700 dark:text-amber-300">
              {workspace.t.cockpit.backupUnverifiedAdvisory}
            </p>
          {/if}
        </div>
        <Dialog.Footer>
          <Button
            type="button"
            variant="outline"
            disabled={transitioning}
            onclick={() => (lockDialogOpen = false)}
          >
            {workspace.t.common.cancel}
          </Button>
          <Button
            type="button"
            disabled={transitioning}
            onclick={() => void transitionActivePeriod("locked")}
          >
            {#if transitioning}
              <Spinner data-icon="inline-start" />
            {:else}
              <LockIcon data-icon="inline-start" />
            {/if}
            {workspace.t.cockpit.lockConfirmAction}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  {/if}
</div>
