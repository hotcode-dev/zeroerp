<script lang="ts">
  import { StructuredLedgerApiError, apiDownload, apiFetch } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Table from "$lib/components/ui/table";
  import { translateCode } from "#lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import BanIcon from "@lucide/svelte/icons/ban";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import FileMinus2Icon from "@lucide/svelte/icons/file-minus-2";
  import ReceiptTextIcon from "@lucide/svelte/icons/receipt-text";
  import { toast } from "svelte-sonner";

  export type DocumentActionMode = "detail" | "void" | "attach_tax" | "credit_note" | null;

  export interface DocSummaryRow {
    id: string;
    doc_type: string;
    doc_number: string;
    status: string;
    issue_date: string;
    currency: string;
    grand_total_tx: string;
    open_balance_tx: string;
  }

  interface DocDetailResponse {
    document: Record<string, unknown>;
    lines: Array<{
      line_no: number;
      description: string;
      quantity: string;
      line_amount_tx: string;
    }>;
    taxDocuments: Array<{
      id: string;
      doc_type: string;
      doc_number: string;
      status: string;
      issue_date: string;
    }>;
    taxLines: Array<{
      tax_type: string;
      tax_rate: string;
      taxable_base_base_ccy: string;
      tax_amount_base_ccy: string;
      tax_month: string;
    }>;
  }

  interface Props {
    mode: DocumentActionMode;
    doc: DocSummaryRow | null;
    onClose: () => void;
    onSuccess: () => void | Promise<void>;
  }

  const { mode, doc, onClose, onSuccess }: Props = $props();

  let detail = $state<DocDetailResponse | null>(null);
  let loadingDetail = $state(false);
  let submitting = $state(false);
  let actionError = $state("");

  // Void
  let voidReason = $state("");
  // Attach Tax Invoice
  let vendorTaxInvoiceNo = $state("");
  let claimDate = $state(new Date().toISOString().slice(0, 10));
  let inputVatBase = $state("");
  let taxableBaseBaseCcy = $state("");
  // Credit Note
  let cnIssueDate = $state(new Date().toISOString().slice(0, 10));
  let cnAmountTx = $state("");
  let cnReasonCode = $state("price_adjustment");

  $effect(() => {
    if (!mode || !doc) {
      detail = null;
      actionError = "";
      return;
    }
    actionError = "";
    if (mode === "detail") {
      loadingDetail = true;
      void apiFetch<DocDetailResponse>(`/api/v1/documents/${doc.id}`)
        .then((res) => {
          detail = res;
        })
        .catch((err) => {
          actionError = err instanceof Error ? err.message : "Failed to load document details.";
        })
        .finally(() => {
          loadingDetail = false;
        });
    } else if (mode === "void") {
      voidReason = "";
    } else if (mode === "attach_tax") {
      vendorTaxInvoiceNo = "";
      claimDate = new Date().toISOString().slice(0, 10);
      taxableBaseBaseCcy = doc.grand_total_tx;
      inputVatBase = "";
    } else if (mode === "credit_note") {
      cnIssueDate = new Date().toISOString().slice(0, 10);
      cnAmountTx = doc.open_balance_tx || doc.grand_total_tx;
      cnReasonCode = "price_adjustment";
    }
  });

  async function downloadTaxPdf(taxDocId: string, docNumber: string) {
    try {
      const filename = await apiDownload(
        `/api/v1/reports/tax-documents/${taxDocId}/pdf`,
        `${docNumber}.pdf`,
        { entityId: workspace.selectedEntityId || undefined },
      );
      toast.success(`${workspace.t.toasts.downloadedPrefix} ${filename}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.downloadFailed);
    }
  }

  async function submitVoid(e: SubmitEvent) {
    e.preventDefault();
    if (!doc || !voidReason.trim() || submitting) return;
    actionError = "";
    submitting = true;
    try {
      await apiFetch(`/api/v1/documents/${doc.id}/void`, {
        method: "POST",
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      toast.success(
        `${workspace.t.toasts.voidedPrefix} ${doc.doc_number} ${workspace.t.toasts.voidedSuffix}`,
      );
      onClose();
      await onSuccess();
    } catch (err) {
      actionError =
        err instanceof StructuredLedgerApiError
          ? `${err.structured.userMessage} ${err.structured.recoveryHint}`
          : err instanceof Error
            ? err.message
            : "Void failed.";
    } finally {
      submitting = false;
    }
  }

  async function submitAttachTax(e: SubmitEvent) {
    e.preventDefault();
    if (!doc || submitting) return;
    actionError = "";
    submitting = true;
    try {
      await apiFetch(`/api/v1/documents/${doc.id}/attach-tax-invoice`, {
        method: "POST",
        body: JSON.stringify({
          vendorTaxInvoiceNo: vendorTaxInvoiceNo.trim(),
          claimDate,
          inputVatBase: inputVatBase.trim(),
          taxableBaseBaseCcy: taxableBaseBaseCcy.trim(),
        }),
      });
      toast.success(`${workspace.t.toasts.attachedTaxInvoicePrefix} ${vendorTaxInvoiceNo.trim()}`);
      onClose();
      await onSuccess();
    } catch (err) {
      actionError =
        err instanceof StructuredLedgerApiError
          ? `${err.structured.userMessage} ${err.structured.recoveryHint}`
          : err instanceof Error
            ? err.message
            : "Failed to attach tax invoice.";
    } finally {
      submitting = false;
    }
  }

  async function submitCreditNote(e: SubmitEvent) {
    e.preventDefault();
    if (!doc || submitting) return;
    actionError = "";
    submitting = true;
    try {
      const res = await apiFetch<{ docNumber: string }>(`/api/v1/documents/${doc.id}/credit-note`, {
        method: "POST",
        body: JSON.stringify({
          issueDate: cnIssueDate,
          amountTx: cnAmountTx.trim(),
          reasonCode: cnReasonCode.trim(),
        }),
      });
      toast.success(`${workspace.t.toasts.issuedCreditNotePrefix} ${res.docNumber}`);
      onClose();
      await onSuccess();
    } catch (err) {
      actionError =
        err instanceof StructuredLedgerApiError
          ? `${err.structured.userMessage} ${err.structured.recoveryHint}`
          : err instanceof Error
            ? err.message
            : "Failed to issue credit note.";
    } finally {
      submitting = false;
    }
  }
</script>

<!-- Document Detail + Tax PDFs -->
<Dialog.Root
  open={mode === "detail" && Boolean(doc)}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
    <Dialog.Header>
      <Dialog.Title class="font-numeric">
        {doc?.doc_number ?? workspace.t.documents.detailTitle}
      </Dialog.Title>
      <Dialog.Description>
        {workspace.t.documents.detailDesc}
      </Dialog.Description>
    </Dialog.Header>

    {#if actionError}
      <Alert.Root variant="destructive">
        <AlertCircleIcon />
        <Alert.Title>{workspace.t.common.error}</Alert.Title>
        <Alert.Description>{actionError}</Alert.Description>
      </Alert.Root>
    {:else if loadingDetail}
      <div class="flex flex-col gap-2">
        <Skeleton class="h-10 w-full" />
        <Skeleton class="h-24 w-full" />
      </div>
    {:else if detail}
      <div class="flex flex-col gap-4">
        <div class="flex flex-wrap gap-2 text-xs">
          <Badge variant="outline">{translateCode(workspace.t, doc?.doc_type ?? "")}</Badge>
          <Badge variant="secondary">{translateCode(workspace.t, doc?.status ?? "")}</Badge>
          <Badge variant="outline" class="font-numeric">
            {workspace.t.documents.colTotal}: {doc?.currency} {formatMoneyDisplay(doc?.grand_total_tx ?? "0")}
          </Badge>
          <Badge variant="outline" class="font-numeric">
            {workspace.t.documents.colOpenBalance}: {doc?.currency} {formatMoneyDisplay(doc?.open_balance_tx ?? "0")}
          </Badge>
        </div>

        <div class="flex flex-col gap-2">
          <h3 class="text-sm font-medium">{workspace.t.documents.documentLines}</h3>
          <div class="overflow-x-auto rounded-lg border">
            <Table.Root>
              <Table.Header>
                <Table.Row class="bg-muted/40">
                  <Table.Head class="w-12">#</Table.Head>
                  <Table.Head>{workspace.t.common.description}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.documents.colQty}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.common.amount}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each detail.lines as line (line.line_no)}
                  <Table.Row>
                    <Table.Cell class="font-numeric text-xs">{line.line_no}</Table.Cell>
                    <Table.Cell class="text-sm">{line.description}</Table.Cell>
                    <Table.Cell class="font-numeric text-right text-xs">{line.quantity}</Table.Cell>
                    <Table.Cell class="font-numeric text-right font-medium">
                      {formatMoneyDisplay(line.line_amount_tx)}
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>
        </div>

        {#if detail.taxDocuments.length > 0}
          <Separator />
          <div class="flex flex-col gap-2">
            <h3 class="text-sm font-medium">{workspace.t.documents.statutoryTaxDocs}</h3>
            <div class="flex flex-col gap-2">
              {#each detail.taxDocuments as td (td.id)}
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                  <div class="flex items-center gap-2 text-xs">
                    <span class="font-numeric font-semibold">{td.doc_number}</span>
                    <Badge variant="outline">{translateCode(workspace.t, td.doc_type)}</Badge>
                    <Badge variant={td.status === "issued" ? "success" : "destructive"}>
                      {translateCode(workspace.t, td.status)}
                    </Badge>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    onclick={() => downloadTaxPdf(td.id, td.doc_number)}
                  >
                    <DownloadIcon data-icon="inline-start" />
                    {workspace.t.documents.downloadPdf}
                  </Button>
                </div>
              {/each}
            </div>
          </div>
        {/if}

        {#if detail.taxLines.length > 0}
          <Separator />
          <div class="flex flex-col gap-2">
            <h3 class="text-sm font-medium">{workspace.t.documents.taxSnapshotLines}</h3>
            <div class="overflow-x-auto rounded-lg border">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-muted/40">
                    <Table.Head>{workspace.t.common.type}</Table.Head>
                    <Table.Head>{workspace.t.documents.colMonth}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.documents.colRate}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.documents.colBase}</Table.Head>
                    <Table.Head class="text-right">{workspace.t.documents.colTax}</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each detail.taxLines as tl, i (i)}
                    <Table.Row>
                      <Table.Cell class="text-xs font-medium uppercase">{tl.tax_type}</Table.Cell>
                      <Table.Cell class="font-numeric text-xs">{tl.tax_month}</Table.Cell>
                      <Table.Cell class="font-numeric text-right text-xs">{tl.tax_rate}</Table.Cell>
                      <Table.Cell class="font-numeric text-right text-xs">
                        {formatMoneyDisplay(tl.taxable_base_base_ccy)}
                      </Table.Cell>
                      <Table.Cell class="font-numeric text-right font-medium">
                        {formatMoneyDisplay(tl.tax_amount_base_ccy)}
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          </div>
        {/if}
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={onClose}>{workspace.t.common.close}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- Void Document -->
<Dialog.Root
  open={mode === "void" && Boolean(doc)}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.documents.voidDoc} · {doc?.doc_number}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.documents.voidDesc}
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={submitVoid}>
      {#if actionError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.documents.voidBlocked}</Alert.Title>
          <Alert.Description>{actionError}</Alert.Description>
        </Alert.Root>
      {/if}

      <Field.Field>
        <Field.FieldLabel for="void-reason">{workspace.t.documents.auditReason}</Field.FieldLabel>
        <Input
          id="void-reason"
          bind:value={voidReason}
          placeholder={workspace.t.documents.voidReasonPlaceholder}
          required
        />
      </Field.Field>

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose} disabled={submitting}>
          {workspace.t.common.cancel}
        </Button>
        <Button type="submit" variant="destructive" disabled={submitting || !voidReason.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.documents.voiding}
          {:else}
            <BanIcon data-icon="inline-start" />
            {workspace.t.documents.confirmVoid}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<!-- Attach Vendor Tax Invoice -->
<Dialog.Root
  open={mode === "attach_tax" && Boolean(doc)}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.documents.attachTaxInvoice} · {doc?.doc_number}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.documents.attachTaxDesc}
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={submitAttachTax}>
      {#if actionError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.documents.attachFailed}</Alert.Title>
          <Alert.Description>{actionError}</Alert.Description>
        </Alert.Root>
      {/if}

      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="tax-inv-no">{workspace.t.documents.vendorTaxInvoiceNo}</Field.FieldLabel>
          <Input
            id="tax-inv-no"
            class="font-numeric"
            bind:value={vendorTaxInvoiceNo}
            placeholder="TIV-2026-0001"
            required
          />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="tax-claim-date">{workspace.t.documents.claimDate}</Field.FieldLabel>
          <Input id="tax-claim-date" type="date" class="font-numeric" bind:value={claimDate} required />
        </Field.Field>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="tax-base">{workspace.t.documents.taxableBase}</Field.FieldLabel>
            <Input
              id="tax-base"
              inputmode="decimal"
              class="font-numeric"
              bind:value={taxableBaseBaseCcy}
              required
            />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="tax-input-vat">{workspace.t.documents.inputVat}</Field.FieldLabel>
            <Input
              id="tax-input-vat"
              inputmode="decimal"
              class="font-numeric"
              bind:value={inputVatBase}
              placeholder="0.00"
              required
            />
          </Field.Field>
        </div>
      </Field.FieldGroup>

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose} disabled={submitting}>
          {workspace.t.common.cancel}
        </Button>
        <Button
          type="submit"
          disabled={submitting || !vendorTaxInvoiceNo.trim() || !inputVatBase.trim()}
        >
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.documents.attaching}
          {:else}
            <ReceiptTextIcon data-icon="inline-start" />
            {workspace.t.documents.attachTaxInvoice}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<!-- Issue Credit Note -->
<Dialog.Root
  open={mode === "credit_note" && Boolean(doc)}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.documents.issueCreditNote} · {doc?.doc_number}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.documents.creditNoteDesc}
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={submitCreditNote}>
      {#if actionError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.documents.creditNoteFailed}</Alert.Title>
          <Alert.Description>{actionError}</Alert.Description>
        </Alert.Root>
      {/if}

      <Field.FieldGroup>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="cn-date">{workspace.t.documents.colIssueDate}</Field.FieldLabel>
            <Input id="cn-date" type="date" class="font-numeric" bind:value={cnIssueDate} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="cn-amount">
              {workspace.t.common.amount} ({doc?.currency})
            </Field.FieldLabel>
            <Input
              id="cn-amount"
              inputmode="decimal"
              class="font-numeric"
              bind:value={cnAmountTx}
              required
            />
          </Field.Field>
        </div>
        <Field.Field>
          <Field.FieldLabel for="cn-reason">{workspace.t.documents.reasonCode}</Field.FieldLabel>
          <Input
            id="cn-reason"
            bind:value={cnReasonCode}
            placeholder="price_adjustment / goods_returned"
            required
          />
        </Field.Field>
      </Field.FieldGroup>

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose} disabled={submitting}>
          {workspace.t.common.cancel}
        </Button>
        <Button type="submit" disabled={submitting || !cnAmountTx.trim() || !cnReasonCode.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.documents.issuing}
          {:else}
            <FileMinus2Icon data-icon="inline-start" />
            {workspace.t.documents.issueCreditNote}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
