<script lang="ts">
  import { goto } from "$app/navigation";
  import { apiDownload, apiFetch } from "#lib/api/client.ts";
  import EmailPdfDialog from "$lib/components/EmailPdfDialog.svelte";
  import QuotationDetailDialog from "$lib/components/quotations/QuotationDetailDialog.svelte";
  import QuotationFormDialog from "$lib/components/quotations/QuotationFormDialog.svelte";
  import {
    type QuotationAccountOption,
    type QuotationContactOption,
    type QuotationDetail,
    type QuotationItemOption,
    type QuotationListRow,
    type QuotationSavePayload,
    quotationStatusLabel,
    quotationStatusVariant,
  } from "$lib/components/quotations/types.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
  import * as Empty from "$lib/components/ui/empty";
  import { Input } from "$lib/components/ui/input";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import CheckIcon from "@lucide/svelte/icons/check";
  import EyeIcon from "@lucide/svelte/icons/eye";
  import FileBadge2Icon from "@lucide/svelte/icons/file-badge-2";
  import FileDownIcon from "@lucide/svelte/icons/file-down";
  import FilePlus2Icon from "@lucide/svelte/icons/file-plus-2";
  import MailIcon from "@lucide/svelte/icons/mail";
  import MoreHorizontalIcon from "@lucide/svelte/icons/more-horizontal";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import SearchIcon from "@lucide/svelte/icons/search";
  import SendIcon from "@lucide/svelte/icons/send";
  import SparklesIcon from "@lucide/svelte/icons/sparkles";
  import XIcon from "@lucide/svelte/icons/x";
  import { toast } from "svelte-sonner";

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
  let customers = $state<QuotationContactOption[]>([]);
  let items = $state<QuotationItemOption[]>([]);
  let accounts = $state<QuotationAccountOption[]>([]);
  let loading = $state(true);
  let search = $state("");
  let statusFilter = $state<string>("all");
  let busyId = $state("");

  // Modal state
  let formOpen = $state(false);
  let editingQuotation = $state<QuotationDetail | null>(null);
  let formError = $state("");
  let submitting = $state(false);

  let detailOpen = $state(false);
  let selectedQuotation = $state<QuotationDetail | null>(null);
  let loadingDetail = $state(false);

  let emailOpen = $state(false);
  let emailTarget = $state<{ id: string; number: string } | null>(null);
  let emailTo = $state("");
  let emailMessage = $state("");
  let sendingEmail = $state(false);

  const canWrite = $derived(workspace.hasPermission("documents:write"));
  const defaultCurrency = $derived(workspace.activeEntity?.functionalCurrency ?? "THB");

  const filteredQuotations = $derived(
    quotations.filter((q) => {
      if (statusFilter !== "all" && q.status !== statusFilter) return false;
      const needle = search.trim().toLowerCase();
      if (!needle) return true;
      return (
        q.quotation_number.toLowerCase().includes(needle) ||
        q.customer_name.toLowerCase().includes(needle) ||
        (q.customer_name_local ?? "").toLowerCase().includes(needle) ||
        (q.reference ?? "").toLowerCase().includes(needle)
      );
    }),
  );

  const summary = $derived.by(() => {
    let draftCount = 0;
    let sentCount = 0;
    let acceptedOrConvertedCount = 0;
    let openValue = 0;
    for (const q of quotations) {
      if (q.status === "draft") {
        draftCount += 1;
        openValue += Number.parseFloat(q.grand_total_tx) || 0;
      } else if (q.status === "sent") {
        sentCount += 1;
        openValue += Number.parseFloat(q.grand_total_tx) || 0;
      } else if (q.status === "accepted" || q.status === "converted") {
        acceptedOrConvertedCount += 1;
      }
    }
    return {
      total: quotations.length,
      draftCount,
      sentCount,
      acceptedOrConvertedCount,
      openValue: openValue.toFixed(2),
    };
  });

  async function loadAll() {
    if (!workspace.selectedEntityId) return;
    loading = true;
    try {
      const [qRes, cRes, iRes, aRes] = await Promise.all([
        apiFetch<{ quotations: QuotationListRow[] }>("/api/v1/quotations"),
        apiFetch<{ items: QuotationContactOption[] }>("/api/v1/contacts").catch(() => ({
          items: [],
        })),
        apiFetch<{ items: QuotationItemOption[] }>("/api/v1/items").catch(() => ({ items: [] })),
        apiFetch<{ items: QuotationAccountOption[] }>("/api/v1/ledger/accounts").catch(() => ({
          items: [],
        })),
      ]);
      quotations = qRes.quotations ?? [];
      customers = (cRes.items ?? []).filter(
        (c) => c.contact_type === "customer" || c.contact_type === "both",
      );
      items = iRes.items ?? [];
      accounts = aRes.items ?? [];
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load quotations.");
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (workspace.selectedEntityId) {
      void loadAll();
    }
  });

  function openCreateDialog() {
    editingQuotation = null;
    formError = "";
    formOpen = true;
  }

  function openEditDialog(detail: QuotationDetail) {
    detailOpen = false;
    editingQuotation = detail;
    formError = "";
    formOpen = true;
  }

  async function handleSaveQuotation(payload: QuotationSavePayload) {
    formError = "";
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
      if (
        selectedQuotation &&
        editingQuotation &&
        selectedQuotation.header.id === editingQuotation.header.id
      ) {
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
    selectedQuotation = null;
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

  async function openEditById(id: string) {
    try {
      const res = await apiFetch<{ quotation: QuotationDetail }>(`/api/v1/quotations/${id}`);
      openEditDialog(res.quotation);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load quotation for editing.");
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
      toast.error(err instanceof Error ? err.message : "Action failed.");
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

  async function downloadPdf(id: string, quotationNumber?: string) {
    if (!workspace.selectedEntityId) return;
    try {
      const filename = await apiDownload(
        `/api/v1/quotations/${id}/pdf`,
        `${quotationNumber ?? "quotation"}.pdf`,
        { entityId: workspace.selectedEntityId },
      );
      toast.success(`${workspace.t.toasts.downloadedPrefix} ${filename}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not render quotation PDF.");
    }
  }

  function openEmailDialog(q: {
    id: string;
    quotation_number: string;
    customer_email?: string | null;
  }) {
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
</script>

<svelte:head>
  <title>{workspace.t.nav.quotations} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <!-- Header -->
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.quotations}</h1>
      <p class="text-sm text-muted-foreground">
        Create customer quotations, export or email Typst PDFs, and convert accepted quotes into
        Approval Inbox invoice drafts.
      </p>
    </div>
    {#if canWrite}
      <Button size="sm" onclick={openCreateDialog}>
        <PlusIcon data-icon="inline-start" />
        New Quotation
      </Button>
    {/if}
  </div>

  <!-- Compact Summary Strip (clickable filters) -->
  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    <button
      type="button"
      class="bg-card hover:bg-muted/40 focus-visible:ring-ring rounded-xl border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none {statusFilter === 'all' ? 'border-foreground/25 bg-muted/20' : ''}"
      onclick={() => (statusFilter = "all")}
    >
      <div class="text-xs font-medium text-muted-foreground">Total Quotations</div>
      <div class="font-numeric mt-1 text-2xl font-semibold tracking-tight">{summary.total}</div>
    </button>

    <button
      type="button"
      class="bg-card hover:bg-muted/40 focus-visible:ring-ring rounded-xl border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none {statusFilter === 'draft' ? 'border-foreground/25 bg-muted/20' : ''}"
      onclick={() => (statusFilter = statusFilter === "draft" ? "all" : "draft")}
    >
      <div class="text-xs font-medium text-muted-foreground">Drafts</div>
      <div class="font-numeric mt-1 text-2xl font-semibold tracking-tight">{summary.draftCount}</div>
    </button>

    <button
      type="button"
      class="bg-card hover:bg-muted/40 focus-visible:ring-ring rounded-xl border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none {statusFilter === 'sent' ? 'border-foreground/25 bg-muted/20' : ''}"
      onclick={() => (statusFilter = statusFilter === "sent" ? "all" : "sent")}
    >
      <div class="text-xs font-medium text-muted-foreground">Sent / Open Pipeline</div>
      <div class="mt-1 flex items-baseline justify-between gap-2">
        <span class="font-numeric text-2xl font-semibold tracking-tight">{summary.sentCount}</span>
        <span class="font-numeric text-xs text-muted-foreground">
          {defaultCurrency} {formatMoneyDisplay(summary.openValue)}
        </span>
      </div>
    </button>

    <button
      type="button"
      class="bg-card hover:bg-muted/40 focus-visible:ring-ring rounded-xl border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none {statusFilter === 'accepted' ? 'border-foreground/25 bg-muted/20' : ''}"
      onclick={() => (statusFilter = statusFilter === "accepted" ? "all" : "accepted")}
    >
      <div class="text-xs font-medium text-muted-foreground">Accepted & Converted</div>
      <div class="font-numeric mt-1 text-2xl font-semibold tracking-tight">
        {summary.acceptedOrConvertedCount}
      </div>
    </button>
  </div>

  <!-- Filter Toolbar -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
      {#each STATUS_FILTERS as s (s)}
        <Button
          size="sm"
          variant={statusFilter === s ? "default" : "outline"}
          class="h-8 rounded-full px-3 text-xs"
          onclick={() => (statusFilter = s)}
        >
          {s === "all" ? "All" : quotationStatusLabel(s)}
        </Button>
      {/each}
    </div>

    <div class="relative w-full sm:w-72">
      <SearchIcon
        class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        bind:value={search}
        placeholder="Search number, customer, ref…"
        class="h-9 pr-8 pl-8"
        aria-label="Search quotations"
      />
      {#if search}
        <button
          type="button"
          class="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
          aria-label="Clear search"
          onclick={() => (search = "")}
        >
          <XIcon class="size-3.5" />
        </button>
      {/if}
    </div>
  </div>

  <!-- Table Card -->
  <Card.Root class="overflow-hidden">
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
              <Empty.Title>
                {quotations.length === 0 ? "No quotations yet" : "No matching quotations"}
              </Empty.Title>
              <Empty.Description>
                {#if quotations.length === 0}
                  Create a sales quotation manually or draft one via MCP using the
                  <code class="rounded bg-muted px-1 py-0.5 text-xs">draft_quotation</code> tool.
                {:else}
                  Try clearing your search query or switching the status filter.
                {/if}
              </Empty.Description>
            </Empty.Header>
            <Empty.Content>
              {#if quotations.length === 0 && canWrite}
                <Button size="sm" onclick={openCreateDialog}>
                  <PlusIcon data-icon="inline-start" />
                  New Quotation
                </Button>
              {:else if quotations.length > 0}
                <Button
                  size="sm"
                  variant="outline"
                  onclick={() => {
                    statusFilter = "all";
                    search = "";
                  }}
                >
                  Reset Filters
                </Button>
              {/if}
            </Empty.Content>
          </Empty.Root>
        </div>
      {:else}
        <div class="overflow-x-auto">
          <Table.Root>
            <Table.Header>
              <Table.Row>
                <Table.Head>Number</Table.Head>
                <Table.Head>Customer</Table.Head>
                <Table.Head class="whitespace-nowrap">Issue Date</Table.Head>
                <Table.Head class="whitespace-nowrap">Valid Until</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="text-right whitespace-nowrap">Grand Total</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredQuotations as q (q.id)}
                <Table.Row
                  class="cursor-pointer transition-colors hover:bg-muted/40"
                  onclick={() => openDetail(q.id)}
                >
                  <Table.Cell class="font-medium">
                    <div class="flex items-center gap-1.5">
                      <span class="font-numeric">{q.quotation_number}</span>
                      {#if q.created_by_actor.startsWith("agent_mcp:")}
                        <Badge variant="secondary" class="gap-1 text-[10px]">
                          <SparklesIcon class="size-3" />
                          MCP
                        </Badge>
                      {/if}
                    </div>
                    {#if q.reference}
                      <div class="text-xs text-muted-foreground">Ref: {q.reference}</div>
                    {/if}
                  </Table.Cell>

                  <Table.Cell>
                    <div class="font-medium text-foreground">{q.customer_name}</div>
                    {#if q.customer_name_local && q.customer_name_local !== q.customer_name}
                      <div class="text-xs text-muted-foreground">{q.customer_name_local}</div>
                    {/if}
                  </Table.Cell>

                  <Table.Cell class="font-numeric whitespace-nowrap text-muted-foreground">
                    {q.issue_date}
                  </Table.Cell>

                  <Table.Cell class="font-numeric whitespace-nowrap text-muted-foreground">
                    {q.valid_until ?? "—"}
                  </Table.Cell>

                  <Table.Cell>
                    <Badge variant={quotationStatusVariant(q.status)}>
                      {quotationStatusLabel(q.status)}
                    </Badge>
                  </Table.Cell>

                  <Table.Cell class="font-numeric text-right font-medium whitespace-nowrap">
                    {q.currency} {formatMoneyDisplay(q.grand_total_tx)}
                  </Table.Cell>

                  <Table.Cell class="text-right" onclick={(e) => e.stopPropagation()}>
                    <div class="flex items-center justify-end gap-1">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Download PDF"
                        aria-label={`Download PDF for ${q.quotation_number}`}
                        onclick={() => downloadPdf(q.id, q.quotation_number)}
                      >
                        <FileDownIcon class="size-4" />
                      </Button>

                      {#if q.converted_draft_id}
                        <Button
                          size="sm"
                          variant="outline"
                          onclick={() => goto(`/drafts/${q.converted_draft_id}`)}
                        >
                          Draft
                          <ArrowRightIcon data-icon="inline-end" />
                        </Button>
                      {:else if canWrite && (q.status === "draft" || q.status === "sent" || q.status === "accepted")}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyId === q.id}
                          onclick={() => convertToInvoice(q.id)}
                        >
                          <FilePlus2Icon data-icon="inline-start" />
                          Invoice
                        </Button>
                      {/if}

                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          {#snippet child({ props })}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`More actions for ${q.quotation_number}`}
                              {...props}
                            >
                              <MoreHorizontalIcon class="size-4" />
                            </Button>
                          {/snippet}
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item onclick={() => openDetail(q.id)}>
                            <EyeIcon class="size-4" />
                            View Details
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            onclick={() => downloadPdf(q.id, q.quotation_number)}
                          >
                            <FileDownIcon class="size-4" />
                            Download PDF
                          </DropdownMenu.Item>
                          {#if canWrite}
                            <DropdownMenu.Item onclick={() => openEmailDialog(q)}>
                              <MailIcon class="size-4" />
                              Email PDF
                            </DropdownMenu.Item>
                            {#if q.status === "draft"}
                              <DropdownMenu.Item onclick={() => openEditById(q.id)}>
                                <PencilIcon class="size-4" />
                                Edit Draft
                              </DropdownMenu.Item>
                              <DropdownMenu.Separator />
                              <DropdownMenu.Item
                                onclick={() =>
                                  runTransition(q.id, "send", "Marked quotation as sent.")}
                              >
                                <SendIcon class="size-4" />
                                Mark Sent
                              </DropdownMenu.Item>
                            {/if}
                            {#if q.status === "draft" || q.status === "sent"}
                              <DropdownMenu.Item
                                onclick={() =>
                                  runTransition(q.id, "accept", "Marked quotation as accepted.")}
                              >
                                <CheckIcon class="size-4" />
                                Mark Accepted
                              </DropdownMenu.Item>
                            {/if}
                          {/if}
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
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
</div>

<!-- Extracted Reusable Modals -->
<QuotationFormDialog
  bind:open={formOpen}
  {editingQuotation}
  {customers}
  {items}
  {accounts}
  {defaultCurrency}
  {submitting}
  error={formError}
  onSubmit={handleSaveQuotation}
/>

<QuotationDetailDialog
  bind:open={detailOpen}
  loading={loadingDetail}
  quotation={selectedQuotation}
  {canWrite}
  busy={busyId === selectedQuotation?.header.id}
  onDownloadPdf={downloadPdf}
  onEmail={openEmailDialog}
  onEdit={openEditDialog}
  onTransition={runTransition}
  onConvertToInvoice={convertToInvoice}
  onOpenDraft={(draftId) => goto(`/drafts/${draftId}`)}
/>

<EmailPdfDialog
  bind:open={emailOpen}
  bind:to={emailTo}
  bind:message={emailMessage}
  title={`Email Quotation ${emailTarget?.number ?? ""}`}
  description="Renders and attaches the Quotation PDF. Draft quotations are automatically marked as Sent."
  recipientLabel="Recipient Email"
  recipientPlaceholder="customer@example.com"
  messagePlaceholder="Please review the attached quotation..."
  submitLabel="Send Email"
  sending={sendingEmail}
  onSubmit={sendEmail}
/>
