<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import EditCorrectDialog from "$lib/components/EditCorrectDialog.svelte";
  import { Badge, type BadgeVariant } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Empty from "$lib/components/ui/empty";
  import { Input } from "$lib/components/ui/input";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import PrinterIcon from "@lucide/svelte/icons/printer";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SearchIcon from "@lucide/svelte/icons/search";
  import XIcon from "@lucide/svelte/icons/x";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface DocRow {
    id: string;
    doc_type: string;
    doc_number: string;
    status: string;
    issue_date: string;
    currency: string;
    grand_total_tx: string;
    open_balance_tx: string;
  }

  let docs = $state<DocRow[]>([]);
  let loading = $state(true);
  let query = $state("");
  let statusFilter = $state("all");
  let printDoc = $state<DocRow | null>(null);
  let editingDoc = $state<DocRow | null>(null);
  let submittingCorrection = $state(false);

  const filteredDocs = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return docs.filter((d) => {
      if (statusFilter !== "all" && d.status !== statusFilter) return false;
      if (!q) return true;
      return (
        d.doc_number.toLowerCase().includes(q) ||
        d.doc_type.toLowerCase().includes(q) ||
        d.status.toLowerCase().includes(q)
      );
    });
  });

  function statusVariant(status: string): BadgeVariant {
    if (status === "posted" || status === "settled" || status === "paid") return "success";
    if (status === "voided" || status === "reversed") return "destructive";
    if (status === "partial") return "warning";
    return "secondary";
  }

  async function load() {
    loading = true;
    try {
      const res = await apiFetch<{ items: DocRow[] }>("/api/v1/documents");
      docs = res.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load documents.");
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  async function submitEditCorrect(input: { correctedAmountTx: string; reason: string }) {
    if (!editingDoc) return;
    submittingCorrection = true;
    try {
      await apiFetch(`/api/v1/documents/${editingDoc.id}/edit-correct`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      toast.success(`Reversed and replaced ${editingDoc.doc_number}.`);
      editingDoc = null;
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Edit & Correct failed.");
    } finally {
      submittingCorrection = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.documents.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="no-print flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.documents.title}</h1>
    <p class="text-muted-foreground text-sm">{workspace.t.documents.subtitle}</p>
  </div>

  {#if printDoc}
    <Card.Root class="print-invoice">
      <Card.Header class="flex flex-row flex-wrap items-start justify-between gap-4">
        <div class="flex flex-col gap-1">
          <Badge variant="outline" class="w-fit uppercase">{printDoc.doc_type}</Badge>
          <Card.Title class="font-numeric text-2xl">{printDoc.doc_number}</Card.Title>
          <Card.Description>
            {workspace.activeEntity?.legalName ?? "ZeroERP Entity"}
          </Card.Description>
        </div>

        <dl class="flex flex-col gap-1 text-right text-sm">
          <div class="flex justify-end gap-2">
            <dt class="text-muted-foreground">Issue Date:</dt>
            <dd class="font-numeric font-medium">{printDoc.issue_date}</dd>
          </div>
          <div class="flex items-center justify-end gap-2">
            <dt class="text-muted-foreground">Status:</dt>
            <dd>
              <Badge variant={statusVariant(printDoc.status)} class="capitalize">
                {printDoc.status}
              </Badge>
            </dd>
          </div>
        </dl>
      </Card.Header>

      <Separator />

      <Card.Content class="flex flex-col gap-3 py-6">
        <div class="flex items-baseline justify-between">
          <span class="text-muted-foreground text-sm">Open Balance</span>
          <span class="font-numeric text-sm font-medium">
            {printDoc.currency} {formatMoneyDisplay(printDoc.open_balance_tx)}
          </span>
        </div>
        <div class="flex items-baseline justify-between">
          <span class="text-base font-semibold">Total Due</span>
          <span class="font-numeric text-2xl font-bold">
            {printDoc.currency} {formatMoneyDisplay(printDoc.grand_total_tx)}
          </span>
        </div>
      </Card.Content>

      <Card.Footer class="no-print flex flex-wrap justify-end gap-2 border-t pt-4">
        <Button variant="outline" size="sm" onclick={() => (printDoc = null)}>
          <XIcon data-icon="inline-start" />
          Close Preview
        </Button>
        <Button size="sm" onclick={() => window.print()}>
          <PrinterIcon data-icon="inline-start" />
          Print / Save PDF
        </Button>
      </Card.Footer>
    </Card.Root>
  {/if}

  <Card.Root class="no-print">
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="relative w-full sm:max-w-xs">
        <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input
          type="search"
          bind:value={query}
          placeholder="Search document number or type…"
          class="pl-9"
          aria-label="Search documents"
        />
      </div>

      <ToggleGroup.Root
        type="single"
        value={statusFilter}
        onValueChange={(v) => {
          if (v) statusFilter = v;
        }}
        size="sm"
        class="bg-muted rounded-lg p-1"
        aria-label="Filter documents by status"
      >
        <ToggleGroup.Item value="all" class="min-w-11 px-3 text-xs sm:min-w-0">All</ToggleGroup.Item>
        <ToggleGroup.Item value="posted" class="min-w-11 px-3 text-xs sm:min-w-0">Posted</ToggleGroup.Item>
        <ToggleGroup.Item value="voided" class="min-w-11 px-3 text-xs sm:min-w-0">Voided</ToggleGroup.Item>
      </ToggleGroup.Root>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if filteredDocs.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <FileTextIcon />
            </Empty.Media>
            <Empty.Title>No matching documents</Empty.Title>
            <Empty.Description>
              Posted invoices, vendor bills, and credit notes will appear here.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head>Number</Table.Head>
                <Table.Head>Type</Table.Head>
                <Table.Head>Issue Date</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="text-right">Total</Table.Head>
                <Table.Head class="text-right">Open Balance</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredDocs as d (d.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric font-medium">{d.doc_number}</Table.Cell>
                  <Table.Cell class="capitalize">{d.doc_type.replaceAll("_", " ")}</Table.Cell>
                  <Table.Cell class="font-numeric text-muted-foreground text-xs">
                    {d.issue_date}
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant={statusVariant(d.status)} class="capitalize">
                      {d.status}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right font-medium">
                    {d.currency} {formatMoneyDisplay(d.grand_total_tx)}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-muted-foreground text-right">
                    {d.currency} {formatMoneyDisplay(d.open_balance_tx)}
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex justify-end gap-1.5">
                      <Button variant="ghost" size="xs" onclick={() => (printDoc = d)}>
                        <PrinterIcon data-icon="inline-start" />
                        Print
                      </Button>
                      {#if d.status === "posted"}
                        <Button variant="outline" size="xs" onclick={() => (editingDoc = d)}>
                          <RotateCcwIcon data-icon="inline-start" />
                          {workspace.t.documents.editCorrect}
                        </Button>
                      {/if}
                    </div>
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <EditCorrectDialog
    open={Boolean(editingDoc)}
    docNumber={editingDoc?.doc_number ?? ""}
    currentAmount={editingDoc?.grand_total_tx ?? "0.00"}
    submitting={submittingCorrection}
    onClose={() => (editingDoc = null)}
    onSubmit={submitEditCorrect}
  />
</div>
