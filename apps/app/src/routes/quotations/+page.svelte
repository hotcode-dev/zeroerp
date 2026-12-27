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
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import CheckIcon from "@lucide/svelte/icons/check";
  import ClockIcon from "@lucide/svelte/icons/clock";
  import EyeIcon from "@lucide/svelte/icons/eye";
  import FileBadge2Icon from "@lucide/svelte/icons/file-badge-2";
  import FileDownIcon from "@lucide/svelte/icons/file-down";
  import FilePlus2Icon from "@lucide/svelte/icons/file-plus-2";
  import MailIcon from "@lucide/svelte/icons/mail";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import SearchIcon from "@lucide/svelte/icons/search";
  import SendIcon from "@lucide/svelte/icons/send";
  import SparklesIcon from "@lucide/svelte/icons/sparkles";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import XCircleIcon from "@lucide/svelte/icons/x-circle";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface QuotationListRow {
    id: string;
    quotation_number: string;
    status: string;
    customer_id: string;
    customer_name: string;
    customer_name_local: string | null;
    issue_date: string;
    valid_until: string | null;
    currency: string;
    subtotal_tx: string;
    discount_total_tx: string;
    tax_rate: string;
    estimated_tax_tx: string;
    grand_total_tx: string;
    reference: string | null;
    converted_draft_id: string | null;
    converted_document_id: string | null;
    created_by_actor: string;
  }

  interface QuotationDetail {
    header: QuotationListRow & {
      customer_tax_id: string | null;
      customer_email: string | null;
      customer_address: string | null;
      payment_terms: string | null;
      notes: string | null;
      terms_and_conditions: string | null;
      declined_reason: string | null;
    };
    lines: Array<{
      id: string;
      line_no: number;
      item_id: string | null;
      item_sku: string | null;
      item_name: string | null;
      account_id: string | null;
      description: string;
      quantity: string;
      unit_price_tx: string;
      discount_tx: string;
      line_amount_tx: string;
      tax_point: "cash" | "accrual";
    }>;
  }

  interface ContactOption {
    id: string;
    name: string;
    contact_type: string;
    email?: string | null;
    payment_terms_label?: string | null;
    payment_terms_days?: number | null;
  }

  interface ItemOption {
    id: string;
    sku: string | null;
    name: string;
    default_account_id: string | null;
    default_tax_point: "cash" | "accrual";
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
    itemId: string;
    description: string;
    accountId: string;
    quantity: string;
    unitPriceTx: string;
    discountTx: string;
    taxPoint: "cash" | "accrual";
  }

  const STATUS_FILTERS = [
    "all",
    "draft",
    "sent",
    "accepted",
    "converted",
    "declined",
    "expired",
    "cancelled",
  ] as const;

  let quotations = $state<QuotationListRow[]>([]);
  let customers = $state<ContactOption[]>([]);
  let items = $state<ItemOption[]>([]);
  let accounts = $state<AccountOption[]>([]);
  let loading = $state(true);
  let search = $state("");
  let statusFilter = $state<string>("all");
  let busyId = $state("");

  // Create / Edit dialog state
  let formOpen = $state(false);
  let editingQuotation = $state<QuotationDetail | null>(null);
  let formError = $state("");
  let submitting = $state(false);
  let customerId = $state("");
  let issueDate = $state(new Date().toISOString().slice(0, 10));
  let validUntil = $state("");
  let currency = $state("THB");
  let taxRatePct = $state("7");
  let reference = $state("");
  let paymentTerms = $state("");
  let notes = $state("");
  let termsAndConditions = $state("");
  let draftLines = $state<DraftLine[]>([]);

  // Detail dialog state
  let detailOpen = $state(false);
  let selectedQuotation = $state<QuotationDetail | null>(null);
  let loadingDetail = $state(false);

  // Email PDF dialog state
  let emailOpen = $state(false);
  let emailTarget = $state<{ id: string; number: string } | null>(null);
  let emailTo = $state("");
  let emailMessage = $state("");
  let sendingEmail = $state(false);

  const revenueAccounts = $derived(
    accounts.filter((a) => a.is_active && a.account_type === "revenue"),
  );

  const filteredQuotations = $derived(
    quotations.filter((q) => {
      if (statusFilter !== "all" && q.status !== statusFilter) return false;
      const needle = search.trim().toLowerCase();
      if (!needle) return true;
      return (
        q.quotation_number.toLowerCase().includes(needle) ||
        q.customer_name.toLowerCase().includes(needle) ||
        (q.reference ?? "").toLowerCase().includes(needle)
      );
    }),
  );

  const summary = $derived.by(() => {
    let draftCount = 0;
    let sentCount = 0;
    let acceptedOrConvertedCount = 0;
    for (const q of quotations) {
      if (q.status === "draft") draftCount += 1;
      else if (q.status === "sent") sentCount += 1;
      else if (q.status === "accepted" || q.status === "converted") acceptedOrConvertedCount += 1;
    }
    return {
      total: quotations.length,
      draftCount,
      sentCount,
      acceptedOrConvertedCount,
    };
  });

  const liveTotals = $derived.by(() => {
    let subtotal = 0;
    let discountTotal = 0;
    for (const l of draftLines) {
      const qty = Number.parseFloat(l.quantity) || 0;
      const price = Number.parseFloat(l.unitPriceTx) || 0;
      const disc = Number.parseFloat(l.discountTx) || 0;
      subtotal += qty * price;
      discountTotal += disc;
    }
    const net = Math.max(0, subtotal - discountTotal);
    const rate = Math.max(0, Math.min(100, Number.parseFloat(taxRatePct) || 0)) / 100;
    const tax = net * rate;
    const grand = net + tax;
    return {
      subtotal: subtotal.toFixed(2),
      discountTotal: discountTotal.toFixed(2),
      tax: tax.toFixed(2),
      grand: grand.toFixed(2),
    };
  });

  function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
    if (status === "accepted" || status === "converted") return "default";
    if (status === "declined" || status === "cancelled" || status === "expired")
      return "destructive";
    if (status === "sent") return "secondary";
    return "outline";
  }

  function defaultValidUntil(fromDate: string): string {
    const d = new Date(`${fromDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() + 30);
    return d.toISOString().slice(0, 10);
  }

  function newEmptyLine(): DraftLine {
    return {
      itemId: "",
      description: "",
      accountId: revenueAccounts[0]?.id ?? "",
      quantity: "1",
      unitPriceTx: "0.00",
      discountTx: "0.00",
      taxPoint: "cash",
    };
  }

  async function loadAll() {
    if (!workspace.activeEntityId) return;
    loading = true;
    try {
      const [qRes, cRes, iRes, aRes] = await Promise.all([
        apiFetch<{ quotations: QuotationListRow[] }>("/api/v1/quotations"),
        apiFetch<{ contacts: ContactOption[] }>("/api/v1/contacts"),
        apiFetch<{ items: ItemOption[] }>("/api/v1/items"),
        apiFetch<{ accounts: AccountOption[] }>("/api/v1/ledger/accounts"),
      ]);
      quotations = qRes.quotations ?? [];
      customers = (cRes.contacts ?? []).filter(
        (c) => c.contact_type === "customer" || c.contact_type === "both",
      );
      items = iRes.items ?? [];
      accounts = aRes.accounts ?? [];
      const activeEntity = workspace.entities.find((e) => e.id === workspace.activeEntityId);
      if (activeEntity?.functional_currency) currency = activeEntity.functional_currency;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load quotations.");
    } finally {
      loading = false;
    }
  }

  function openCreateDialog() {
    editingQuotation = null;
    formError = "";
    const activeEntity = workspace.entities.find((e) => e.id === workspace.activeEntityId);
    customerId = customers[0]?.id ?? "";
    issueDate = new Date().toISOString().slice(0, 10);
    validUntil = defaultValidUntil(issueDate);
    currency = activeEntity?.functional_currency ?? "THB";
    taxRatePct = activeEntity?.active_pack_id === "pack.th" ? "7" : "0";
    reference = "";
    paymentTerms = "";
    notes = "";
    termsAndConditions = "";
    draftLines = [newEmptyLine()];
    formOpen = true;
  }

  function openEditDialog(detail: QuotationDetail) {
    editingQuotation = detail;
    formError = "";
    customerId = detail.header.customer_id;
    issueDate = detail.header.issue_date;
    validUntil = detail.header.valid_until ?? "";
    currency = detail.header.currency;
    taxRatePct = String(Math.round(Number.parseFloat(detail.header.tax_rate) * 10000) / 100);
    reference = detail.header.reference ?? "";
    paymentTerms = detail.header.payment_terms ?? "";
    notes = detail.header.notes ?? "";
    termsAndConditions = detail.header.terms_and_conditions ?? "";
    draftLines = detail.lines.map((l) => ({
      itemId: l.item_id ?? "",
      description: l.description,
      accountId: l.account_id ?? "",
      quantity: String(Number.parseFloat(l.quantity)),
      unitPriceTx: Number.parseFloat(l.unit_price_tx).toFixed(2),
      discountTx: Number.parseFloat(l.discount_tx).toFixed(2),
      taxPoint: l.tax_point,
    }));
    formOpen = true;
  }

  function handleItemSelect(index: number, nextItemId: string) {
    const line = draftLines[index];
    if (!line) return;
    line.itemId = nextItemId;
    const item = items.find((i) => i.id === nextItemId);
    if (!item) return;
    if (!line.description.trim()) line.description = item.name;
    if (item.unit_price) line.unitPriceTx = Number.parseFloat(item.unit_price).toFixed(2);
    if (item.default_account_id) line.accountId = item.default_account_id;
    line.taxPoint = item.default_tax_point ?? "cash";
  }

  async function saveQuotation() {
    formError = "";
    if (!customerId) {
      formError = "Please select a customer.";
      return;
    }
    const validLines = draftLines.filter((l) => l.description.trim().length > 0);
    if (validLines.length === 0) {
      formError = "Add at least one line item with a description.";
      return;
    }
    const taxPctNum = Number.parseFloat(taxRatePct);
    const taxRate = Number.isFinite(taxPctNum)
      ? Math.max(0, Math.min(1, taxPctNum / 100)).toFixed(4)
      : "0";

    const payload = {
      customerId,
      issueDate,
      ...(validUntil ? { validUntil } : { validUntil: editingQuotation ? null : undefined }),
      currency,
      taxRate,
      ...(reference.trim() ? { reference: reference.trim() } : { reference: editingQuotation ? null : undefined }),
      ...(paymentTerms.trim()
        ? { paymentTerms: paymentTerms.trim() }
        : { paymentTerms: editingQuotation ? null : undefined }),
      ...(notes.trim() ? { notes: notes.trim() } : { notes: editingQuotation ? null : undefined }),
      ...(termsAndConditions.trim()
        ? { termsAndConditions: termsAndConditions.trim() }
        : { termsAndConditions: editingQuotation ? null : undefined }),
      lines: validLines.map((l) => ({
        ...(l.itemId ? { itemId: l.itemId } : {}),
        ...(l.accountId ? { accountId: l.accountId } : {}),
        description: l.description.trim(),
        quantity: l.quantity || "1",
        unitPriceTx: l.unitPriceTx || "0",
        discountTx: l.discountTx || "0",
        taxPoint: l.taxPoint,
      })),
    };

    submitting = true;
    try {
      if (editingQuotation) {
        await apiFetch(`/api/v1/quotations/${editingQuotation.header.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        toast.success(`Updated ${editingQuotation.header.quotation_number}`);
      } else {
        const res = await apiFetch<{ id: string; quotationNumber: string }>("/api/v1/quotations", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast.success(`Created ${res.quotationNumber}`);
      }
      formOpen = false;
      await loadAll();
      if (selectedQuotation && editingQuotation && selectedQuotation.header.id === editingQuotation.header.id) {
        await openDetail(editingQuotation.header.id);
      }
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to save quotation.";
    } finally {
      submitting = false;
    }
  }

  async function openDetail(id: string) {
    loadingDetail = true;
    detailOpen = true;
    try {
      const res = await apiFetch<{ quotation: QuotationDetail }>(`/api/v1/quotations/${id}`);
      selectedQuotation = res.quotation;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load quotation detail.");
      detailOpen = false;
    } finally {
      loadingDetail = false;
    }
  }

  async function runTransition(
    id: string,
    action: "send" | "accept" | "decline" | "expire" | "cancel",
    label: string,
  ) {
    busyId = id;
    try {
      await apiFetch(`/api/v1/quotations/${id}/${action}`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      toast.success(label);
      await loadAll();
      if (selectedQuotation?.header.id === id) {
        await openDetail(id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Action failed.`);
    } finally {
      busyId = "";
    }
  }

  async function convertToInvoice(id: string) {
    busyId = id;
    try {
      const res = await apiFetch<{ draftId: string; quotationNumber: string }>(
        `/api/v1/quotations/${id}/convert-to-invoice`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      toast.success(`Staged Invoice Draft from ${res.quotationNumber} in Approval Inbox.`);
      detailOpen = false;
      await loadAll();
      await goto(`/drafts/${res.draftId}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not convert quotation to invoice.");
    } finally {
      busyId = "";
    }
  }

  async function downloadPdf(id: string) {
    if (!workspace.activeEntityId) return;
    try {
      const res = await fetch(`/api/v1/quotations/${id}/pdf`, {
        method: "GET",
        credentials: "include",
        headers: {
          "X-ZeroERP-Entity-Id": workspace.activeEntityId,
        },
      });
      if (!res.ok) throw new Error(`PDF download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not render quotation PDF.");
    }
  }

  function openEmailDialog(q: { id: string; quotation_number: string; customer_email?: string | null }) {
    emailTarget = { id: q.id, number: q.quotation_number };
    emailTo = q.customer_email ?? "";
    emailMessage = "";
    emailOpen = true;
  }

  async function sendEmail() {
    if (!emailTarget || !emailTo.trim()) return;
    sendingEmail = true;
    try {
      const res = await apiFetch<{
        provider: string;
        delivery: { status: string; detail?: string };
      }>(`/api/v1/quotations/${emailTarget.id}/email`, {
        method: "POST",
        body: JSON.stringify({
          to: emailTo.trim(),
          ...(emailMessage.trim() ? { message: emailMessage.trim() } : {}),
          markSent: true,
        }),
      });
      if (res.delivery?.status === "sent") {
        toast.success(`Emailed ${emailTarget.number} PDF to ${emailTo.trim()}`);
      } else {
        toast.info(
          `Email ${res.delivery?.status ?? "skipped"} (${res.provider}${res.delivery?.detail ? `: ${res.delivery.detail}` : ""})`,
        );
      }
      emailOpen = false;
      await loadAll();
      if (selectedQuotation?.header.id === emailTarget.id) {
        await openDetail(emailTarget.id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to email quotation.");
    } finally {
      sendingEmail = false;
    }
  }

  onMount(() => {
    void loadAll();
  });

  $effect(() => {
    if (workspace.activeEntityId) {
      void loadAll();
    }
  });
</script>

<svelte:head>
  <title>{workspace.t.nav.quotations} · {workspace.t.appName}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex flex-wrap items-center justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.quotations}</h1>
      <p class="text-sm text-muted-foreground">
        Create customer quotations, export or email PDFs, and convert accepted quotes into Approval Inbox invoice drafts.
      </p>
    </div>
    {#if workspace.hasPermission("documents:write")}
      <Button onclick={openCreateDialog}>
        <PlusIcon class="mr-2 size-4" />
        New Quotation
      </Button>
    {/if}
  </div>

  <!-- Summary Cards -->
  <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description>Total Quotations</Card.Description>
        <Card.Title class="text-2xl tabular-nums">{summary.total}</Card.Title>
      </Card.Header>
    </Card.Root>
    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description>Drafts</Card.Description>
        <Card.Title class="text-2xl tabular-nums">{summary.draftCount}</Card.Title>
      </Card.Header>
    </Card.Root>
    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description>Sent / Awaiting Reply</Card.Description>
        <Card.Title class="text-2xl tabular-nums">{summary.sentCount}</Card.Title>
      </Card.Header>
    </Card.Root>
    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description>Accepted & Converted</Card.Description>
        <Card.Title class="text-2xl tabular-nums">{summary.acceptedOrConvertedCount}</Card.Title>
      </Card.Header>
    </Card.Root>
  </div>

  <!-- Filters -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap gap-1.5">
      {#each STATUS_FILTERS as s (s)}
        <Button
          size="sm"
          variant={statusFilter === s ? "default" : "outline"}
          onclick={() => (statusFilter = s)}
        >
          {s === "all" ? "All" : s}
        </Button>
      {/each}
    </div>
    <div class="relative w-full sm:w-64">
      <SearchIcon class="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
      <Input bind:value={search} placeholder="Search number, customer, ref..." class="pl-8" />
    </div>
  </div>

  <!-- Table -->
  <Card.Root>
    <Card.Content class="p-0">
      {#if loading}
        <div class="space-y-3 p-6">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if filteredQuotations.length === 0}
        <div class="p-10">
          <Empty.Root>
            <Empty.Header>
              <Empty.Media variant="icon">
                <FileBadge2Icon class="size-5" />
              </Empty.Media>
              <Empty.Title>No quotations yet</Empty.Title>
              <Empty.Description>
                Create a sales quotation manually or draft one via MCP using the
                <code class="rounded bg-muted px-1 py-0.5 text-xs">draft_quotation</code> tool.
              </Empty.Description>
            </Empty.Header>
            {#if workspace.hasPermission("documents:write")}
              <Empty.Content>
                <Button onclick={openCreateDialog}>
                  <PlusIcon class="mr-2 size-4" />
                  New Quotation
                </Button>
              </Empty.Content>
            {/if}
          </Empty.Root>
        </div>
      {:else}
        <Table.Root>
          <Table.Header>
            <Table.Row>
              <Table.Head>Number</Table.Head>
              <Table.Head>Customer</Table.Head>
              <Table.Head>Issue Date</Table.Head>
              <Table.Head>Valid Until</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head class="text-right">Grand Total</Table.Head>
              <Table.Head class="text-right">Actions</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each filteredQuotations as q (q.id)}
              <Table.Row>
                <Table.Cell class="font-medium">
                  <button
                    type="button"
                    class="flex items-center gap-1.5 text-left hover:underline"
                    onclick={() => openDetail(q.id)}
                  >
                    <span>{q.quotation_number}</span>
                    {#if q.created_by_actor.startsWith("agent_mcp:")}
                      <Badge variant="secondary" class="gap-1 text-[10px]">
                        <SparklesIcon class="size-3" />
                        MCP
                      </Badge>
                    {/if}
                  </button>
                  {#if q.reference}
                    <div class="text-xs text-muted-foreground">Ref: {q.reference}</div>
                  {/if}
                </Table.Cell>
                <Table.Cell>{q.customer_name}</Table.Cell>
                <Table.Cell class="tabular-nums">{q.issue_date}</Table.Cell>
                <Table.Cell class="tabular-nums">{q.valid_until ?? "—"}</Table.Cell>
                <Table.Cell>
                  <Badge variant={statusVariant(q.status)}>{q.status}</Badge>
                </Table.Cell>
                <Table.Cell class="text-right font-mono tabular-nums">
                  {q.currency} {formatMoneyDisplay(q.grand_total_tx)}
                </Table.Cell>
                <Table.Cell class="text-right">
                  <div class="flex justify-end gap-1">
                    <Button size="icon" variant="ghost" title="View details" onclick={() => openDetail(q.id)}>
                      <EyeIcon class="size-4" />
                    </Button>
                    <Button size="icon" variant="ghost" title="Download PDF" onclick={() => downloadPdf(q.id)}>
                      <FileDownIcon class="size-4" />
                    </Button>
                    {#if q.converted_draft_id}
                      <Button
                        size="sm"
                        variant="outline"
                        onclick={() => goto(`/drafts/${q.converted_draft_id}`)}
                      >
                        Draft
                        <ArrowRightIcon class="ml-1 size-3.5" />
                      </Button>
                    {:else if workspace.hasPermission("documents:write") && (q.status === "draft" || q.status === "sent" || q.status === "accepted")}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyId === q.id}
                        onclick={() => convertToInvoice(q.id)}
                      >
                        <FilePlus2Icon class="mr-1 size-3.5" />
                        Invoice
                      </Button>
                    {/if}
                  </div>
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      {/if}
    </Card.Content>
  </Card.Root>
</div>

<!-- Create / Edit Quotation Dialog -->
<Dialog.Root bind:open={formOpen}>
  <Dialog.Content class="max-h-[90vh] max-w-4xl overflow-y-auto">
    <Dialog.Header>
      <Dialog.Title>
        {editingQuotation ? `Edit ${editingQuotation.header.quotation_number}` : "New Sales Quotation"}
      </Dialog.Title>
      <Dialog.Description>
        Quotations are non-posting commercial documents. Convert an accepted quote to stage an Invoice draft in Approval Inbox.
      </Dialog.Description>
    </Dialog.Header>

    {#if formError}
      <Alert.Root variant="destructive">
        <AlertCircleIcon class="size-4" />
        <Alert.Description>{formError}</Alert.Description>
      </Alert.Root>
    {/if}

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Field.Field class="sm:col-span-2">
        <Field.Label>Customer</Field.Label>
        <Select.Root type="single" bind:value={customerId}>
          <Select.Trigger class="w-full">
            {customers.find((c) => c.id === customerId)?.name ?? "Select customer"}
          </Select.Trigger>
          <Select.Content>
            {#each customers as c (c.id)}
              <Select.Item value={c.id}>{c.name}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </Field.Field>

      <Field.Field>
        <Field.Label>Issue Date</Field.Label>
        <Input type="date" bind:value={issueDate} />
      </Field.Field>

      <Field.Field>
        <Field.Label>Valid Until</Field.Label>
        <Input type="date" bind:value={validUntil} />
      </Field.Field>

      <Field.Field>
        <Field.Label>Currency</Field.Label>
        <Input bind:value={currency} maxlength={3} placeholder="THB" />
      </Field.Field>

      <Field.Field>
        <Field.Label>Estimated Tax (%)</Field.Label>
        <Input type="number" step="0.01" min="0" max="100" bind:value={taxRatePct} />
      </Field.Field>

      <Field.Field>
        <Field.Label>Reference</Field.Label>
        <Input bind:value={reference} placeholder="e.g. RFP-2026-04" />
      </Field.Field>

      <Field.Field>
        <Field.Label>Payment Terms</Field.Label>
        <Input bind:value={paymentTerms} placeholder="e.g. Net 30 days" />
      </Field.Field>
    </div>

    <Separator class="my-2" />

    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-medium">Line Items</h3>
        <Button
          size="sm"
          variant="outline"
          onclick={() => (draftLines = [...draftLines, newEmptyLine()])}
        >
          <PlusIcon class="mr-1.5 size-3.5" />
          Add Line
        </Button>
      </div>

      <div class="space-y-3">
        {#each draftLines as line, idx (idx)}
          <div class="grid gap-2 rounded-md border p-3 sm:grid-cols-12">
            <div class="sm:col-span-4">
              <label class="mb-1 block text-xs text-muted-foreground">Catalog Item (optional)</label>
              <select
                class="flex h-9 w-full rounded-md border border-input bg-background px-2.5 py-1 text-sm"
                value={line.itemId}
                onchange={(e) => handleItemSelect(idx, e.currentTarget.value)}
              >
                <option value="">Custom line</option>
                {#each items as it (it.id)}
                  <option value={it.id}>{it.sku ? `${it.sku} · ` : ""}{it.name}</option>
                {/each}
              </select>
            </div>
            <div class="sm:col-span-5">
              <label class="mb-1 block text-xs text-muted-foreground">Description</label>
              <Input bind:value={line.description} placeholder="Item or service description" />
            </div>
            <div class="sm:col-span-3">
              <label class="mb-1 block text-xs text-muted-foreground">Revenue Account</label>
              <select
                class="flex h-9 w-full rounded-md border border-input bg-background px-2.5 py-1 text-sm"
                bind:value={line.accountId}
              >
                <option value="">Auto-resolve</option>
                {#each revenueAccounts as a (a.id)}
                  <option value={a.id}>{a.code} · {a.name_en}</option>
                {/each}
              </select>
            </div>
            <div class="sm:col-span-3">
              <label class="mb-1 block text-xs text-muted-foreground">Qty</label>
              <Input type="number" step="any" min="0.000001" bind:value={line.quantity} />
            </div>
            <div class="sm:col-span-3">
              <label class="mb-1 block text-xs text-muted-foreground">Unit Price</label>
              <Input type="number" step="0.01" min="0" bind:value={line.unitPriceTx} />
            </div>
            <div class="sm:col-span-3">
              <label class="mb-1 block text-xs text-muted-foreground">Discount</label>
              <Input type="number" step="0.01" min="0" bind:value={line.discountTx} />
            </div>
            <div class="flex items-end justify-between sm:col-span-3">
              <div class="text-xs text-muted-foreground">
                Line Net:
                <div class="font-mono text-sm font-medium text-foreground">
                  {Math.max(
                    0,
                    (Number.parseFloat(line.quantity) || 0) * (Number.parseFloat(line.unitPriceTx) || 0) -
                      (Number.parseFloat(line.discountTx) || 0),
                  ).toFixed(2)}
                </div>
              </div>
              {#if draftLines.length > 1}
                <Button
                  size="icon"
                  variant="ghost"
                  onclick={() => (draftLines = draftLines.filter((_, i) => i !== idx))}
                >
                  <Trash2Icon class="size-4 text-destructive" />
                </Button>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <div class="flex justify-end">
        <div class="w-full max-w-xs space-y-1 rounded-md border bg-muted/30 p-3 text-sm">
          <div class="flex justify-between">
            <span class="text-muted-foreground">Subtotal</span>
            <span class="font-mono">{currency} {liveTotals.subtotal}</span>
          </div>
          {#if Number.parseFloat(liveTotals.discountTotal) > 0}
            <div class="flex justify-between">
              <span class="text-muted-foreground">Discount</span>
              <span class="font-mono">- {currency} {liveTotals.discountTotal}</span>
            </div>
          {/if}
          <div class="flex justify-between">
            <span class="text-muted-foreground">Est. Tax ({taxRatePct || "0"}%)</span>
            <span class="font-mono">{currency} {liveTotals.tax}</span>
          </div>
          <Separator class="my-1" />
          <div class="flex justify-between font-semibold">
            <span>Grand Total</span>
            <span class="font-mono">{currency} {liveTotals.grand}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="grid gap-4 sm:grid-cols-2">
      <Field.Field>
        <Field.Label>Notes</Field.Label>
        <textarea
          bind:value={notes}
          rows="2"
          class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="Visible on PDF..."
        ></textarea>
      </Field.Field>
      <Field.Field>
        <Field.Label>Terms & Conditions</Field.Label>
        <textarea
          bind:value={termsAndConditions}
          rows="2"
          class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="Validity, delivery, warranty terms..."
        ></textarea>
      </Field.Field>
    </div>

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (formOpen = false)}>Cancel</Button>
      <Button disabled={submitting} onclick={saveQuotation}>
        {#if submitting}
          <Spinner class="mr-2 size-4" />
        {/if}
        {editingQuotation ? "Save Changes" : "Create Draft Quotation"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- Detail Dialog -->
<Dialog.Root bind:open={detailOpen}>
  <Dialog.Content class="max-h-[90vh] max-w-3xl overflow-y-auto">
    {#if loadingDetail || !selectedQuotation}
      <div class="flex items-center justify-center py-12">
        <Spinner class="size-6" />
      </div>
    {:else}
      {@const h = selectedQuotation.header}
      <Dialog.Header>
        <div class="flex flex-wrap items-center gap-2">
          <Dialog.Title>{h.quotation_number}</Dialog.Title>
          <Badge variant={statusVariant(h.status)}>{h.status}</Badge>
          {#if h.created_by_actor.startsWith("agent_mcp:")}
            <Badge variant="secondary" class="gap-1">
              <SparklesIcon class="size-3" />
              Drafted by MCP
            </Badge>
          {/if}
        </div>
        <Dialog.Description>
          {h.customer_name} · Issued {h.issue_date}{h.valid_until ? ` · Valid until ${h.valid_until}` : ""}
        </Dialog.Description>
      </Dialog.Header>

      <div class="space-y-4">
        <Table.Root>
          <Table.Header>
            <Table.Row>
              <Table.Head>#</Table.Head>
              <Table.Head>Description</Table.Head>
              <Table.Head class="text-right">Qty</Table.Head>
              <Table.Head class="text-right">Unit Price</Table.Head>
              <Table.Head class="text-right">Discount</Table.Head>
              <Table.Head class="text-right">Amount</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each selectedQuotation.lines as l (l.id)}
              <Table.Row>
                <Table.Cell>{l.line_no}</Table.Cell>
                <Table.Cell>
                  <div class="font-medium">{l.description}</div>
                  {#if l.item_sku}
                    <div class="text-xs text-muted-foreground">SKU: {l.item_sku}</div>
                  {/if}
                </Table.Cell>
                <Table.Cell class="text-right font-mono">{Number.parseFloat(l.quantity)}</Table.Cell>
                <Table.Cell class="text-right font-mono">{formatMoneyDisplay(l.unit_price_tx)}</Table.Cell>
                <Table.Cell class="text-right font-mono">{formatMoneyDisplay(l.discount_tx)}</Table.Cell>
                <Table.Cell class="text-right font-mono">{formatMoneyDisplay(l.line_amount_tx)}</Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>

        <div class="flex justify-end">
          <div class="w-full max-w-xs space-y-1 text-sm">
            <div class="flex justify-between">
              <span class="text-muted-foreground">Subtotal</span>
              <span class="font-mono">{h.currency} {formatMoneyDisplay(h.subtotal_tx)}</span>
            </div>
            {#if Number.parseFloat(h.discount_total_tx) > 0}
              <div class="flex justify-between">
                <span class="text-muted-foreground">Discount</span>
                <span class="font-mono">- {h.currency} {formatMoneyDisplay(h.discount_total_tx)}</span>
              </div>
            {/if}
            <div class="flex justify-between">
              <span class="text-muted-foreground">
                Est. Tax ({Math.round(Number.parseFloat(h.tax_rate) * 10000) / 100}%)
              </span>
              <span class="font-mono">{h.currency} {formatMoneyDisplay(h.estimated_tax_tx)}</span>
            </div>
            <Separator class="my-1" />
            <div class="flex justify-between font-semibold">
              <span>Grand Total</span>
              <span class="font-mono">{h.currency} {formatMoneyDisplay(h.grand_total_tx)}</span>
            </div>
          </div>
        </div>

        {#if h.notes || h.terms_and_conditions}
          <div class="grid gap-3 rounded-md border bg-muted/20 p-3 text-sm sm:grid-cols-2">
            {#if h.notes}
              <div>
                <div class="text-xs font-medium text-muted-foreground">Notes</div>
                <p class="mt-1 whitespace-pre-wrap">{h.notes}</p>
              </div>
            {/if}
            {#if h.terms_and_conditions}
              <div>
                <div class="text-xs font-medium text-muted-foreground">Terms & Conditions</div>
                <p class="mt-1 whitespace-pre-wrap">{h.terms_and_conditions}</p>
              </div>
            {/if}
          </div>
        {/if}

        {#if h.converted_draft_id}
          <Alert.Root>
            <FilePlus2Icon class="size-4" />
            <Alert.Description class="flex items-center justify-between gap-2">
              <span>
                Converted to Invoice Draft
                {#if h.converted_document_id}(Posted to Ledger){/if}
              </span>
              <Button size="sm" variant="outline" onclick={() => goto(`/drafts/${h.converted_draft_id}`)}>
                Open Draft
                <ArrowRightIcon class="ml-1 size-3.5" />
              </Button>
            </Alert.Description>
          </Alert.Root>
        {/if}

        <!-- Actions Bar -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
          <div class="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onclick={() => downloadPdf(h.id)}>
              <FileDownIcon class="mr-1.5 size-3.5" />
              Download PDF
            </Button>
            {#if workspace.hasPermission("documents:write")}
              <Button size="sm" variant="outline" onclick={() => openEmailDialog(h)}>
                <MailIcon class="mr-1.5 size-3.5" />
                Email PDF
              </Button>
              {#if h.status === "draft"}
                <Button size="sm" variant="outline" onclick={() => openEditDialog(selectedQuotation!)}>
                  <PencilIcon class="mr-1.5 size-3.5" />
                  Edit
                </Button>
              {/if}
            {/if}
          </div>

          {#if workspace.hasPermission("documents:write")}
            <div class="flex flex-wrap gap-2">
              {#if h.status === "draft"}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busyId === h.id}
                  onclick={() => runTransition(h.id, "send", "Marked quotation as sent.")}
                >
                  <SendIcon class="mr-1.5 size-3.5" />
                  Mark Sent
                </Button>
              {/if}
              {#if h.status === "draft" || h.status === "sent"}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busyId === h.id}
                  onclick={() => runTransition(h.id, "accept", "Marked quotation as accepted.")}
                >
                  <CheckIcon class="mr-1.5 size-3.5" />
                  Accept
                </Button>
              {/if}
              {#if h.status === "sent"}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyId === h.id}
                  onclick={() => runTransition(h.id, "decline", "Marked quotation as declined.")}
                >
                  <XCircleIcon class="mr-1.5 size-3.5" />
                  Decline
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyId === h.id}
                  onclick={() => runTransition(h.id, "expire", "Marked quotation as expired.")}
                >
                  <ClockIcon class="mr-1.5 size-3.5" />
                  Expire
                </Button>
              {/if}
              {#if h.status === "draft" || h.status === "sent" || h.status === "accepted"}
                <Button
                  size="sm"
                  disabled={busyId === h.id}
                  onclick={() => convertToInvoice(h.id)}
                >
                  <FilePlus2Icon class="mr-1.5 size-3.5" />
                  Convert to Invoice Draft
                </Button>
              {/if}
            </div>
          {/if}
        </div>
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<!-- Email PDF Dialog -->
<Dialog.Root bind:open={emailOpen}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Email Quotation {emailTarget?.number ?? ""}</Dialog.Title>
      <Dialog.Description>
        Renders and attaches the Quotation PDF. Draft quotations are automatically marked as Sent.
      </Dialog.Description>
    </Dialog.Header>
    <div class="space-y-3">
      <Field.Field>
        <Field.Label>Recipient Email</Field.Label>
        <Input type="email" bind:value={emailTo} placeholder="customer@example.com" />
      </Field.Field>
      <Field.Field>
        <Field.Label>Message (optional)</Field.Label>
        <textarea
          bind:value={emailMessage}
          rows="3"
          class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="Please review the attached quotation..."
        ></textarea>
      </Field.Field>
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (emailOpen = false)}>Cancel</Button>
      <Button disabled={sendingEmail || !emailTo.trim()} onclick={sendEmail}>
        {#if sendingEmail}
          <Spinner class="mr-2 size-4" />
        {/if}
        Send Email
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
