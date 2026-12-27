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
  import AwardIcon from "@lucide/svelte/icons/award";
  import FileDownIcon from "@lucide/svelte/icons/file-down";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import MailIcon from "@lucide/svelte/icons/mail";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import ScaleIcon from "@lucide/svelte/icons/scale";
  import SendIcon from "@lucide/svelte/icons/send";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface RfqRow {
    id: string;
    rfq_number: string;
    status: string;
    title: string;
    issue_date: string;
    due_date: string | null;
    currency: string;
  }

  interface ComparisonData {
    rfq: RfqRow;
    vendors: Array<{ vendor_id: string; vendor_name: string; status: string }>;
    quotes: Array<{
      id: string;
      vendor_id: string;
      vendor_name: string;
      quote_reference: string | null;
      quote_date: string;
      currency: string;
      total_tx: string;
      status: string;
    }>;
    lines: Array<{
      rfqLineId: string;
      lineNo: number;
      description: string;
      qtyRequested: string;
      targetUnitPriceTx: string | null;
      lowestUnitPriceTx: string | null;
      fastestLeadTimeDays: number | null;
      quotes: Array<{
        quoteId: string;
        quoteLineId: string;
        vendorId: string;
        vendorName: string;
        currency: string;
        unitPriceTx: string;
        qtyOffered: string;
        lineAmountTx: string;
        leadTimeDays: number | null;
        isLowestPrice: boolean;
        isFastestLead: boolean;
        isAwarded: boolean;
        awardedQty: string;
      }>;
    }>;
  }

  interface ContactOption {
    id: string;
    name: string;
    contact_type: string;
  }

  let rfqs = $state<RfqRow[]>([]);
  let vendors = $state<ContactOption[]>([]);
  let loading = $state(true);
  let busyId = $state("");

  // Create RFQ dialog
  let createOpen = $state(false);
  let createError = $state("");
  let creating = $state(false);
  let title = $state("");
  let issueDate = $state(new Date().toISOString().slice(0, 10));
  let dueDate = $state("");
  let currency = $state("THB");
  let notes = $state("");
  let invitedVendorIds = $state<string[]>([]);
  let rfqDraftLines = $state<Array<{ description: string; qtyRequested: string; targetUnitPriceTx: string }>>([]);

  // Comparison & Award dialog
  let compareOpen = $state(false);
  let comparison = $state<ComparisonData | null>(null);
  let selectedAwardIds = $state<string[]>([]);
  let awarding = $state(false);

  // Record Vendor Quote dialog
  let quoteOpen = $state(false);
  let quoteVendorId = $state("");
  let quoteRef = $state("");
  let quoteDate = $state(new Date().toISOString().slice(0, 10));
  let quoteLines = $state<
    Array<{ rfqLineId: string; description: string; qtyOffered: string; unitPriceTx: string; leadTimeDays: string }>
  >([]);
  let savingQuote = $state(false);
  let quoteError = $state("");

  // Email RFQ PDF dialog
  let emailOpen = $state(false);
  let emailTargetRfq = $state<RfqRow | null>(null);
  let emailTo = $state("");
  let emailMsg = $state("");
  let sendingEmail = $state(false);

  function statusVariant(
    status: string,
  ): "default" | "secondary" | "outline" | "destructive" | "success" | "warning" {
    if (status === "awarded") return "success";
    if (status === "evaluating") return "warning";
    if (status === "sent") return "default";
    if (status === "cancelled") return "destructive";
    return "secondary";
  }

  async function load() {
    loading = true;
    try {
      const [rfqRes, cRes] = await Promise.all([
        apiFetch<{ items: RfqRow[] }>("/api/v1/procurement/rfqs"),
        apiFetch<{ items: ContactOption[] }>("/api/v1/contacts"),
      ]);
      rfqs = rfqRes.items;
      vendors = cRes.items.filter((c) => c.contact_type === "vendor" || c.contact_type === "both");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  function openCreate() {
    createError = "";
    title = "";
    issueDate = new Date().toISOString().slice(0, 10);
    dueDate = "";
    currency = workspace.activeEntity?.functionalCurrency ?? "THB";
    notes = "";
    invitedVendorIds = vendors.slice(0, 2).map((v) => v.id);
    rfqDraftLines = [{ description: "", qtyRequested: "1", targetUnitPriceTx: "" }];
    createOpen = true;
  }

  function toggleInvite(id: string) {
    if (invitedVendorIds.includes(id)) {
      invitedVendorIds = invitedVendorIds.filter((v) => v !== id);
    } else {
      invitedVendorIds = [...invitedVendorIds, id];
    }
  }

  async function handleCreateRfq(e: SubmitEvent) {
    e.preventDefault();
    if (creating) return;
    if (invitedVendorIds.length === 0) {
      createError = "Select at least one vendor to invite.";
      return;
    }
    createError = "";
    creating = true;
    try {
      const res = await apiFetch<{ rfqNumber: string }>("/api/v1/procurement/rfqs", {
        method: "POST",
        body: JSON.stringify({
          title: title.trim(),
          issueDate,
          ...(dueDate.trim() ? { dueDate: dueDate.trim() } : {}),
          currency: currency.trim().toUpperCase(),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          vendorIds: invitedVendorIds,
          lines: rfqDraftLines.map((l) => ({
            description: l.description.trim(),
            qtyRequested: l.qtyRequested.trim(),
            ...(l.targetUnitPriceTx.trim() ? { targetUnitPriceTx: l.targetUnitPriceTx.trim() } : {}),
          })),
        }),
      });
      toast.success(`Created ${res.rfqNumber}`);
      createOpen = false;
      await load();
    } catch (err) {
      createError = err instanceof Error ? err.message : "Failed to create RFQ.";
    } finally {
      creating = false;
    }
  }

  function openEmailDialog(rfq: RfqRow) {
    emailTargetRfq = rfq;
    emailTo = "";
    emailMsg = "";
    emailOpen = true;
  }

  async function handleSendEmail(e: SubmitEvent) {
    e.preventDefault();
    if (!emailTargetRfq || !emailTo.trim() || sendingEmail) return;
    sendingEmail = true;
    try {
      const res = await apiFetch<{
        rfqNumber: string;
        delivery: { status: "sent" | "skipped" | "failed"; error?: string };
      }>(`/api/v1/procurement/rfqs/${emailTargetRfq.id}/email`, {
        method: "POST",
        body: JSON.stringify({
          to: emailTo.trim(),
          ...(emailMsg.trim() ? { message: emailMsg.trim() } : {}),
        }),
      });
      if (res.delivery.status === "sent") {
        toast.success(`Emailed ${res.rfqNumber} PDF to ${emailTo.trim()}.`);
        emailOpen = false;
        await load();
      } else if (res.delivery.status === "skipped") {
        toast.info("Email provider is 'none'. Configure SMTP/Resend or download the RFQ PDF directly.");
        emailOpen = false;
      } else {
        toast.error(`Email failed: ${res.delivery.error ?? "provider error"}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send RFQ email.");
    } finally {
      sendingEmail = false;
    }
  }

  async function markSent(rfqId: string) {
    busyId = rfqId;
    try {
      await apiFetch(`/api/v1/procurement/rfqs/${rfqId}/send`, { method: "POST" });
      toast.success("RFQ marked as sent.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed.");
    } finally {
      busyId = "";
    }
  }

  async function openComparison(rfqId: string) {
    try {
      const data = await apiFetch<ComparisonData>(`/api/v1/procurement/rfqs/${rfqId}/comparison`);
      comparison = data;
      // Pre-select lowest-price quote per line
      selectedAwardIds = data.lines
        .map((l) => l.quotes.find((q) => q.isLowestPrice)?.quoteLineId)
        .filter((x): x is string => Boolean(x));
      compareOpen = true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load quote comparison.");
    }
  }

  function openQuoteEntry() {
    if (!comparison) return;
    quoteError = "";
    quoteVendorId = comparison.vendors[0]?.vendor_id ?? vendors[0]?.id ?? "";
    quoteRef = "";
    quoteDate = new Date().toISOString().slice(0, 10);
    quoteLines = comparison.lines.map((l) => ({
      rfqLineId: l.rfqLineId,
      description: l.description,
      qtyOffered: l.qtyRequested,
      unitPriceTx: l.targetUnitPriceTx ?? "0.00",
      leadTimeDays: "7",
    }));
    quoteOpen = true;
  }

  async function handleSaveQuote(e: SubmitEvent) {
    e.preventDefault();
    if (!comparison || savingQuote) return;
    quoteError = "";
    savingQuote = true;
    try {
      await apiFetch(`/api/v1/procurement/rfqs/${comparison.rfq.id}/quotes`, {
        method: "POST",
        body: JSON.stringify({
          vendorId: quoteVendorId,
          ...(quoteRef.trim() ? { quoteReference: quoteRef.trim() } : {}),
          quoteDate,
          currency: comparison.rfq.currency,
          lines: quoteLines.map((ql) => ({
            rfqLineId: ql.rfqLineId,
            qtyOffered: ql.qtyOffered.trim(),
            unitPriceTx: ql.unitPriceTx.trim(),
            ...(ql.leadTimeDays.trim() ? { leadTimeDays: Number(ql.leadTimeDays) } : {}),
          })),
        }),
      });
      toast.success("Vendor quote recorded.");
      quoteOpen = false;
      await openComparison(comparison.rfq.id);
      await load();
    } catch (err) {
      quoteError = err instanceof Error ? err.message : "Failed to record quote.";
    } finally {
      savingQuote = false;
    }
  }

  function toggleAward(quoteLineId: string) {
    if (selectedAwardIds.includes(quoteLineId)) {
      selectedAwardIds = selectedAwardIds.filter((id) => id !== quoteLineId);
    } else {
      selectedAwardIds = [...selectedAwardIds, quoteLineId];
    }
  }

  async function handleAward() {
    if (!comparison || selectedAwardIds.length === 0 || awarding) return;
    awarding = true;
    try {
      const res = await apiFetch<{
        purchaseOrders: Array<{ poNumber: string }>;
      }>(`/api/v1/procurement/rfqs/${comparison.rfq.id}/award`, {
        method: "POST",
        body: JSON.stringify({
          orderDate: new Date().toISOString().slice(0, 10),
          awards: selectedAwardIds.map((quoteLineId) => ({ quoteLineId })),
        }),
      });
      const poNums = res.purchaseOrders.map((p) => p.poNumber).join(", ");
      toast.success(`Awarded RFQ and generated draft PO(s): ${poNums}`);
      compareOpen = false;
      await goto("/procurement/purchase-orders");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to award RFQ.");
    } finally {
      awarding = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.rfqs} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.rfqs}</h1>
      <p class="text-muted-foreground text-sm">
        Issue Requests for Quotation, capture vendor quotes, compare prices & lead times side-by-side, and award draft POs.
      </p>
    </div>

    <Button size="sm" onclick={openCreate}>
      <PlusIcon data-icon="inline-start" />
      New RFQ
    </Button>
  </div>

  <Card.Root>
    <Card.Content class="pt-6">
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if rfqs.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <FileSpreadsheetIcon />
            </Empty.Media>
            <Empty.Title>No RFQs yet</Empty.Title>
            <Empty.Description>
              Create an RFQ directly or convert an approved Purchase Requisition to gather competing vendor quotes.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40">
                <Table.Head>RFQ Number</Table.Head>
                <Table.Head>Title</Table.Head>
                <Table.Head>Issue Date</Table.Head>
                <Table.Head>Due Date</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each rfqs as rfq (rfq.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric font-medium">{rfq.rfq_number}</Table.Cell>
                  <Table.Cell>{rfq.title}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{rfq.issue_date}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{rfq.due_date ?? "—"}</Table.Cell>
                  <Table.Cell>
                    <Badge variant={statusVariant(rfq.status)}>{rfq.status}</Badge>
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex flex-wrap justify-end gap-1">
                      {#if rfq.status === "draft"}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyId === rfq.id}
                          onclick={() => markSent(rfq.id)}
                        >
                          <SendIcon data-icon="inline-start" />
                          Mark Sent
                        </Button>
                      {/if}
                      <Button size="xs" variant="default" onclick={() => openComparison(rfq.id)}>
                        <ScaleIcon data-icon="inline-start" />
                        Quotes & Compare
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        href={`/api/v1/procurement/rfqs/${rfq.id}/pdf`}
                        target="_blank"
                      >
                        <FileDownIcon data-icon="inline-start" />
                        PDF
                      </Button>
                      <Button size="xs" variant="ghost" onclick={() => openEmailDialog(rfq)}>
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

  <!-- Create RFQ Dialog -->
  <Dialog.Root open={createOpen} onOpenChange={(next) => { if (!next) createOpen = false; }}>
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <Dialog.Header>
        <Dialog.Title>New Request for Quotation (RFQ)</Dialog.Title>
        <Dialog.Description>
          Invite multiple vendors to bid on one or more requested items.
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleCreateRfq}>
        {#if createError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Failed to create RFQ</Alert.Title>
            <Alert.Description>{createError}</Alert.Description>
          </Alert.Root>
        {/if}

        <Field.Field>
          <Field.FieldLabel for="rfq-title">RFQ Subject / Title</Field.FieldLabel>
          <Input id="rfq-title" bind:value={title} required placeholder="Q1 Office Supplies Tender" />
        </Field.Field>

        <div class="grid gap-3 sm:grid-cols-3">
          <Field.Field>
            <Field.FieldLabel for="rfq-issue">Issue Date</Field.FieldLabel>
            <Input id="rfq-issue" type="date" bind:value={issueDate} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="rfq-due">Response Due Date</Field.FieldLabel>
            <Input id="rfq-due" type="date" bind:value={dueDate} />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="rfq-ccy">Currency</Field.FieldLabel>
            <Input id="rfq-ccy" maxlength={3} class="font-numeric uppercase" bind:value={currency} required />
          </Field.Field>
        </div>

        <div class="flex flex-col gap-1.5">
          <span class="text-xs font-medium">Invited Vendors</span>
          <div class="flex flex-wrap gap-1.5">
            {#each vendors as v (v.id)}
              <Button
                type="button"
                size="xs"
                variant={invitedVendorIds.includes(v.id) ? "default" : "outline"}
                onclick={() => toggleInvite(v.id)}
              >
                {v.name}
              </Button>
            {/each}
          </div>
        </div>

        <Separator />

        <div class="flex items-center justify-between">
          <span class="text-sm font-medium">Requested Items</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onclick={() => (rfqDraftLines = [...rfqDraftLines, { description: "", qtyRequested: "1", targetUnitPriceTx: "" }])}
          >
            <PlusIcon data-icon="inline-start" />
            Add Line
          </Button>
        </div>

        {#each rfqDraftLines as l, i (i)}
          <div class="grid items-center gap-2 sm:grid-cols-12">
            <Input class="h-8 text-xs sm:col-span-6" placeholder="Description" bind:value={l.description} required />
            <Input class="font-numeric h-8 text-xs sm:col-span-2" placeholder="Qty" bind:value={l.qtyRequested} required />
            <Input class="font-numeric h-8 text-xs sm:col-span-3" placeholder="Target Price" bind:value={l.targetUnitPriceTx} />
            <div class="flex justify-end sm:col-span-1">
              {#if rfqDraftLines.length > 1}
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  onclick={() => (rfqDraftLines = rfqDraftLines.filter((_, idx) => idx !== i))}
                >
                  <Trash2Icon class="size-3.5" />
                </Button>
              {/if}
            </div>
          </div>
        {/each}

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (createOpen = false)}>Cancel</Button>
          <Button type="submit" disabled={creating}>
            {#if creating}
              <Spinner data-icon="inline-start" />
              Creating…
            {:else}
              Create RFQ
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Quote Comparison & Split Award Dialog -->
  <Dialog.Root open={compareOpen} onOpenChange={(next) => { if (!next) compareOpen = false; }}>
    <Dialog.Content class="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
      {#if comparison}
        <Dialog.Header>
          <Dialog.Title class="flex items-center justify-between gap-2">
            <span>{comparison.rfq.rfq_number} · {comparison.rfq.title}</span>
            <Badge variant={statusVariant(comparison.rfq.status)}>{comparison.rfq.status}</Badge>
          </Dialog.Title>
          <Dialog.Description>
            Compare vendor quotes per line and select winning quote lines to split-award into draft Purchase Orders.
          </Dialog.Description>
        </Dialog.Header>

        <div class="flex flex-col gap-4">
          <div class="flex items-center justify-between">
            <span class="text-muted-foreground text-xs">
              {comparison.vendors.length} vendor(s) invited · {comparison.quotes.length} quote(s) received
            </span>
            <Button size="xs" variant="outline" onclick={openQuoteEntry}>
              <PlusIcon data-icon="inline-start" />
              Record Vendor Quote
            </Button>
          </div>

          {#each comparison.lines as line (line.rfqLineId)}
            <div class="rounded-lg border p-3">
              <div class="mb-2 flex items-center justify-between">
                <div class="text-sm font-medium">
                  #{line.lineNo} · {line.description}
                  <span class="text-muted-foreground font-numeric ml-2 text-xs">
                    Qty {line.qtyRequested}
                  </span>
                </div>
                {#if line.lowestUnitPriceTx}
                  <Badge variant="success" class="font-numeric text-[10px]">
                    Lowest: {comparison.rfq.currency} {formatMoneyDisplay(line.lowestUnitPriceTx)}
                  </Badge>
                {/if}
              </div>

              {#if line.quotes.length === 0}
                <p class="text-muted-foreground text-xs">No quotes recorded for this line yet.</p>
              {:else}
                <div class="flex flex-col gap-1.5">
                  {#each line.quotes as q (q.quoteLineId)}
                    <label class="bg-muted/30 flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-xs">
                      <div class="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedAwardIds.includes(q.quoteLineId)}
                          onchange={() => toggleAward(q.quoteLineId)}
                        />
                        <span class="font-medium">{q.vendorName}</span>
                        {#if q.isLowestPrice}
                          <Badge variant="success" class="text-[10px]">Lowest Price</Badge>
                        {/if}
                        {#if q.isFastestLead}
                          <Badge variant="outline" class="text-[10px]">Fastest Lead</Badge>
                        {/if}
                        {#if q.isAwarded}
                          <Badge variant="default" class="text-[10px]">Awarded</Badge>
                        {/if}
                      </div>
                      <div class="font-numeric flex items-center gap-3">
                        <span>{q.currency} {formatMoneyDisplay(q.unitPriceTx)} × {q.qtyOffered}</span>
                        <strong>{q.currency} {formatMoneyDisplay(q.lineAmountTx)}</strong>
                        {#if q.leadTimeDays !== null}
                          <span class="text-muted-foreground">{q.leadTimeDays}d</span>
                        {/if}
                      </div>
                    </label>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}

          <Dialog.Footer>
            <Button variant="outline" onclick={() => (compareOpen = false)}>Close</Button>
            <Button
              disabled={selectedAwardIds.length === 0 || awarding}
              onclick={handleAward}
            >
              {#if awarding}
                <Spinner data-icon="inline-start" />
                Awarding…
              {:else}
                <AwardIcon data-icon="inline-start" />
                Award Selected ({selectedAwardIds.length}) & Generate PO(s)
              {/if}
            </Button>
          </Dialog.Footer>
        </div>
      {/if}
    </Dialog.Content>
  </Dialog.Root>

  <!-- Record Vendor Quote Dialog -->
  <Dialog.Root open={quoteOpen} onOpenChange={(next) => { if (!next) quoteOpen = false; }}>
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <Dialog.Header>
        <Dialog.Title>Record Vendor Quote</Dialog.Title>
        <Dialog.Description>
          Enter unit prices, offered quantities, and delivery lead times from a vendor's quotation.
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSaveQuote}>
        {#if quoteError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Failed to save quote</Alert.Title>
            <Alert.Description>{quoteError}</Alert.Description>
          </Alert.Root>
        {/if}

        <div class="grid gap-3 sm:grid-cols-3">
          <Field.Field>
            <Field.FieldLabel for="q-vendor">Vendor</Field.FieldLabel>
            <Select.Root type="single" value={quoteVendorId} onValueChange={(v) => (quoteVendorId = v)}>
              <Select.Trigger id="q-vendor" class="w-full">
                {vendors.find((v) => v.id === quoteVendorId)?.name ?? "Select vendor"}
              </Select.Trigger>
              <Select.Content class="max-h-48">
                {#each vendors as v (v.id)}
                  <Select.Item value={v.id} label={v.name}>{v.name}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="q-ref">Quote Ref #</Field.FieldLabel>
            <Input id="q-ref" bind:value={quoteRef} placeholder="QT-2026-001" />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="q-date">Quote Date</Field.FieldLabel>
            <Input id="q-date" type="date" bind:value={quoteDate} required />
          </Field.Field>
        </div>

        <div class="flex flex-col gap-2">
          {#each quoteLines as ql (ql.rfqLineId)}
            <div class="bg-muted/30 grid items-center gap-2 rounded-lg border p-2.5 sm:grid-cols-12">
              <div class="text-xs font-medium sm:col-span-5">{ql.description}</div>
              <div class="sm:col-span-2">
                <label class="text-muted-foreground block text-[10px]">Qty</label>
                <Input class="font-numeric h-8 text-xs" bind:value={ql.qtyOffered} required />
              </div>
              <div class="sm:col-span-3">
                <label class="text-muted-foreground block text-[10px]">Unit Price</label>
                <Input class="font-numeric h-8 text-xs" bind:value={ql.unitPriceTx} required />
              </div>
              <div class="sm:col-span-2">
                <label class="text-muted-foreground block text-[10px]">Lead (d)</label>
                <Input class="font-numeric h-8 text-xs" type="number" min="0" bind:value={ql.leadTimeDays} />
              </div>
            </div>
          {/each}
        </div>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (quoteOpen = false)}>Cancel</Button>
          <Button type="submit" disabled={savingQuote}>
            {#if savingQuote}
              <Spinner data-icon="inline-start" />
              Saving…
            {:else}
              Save Quote
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Email RFQ PDF Dialog -->
  <Dialog.Root open={emailOpen} onOpenChange={(next) => { if (!next) emailOpen = false; }}>
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>Email {emailTargetRfq?.rfq_number ?? "RFQ"}</Dialog.Title>
        <Dialog.Description>
          Sends the bilingual Typst RFQ PDF attachment to a vendor email address.
        </Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleSendEmail}>
        <Field.Field>
          <Field.FieldLabel for="rfq-email-to">Vendor Email</Field.FieldLabel>
          <Input id="rfq-email-to" type="email" bind:value={emailTo} required placeholder="sales@vendor.com" />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="rfq-email-msg">Message (Optional)</Field.FieldLabel>
          <Input id="rfq-email-msg" bind:value={emailMsg} placeholder="Please reply with unit prices and lead times." />
        </Field.Field>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (emailOpen = false)}>Cancel</Button>
          <Button type="submit" disabled={sendingEmail || !emailTo.trim()}>
            {#if sendingEmail}
              <Spinner data-icon="inline-start" />
              Sending…
            {:else}
              <MailIcon data-icon="inline-start" />
              Send RFQ PDF
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
