<script lang="ts">
  import { apiDownload, apiFetch } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Empty from "$lib/components/ui/empty";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import CheckIcon from "@lucide/svelte/icons/check";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import ScaleIcon from "@lucide/svelte/icons/scale";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface TbRow {
    code: string;
    nameEn: string;
    closingDebit: string;
    closingCredit: string;
  }

  let tbRows = $state<TbRow[]>([]);
  let tbDigest = $state("");
  let netIncome = $state("0.00");
  let totalAssets = $state("0.00");
  let loading = $state(true);
  let copiedDigest = $state(false);
  let taxMonth = $state(new Date().toISOString().slice(0, 7));
  let downloadingKey = $state<string | null>(null);

  const statutoryReports = [
    { id: "pp30", code: "ภ.พ. 30", label: "PP30 Monthly VAT Return" },
    { id: "pnd3", code: "ภ.ง.ด. 3", label: "PND3 Individual WHT" },
    { id: "pnd53", code: "ภ.ง.ด. 53", label: "PND53 Corporate WHT" },
    { id: "pp36", code: "ภ.พ. 36", label: "Foreign Reverse-Charge VAT" },
    { id: "amendments", code: "AMD", label: "Prior-Period Amendments" },
  ];

  async function downloadReport(reportId: string, format: "xlsx" | "csv") {
    const key = `${reportId}:${format}`;
    downloadingKey = key;
    try {
      const filename = await apiDownload(
        `/api/v1/reports/statutory/${reportId}?taxMonth=${encodeURIComponent(taxMonth)}&format=${format}`,
        `${reportId}-${taxMonth}.${format}`,
        { entityId: workspace.selectedEntityId || undefined },
      );
      toast.success(`Downloaded ${filename}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to download statutory report.");
    } finally {
      downloadingKey = null;
    }
  }

  async function copyDigest() {
    if (!tbDigest) return;
    try {
      await navigator.clipboard.writeText(tbDigest);
      copiedDigest = true;
      toast.success("Copied Trial Balance SHA-256 digest.");
      setTimeout(() => {
        copiedDigest = false;
      }, 2000);
    } catch {
      toast.error("Unable to access clipboard.");
    }
  }

  onMount(async () => {
    const year = new Date().getUTCFullYear();
    try {
      const [tb, pnl, bs] = await Promise.all([
        apiFetch<{ rows: TbRow[]; sha256Digest: string }>(
          `/api/v1/ledger/trial-balance?fromDate=${year}-01-01&toDate=${year}-12-31`,
        ),
        apiFetch<{ netIncome: string }>(
          `/api/v1/ledger/pnl?fromDate=${year}-01-01&toDate=${year}-12-31`,
        ),
        apiFetch<{ totalAssets: string }>(`/api/v1/ledger/balance-sheet`),
      ]);
      tbRows = tb.rows;
      tbDigest = tb.sha256Digest;
      netIncome = pnl.netIncome;
      totalAssets = bs.totalAssets;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load financial reports.");
    } finally {
      loading = false;
    }
  });
</script>

<svelte:head>
  <title>{workspace.t.reports.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.reports.title}</h1>
    <p class="text-muted-foreground text-sm">{workspace.t.reports.subtitle}</p>
  </div>

  <!-- KPI Cards -->
  <div class="grid gap-4 sm:grid-cols-3">
    <Card.Root class="min-w-0">
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">YTD Net Income</Card.Description>
        {#if loading}
          <Skeleton class="h-8 w-32" />
        {:else}
          <Card.Title class="font-numeric text-2xl">{formatMoneyDisplay(netIncome)}</Card.Title>
        {/if}
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">
          Functional currency ({workspace.activeEntity?.functionalCurrency ?? "THB"})
        </p>
      </Card.Content>
    </Card.Root>

    <Card.Root class="min-w-0">
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">Total Assets</Card.Description>
        {#if loading}
          <Skeleton class="h-8 w-32" />
        {:else}
          <Card.Title class="font-numeric text-2xl">{formatMoneyDisplay(totalAssets)}</Card.Title>
        {/if}
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">Balance sheet closing position</p>
      </Card.Content>
    </Card.Root>

    <Card.Root class="min-w-0 overflow-hidden">
      <Card.Header class="min-w-0 pb-2">
        <Card.Description class="text-xs font-medium">Trial Balance SHA-256</Card.Description>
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
                variant="ghost"
                size="icon-xs"
                class="shrink-0"
                onclick={copyDigest}
                aria-label="Copy Trial Balance SHA-256 digest"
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
        <p class="text-muted-foreground text-xs">Deterministic ledger integrity fingerprint</p>
      </Card.Content>
    </Card.Root>
  </div>

  <!-- Thailand Statutory Tax Exports -->
  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-2">
          <FileSpreadsheetIcon class="text-muted-foreground size-4" />
          <Card.Title class="text-base">Thailand Statutory Tax Exports</Card.Title>
        </div>
        <Card.Description>
          CPA-ready Excel (.xlsx) and CSV workpapers generated directly from posted tax snapshots.
        </Card.Description>
      </div>

      <div class="flex items-center gap-2">
        <Label for="tax-month" class="text-xs whitespace-nowrap">Tax Month</Label>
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
          <div class="bg-background flex items-center justify-between gap-3 rounded-lg border p-3.5">
            <div class="flex min-w-0 flex-col gap-1">
              <Badge variant="outline" class="w-fit text-[11px]">{rep.code}</Badge>
              <span class="truncate text-sm font-medium">{rep.label}</span>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                size="xs"
                disabled={downloadingKey !== null}
                onclick={() => downloadReport(rep.id, "xlsx")}
              >
                <DownloadIcon data-icon="inline-start" />
                {downloadingKey === `${rep.id}:xlsx` ? "…" : ".xlsx"}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                class="min-w-11 sm:min-w-0"
                disabled={downloadingKey !== null}
                onclick={() => downloadReport(rep.id, "csv")}
              >
                {downloadingKey === `${rep.id}:csv` ? "…" : ".csv"}
              </Button>
            </div>
          </div>
        {/each}
      </div>
    </Card.Content>
  </Card.Root>

  <!-- Trial Balance -->
  <Card.Root>
    <Card.Header>
      <div class="flex items-center gap-2">
        <ScaleIcon class="text-muted-foreground size-4" />
        <Card.Title class="text-base">Trial Balance</Card.Title>
        <Badge variant="secondary" class="font-numeric">{tbRows.length} accounts</Badge>
      </div>
      <Card.Description>
        Year-to-date closing debit and credit balances across all active ledger accounts.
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
            <Empty.Title>No trial balance entries yet</Empty.Title>
            <Empty.Description>
              Approve drafts in the inbox to post balanced double-entry journal lines.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head class="w-28">Code</Table.Head>
                <Table.Head>Account</Table.Head>
                <Table.Head class="text-right">Closing DR</Table.Head>
                <Table.Head class="text-right">Closing CR</Table.Head>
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
</div>
