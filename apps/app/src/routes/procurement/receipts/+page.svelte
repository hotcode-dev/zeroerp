<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Empty from "$lib/components/ui/empty";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Switch } from "$lib/components/ui/switch";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import PackageCheckIcon from "@lucide/svelte/icons/package-check";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ReceiptRow {
    id: string;
    receipt_number: string;
    receipt_type: "receipt" | "return";
    purchase_order_id: string;
    po_number: string;
    vendor_name: string;
    receipt_date: string;
    delivery_note_no: string | null;
    status: string;
    notes: string | null;
  }

  interface OpenPoOption {
    id: string;
    po_number: string;
    vendor_name: string;
    status: string;
  }

  interface PoLineForReceipt {
    id: string;
    line_no: number;
    description: string;
    qty_ordered: string;
    qty_received_net: string;
    qtyInput: string;
    qtyRejectedInput: string;
    rejectionReason: string;
  }

  let receipts = $state<ReceiptRow[]>([]);
  let openPos = $state<OpenPoOption[]>([]);
  let loading = $state(true);
  let typeFilter = $state<"all" | "receipt" | "return">("all");

  let dialogOpen = $state(false);
  let receiptType = $state<"receipt" | "return">("receipt");
  let selectedPoId = $state("");
  let receiptDate = $state(new Date().toISOString().slice(0, 10));
  let deliveryNoteNo = $state("");
  let notes = $state("");
  let createCreditNoteDraft = $state(false);
  let poLines = $state<PoLineForReceipt[]>([]);
  let submitting = $state(false);
  let formError = $state("");

  const filteredReceipts = $derived(
    typeFilter === "all" ? receipts : receipts.filter((r) => r.receipt_type === typeFilter),
  );

  async function load() {
    loading = true;
    try {
      const [recRes, poRes] = await Promise.all([
        apiFetch<{ items: ReceiptRow[] }>("/api/v1/procurement/receipts"),
        apiFetch<{ items: OpenPoOption[] }>("/api/v1/procurement/purchase-orders"),
      ]);
      receipts = recRes.items;
      openPos = poRes.items.filter((p) =>
        ["approved", "sent", "partially_received", "received"].includes(p.status),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  async function loadPoLines(poId: string) {
    selectedPoId = poId;
    if (!poId) {
      poLines = [];
      return;
    }
    try {
      const detail = await apiFetch<{
        lines: Array<{
          id: string;
          line_no: number;
          description: string;
          qty_ordered: string;
          qty_received_net: string;
        }>;
      }>(`/api/v1/procurement/purchase-orders/${poId}`);
      poLines = detail.lines.map((l) => ({
        ...l,
        qtyInput:
          receiptType === "receipt"
            ? String(Math.max(0, Number(l.qty_ordered) - Number(l.qty_received_net)))
            : "0",
        qtyRejectedInput: "0",
        rejectionReason: "",
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load PO lines.");
    }
  }

  function openDialog(mode: "receipt" | "return") {
    receiptType = mode;
    formError = "";
    receiptDate = new Date().toISOString().slice(0, 10);
    deliveryNoteNo = "";
    notes = "";
    createCreditNoteDraft = false;
    poLines = [];
    selectedPoId = "";
    dialogOpen = true;
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!selectedPoId || submitting) return;
    const activeLines = poLines
      .filter((l) => Number(l.qtyInput || "0") > 0 || Number(l.qtyRejectedInput || "0") > 0)
      .map((l) => ({
        poLineId: l.id,
        qtyReceived: l.qtyInput.trim() || "0",
        qtyRejected: l.qtyRejectedInput.trim() || "0",
        ...(l.rejectionReason.trim() ? { rejectionReason: l.rejectionReason.trim() } : {}),
      }));

    if (activeLines.length === 0) {
      formError = "Enter a positive quantity on at least one PO line.";
      return;
    }

    formError = "";
    submitting = true;
    try {
      const res = await apiFetch<{ receiptNumber: string; creditNoteDraftId?: string }>(
        "/api/v1/procurement/receipts",
        {
          method: "POST",
          body: JSON.stringify({
            purchaseOrderId: selectedPoId,
            receiptType,
            receiptDate,
            ...(deliveryNoteNo.trim() ? { deliveryNoteNo: deliveryNoteNo.trim() } : {}),
            ...(notes.trim() ? { notes: notes.trim() } : {}),
            ...(receiptType === "return" ? { createCreditNoteDraft } : {}),
            lines: activeLines,
          }),
        },
      );
      toast.success(
        res.creditNoteDraftId
          ? `Recorded ${res.receiptNumber} and staged Credit Note draft.`
          : `Recorded ${res.receiptNumber}.`,
      );
      dialogOpen = false;
      await load();
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to record goods receipt.";
    } finally {
      submitting = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.receipts} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.receipts}</h1>
      <p class="text-muted-foreground text-sm">
        Record partial or full Goods Receipts (GRN), dock rejections, and Returns to Vendor (RTV) against open POs.
      </p>
    </div>

    <div class="flex gap-2">
      <Button size="sm" variant="outline" onclick={() => openDialog("return")}>
        <RotateCcwIcon data-icon="inline-start" />
        Return to Vendor (RTV)
      </Button>
      <Button size="sm" onclick={() => openDialog("receipt")}>
        <PlusIcon data-icon="inline-start" />
        Receive Goods (GRN)
      </Button>
    </div>
  </div>

  <Card.Root>
    <Card.Header class="flex flex-row items-center justify-between gap-3">
      <div class="flex gap-1.5">
        <Button size="xs" variant={typeFilter === "all" ? "default" : "outline"} onclick={() => (typeFilter = "all")}>
          All
        </Button>
        <Button size="xs" variant={typeFilter === "receipt" ? "default" : "outline"} onclick={() => (typeFilter = "receipt")}>
          Receipts (GRN)
        </Button>
        <Button size="xs" variant={typeFilter === "return" ? "default" : "outline"} onclick={() => (typeFilter = "return")}>
          Returns (RTV)
        </Button>
      </div>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if filteredReceipts.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <PackageCheckIcon />
            </Empty.Media>
            <Empty.Title>No goods receipts yet</Empty.Title>
            <Empty.Description>
              Approve or send a Purchase Order, then record received quantities here for 3-way bill matching.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40">
                <Table.Head>Number</Table.Head>
                <Table.Head>Type</Table.Head>
                <Table.Head>PO Number</Table.Head>
                <Table.Head>Vendor</Table.Head>
                <Table.Head>Date</Table.Head>
                <Table.Head>Delivery Note</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredReceipts as rec (rec.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric font-medium">{rec.receipt_number}</Table.Cell>
                  <Table.Cell>
                    <Badge variant={rec.receipt_type === "return" ? "warning" : "success"}>
                      {rec.receipt_type === "return" ? "RTV Return" : "GRN Receipt"}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="font-numeric">{rec.po_number}</Table.Cell>
                  <Table.Cell>{rec.vendor_name}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{rec.receipt_date}</Table.Cell>
                  <Table.Cell class="text-muted-foreground text-xs">
                    {rec.delivery_note_no ?? "—"}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <Dialog.Root open={dialogOpen} onOpenChange={(next) => { if (!next) dialogOpen = false; }}>
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <Dialog.Header>
        <Dialog.Title>
          {receiptType === "return" ? "Record Return to Vendor (RTV)" : "Record Goods Receipt (GRN)"}
        </Dialog.Title>
        <Dialog.Description>
          Select an open Purchase Order and specify received/rejected or returned quantities per line.
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Failed to save</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="grn-po">Purchase Order</Field.FieldLabel>
            <Select.Root
              type="single"
              value={selectedPoId}
              onValueChange={(v) => void loadPoLines(v)}
            >
              <Select.Trigger id="grn-po" class="w-full">
                {openPos.find((p) => p.id === selectedPoId)?.po_number ?? "Select open PO"}
              </Select.Trigger>
              <Select.Content class="max-h-60">
                {#each openPos as po (po.id)}
                  <Select.Item value={po.id} label={`${po.po_number} · ${po.vendor_name}`}>
                    {po.po_number} · {po.vendor_name}
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="grn-date">Receipt Date</Field.FieldLabel>
            <Input id="grn-date" type="date" bind:value={receiptDate} required />
          </Field.Field>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="grn-dn">Delivery Note / Packing Slip #</Field.FieldLabel>
            <Input id="grn-dn" bind:value={deliveryNoteNo} placeholder="DN-2026-001" />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="grn-notes">Notes</Field.FieldLabel>
            <Input id="grn-notes" bind:value={notes} placeholder="Dock inspection remarks" />
          </Field.Field>
        </div>

        {#if receiptType === "return"}
          <label class="flex items-center gap-2 text-xs font-medium">
            <Switch bind:checked={createCreditNoteDraft} />
            <span>Stage a Credit Note draft if a linked Vendor Bill has already been posted</span>
          </label>
        {/if}

        {#if poLines.length > 0}
          <div class="flex flex-col gap-2">
            {#each poLines as line (line.id)}
              <div class="bg-muted/30 grid gap-2 rounded-lg border p-3 sm:grid-cols-12">
                <div class="sm:col-span-5">
                  <div class="text-xs font-medium">#{line.line_no} · {line.description}</div>
                  <div class="text-muted-foreground font-numeric text-[11px]">
                    Ordered: {line.qty_ordered} · Net Received: {line.qty_received_net}
                  </div>
                </div>
                <div class="sm:col-span-2">
                  <label class="text-muted-foreground mb-1 block text-[11px]">
                    {receiptType === "return" ? "Qty Return" : "Qty Accepted"}
                  </label>
                  <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={line.qtyInput} />
                </div>
                {#if receiptType === "receipt"}
                  <div class="sm:col-span-2">
                    <label class="text-muted-foreground mb-1 block text-[11px]">Qty Rejected</label>
                    <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={line.qtyRejectedInput} />
                  </div>
                  <div class="sm:col-span-3">
                    <label class="text-muted-foreground mb-1 block text-[11px]">Rejection Reason</label>
                    <Input class="h-8 text-xs" bind:value={line.rejectionReason} placeholder="Optional" />
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {/if}

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (dialogOpen = false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting || !selectedPoId}>
            {#if submitting}
              <Spinner data-icon="inline-start" />
              Recording…
            {:else}
              {receiptType === "return" ? "Record RTV" : "Record GRN"}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
