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
  import EyeIcon from "@lucide/svelte/icons/eye";
  import FileDownIcon from "@lucide/svelte/icons/file-down";
  import FilePlus2Icon from "@lucide/svelte/icons/file-plus-2";
  import MailIcon from "@lucide/svelte/icons/mail";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import SearchIcon from "@lucide/svelte/icons/search";
  import SendIcon from "@lucide/svelte/icons/send";
  import ShoppingCartIcon from "@lucide/svelte/icons/shopping-cart";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import XCircleIcon from "@lucide/svelte/icons/x-circle";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface PoListRow {
    id: string;
    po_number: string;
    revision_no: number;
    status: string;
    vendor_id: string;
    vendor_name: string;
    order_date: string;
    expected_delivery_date: string | null;
    currency: string;
    subtotal_tx: string;
    estimated_tax_tx: string;
    grand_total_tx: string;
    required_approval_role: string | null;
  }

  interface PoDetail {
    header: PoListRow & {
      payment_terms_days: number | null;
      payment_terms_label: string | null;
      shipping_address: string | null;
      notes: string | null;
    };
    lines: Array<{
      id: string;
      line_no: number;
      item_id: string | null;
      vendor_sku: string | null;
      description: string;
      account_id: string | null;
      match_mode: "two_way" | "three_way";
      qty_ordered: string;
      qty_received_net: string;
      qty_billed: string;
      unit_price_tx: string;
      line_amount_tx: string;
      budget_category: string | null;
    }>;
    revisions: Array<{
      id: string;
      revision_no: number;
      reason: string | null;
      created_at: string;
    }>;
    receipts: Array<{
      id: string;
      receipt_number: string;
      receipt_type: string;
      receipt_date: string;
      status: string;
    }>;
    billLinks: Array<{
      id: string;
      draft_id: string | null;
      commercial_document_id: string | null;
      matched_qty: string;
      match_status: string;
    }>;
  }

  interface ContactOption {
    id: string;
    name: string;
    contact_type: string;
    payment_terms_days?: number | null;
  }

  interface ItemOption {
    id: string;
    sku: string | null;
    name: string;
    item_type?: "goods" | "service";
    default_account_id: string | null;
    unit_price: string | null;
  }

  interface AccountOption {
    id: string;
    code: string;
    name_en: string;
    account_type: string;
    is_active: boolean;
  }

  interface DraftLine {
    id?: string;
    itemId: string;
    vendorSku: string;
    description: string;
    accountId: string;
    matchMode: "two_way" | "three_way";
    qtyOrdered: string;
    unitPriceTx: string;
    budgetCategory: string;
  }

  const STATUS_FILTERS = [
    "all",
    "draft",
    "pending_approval",
    "approved",
    "sent",
    "partially_received",
    "received",
    "closed",
    "cancelled",
  ] as const;

  let orders = $state<PoListRow[]>([]);
  let vendors = $state<ContactOption[]>([]);
  let items = $state<ItemOption[]>([]);
  let accounts = $state<AccountOption[]>([]);
  let loading = $state(true);
  let search = $state("");
  let statusFilter = $state<string>("all");
  let busyId = $state("");

  // Create / Revise PO dialog state
  let formOpen = $state(false);
  let editingPo = $state<PoDetail | null>(null);
  let formError = $state("");
  let submitting = $state(false);
  let vendorId = $state("");
  let orderDate = $state(new Date().toISOString().slice(0, 10));
  let expectedDeliveryDate = $state("");
  let currency = $state("THB");
  let paymentTermsDays = $state("");
  let shippingAddress = $state("");
  let notes = $state("");
  let revisionReason = $state("");
  let lines = $state<DraftLine[]>([]);

  // Detail modal state
  let detailOpen = $state(false);
  let selectedDetail = $state<PoDetail | null>(null);

  // Email PO modal state
  let emailOpen = $state(false);
  let emailTargetPo = $state<PoListRow | null>(null);
  let emailTo = $state("");
  let emailMsg = $state("");
  let sendingEmail = $state(false);

  const expenseAccounts = $derived(
    accounts.filter((a) => a.is_active && (a.account_type === "expense" || a.account_type === "asset")),
  );

  const filteredOrders = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((po) => {
      if (statusFilter !== "all" && po.status !== statusFilter) return false;
      if (!q) return true;
      return (
        po.po_number.toLowerCase().includes(q) || po.vendor_name.toLowerCase().includes(q)
      );
    });
  });

  function statusVariant(status: string): "default" | "secondary" | "outline" | "destructive" | "success" | "warning" {
    if (status === "approved" || status === "received") return "success";
    if (status === "pending_approval" || status === "partially_received") return "warning";
    if (status === "cancelled") return "destructive";
    if (status === "sent") return "default";
    return "secondary";
  }

  async function load() {
    loading = true;
    try {
      const [poRes, cRes, iRes, aRes] = await Promise.all([
        apiFetch<{ items: PoListRow[] }>("/api/v1/procurement/purchase-orders"),
        apiFetch<{ items: ContactOption[] }>("/api/v1/contacts"),
        apiFetch<{ items: ItemOption[] }>("/api/v1/items"),
        apiFetch<{ items: AccountOption[] }>("/api/v1/ledger/accounts"),
      ]);
      orders = poRes.items;
      vendors = cRes.items.filter((c) => c.contact_type === "vendor" || c.contact_type === "both");
      items = iRes.items;
      accounts = aRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  function makeBlankLine(): DraftLine {
    return {
      itemId: "",
      vendorSku: "",
      description: "",
      accountId: expenseAccounts[0]?.id ?? "",
      matchMode: "three_way",
      qtyOrdered: "1",
      unitPriceTx: "0.00",
      budgetCategory: "",
    };
  }

  function openCreate() {
    editingPo = null;
    formError = "";
    vendorId = vendors[0]?.id ?? "";
    orderDate = new Date().toISOString().slice(0, 10);
    expectedDeliveryDate = "";
    currency = workspace.activeEntity?.functionalCurrency ?? "THB";
    paymentTermsDays = vendors[0]?.payment_terms_days != null ? String(vendors[0].payment_terms_days) : "30";
    shippingAddress = "";
    notes = "";
    revisionReason = "";
    lines = [makeBlankLine()];
    formOpen = true;
  }

  async function openEditOrRevise(poId: string) {
    try {
      const detail = await apiFetch<PoDetail>(`/api/v1/procurement/purchase-orders/${poId}`);
      editingPo = detail;
      formError = "";
      vendorId = detail.header.vendor_id;
      orderDate = detail.header.order_date;
      expectedDeliveryDate = detail.header.expected_delivery_date ?? "";
      currency = detail.header.currency;
      paymentTermsDays =
        detail.header.payment_terms_days !== null ? String(detail.header.payment_terms_days) : "";
      shippingAddress = detail.header.shipping_address ?? "";
      notes = detail.header.notes ?? "";
      revisionReason = "";
      lines = detail.lines.map((l) => ({
        id: l.id,
        itemId: l.item_id ?? "",
        vendorSku: l.vendor_sku ?? "",
        description: l.description,
        accountId: l.account_id ?? "",
        matchMode: l.match_mode,
        qtyOrdered: l.qty_ordered,
        unitPriceTx: l.unit_price_tx,
        budgetCategory: l.budget_category ?? "",
      }));
      formOpen = true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    }
  }

  async function openDetail(poId: string) {
    try {
      selectedDetail = await apiFetch<PoDetail>(`/api/v1/procurement/purchase-orders/${poId}`);
      detailOpen = true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    }
  }

  async function onLineItemChange(idx: number, nextItemId: string) {
    const item = items.find((i) => i.id === nextItemId);
    if (!item) return;
    const line = lines[idx];
    if (!line) return;
    line.itemId = item.id;
    line.description = item.name;
    line.matchMode = item.item_type === "service" ? "two_way" : "three_way";
    if (item.default_account_id) line.accountId = item.default_account_id;
    if (item.unit_price) line.unitPriceTx = item.unit_price;

    // Auto-fill from Vendor Catalog if configured
    if (vendorId) {
      try {
        const res = await apiFetch<{
          match: {
            unitPrice: string;
            vendorSku: string | null;
            currency: string;
            leadTimeDays: number;
          } | null;
        }>(
          `/api/v1/procurement/catalog/lookup?itemId=${encodeURIComponent(item.id)}&vendorId=${encodeURIComponent(vendorId)}&qty=${encodeURIComponent(line.qtyOrdered || "1")}`,
        );
        if (res.match) {
          line.unitPriceTx = res.match.unitPrice;
          if (res.match.vendorSku) line.vendorSku = res.match.vendorSku;
        }
      } catch {
        // Optional catalog lookup failure is non-blocking
      }
    }
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (submitting || lines.length === 0) return;
    formError = "";
    submitting = true;
    try {
      const payloadLines = lines.map((l) => ({
        ...(l.id ? { id: l.id } : {}),
        ...(l.itemId ? { itemId: l.itemId } : {}),
        ...(l.vendorSku.trim() ? { vendorSku: l.vendorSku.trim() } : {}),
        description: l.description.trim(),
        ...(l.accountId ? { accountId: l.accountId } : {}),
        matchMode: l.matchMode,
        qtyOrdered: l.qtyOrdered.trim(),
        unitPriceTx: l.unitPriceTx.trim(),
        ...(l.budgetCategory.trim() ? { budgetCategory: l.budgetCategory.trim() } : {}),
      }));

      if (editingPo) {
        await apiFetch(`/api/v1/procurement/purchase-orders/${editingPo.header.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            expectedDeliveryDate: expectedDeliveryDate.trim() || null,
            paymentTermsDays: paymentTermsDays.trim() ? Number(paymentTermsDays) : null,
            shippingAddress: shippingAddress.trim() || null,
            notes: notes.trim() || null,
            ...(revisionReason.trim() ? { revisionReason: revisionReason.trim() } : {}),
            lines: payloadLines,
          }),
        });
        toast.success(`Updated ${editingPo.header.po_number}`);
      } else {
        const created = await apiFetch<{ poNumber: string }>("/api/v1/procurement/purchase-orders", {
          method: "POST",
          body: JSON.stringify({
            vendorId,
            orderDate,
            ...(expectedDeliveryDate.trim() ? { expectedDeliveryDate: expectedDeliveryDate.trim() } : {}),
            currency: currency.trim().toUpperCase(),
            ...(paymentTermsDays.trim() ? { paymentTermsDays: Number(paymentTermsDays) } : {}),
            ...(shippingAddress.trim() ? { shippingAddress: shippingAddress.trim() } : {}),
            ...(notes.trim() ? { notes: notes.trim() } : {}),
            lines: payloadLines,
          }),
        });
        toast.success(`Created ${created.poNumber}`);
      }
      formOpen = false;
      await load();
    } catch (err) {
      formError = err instanceof Error ? err.message : workspace.t.toasts.updateFailed;
    } finally {
      submitting = false;
    }
  }

  async function runAction(poId: string, action: string, body?: Record<string, unknown>) {
    busyId = poId;
    try {
      await apiFetch(`/api/v1/procurement/purchase-orders/${poId}/${action}`, {
        method: "POST",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      toast.success(`PO ${action} succeeded.`);
      await load();
      if (detailOpen && selectedDetail?.header.id === poId) {
        await openDetail(poId);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed.");
    } finally {
      busyId = "";
    }
  }

  function openEmailDialog(po: PoListRow) {
    emailTargetPo = po;
    emailTo = "";
    emailMsg = "";
    emailOpen = true;
  }

  async function handleSendEmail(e: SubmitEvent) {
    e.preventDefault();
    if (!emailTargetPo || !emailTo.trim() || sendingEmail) return;
    sendingEmail = true;
    try {
      const res = await apiFetch<{
        poNumber: string;
        provider: string;
        delivery: { status: "sent" | "skipped" | "failed"; error?: string };
      }>(`/api/v1/procurement/purchase-orders/${emailTargetPo.id}/email`, {
        method: "POST",
        body: JSON.stringify({
          to: emailTo.trim(),
          ...(emailMsg.trim() ? { message: emailMsg.trim() } : {}),
        }),
      });
      if (res.delivery.status === "sent") {
        toast.success(`Emailed ${res.poNumber} PDF to ${emailTo.trim()}.`);
        emailOpen = false;
        await load();
      } else if (res.delivery.status === "skipped") {
        toast.info(
          "Email provider is set to 'none'. Configure ZEROERP_EMAIL_PROVIDER (smtp/resend) to send outbound emails, or download the PDF directly.",
        );
        emailOpen = false;
      } else {
        toast.error(`Email failed: ${res.delivery.error ?? "provider error"}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send email.");
    } finally {
      sendingEmail = false;
    }
  }

  async function createBillDraft(poId: string) {
    busyId = poId;
    try {
      const res = await apiFetch<{ draftId: string }>(
        `/api/v1/procurement/purchase-orders/${poId}/create-bill-draft`,
        {
          method: "POST",
          body: JSON.stringify({ billDate: new Date().toISOString().slice(0, 10) }),
        },
      );
      toast.success("Vendor Bill draft created and matched to PO.");
      await goto(`/drafts/${res.draftId}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create bill draft.");
    } finally {
      busyId = "";
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.purchaseOrders} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.purchaseOrders}</h1>
      <p class="text-muted-foreground text-sm">
        Create multi-line Purchase Orders, manage revisions, download bilingual PDFs, and match Vendor Bills.
      </p>
    </div>

    <Button size="sm" onclick={openCreate}>
      <PlusIcon data-icon="inline-start" />
      New Purchase Order
    </Button>
  </div>

  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="relative w-full sm:max-w-xs">
        <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input
          type="search"
          bind:value={search}
          placeholder="Search PO number or vendor…"
          class="pl-9"
        />
      </div>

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
      {:else if filteredOrders.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <ShoppingCartIcon />
            </Empty.Media>
            <Empty.Title>No purchase orders</Empty.Title>
            <Empty.Description>
              Create your first Purchase Order to track vendor commitments, receiving, and 3-way bill matching.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head>PO Number</Table.Head>
                <Table.Head>Vendor</Table.Head>
                <Table.Head>Order Date</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="text-right">Grand Total</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredOrders as po (po.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric font-medium">
                    <div class="flex items-center gap-1.5">
                      <span>{po.po_number}</span>
                      {#if po.revision_no > 1}
                        <Badge variant="outline" class="text-[10px]">Rev {po.revision_no}</Badge>
                      {/if}
                    </div>
                  </Table.Cell>
                  <Table.Cell>{po.vendor_name}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{po.order_date}</Table.Cell>
                  <Table.Cell>
                    <Badge variant={statusVariant(po.status)}>
                      {po.status.replaceAll("_", " ")}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right font-medium">
                    {po.currency} {formatMoneyDisplay(po.grand_total_tx)}
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex flex-wrap justify-end gap-1">
                      <Button size="xs" variant="ghost" onclick={() => openDetail(po.id)}>
                        <EyeIcon data-icon="inline-start" />
                        View
                      </Button>
                      {#if ["draft", "approved", "sent", "partially_received"].includes(po.status)}
                        <Button size="xs" variant="ghost" onclick={() => openEditOrRevise(po.id)}>
                          <PencilIcon data-icon="inline-start" />
                          {po.status === "draft" ? "Edit" : "Revise"}
                        </Button>
                      {/if}
                      {#if po.status === "draft"}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyId === po.id}
                          onclick={() => runAction(po.id, "submit")}
                        >
                          Submit
                        </Button>
                      {/if}
                      {#if po.status === "pending_approval" || po.status === "draft"}
                        <Button
                          size="xs"
                          variant="default"
                          disabled={busyId === po.id}
                          onclick={() => runAction(po.id, "approve")}
                        >
                          <CheckIcon data-icon="inline-start" />
                          Approve
                        </Button>
                      {/if}
                      {#if po.status === "approved"}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyId === po.id}
                          onclick={() => runAction(po.id, "send")}
                        >
                          <SendIcon data-icon="inline-start" />
                          Mark Sent
                        </Button>
                      {/if}
                      {#if ["approved", "sent", "partially_received", "received"].includes(po.status)}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyId === po.id}
                          onclick={() => createBillDraft(po.id)}
                        >
                          <FilePlus2Icon data-icon="inline-start" />
                          Create Bill
                        </Button>
                      {/if}
                      <Button
                        size="xs"
                        variant="ghost"
                        href={`/api/v1/procurement/purchase-orders/${po.id}/pdf`}
                        target="_blank"
                      >
                        <FileDownIcon data-icon="inline-start" />
                        PDF
                      </Button>
                      <Button size="xs" variant="ghost" onclick={() => openEmailDialog(po)}>
                        <MailIcon data-icon="inline-start" />
                        Email
                      </Button>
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

  <!-- Create / Edit / Revise Dialog -->
  <Dialog.Root open={formOpen} onOpenChange={(next) => { if (!next) formOpen = false; }}>
    <Dialog.Content class="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
      <Dialog.Header>
        <Dialog.Title>
          {editingPo
            ? editingPo.header.status === "draft"
              ? `Edit ${editingPo.header.po_number}`
              : `Revise ${editingPo.header.po_number} (Rev ${editingPo.header.revision_no + 1})`
            : "New Purchase Order"}
        </Dialog.Title>
        <Dialog.Description>
          Selecting an item auto-fills Vendor Catalog pricing and default 2-way / 3-way match mode.
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Failed to save Purchase Order</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <div class="grid gap-3 sm:grid-cols-3">
          <Field.Field>
            <Field.FieldLabel for="po-vendor">Vendor</Field.FieldLabel>
            <Select.Root
              type="single"
              value={vendorId}
              disabled={Boolean(editingPo)}
              onValueChange={(v) => {
                vendorId = v;
                const found = vendors.find((c) => c.id === v);
                if (found?.payment_terms_days != null) {
                  paymentTermsDays = String(found.payment_terms_days);
                }
              }}
            >
              <Select.Trigger id="po-vendor" class="w-full">
                {vendors.find((v) => v.id === vendorId)?.name ?? "Select vendor"}
              </Select.Trigger>
              <Select.Content class="max-h-60">
                {#each vendors as v (v.id)}
                  <Select.Item value={v.id} label={v.name}>{v.name}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="po-date">Order Date</Field.FieldLabel>
            <Input id="po-date" type="date" bind:value={orderDate} disabled={Boolean(editingPo)} required />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="po-expected">Expected Delivery</Field.FieldLabel>
            <Input id="po-expected" type="date" bind:value={expectedDeliveryDate} />
          </Field.Field>
        </div>

        <div class="grid gap-3 sm:grid-cols-3">
          <Field.Field>
            <Field.FieldLabel for="po-currency">Currency</Field.FieldLabel>
            <Input
              id="po-currency"
              maxlength={3}
              class="font-numeric uppercase"
              bind:value={currency}
              disabled={Boolean(editingPo)}
              required
            />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="po-terms">Payment Terms (Days)</Field.FieldLabel>
            <Input id="po-terms" type="number" min="0" max="365" bind:value={paymentTermsDays} />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="po-ship">Shipping Address</Field.FieldLabel>
            <Input id="po-ship" bind:value={shippingAddress} placeholder="Warehouse / Office" />
          </Field.Field>
        </div>

        {#if editingPo && editingPo.header.status !== "draft"}
          <Field.Field>
            <Field.FieldLabel for="po-rev-reason">Revision Reason (Required)</Field.FieldLabel>
            <Input
              id="po-rev-reason"
              bind:value={revisionReason}
              required
              placeholder="Explain why quantities or unit prices changed"
            />
          </Field.Field>
        {/if}

        <Separator />

        <div class="flex items-center justify-between">
          <h3 class="text-sm font-medium">Line Items</h3>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onclick={() => (lines = [...lines, makeBlankLine()])}
          >
            <PlusIcon data-icon="inline-start" />
            Add Line
          </Button>
        </div>

        <div class="flex flex-col gap-3">
          {#each lines as line, idx (idx)}
            <div class="bg-muted/30 grid gap-2 rounded-lg border p-3 sm:grid-cols-12">
              <div class="sm:col-span-4">
                <label class="text-muted-foreground mb-1 block text-[11px]">Catalog Item</label>
                <Select.Root
                  type="single"
                  value={line.itemId}
                  onValueChange={(v) => void onLineItemChange(idx, v)}
                >
                  <Select.Trigger class="h-8 w-full text-xs">
                    {items.find((i) => i.id === line.itemId)?.name ?? "Custom / Select Item"}
                  </Select.Trigger>
                  <Select.Content class="max-h-52">
                    {#each items as item (item.id)}
                      <Select.Item value={item.id} label={item.name}>
                        {item.sku ? `${item.sku} · ` : ""}{item.name}
                      </Select.Item>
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
                <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={line.qtyOrdered} required />
              </div>

              <div class="sm:col-span-2">
                <label class="text-muted-foreground mb-1 block text-[11px]">Unit Price</label>
                <Input class="font-numeric h-8 text-xs" inputmode="decimal" bind:value={line.unitPriceTx} required />
              </div>

              <div class="sm:col-span-4">
                <label class="text-muted-foreground mb-1 block text-[11px]">Match Mode</label>
                <Select.Root
                  type="single"
                  value={line.matchMode}
                  onValueChange={(v) => {
                    if (v === "two_way" || v === "three_way") line.matchMode = v;
                  }}
                >
                  <Select.Trigger class="h-8 w-full text-xs">
                    {line.matchMode === "three_way" ? "3-Way (PO + GRN + Bill)" : "2-Way (PO + Bill)"}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="three_way" label="3-Way (PO + GRN + Bill)">
                      3-Way (PO + GRN + Bill)
                    </Select.Item>
                    <Select.Item value="two_way" label="2-Way (PO + Bill)">
                      2-Way (PO + Bill)
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </div>

              <div class="sm:col-span-4">
                <label class="text-muted-foreground mb-1 block text-[11px]">Default Expense Account</label>
                <Select.Root
                  type="single"
                  value={line.accountId}
                  onValueChange={(v) => (line.accountId = v)}
                >
                  <Select.Trigger class="h-8 w-full text-xs">
                    {expenseAccounts.find((a) => a.id === line.accountId)?.code ?? "Auto / Default"}
                  </Select.Trigger>
                  <Select.Content class="max-h-48">
                    {#each expenseAccounts as a (a.id)}
                      <Select.Item value={a.id} label={`${a.code} · ${a.name_en}`}>
                        {a.code} · {a.name_en}
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </div>

              <div class="sm:col-span-3">
                <label class="text-muted-foreground mb-1 block text-[11px]">Budget Category</label>
                <Input class="h-8 text-xs" bind:value={line.budgetCategory} placeholder="Optional" />
              </div>

              <div class="flex items-end justify-end sm:col-span-1">
                {#if lines.length > 1}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    onclick={() => (lines = lines.filter((_, i) => i !== idx))}
                  >
                    <Trash2Icon class="size-3.5" />
                  </Button>
                {/if}
              </div>
            </div>
          {/each}
        </div>

        <Field.Field>
          <Field.FieldLabel for="po-notes">Notes</Field.FieldLabel>
          <Input id="po-notes" bind:value={notes} placeholder="Delivery instructions or reference" />
        </Field.Field>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (formOpen = false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting || !vendorId}>
            {#if submitting}
              <Spinner data-icon="inline-start" />
              Saving…
            {:else}
              {editingPo ? "Save Purchase Order" : "Create Purchase Order"}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Detail Modal -->
  <Dialog.Root open={detailOpen} onOpenChange={(next) => { if (!next) detailOpen = false; }}>
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
      {#if selectedDetail}
        <Dialog.Header>
          <Dialog.Title class="flex items-center gap-2">
            <span>{selectedDetail.header.po_number}</span>
            <Badge variant="outline">Rev {selectedDetail.header.revision_no}</Badge>
            <Badge variant={statusVariant(selectedDetail.header.status)}>
              {selectedDetail.header.status.replaceAll("_", " ")}
            </Badge>
          </Dialog.Title>
          <Dialog.Description>
            Vendor: {selectedDetail.header.vendor_name} · Order Date: {selectedDetail.header.order_date}
          </Dialog.Description>
        </Dialog.Header>

        <div class="flex flex-col gap-4">
          <div class="overflow-x-auto rounded-lg border">
            <Table.Root>
              <Table.Header>
                <Table.Row class="bg-muted/40">
                  <Table.Head>#</Table.Head>
                  <Table.Head>Description</Table.Head>
                  <Table.Head>Match</Table.Head>
                  <Table.Head class="text-right">Ordered</Table.Head>
                  <Table.Head class="text-right">Received</Table.Head>
                  <Table.Head class="text-right">Billed</Table.Head>
                  <Table.Head class="text-right">Amount</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each selectedDetail.lines as l (l.id)}
                  <Table.Row>
                    <Table.Cell class="font-numeric text-xs">{l.line_no}</Table.Cell>
                    <Table.Cell>{l.description}</Table.Cell>
                    <Table.Cell>
                      <Badge variant="outline" class="text-[10px]">
                        {l.match_mode === "three_way" ? "3-way" : "2-way"}
                      </Badge>
                    </Table.Cell>
                    <Table.Cell class="font-numeric text-right">{l.qty_ordered}</Table.Cell>
                    <Table.Cell class="font-numeric text-right">{l.qty_received_net}</Table.Cell>
                    <Table.Cell class="font-numeric text-right">{l.qty_billed}</Table.Cell>
                    <Table.Cell class="font-numeric text-right font-medium">
                      {selectedDetail.header.currency} {formatMoneyDisplay(l.line_amount_tx)}
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>

          <div class="bg-muted/30 flex flex-wrap justify-between gap-2 rounded-lg border p-3 text-sm">
            <span>Subtotal: <strong class="font-numeric">{selectedDetail.header.currency} {formatMoneyDisplay(selectedDetail.header.subtotal_tx)}</strong></span>
            <span>Est. Tax: <strong class="font-numeric">{selectedDetail.header.currency} {formatMoneyDisplay(selectedDetail.header.estimated_tax_tx)}</strong></span>
            <span>Grand Total: <strong class="font-numeric">{selectedDetail.header.currency} {formatMoneyDisplay(selectedDetail.header.grand_total_tx)}</strong></span>
          </div>

          {#if selectedDetail.revisions.length > 0}
            <div class="flex flex-col gap-1.5">
              <h4 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Revision History</h4>
              {#each selectedDetail.revisions as rev (rev.id)}
                <div class="flex items-center justify-between rounded border px-3 py-1.5 text-xs">
                  <span>Rev {rev.revision_no} · {rev.reason ?? "Initial"}</span>
                  <span class="text-muted-foreground font-numeric">{rev.created_at.slice(0, 10)}</span>
                </div>
              {/each}
            </div>
          {/if}

          <Dialog.Footer class="flex flex-wrap gap-2">
            {#if ["approved", "sent", "partially_received", "received"].includes(selectedDetail.header.status)}
              <Button
                size="sm"
                variant="outline"
                onclick={() => runAction(selectedDetail!.header.id, "close", { reason: "Short-closed via UI" })}
              >
                Short-Close PO
              </Button>
            {/if}
            {#if ["draft", "pending_approval", "approved", "sent"].includes(selectedDetail.header.status)}
              <Button
                size="sm"
                variant="destructive"
                onclick={() => runAction(selectedDetail!.header.id, "cancel", { reason: "Cancelled via UI" })}
              >
                <XCircleIcon data-icon="inline-start" />
                Cancel PO
              </Button>
            {/if}
            <Button size="sm" variant="outline" onclick={() => (detailOpen = false)}>Close</Button>
          </Dialog.Footer>
        </div>
      {/if}
    </Dialog.Content>
  </Dialog.Root>

  <!-- Email PO PDF Dialog -->
  <Dialog.Root open={emailOpen} onOpenChange={(next) => { if (!next) emailOpen = false; }}>
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>Email {emailTargetPo?.po_number ?? "Purchase Order"}</Dialog.Title>
        <Dialog.Description>
          Sends the bilingual Typst PO PDF attachment directly to the vendor email address.
        </Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleSendEmail}>
        <Field.Field>
          <Field.FieldLabel for="po-email-to">Recipient Email</Field.FieldLabel>
          <Input id="po-email-to" type="email" bind:value={emailTo} required placeholder="vendor@example.com" />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="po-email-msg">Message (Optional)</Field.FieldLabel>
          <Input id="po-email-msg" bind:value={emailMsg} placeholder="Please confirm delivery date." />
        </Field.Field>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (emailOpen = false)}>Cancel</Button>
          <Button type="submit" disabled={sendingEmail || !emailTo.trim()}>
            {#if sendingEmail}
              <Spinner data-icon="inline-start" />
              Sending…
            {:else}
              <MailIcon data-icon="inline-start" />
              Send PO PDF
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
