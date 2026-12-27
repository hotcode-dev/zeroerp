<script lang="ts">
  import { goto } from "$app/navigation";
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
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import CheckIcon from "@lucide/svelte/icons/check";
  import ClipboardListIcon from "@lucide/svelte/icons/clipboard-list";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import ShoppingCartIcon from "@lucide/svelte/icons/shopping-cart";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import XCircleIcon from "@lucide/svelte/icons/x-circle";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface PrRow {
    id: string;
    pr_number: string;
    status: string;
    request_date: string;
    needed_by_date: string | null;
    currency: string;
    estimated_total_tx: string;
    department: string | null;
    notes: string | null;
  }

  interface PrDetail {
    header: PrRow;
    lines: Array<{
      id: string;
      line_no: number;
      item_id: string | null;
      item_name: string | null;
      preferred_vendor_id: string | null;
      preferred_vendor_name: string | null;
      account_id: string | null;
      description: string;
      qty_requested: string;
      qty_ordered: string;
      estimated_unit_price_tx: string;
      estimated_line_amount_tx: string;
      budget_category: string | null;
    }>;
  }

  interface ContactOption {
    id: string;
    name: string;
    contact_type: string;
  }

  interface ItemOption {
    id: string;
    sku: string | null;
    name: string;
    default_account_id: string | null;
    unit_price: string | null;
  }

  interface PrDraftLine {
    itemId: string;
    preferredVendorId: string;
    description: string;
    qtyRequested: string;
    estimatedUnitPriceTx: string;
    budgetCategory: string;
  }

  const STATUS_FILTERS = [
    "all",
    "draft",
    "pending_approval",
    "approved",
    "partially_ordered",
    "ordered",
    "rejected",
    "cancelled",
  ] as const;

  let prs = $state<PrRow[]>([]);
  let vendors = $state<ContactOption[]>([]);
  let items = $state<ItemOption[]>([]);
  let loading = $state(true);
  let statusFilter = $state<string>("all");
  let busyId = $state("");

  // Create PR modal
  let createOpen = $state(false);
  let formError = $state("");
  let submitting = $state(false);
  let requestDate = $state(new Date().toISOString().slice(0, 10));
  let neededByDate = $state("");
  let currency = $state("THB");
  let department = $state("");
  let notes = $state("");
  let draftLines = $state<PrDraftLine[]>([]);

  // Convert PR to PO / RFQ modal
  let convertOpen = $state(false);
  let convertMode = $state<"po" | "rfq">("po");
  let convertDetail = $state<PrDetail | null>(null);
  let convertVendorId = $state("");
  let convertRfqTitle = $state("");
  let convertRfqDueDate = $state("");
  let convertVendorIds = $state<string[]>([]);
  let convertLineState = $state<
    Array<{
      requisitionLineId: string;
      description: string;
      remainingQty: string;
      selected: boolean;
      qtyInput: string;
      unitPriceInput: string;
    }>
  >([]);
  let converting = $state(false);
  let convertError = $state("");

  const filteredPrs = $derived(
    statusFilter === "all" ? prs : prs.filter((p) => p.status === statusFilter),
  );

  function statusVariant(
    status: string,
  ): "default" | "secondary" | "outline" | "destructive" | "success" | "warning" {
    if (status === "approved" || status === "ordered") return "success";
    if (status === "pending_approval" || status === "partially_ordered") return "warning";
    if (status === "rejected" || status === "cancelled") return "destructive";
    return "secondary";
  }

  async function load() {
    loading = true;
    try {
      const [prRes, cRes, iRes] = await Promise.all([
        apiFetch<{ items: PrRow[] }>("/api/v1/procurement/requisitions"),
        apiFetch<{ items: ContactOption[] }>("/api/v1/contacts"),
        apiFetch<{ items: ItemOption[] }>("/api/v1/items"),
      ]);
      prs = prRes.items;
      vendors = cRes.items.filter((c) => c.contact_type === "vendor" || c.contact_type === "both");
      items = iRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  function blankLine(): PrDraftLine {
    return {
      itemId: "",
      preferredVendorId: "",
      description: "",
      qtyRequested: "1",
      estimatedUnitPriceTx: "0.00",
      budgetCategory: "",
    };
  }

  function openCreate() {
    formError = "";
    requestDate = new Date().toISOString().slice(0, 10);
    neededByDate = "";
    currency = workspace.activeEntity?.functionalCurrency ?? "THB";
    department = "";
    notes = "";
    draftLines = [blankLine()];
    createOpen = true;
  }

  function onItemSelect(idx: number, itemId: string) {
    const it = items.find((i) => i.id === itemId);
    const line = draftLines[idx];
    if (!it || !line) return;
    line.itemId = it.id;
    line.description = it.name;
    if (it.unit_price) line.estimatedUnitPriceTx = it.unit_price;
  }

  async function handleCreate(e: SubmitEvent) {
    e.preventDefault();
    if (submitting) return;
    formError = "";
    submitting = true;
    try {
      const created = await apiFetch<{ prNumber: string }>("/api/v1/procurement/requisitions", {
        method: "POST",
        body: JSON.stringify({
          requestDate,
          ...(neededByDate.trim() ? { neededByDate: neededByDate.trim() } : {}),
          currency: currency.trim().toUpperCase(),
          ...(department.trim() ? { department: department.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          lines: draftLines.map((l) => ({
            ...(l.itemId ? { itemId: l.itemId } : {}),
            ...(l.preferredVendorId ? { preferredVendorId: l.preferredVendorId } : {}),
            description: l.description.trim(),
            qtyRequested: l.qtyRequested.trim(),
            estimatedUnitPriceTx: l.estimatedUnitPriceTx.trim() || "0",
            ...(l.budgetCategory.trim() ? { budgetCategory: l.budgetCategory.trim() } : {}),
          })),
        }),
      });
      toast.success(`Created ${created.prNumber}`);
      createOpen = false;
      await load();
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to create requisition.";
    } finally {
      submitting = false;
    }
  }

  async function runAction(prId: string, action: string, body?: Record<string, unknown>) {
    busyId = prId;
    try {
      await apiFetch(`/api/v1/procurement/requisitions/${prId}/${action}`, {
        method: "POST",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      toast.success(`Requisition ${action} succeeded.`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed.");
    } finally {
      busyId = "";
    }
  }

  async function openConvert(prId: string, mode: "po" | "rfq") {
    try {
      const detail = await apiFetch<PrDetail>(`/api/v1/procurement/requisitions/${prId}`);
      convertDetail = detail;
      convertMode = mode;
      convertError = "";
      convertVendorId =
        detail.lines.find((l) => l.preferred_vendor_id)?.preferred_vendor_id ??
        vendors[0]?.id ??
        "";
      convertRfqTitle = `RFQ for ${detail.header.pr_number}`;
      convertRfqDueDate = "";
      convertVendorIds = vendors.slice(0, 2).map((v) => v.id);
      convertLineState = detail.lines
        .map((l) => {
          const rem = Math.max(0, Number(l.qty_requested) - Number(l.qty_ordered));
          return {
            requisitionLineId: l.id,
            description: l.description,
            remainingQty: String(rem),
            selected: rem > 0,
            qtyInput: String(rem),
            unitPriceInput: l.estimated_unit_price_tx,
          };
        })
        .filter((x) => Number(x.remainingQty) > 0);
      convertOpen = true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load requisition.");
    }
  }

  function toggleRfqVendor(id: string) {
    if (convertVendorIds.includes(id)) {
      convertVendorIds = convertVendorIds.filter((v) => v !== id);
    } else {
      convertVendorIds = [...convertVendorIds, id];
    }
  }

  async function handleConvert(e: SubmitEvent) {
    e.preventDefault();
    if (!convertDetail || converting) return;
    const chosen = convertLineState.filter((l) => l.selected && Number(l.qtyInput) > 0);
    if (chosen.length === 0) {
      convertError = "Select at least one requisition line with quantity > 0.";
      return;
    }

    convertError = "";
    converting = true;
    try {
      const today = new Date().toISOString().slice(0, 10);
      if (convertMode === "po") {
        const res = await apiFetch<{ poNumber: string }>(
          "/api/v1/procurement/requisitions/convert-to-po",
          {
            method: "POST",
            body: JSON.stringify({
              vendorId: convertVendorId,
              orderDate: today,
              currency: convertDetail.header.currency,
              lines: chosen.map((l) => ({
                requisitionLineId: l.requisitionLineId,
                qtyOrdered: l.qtyInput.trim(),
                unitPriceTx: l.unitPriceInput.trim(),
              })),
            }),
          },
        );
        toast.success(`Converted to draft ${res.poNumber}`);
        convertOpen = false;
        await goto("/procurement/purchase-orders");
      } else {
        if (convertVendorIds.length === 0) {
          convertError = "Invite at least one vendor to the RFQ.";
          converting = false;
          return;
        }
        const res = await apiFetch<{ rfqNumber: string }>(
          "/api/v1/procurement/requisitions/convert-to-rfq",
          {
            method: "POST",
            body: JSON.stringify({
              title: convertRfqTitle.trim(),
              issueDate: today,
              ...(convertRfqDueDate.trim() ? { dueDate: convertRfqDueDate.trim() } : {}),
              currency: convertDetail.header.currency,
              vendorIds: convertVendorIds,
              lines: chosen.map((l) => ({
                requisitionLineId: l.requisitionLineId,
                qtyRequested: l.qtyInput.trim(),
                targetUnitPriceTx: l.unitPriceInput.trim(),
              })),
            }),
          },
        );
        toast.success(`Created ${res.rfqNumber}`);
        convertOpen = false;
        await goto("/procurement/rfqs");
      }
    } catch (err) {
      convertError = err instanceof Error ? err.message : "Conversion failed.";
    } finally {
      converting = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.requisitions} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.requisitions}</h1>
      <p class="text-muted-foreground text-sm">
        Submit internal purchase requests, approve with tiered controls, and split or convert into RFQs and POs.
      </p>
    </div>

    <Button size="sm" onclick={openCreate}>
      <PlusIcon data-icon="inline-start" />
      New Requisition
    </Button>
  </div>

  <Card.Root>
    <Card.Header>
      <div class="flex flex-wrap gap-1.5">
        {#each STATUS_FILTERS as st (st)}
          <Button
            size="xs"
            variant={statusFilter === st ? "default" : "outline"}
            onclick={() => (statusFilter = st)}
          >
            {st.replaceAll("_", " ")}
          </Button>
        {/each}
      </div>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if filteredPrs.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <ClipboardListIcon />
            </Empty.Media>
            <Empty.Title>No purchase requisitions</Empty.Title>
            <Empty.Description>
              Create an internal purchase requisition to start upstream sourcing and approval.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40">
                <Table.Head>PR Number</Table.Head>
                <Table.Head>Department</Table.Head>
                <Table.Head>Request Date</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="text-right">Est. Total</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredPrs as pr (pr.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric font-medium">{pr.pr_number}</Table.Cell>
                  <Table.Cell class="text-xs">{pr.department ?? "—"}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{pr.request_date}</Table.Cell>
                  <Table.Cell>
                    <Badge variant={statusVariant(pr.status)}>
                      {pr.status.replaceAll("_", " ")}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right font-medium">
                    {pr.currency} {formatMoneyDisplay(pr.estimated_total_tx)}
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex flex-wrap justify-end gap-1">
                      {#if pr.status === "draft"}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyId === pr.id}
                          onclick={() => runAction(pr.id, "submit")}
                        >
                          Submit
                        </Button>
                      {/if}
                      {#if pr.status === "pending_approval" || pr.status === "draft"}
                        <Button
                          size="xs"
                          variant="default"
                          disabled={busyId === pr.id}
                          onclick={() => runAction(pr.id, "approve")}
                        >
                          <CheckIcon data-icon="inline-start" />
                          Approve
                        </Button>
                      {/if}
                      {#if pr.status === "pending_approval"}
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busyId === pr.id}
                          onclick={() => runAction(pr.id, "reject", { reason: "Rejected in review" })}
                        >
                          <XCircleIcon data-icon="inline-start" />
                          Reject
                        </Button>
                      {/if}
                      {#if pr.status === "approved" || pr.status === "partially_ordered"}
                        <Button size="xs" variant="outline" onclick={() => openConvert(pr.id, "rfq")}>
                          <FileSpreadsheetIcon data-icon="inline-start" />
                          Create RFQ
                        </Button>
                        <Button size="xs" variant="default" onclick={() => openConvert(pr.id, "po")}>
                          <ShoppingCartIcon data-icon="inline-start" />
                          Convert to PO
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

  <!-- Create Requisition Dialog -->
  <Dialog.Root open={createOpen} onOpenChange={(next) => { if (!next) createOpen = false; }}>
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
      <Dialog.Header>
        <Dialog.Title>New Purchase Requisition</Dialog.Title>
        <Dialog.Description>
          Request goods or services internally before issuing RFQs or Purchase Orders.
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleCreate}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Failed to create requisition</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <div class="grid gap-3 sm:grid-cols-4">
          <Field.Field>
            <Field.FieldLabel for="pr-date">Request Date</Field.FieldLabel>
            <Input id="pr-date" type="date" bind:value={requestDate} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="pr-needed">Needed By</Field.FieldLabel>
            <Input id="pr-needed" type="date" bind:value={neededByDate} />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="pr-ccy">Currency</Field.FieldLabel>
            <Input id="pr-ccy" maxlength={3} class="font-numeric uppercase" bind:value={currency} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="pr-dept">Department</Field.FieldLabel>
            <Input id="pr-dept" bind:value={department} placeholder="Operations / IT" />
          </Field.Field>
        </div>

        <Separator />

        <div class="flex items-center justify-between">
          <h3 class="text-sm font-medium">Requested Lines</h3>
          <Button type="button" size="xs" variant="outline" onclick={() => (draftLines = [...draftLines, blankLine()])}>
            <PlusIcon data-icon="inline-start" />
            Add Line
          </Button>
        </div>

        <div class="flex flex-col gap-3">
          {#each draftLines as line, idx (idx)}
            <div class="bg-muted/30 grid gap-2 rounded-lg border p-3 sm:grid-cols-12">
              <div class="sm:col-span-4">
                <label class="text-muted-foreground mb-1 block text-[11px]">Item (Optional)</label>
                <Select.Root
                  type="single"
                  value={line.itemId}
                  onValueChange={(v) => onItemSelect(idx, v)}
                >
                  <Select.Trigger class="h-8 w-full text-xs">
                    {items.find((i) => i.id === line.itemId)?.name ?? "Custom / Select Item"}
                  </Select.Trigger>
                  <Select.Content class="max-h-48">
                    {#each items as it (it.id)}
                      <Select.Item value={it.id} label={it.name}>{it.name}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </div>
              <div class="sm:col-span-4">
                <label class="text-muted-foreground mb-1 block text-[11px]">Description</label>
                <Input class="h-8 text-xs" bind:value={line.description} required />
              </div>
              <div class="sm:col-span-2">
                <label class="text-muted-foreground mb-1 block text-[11px]">Qty</label>
                <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={line.qtyRequested} required />
              </div>
              <div class="sm:col-span-2">
                <label class="text-muted-foreground mb-1 block text-[11px]">Est. Unit Price</label>
                <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={line.estimatedUnitPriceTx} />
              </div>
              <div class="sm:col-span-6">
                <label class="text-muted-foreground mb-1 block text-[11px]">Preferred Vendor (Optional)</label>
                <Select.Root
                  type="single"
                  value={line.preferredVendorId}
                  onValueChange={(v) => (line.preferredVendorId = v)}
                >
                  <Select.Trigger class="h-8 w-full text-xs">
                    {vendors.find((v) => v.id === line.preferredVendorId)?.name ?? "Any Vendor"}
                  </Select.Trigger>
                  <Select.Content class="max-h-48">
                    {#each vendors as v (v.id)}
                      <Select.Item value={v.id} label={v.name}>{v.name}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </div>
              <div class="sm:col-span-5">
                <label class="text-muted-foreground mb-1 block text-[11px]">Budget Category</label>
                <Input class="h-8 text-xs" bind:value={line.budgetCategory} placeholder="Optional" />
              </div>
              <div class="flex items-end justify-end sm:col-span-1">
                {#if draftLines.length > 1}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    onclick={() => (draftLines = draftLines.filter((_, i) => i !== idx))}
                  >
                    <Trash2Icon class="size-3.5" />
                  </Button>
                {/if}
              </div>
            </div>
          {/each}
        </div>

        <Field.Field>
          <Field.FieldLabel for="pr-notes">Notes</Field.FieldLabel>
          <Input id="pr-notes" bind:value={notes} placeholder="Justification or delivery context" />
        </Field.Field>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (createOpen = false)}>Cancel</Button>
          <Button type="submit" disabled={submitting}>
            {#if submitting}
              <Spinner data-icon="inline-start" />
              Creating…
            {:else}
              Create Requisition
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Convert PR to PO or RFQ Dialog -->
  <Dialog.Root open={convertOpen} onOpenChange={(next) => { if (!next) convertOpen = false; }}>
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <Dialog.Header>
        <Dialog.Title>
          {convertMode === "po"
            ? `Convert ${convertDetail?.header.pr_number ?? ""} to Draft PO`
            : `Create RFQ from ${convertDetail?.header.pr_number ?? ""}`}
        </Dialog.Title>
        <Dialog.Description>
          Select lines and quantities to fulfill. Unselected quantities remain open on the requisition.
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleConvert}>
        {#if convertError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Conversion failed</Alert.Title>
            <Alert.Description>{convertError}</Alert.Description>
          </Alert.Root>
        {/if}

        {#if convertMode === "po"}
          <Field.Field>
            <Field.FieldLabel for="conv-vendor">Awarded Vendor</Field.FieldLabel>
            <Select.Root
              type="single"
              value={convertVendorId}
              onValueChange={(v) => (convertVendorId = v)}
            >
              <Select.Trigger id="conv-vendor" class="w-full">
                {vendors.find((v) => v.id === convertVendorId)?.name ?? "Select vendor"}
              </Select.Trigger>
              <Select.Content class="max-h-52">
                {#each vendors as v (v.id)}
                  <Select.Item value={v.id} label={v.name}>{v.name}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>
        {:else}
          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="conv-rfq-title">RFQ Title</Field.FieldLabel>
              <Input id="conv-rfq-title" bind:value={convertRfqTitle} required />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="conv-rfq-due">Quote Due Date</Field.FieldLabel>
              <Input id="conv-rfq-due" type="date" bind:value={convertRfqDueDate} />
            </Field.Field>
          </div>
          <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium">Invite Vendors</span>
            <div class="flex flex-wrap gap-1.5">
              {#each vendors as v (v.id)}
                <Button
                  type="button"
                  size="xs"
                  variant={convertVendorIds.includes(v.id) ? "default" : "outline"}
                  onclick={() => toggleRfqVendor(v.id)}
                >
                  {v.name}
                </Button>
              {/each}
            </div>
          </div>
        {/if}

        <div class="flex flex-col gap-2">
          {#each convertLineState as row (row.requisitionLineId)}
            <div class="bg-muted/30 grid items-center gap-2 rounded-lg border p-2.5 sm:grid-cols-12">
              <label class="flex items-center gap-2 text-xs sm:col-span-6">
                <input type="checkbox" bind:checked={row.selected} />
                <span class="font-medium">{row.description}</span>
                <span class="text-muted-foreground font-numeric text-[11px]">
                  (rem {row.remainingQty})
                </span>
              </label>
              <div class="sm:col-span-3">
                <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={row.qtyInput} />
              </div>
              <div class="sm:col-span-3">
                <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={row.unitPriceInput} />
              </div>
            </div>
          {/each}
        </div>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (convertOpen = false)}>Cancel</Button>
          <Button type="submit" disabled={converting}>
            {#if converting}
              <Spinner data-icon="inline-start" />
              Working…
            {:else}
              {convertMode === "po" ? "Create Draft PO" : "Create RFQ"}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
