<script lang="ts">
  import ModalShell from "$lib/components/ModalShell.svelte";
  import {
    type QuotationDetail,
    quotationStatusLabel,
    quotationStatusVariant,
  } from "$lib/components/quotations/types.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import CheckIcon from "@lucide/svelte/icons/check";
  import ClockIcon from "@lucide/svelte/icons/clock";
  import FileDownIcon from "@lucide/svelte/icons/file-down";
  import FilePlus2Icon from "@lucide/svelte/icons/file-plus-2";
  import MailIcon from "@lucide/svelte/icons/mail";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import SendIcon from "@lucide/svelte/icons/send";
  import SparklesIcon from "@lucide/svelte/icons/sparkles";
  import XCircleIcon from "@lucide/svelte/icons/x-circle";

  interface Props {
    open?: boolean;
    loading?: boolean;
    quotation: QuotationDetail | null;
    canWrite?: boolean;
    busy?: boolean;
    onDownloadPdf: (id: string, quotationNumber: string) => void;
    onEmail: (q: QuotationDetail["header"]) => void;
    onEdit: (q: QuotationDetail) => void;
    onTransition: (
      id: string,
      action: "send" | "accept" | "decline" | "expire" | "cancel",
      label: string,
    ) => void;
    onConvertToInvoice: (id: string) => void;
    onOpenDraft: (draftId: string) => void;
  }

  let {
    open = $bindable(false),
    loading = false,
    quotation,
    canWrite = false,
    busy = false,
    onDownloadPdf,
    onEmail,
    onEdit,
    onTransition,
    onConvertToInvoice,
    onOpenDraft,
  }: Props = $props();

  const header = $derived(quotation?.header ?? null);
</script>

<ModalShell
  bind:open
  title={header ? header.quotation_number : "Quotation Detail"}
  description={header
    ? `${header.customer_name} · Issued ${header.issue_date}${header.valid_until ? ` · Valid until ${header.valid_until}` : ""}`
    : "Loading quotation details..."}
  size="3xl"
  footerClass="sm:justify-between"
>
  {#snippet headerBadges()}
    {#if header}
      <Badge variant={quotationStatusVariant(header.status)}>
        {quotationStatusLabel(header.status)}
      </Badge>
      {#if header.created_by_actor.startsWith("agent_mcp:")}
        <Badge variant="secondary" class="gap-1">
          <SparklesIcon class="size-3" />
          Drafted by MCP
        </Badge>
      {/if}
    {/if}
  {/snippet}

  {#if loading || !quotation || !header}
    <div class="space-y-4">
      <div class="grid gap-3 sm:grid-cols-4">
        <Skeleton class="h-14 w-full" />
        <Skeleton class="h-14 w-full" />
        <Skeleton class="h-14 w-full" />
        <Skeleton class="h-14 w-full" />
      </div>
      <Skeleton class="h-40 w-full" />
      <div class="flex justify-end">
        <Skeleton class="h-24 w-64" />
      </div>
    </div>
  {:else}
    <div class="space-y-5">
      <!-- Metadata Strip -->
      <dl class="bg-muted/25 grid gap-4 rounded-lg border p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt class="text-xs text-muted-foreground">Customer</dt>
          <dd class="mt-0.5 font-medium text-foreground">{header.customer_name}</dd>
          {#if header.customer_tax_id}
            <dd class="font-numeric text-xs text-muted-foreground">Tax ID: {header.customer_tax_id}</dd>
          {/if}
        </div>
        <div>
          <dt class="text-xs text-muted-foreground">Dates</dt>
          <dd class="font-numeric mt-0.5 font-medium whitespace-nowrap">{header.issue_date}</dd>
          {#if header.valid_until}
            <dd class="font-numeric text-xs whitespace-nowrap text-muted-foreground">
              Valid until {header.valid_until}
            </dd>
          {/if}
        </div>
        <div>
          <dt class="text-xs text-muted-foreground">Payment Terms</dt>
          <dd class="mt-0.5 font-medium">{header.payment_terms ?? "—"}</dd>
        </div>
        <div>
          <dt class="text-xs text-muted-foreground">Reference</dt>
          <dd class="mt-0.5 font-medium">{header.reference ?? "—"}</dd>
        </div>
      </dl>

      <!-- Line Items Table -->
      <div class="overflow-x-auto rounded-lg border">
        <Table.Root>
          <Table.Header>
            <Table.Row>
              <Table.Head class="w-10">#</Table.Head>
              <Table.Head>Description</Table.Head>
              <Table.Head class="text-right">Qty</Table.Head>
              <Table.Head class="text-right">Unit Price</Table.Head>
              <Table.Head class="text-right">Discount</Table.Head>
              <Table.Head class="text-right">Amount</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each quotation.lines as l (l.id)}
              <Table.Row>
                <Table.Cell class="font-numeric text-muted-foreground">{l.line_no}</Table.Cell>
                <Table.Cell>
                  <div class="font-medium text-foreground">{l.description}</div>
                  {#if l.item_sku}
                    <div class="text-xs text-muted-foreground">SKU: {l.item_sku}</div>
                  {/if}
                </Table.Cell>
                <Table.Cell class="font-numeric text-right">{Number.parseFloat(l.quantity)}</Table.Cell>
                <Table.Cell class="font-numeric text-right">
                  {formatMoneyDisplay(l.unit_price_tx)}
                </Table.Cell>
                <Table.Cell class="font-numeric text-right text-muted-foreground">
                  {formatMoneyDisplay(l.discount_tx)}
                </Table.Cell>
                <Table.Cell class="font-numeric text-right font-medium">
                  {formatMoneyDisplay(l.line_amount_tx)}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>

      <!-- Totals + Notes -->
      <div class="grid gap-4 lg:grid-cols-12">
        <div class="lg:col-span-7">
          {#if header.notes || header.terms_and_conditions}
            <div class="bg-muted/20 space-y-3 rounded-lg border p-4 text-sm">
              {#if header.notes}
                <div>
                  <div class="text-xs font-medium text-muted-foreground">Notes</div>
                  <p class="mt-1 whitespace-pre-wrap text-foreground/90">{header.notes}</p>
                </div>
              {/if}
              {#if header.terms_and_conditions}
                <div>
                  <div class="text-xs font-medium text-muted-foreground">Terms & Conditions</div>
                  <p class="mt-1 whitespace-pre-wrap text-foreground/90">
                    {header.terms_and_conditions}
                  </p>
                </div>
              {/if}
            </div>
          {/if}
        </div>

        <div class="lg:col-span-5">
          <div class="bg-muted/30 space-y-1.5 rounded-lg border p-4 text-sm">
            <div class="flex items-center justify-between">
              <span class="text-muted-foreground">Subtotal</span>
              <span class="font-numeric">
                {header.currency} {formatMoneyDisplay(header.subtotal_tx)}
              </span>
            </div>
            {#if Number.parseFloat(header.discount_total_tx) > 0}
              <div class="flex items-center justify-between">
                <span class="text-muted-foreground">Discount</span>
                <span class="font-numeric text-emerald-700 dark:text-emerald-400">
                  − {header.currency} {formatMoneyDisplay(header.discount_total_tx)}
                </span>
              </div>
            {/if}
            <div class="flex items-center justify-between">
              <span class="text-muted-foreground">
                Est. Tax ({Math.round(Number.parseFloat(header.tax_rate) * 10000) / 100}%)
              </span>
              <span class="font-numeric">
                {header.currency} {formatMoneyDisplay(header.estimated_tax_tx)}
              </span>
            </div>
            <Separator class="my-1.5" />
            <div class="flex items-baseline justify-between">
              <span class="font-semibold">Grand Total</span>
              <span class="font-numeric text-lg font-semibold tracking-tight">
                {header.currency} {formatMoneyDisplay(header.grand_total_tx)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {#if header.converted_draft_id}
        <Alert.Root>
          <FilePlus2Icon class="size-4" />
          <Alert.Description class="flex flex-wrap items-center justify-between gap-2">
            <span>
              Converted to Invoice Draft
              {#if header.converted_document_id}(Posted to Ledger){/if}
            </span>
            <Button
              size="sm"
              variant="outline"
              onclick={() => onOpenDraft(header.converted_draft_id!)}
            >
              Open Draft
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          </Alert.Description>
        </Alert.Root>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    {#if header}
      <div class="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onclick={() => onDownloadPdf(header.id, header.quotation_number)}
        >
          <FileDownIcon data-icon="inline-start" />
          PDF
        </Button>
        {#if canWrite}
          <Button size="sm" variant="outline" onclick={() => onEmail(header)}>
            <MailIcon data-icon="inline-start" />
            Email PDF
          </Button>
          {#if header.status === "draft"}
            <Button size="sm" variant="outline" onclick={() => onEdit(quotation!)}>
              <PencilIcon data-icon="inline-start" />
              Edit
            </Button>
          {/if}
        {/if}
      </div>

      {#if canWrite}
        <div class="flex flex-wrap items-center justify-end gap-2">
          {#if header.status === "draft"}
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onclick={() => onTransition(header.id, "send", "Marked quotation as sent.")}
            >
              <SendIcon data-icon="inline-start" />
              Mark Sent
            </Button>
          {/if}
          {#if header.status === "draft" || header.status === "sent"}
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onclick={() => onTransition(header.id, "accept", "Marked quotation as accepted.")}
            >
              <CheckIcon data-icon="inline-start" />
              Accept
            </Button>
          {/if}
          {#if header.status === "sent"}
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onclick={() => onTransition(header.id, "decline", "Marked quotation as declined.")}
            >
              <XCircleIcon data-icon="inline-start" />
              Decline
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onclick={() => onTransition(header.id, "expire", "Marked quotation as expired.")}
            >
              <ClockIcon data-icon="inline-start" />
              Expire
            </Button>
          {/if}
          {#if header.status === "draft" || header.status === "sent" || header.status === "accepted"}
            <Button size="sm" disabled={busy} onclick={() => onConvertToInvoice(header.id)}>
              <FilePlus2Icon data-icon="inline-start" />
              Convert to Invoice
            </Button>
          {/if}
        </div>
      {/if}
    {/if}
  {/snippet}
</ModalShell>
