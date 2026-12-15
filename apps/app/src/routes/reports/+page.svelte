<script lang="ts">
  import { apiDownload, apiFetch } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Empty from "$lib/components/ui/empty";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import * as Select from "$lib/components/ui/select";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import * as Tabs from "$lib/components/ui/tabs";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import CheckIcon from "@lucide/svelte/icons/check";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import FileArchiveIcon from "@lucide/svelte/icons/file-archive";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import ScaleIcon from "@lucide/svelte/icons/scale";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface TbRow {
    code: string;
    nameEn: string;
    accountType?: string;
    periodDebit?: string;
    periodCredit?: string;
    closingDebit: string;
    closingCredit: string;
  }

  interface PnlStatement {
    revenue: TbRow[];
    expenses: TbRow[];
    totalRevenue: string;
    totalExpenses: string;
    netIncome: string;
  }

  interface BalanceSheetStatement {
    asOfDate: string;
    assets: TbRow[];
    liabilities: TbRow[];
    equity: TbRow[];
    totalAssets: string;
    totalLiabilities: string;
    totalEquity: string;
  }

  interface PeriodOption {
    id: string;
    name: string;
    start_date: string;
    end_date: string;
    status: string;
  }

  interface IntegrityReport {
    ok: boolean;
    arVariance: string;
    apVariance: string;
    sequenceGaps: Array<{ docType: string; periodKey: string; expected: number; actualCount: number }>;
    missingBlobs: string[];
  }

  const currentYear = new Date().getUTCFullYear();
  let fromDate = $state(`${currentYear}-01-01`);
  let toDate = $state(`${currentYear}-12-31`);
  let asOfDate = $state(new Date().toISOString().slice(0, 10));

  let tbRows = $state<TbRow[]>([]);
  let tbDigest = $state("");
  let periods = $state<PeriodOption[]>([]);
  let selectedPackPeriodId = $state("");
  let watchdog = $state<IntegrityReport | null>(null);
  let checkingWatchdog = $state(false);
  let downloadingCpaPack = $state(false);
  let pnl = $state<PnlStatement>({
    revenue: [],
    expenses: [],
    totalRevenue: "0.00",
    totalExpenses: "0.00",
    netIncome: "0.00",
  });
  let balanceSheet = $state<BalanceSheetStatement>({
    asOfDate: "",
    assets: [],
    liabilities: [],
    equity: [],
    totalAssets: "0.00",
    totalLiabilities: "0.00",
    totalEquity: "0.00",
  });
  let loading = $state(true);
  let copiedDigest = $state(false);
  interface StatutoryReportOption {
    id: string;
    titleEn: string;
    titleLocal?: string;
    supportsXlsx: boolean;
    supportsText: boolean;
  }

  let taxMonth = $state(new Date().toISOString().slice(0, 7));
  let downloadingKey = $state<string | null>(null);
  let statutoryReports = $state<StatutoryReportOption[]>([]);

  async function downloadCpaPack() {
    if (!selectedPackPeriodId || downloadingCpaPack) return;
    downloadingCpaPack = true;
    const periodName = periods.find((p) => p.id === selectedPackPeriodId)?.name ?? "period";
    try {
      const filename = await apiDownload(
        `/api/v1/reports/cpa-pack?periodId=${encodeURIComponent(selectedPackPeriodId)}`,
        `zeroerp-cpa-pack-${periodName}.zip`,
        { entityId: workspace.selectedEntityId || undefined },
      );
      toast.success(`${workspace.t.toasts.downloadedPrefix} ${filename}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.downloadFailed);
    } finally {
      downloadingCpaPack = false;
    }
  }

  async function runWatchdog(checkBlobs: boolean) {
    checkingWatchdog = true;
    try {
      watchdog = await apiFetch<IntegrityReport>(
        `/api/v1/reports/integrity?checkBlobs=${checkBlobs ? "true" : "false"}`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      checkingWatchdog = false;
    }
  }

  async function downloadReport(reportId: string, format: "xlsx" | "csv" | "txt") {
    const key = `${reportId}:${format}`;
    downloadingKey = key;
    try {
      const filename = await apiDownload(
        `/api/v1/reports/statutory/${reportId}?taxMonth=${encodeURIComponent(taxMonth)}&format=${format}`,
        `${reportId}-${taxMonth}.${format}`,
        { entityId: workspace.selectedEntityId || undefined },
      );
      toast.success(`${workspace.t.toasts.downloadedPrefix} ${filename}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.downloadFailed);
    } finally {
      downloadingKey = null;
    }
  }

  async function copyDigest() {
    if (!tbDigest) return;
    try {
      await navigator.clipboard.writeText(tbDigest);
      copiedDigest = true;
      toast.success(workspace.t.toasts.copiedDigest);
      setTimeout(() => {
        copiedDigest = false;
      }, 2000);
    } catch {
      toast.error(workspace.t.common.copyFailed);
    }
  }

  async function loadReports() {
    loading = true;
    try {
      const [tb, pnlRes, bsRes, pRes, wdRes, statRes] = await Promise.all([
        apiFetch<{ rows: TbRow[]; sha256Digest: string }>(
          `/api/v1/ledger/trial-balance?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`,
        ),
        apiFetch<PnlStatement>(
          `/api/v1/ledger/pnl?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`,
        ),
        apiFetch<BalanceSheetStatement>(
          `/api/v1/ledger/balance-sheet?asOfDate=${encodeURIComponent(asOfDate)}`,
        ),
        apiFetch<{ items: PeriodOption[] }>("/api/v1/ledger/periods"),
        apiFetch<IntegrityReport>("/api/v1/reports/integrity?checkBlobs=false"),
        apiFetch<{ items: StatutoryReportOption[] }>("/api/v1/reports/statutory"),
      ]);
      tbRows = tb.rows;
      tbDigest = tb.sha256Digest;
      pnl = pnlRes;
      balanceSheet = bsRes;
      periods = pRes.items;
      if (!selectedPackPeriodId && pRes.items.length > 0) {
        selectedPackPeriodId = pRes.items[pRes.items.length - 1]?.id ?? "";
      }
      watchdog = wdRes;
      statutoryReports = statRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void loadReports();
  });
</script>

<svelte:head>
  <title>{workspace.t.reports.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.reports.title}</h1>
      <p class="text-muted-foreground text-sm">{workspace.t.reports.subtitle}</p>
    </div>

    <div class="flex flex-wrap items-end gap-2">
      <div class="flex flex-col gap-1">
        <Label for="rep-from" class="text-[11px]">{workspace.t.reports.fromLabel}</Label>
        <Input id="rep-from" type="date" bind:value={fromDate} class="font-numeric h-9 w-36 text-xs" />
      </div>
      <div class="flex flex-col gap-1">
        <Label for="rep-to" class="text-[11px]">{workspace.t.reports.toLabel}</Label>
        <Input id="rep-to" type="date" bind:value={toDate} class="font-numeric h-9 w-36 text-xs" />
      </div>
      <div class="flex flex-col gap-1">
        <Label for="rep-asof" class="text-[11px]">{workspace.t.reports.asOfLabel}</Label>
        <Input id="rep-asof" type="date" bind:value={asOfDate} class="font-numeric h-9 w-36 text-xs" />
      </div>
      <Button
        id="reports-refresh-btn"
        data-testid="reports-refresh-btn"
        variant="outline"
        size="sm"
        onclick={loadReports}
        disabled={loading}
      >
        <RefreshCwIcon data-icon="inline-start" class={loading ? "animate-spin" : ""} />
        {workspace.t.common.update}
      </Button>
    </div>
  </div>

  <!-- KPI Cards -->
  <div class="grid gap-4 sm:grid-cols-3">
    <Card.Root class="min-w-0">
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">{workspace.t.reports.periodNetIncome}</Card.Description>
        {#if loading}
          <Skeleton class="h-8 w-32" />
        {:else}
          <Card.Title class="font-numeric text-2xl">{formatMoneyDisplay(pnl.netIncome)}</Card.Title>
        {/if}
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">
          {workspace.t.reports.functionalCurrencyNote} ({workspace.activeEntity?.functionalCurrency ?? "THB"})
        </p>
      </Card.Content>
    </Card.Root>

    <Card.Root class="min-w-0">
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">{workspace.t.reports.totalAssets}</Card.Description>
        {#if loading}
          <Skeleton class="h-8 w-32" />
        {:else}
          <Card.Title class="font-numeric text-2xl">
            {formatMoneyDisplay(balanceSheet.totalAssets)}
          </Card.Title>
        {/if}
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">{workspace.t.reports.bsPositionNote}</p>
      </Card.Content>
    </Card.Root>

    <Card.Root class="min-w-0 overflow-hidden">
      <Card.Header class="min-w-0 pb-2">
        <Card.Description class="text-xs font-medium">{workspace.t.reports.tbSha256}</Card.Description>
        {#if loading}
          <Skeleton class="h-7 w-full" />
        {:else}
          <div class="flex min-w-0 items-center gap-2">
            <code
              class="font-numeric text-foreground min-w-0 flex-1 truncate text-xs font-medium"
              title={tbDigest}
            >
              {tbDigest || "—"}
            </code>
            {#if tbDigest}
              <Button
                id="reports-copy-digest-btn"
                data-testid="reports-copy-digest-btn"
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
            {/if}
          </div>
        {/if}
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">{workspace.t.reports.tbSha256Note}</p>
      </Card.Content>
    </Card.Root>
  </div>

  <!-- Streaming CPA Review Pack & Integrity Watchdog -->
  <div class="grid gap-4 lg:grid-cols-2">
    <Card.Root>
      <Card.Header>
        <div class="flex items-center gap-2">
          <FileArchiveIcon class="text-muted-foreground size-4" />
          <Card.Title class="text-base">{workspace.t.reports.cpaPackTitle}</Card.Title>
        </div>
        <Card.Description>{workspace.t.reports.cpaPackDesc}</Card.Description>
      </Card.Header>
      <Card.Content class="flex flex-wrap items-center gap-3">
        <Select.Root
          type="single"
          value={selectedPackPeriodId}
          onValueChange={(v) => {
            if (v) selectedPackPeriodId = v;
          }}
        >
          <Select.Trigger class="h-9 w-48 text-xs" aria-label={workspace.t.reports.selectPeriod}>
            {periods.find((p) => p.id === selectedPackPeriodId)?.name ??
              workspace.t.reports.selectPeriod}
          </Select.Trigger>
          <Select.Content>
            {#each periods as p (p.id)}
              <Select.Item value={p.id} label={p.name}>
                {p.name} ({translateCode(workspace.t, p.status)})
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
        <Button
          id="reports-download-cpa-pack-btn"
          data-testid="reports-download-cpa-pack-btn"
          size="sm"
          disabled={!selectedPackPeriodId || downloadingCpaPack}
          onclick={downloadCpaPack}
        >
          <DownloadIcon data-icon="inline-start" />
          {downloadingCpaPack
            ? workspace.t.reports.downloadingPack
            : workspace.t.reports.downloadCpaPack}
        </Button>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="flex flex-row items-start justify-between gap-2">
        <div class="flex flex-col gap-1">
          <div class="flex items-center gap-2">
            {#if watchdog?.ok}
              <ShieldCheckIcon class="size-4 text-emerald-600" />
            {:else}
              <ShieldAlertIcon class="text-destructive size-4" />
            {/if}
            <Card.Title class="text-base">{workspace.t.reports.watchdogTitle}</Card.Title>
            {#if watchdog}
              <Badge variant={watchdog.ok ? "success" : "destructive"}>
                {watchdog.ok ? workspace.t.reports.watchdogPass : workspace.t.reports.watchdogIssues}
              </Badge>
            {/if}
          </div>
          <Card.Description>{workspace.t.reports.watchdogDesc}</Card.Description>
        </div>
        <Button
          id="reports-watchdog-run-btn"
          data-testid="reports-watchdog-run-btn"
          variant="outline"
          size="xs"
          disabled={checkingWatchdog}
          onclick={() => void runWatchdog(true)}
        >
          <RefreshCwIcon data-icon="inline-start" class={checkingWatchdog ? "animate-spin" : ""} />
          {workspace.t.reports.watchdogRunCheck}
        </Button>
      </Card.Header>
      <Card.Content>
        {#if watchdog}
          <div class="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div class="bg-muted/30 rounded border p-2">
              <div class="text-muted-foreground">{workspace.t.reports.arVariance}</div>
              <div class="font-numeric font-semibold">{watchdog.arVariance}</div>
            </div>
            <div class="bg-muted/30 rounded border p-2">
              <div class="text-muted-foreground">{workspace.t.reports.apVariance}</div>
              <div class="font-numeric font-semibold">{watchdog.apVariance}</div>
            </div>
            <div class="bg-muted/30 rounded border p-2">
              <div class="text-muted-foreground">{workspace.t.reports.sequenceGaps}</div>
              <div class="font-numeric font-semibold">{watchdog.sequenceGaps.length}</div>
            </div>
            <div class="bg-muted/30 rounded border p-2">
              <div class="text-muted-foreground">{workspace.t.reports.missingBlobs}</div>
              <div class="font-numeric font-semibold">{watchdog.missingBlobs.length}</div>
            </div>
          </div>
        {:else}
          <Skeleton class="h-14 w-full" />
        {/if}
      </Card.Content>
    </Card.Root>
  </div>

  <!-- Thailand Statutory Tax Exports -->
  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-2">
          <FileSpreadsheetIcon class="text-muted-foreground size-4" />
          <Card.Title class="text-base">{workspace.t.reports.statutoryTitle}</Card.Title>
        </div>
        <Card.Description>
          {workspace.t.reports.statutoryDesc}
        </Card.Description>
      </div>

      <div class="flex items-center gap-2">
        <Label for="tax-month" class="text-xs whitespace-nowrap">{workspace.t.reports.taxMonth}</Label>
        <Input
          id="tax-month"
          type="month"
          bind:value={taxMonth}
          class="font-numeric h-11 w-40 text-xs sm:h-8"
        />
      </div>
    </Card.Header>

    <Card.Content>
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {#each statutoryReports as rep (rep.id)}
          <div class="zero-surface-interactive bg-background flex items-center justify-between gap-3 rounded-lg border p-3.5">
            <div class="flex min-w-0 flex-col gap-1">
              <Badge variant="outline" class="w-fit text-[11px]">{rep.id.toUpperCase()}</Badge>
              <span class="truncate text-sm font-medium">
                {workspace.locale === "th" && rep.titleLocal ? rep.titleLocal : rep.titleEn}
              </span>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              {#if rep.supportsXlsx}
                <Button
                  id={`reports-download-${rep.id}-xlsx`}
                  data-testid={`reports-download-${rep.id}-xlsx`}
                  variant="outline"
                  size="xs"
                  disabled={downloadingKey !== null}
                  onclick={() => downloadReport(rep.id, "xlsx")}
                >
                  <DownloadIcon data-icon="inline-start" />
                  {downloadingKey === `${rep.id}:xlsx` ? "…" : ".xlsx"}
                </Button>
              {/if}
              <Button
                variant="ghost"
                size="xs"
                class="min-w-11 sm:min-w-0"
                disabled={downloadingKey !== null}
                onclick={() => downloadReport(rep.id, "csv")}
              >
                {downloadingKey === `${rep.id}:csv` ? "…" : ".csv"}
              </Button>
              {#if rep.supportsText}
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={downloadingKey !== null}
                  onclick={() => downloadReport(rep.id, "txt")}
                >
                  {downloadingKey === `${rep.id}:txt` ? "…" : "RD Prep .txt"}
                </Button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    </Card.Content>
  </Card.Root>

  <!-- Financial Statements (Trial Balance, P&L, Balance Sheet) -->
  <Tabs.Root value="tb" class="flex flex-col gap-4">
    <Tabs.List class="w-full sm:w-fit">
      <Tabs.Trigger value="tb" class="text-xs sm:text-sm">{workspace.t.reports.tabTb}</Tabs.Trigger>
      <Tabs.Trigger value="pnl" class="text-xs sm:text-sm">{workspace.t.reports.tabPnl}</Tabs.Trigger>
      <Tabs.Trigger value="bs" class="text-xs sm:text-sm">{workspace.t.reports.tabBs}</Tabs.Trigger>
    </Tabs.List>

    <Tabs.Content value="tb">
      <Card.Root>
        <Card.Header>
          <div class="flex items-center gap-2">
            <ScaleIcon class="text-muted-foreground size-4" />
            <Card.Title class="text-base">{workspace.t.reports.tabTb}</Card.Title>
            <Badge variant="secondary" class="font-numeric">
              {tbRows.length} {workspace.t.reports.accountsUnit}
            </Badge>
          </div>
          <Card.Description>
            {workspace.t.reports.closingRangePrefix} {fromDate} – {toDate}
          </Card.Description>
        </Card.Header>

        <Card.Content>
          {#if loading}
            <div class="flex flex-col gap-2.5">
              <Skeleton class="h-9 w-full" />
              <Skeleton class="h-9 w-full" />
              <Skeleton class="h-9 w-full" />
            </div>
          {:else if tbRows.length === 0}
            <Empty.Root class="border border-dashed py-10">
              <Empty.Header>
                <Empty.Media variant="icon">
                  <ScaleIcon />
                </Empty.Media>
                <Empty.Title>{workspace.t.reports.noTbTitle}</Empty.Title>
                <Empty.Description>
                  {workspace.t.reports.noTbDesc}
                </Empty.Description>
              </Empty.Header>
            </Empty.Root>
          {:else}
            <div class="overflow-x-auto rounded-lg border">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-muted/40 hover:bg-muted/40">
                    <Table.Head class="w-28">{workspace.t.ledger.colCode}</Table.Head>
                    <Table.Head>{workspace.t.reports.colAccount}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.reports.colClosingDr}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.reports.colClosingCr}</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each tbRows as r (r.code)}
                    <Table.Row>
                      <Table.Cell class="font-numeric font-medium">{r.code}</Table.Cell>
                      <Table.Cell>{r.nameEn}</Table.Cell>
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
          {/if}
        </Card.Content>
      </Card.Root>
    </Tabs.Content>

    <Tabs.Content value="pnl">
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{workspace.t.reports.tabPnl} ({fromDate} – {toDate})</Card.Title>
          <Card.Description>
            {workspace.t.reports.totalRevenue} <strong class="font-numeric">{formatMoneyDisplay(pnl.totalRevenue)}</strong>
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
                      {formatMoneyDisplay(r.periodDebit ?? "0.00")}
                    </Table.Cell>
                    <Table.Cell class="font-numeric text-right">
                      {formatMoneyDisplay(r.periodCredit ?? "0.00")}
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
            {workspace.t.reports.tabBs} ({workspace.t.reports.asOfPrefix} {balanceSheet.asOfDate || asOfDate})
          </Card.Title>
          <Card.Description>
            {workspace.t.reports.assetsLabel} <strong class="font-numeric">{formatMoneyDisplay(balanceSheet.totalAssets)}</strong>
            · {workspace.t.reports.liabilitiesLabel}
            <strong class="font-numeric">{formatMoneyDisplay(balanceSheet.totalLiabilities)}</strong>
            · {workspace.t.reports.equityLabel}
            <strong class="font-numeric">{formatMoneyDisplay(balanceSheet.totalEquity)}</strong>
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
                {#each [...balanceSheet.assets, ...balanceSheet.liabilities, ...balanceSheet.equity] as r (r.code)}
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
</div>
