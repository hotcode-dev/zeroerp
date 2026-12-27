<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { DraftConflictApiError, StructuredLedgerApiError, apiFetch } from "#lib/api/client.ts";
  import ReceiptViewer from "$lib/components/ReceiptViewer.svelte";
  import StructuredErrorRecovery from "$lib/components/StructuredErrorRecovery.svelte";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import CheckIcon from "@lucide/svelte/icons/check";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SaveIcon from "@lucide/svelte/icons/save";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import XIcon from "@lucide/svelte/icons/x";
  import type { DraftConflictDiff, DraftEnvelope, StructuredLedgerError } from "@zeroerp/contracts";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ContactOption {
    id: string;
    name: string;
  }

  interface AccountOption {
    id: string;
    code: string;
    name_en: string;
    account_type: string;
    is_active: boolean;
  }

  interface BankAccountOption {
    id: string;
    name: string;
    currency: string;
    glAccountId: string;
    glAccountCode: string;
    isActive: boolean;
  }

  interface OpenDocOption {
    id: string;
    doc_number: string;
    doc_type: string;
    currency: string;
    open_balance_tx: string;
  }

  interface AllocationRow {
    documentId: string;
    allocatedDocCcy: string;
  }

  interface ProcurementLinkRow {
    id: string;
    document_line_no: number;
    po_number: string;
    po_line_no: number;
    po_line_description: string;
    match_mode: "two_way" | "three_way";
    matched_qty: string;
    billed_unit_price_tx: string;
    po_unit_price_tx: string;
    price_variance_tx: string;
    qty_variance: string;
    match_status: "matched" | "variance_hold" | "override_approved";
  }

  let draft = $state<DraftEnvelope | null>(null);
  let procurementLinks = $state<ProcurementLinkRow[]>([]);
  let hasProcurementVarianceHold = $state(false);
  let varianceOverrideReason = $state("");

  // Interactive Inbox "Link to Open PO" picker state
  interface OpenPoOption {
    id: string;
    po_number: string;
    vendor_id: string;
    vendor_name: string;
    status: string;
    currency: string;
  }
  interface PoLinePickOption {
    id: string;
    line_no: number;
    description: string;
    match_mode: "two_way" | "three_way";
    qty_ordered: string;
    qty_received_net: string;
    qty_billed: string;
    unit_price_tx: string;
  }
  let openPos = $state<OpenPoOption[]>([]);
  let linkPickerOpen = $state(false);
  let selectedLinkPoId = $state("");
  let selectedPoLines = $state<PoLinePickOption[]>([]);
  let selectedLinkPoLineId = $state("");
  let linkMatchedQty = $state("1");
  let linkBilledPrice = $state("");
  let linkingPo = $state(false);
  let contacts = $state<ContactOption[]>([]);
  let accounts = $state<AccountOption[]>([]);
  let bankAccounts = $state<BankAccountOption[]>([]);
  let openDocs = $state<OpenDocOption[]>([]);
  let loading = $state(true);
  let saving = $state(false);
  let approving = $state(false);

  // Editable draft fields
  let contactId = $state("");
  let accountId = $state("");
  let cashAccountId = $state("");
  let docDate = $state("");
  let dueDate = $state("");
  let amount = $state("");
  let currency = $state("THB");
  let fxRate = $state("");
  let description = $state("");
  let allocations = $state<AllocationRow[]>([]);

  let conflict = $state<DraftConflictDiff | null>(null);
  let ledgerError = $state<StructuredLedgerError | null>(null);

  const isPaymentDraft = $derived(draft?.kind === "core.payment");
  const isBillDraft = $derived(draft?.kind === "core.expense" || draft?.kind === "core.bill");
  const activeAccounts = $derived(accounts.filter((a) => a.is_active));
  const activeBanks = $derived(bankAccounts.filter((b) => b.isActive));

  function hydrateFields(d: DraftEnvelope) {
    contactId = String(d.payload.contactId ?? "");
    accountId = String(d.payload.accountId ?? "");
    cashAccountId = String(d.payload.cashAccountId ?? "");
    docDate = String(d.payload.paymentDate ?? d.payload.docDate ?? "");
    dueDate = String(d.payload.dueDate ?? "");
    amount = String(d.payload.netCashTx ?? d.payload.amount ?? "");
    currency = String(d.payload.currency ?? workspace.activeEntity?.functionalCurrency ?? "THB");
    fxRate = String(d.payload.settlementFxRate ?? d.payload.fxRate ?? "");
    description = String(d.payload.description ?? "");
    const rawAllocs = Array.isArray(d.payload.allocations)
      ? (d.payload.allocations as Array<Record<string, unknown>>)
      : [];
    allocations = rawAllocs.map((a) => ({
      documentId: String(a.documentId ?? ""),
      allocatedDocCcy: String(a.allocatedDocCcy ?? ""),
    }));
  }

  async function load() {
    loading = true;
    try {
      const id = page.params.id;
      const [d, cRes, aRes, bRes, docsRes, matchRes, poRes] = await Promise.all([
        apiFetch<DraftEnvelope>(`/api/v1/drafts/${id}`),
        apiFetch<{ items: ContactOption[] }>("/api/v1/contacts?includeArchived=true").catch(() => ({
          items: [],
        })),
        apiFetch<{ items: AccountOption[] }>("/api/v1/ledger/accounts").catch(() => ({ items: [] })),
        apiFetch<{ items: BankAccountOption[] }>("/api/v1/bank-accounts").catch(() => ({
          items: [],
        })),
        apiFetch<{ items: OpenDocOption[] }>("/api/v1/documents").catch(() => ({ items: [] })),
        apiFetch<{ links: ProcurementLinkRow[]; hasVarianceHold: boolean }>(
          `/api/v1/procurement/matching/draft/${id}`,
        ).catch(() => ({ links: [], hasVarianceHold: false })),
        apiFetch<{ items: OpenPoOption[] }>("/api/v1/procurement/purchase-orders").catch(() => ({
          items: [],
        })),
      ]);
      draft = d;
      contacts = cRes.items;
      accounts = aRes.items;
      bankAccounts = bRes.items;
      openDocs = docsRes.items;
      procurementLinks = matchRes.links;
      hasProcurementVarianceHold = matchRes.hasVarianceHold;
      openPos = poRes.items.filter((p) =>
        ["approved", "sent", "partially_received", "received"].includes(p.status),
      );
      hydrateFields(d);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  async function onPickLinkPo(poId: string) {
    selectedLinkPoId = poId;
    selectedLinkPoLineId = "";
    selectedPoLines = [];
    if (!poId) return;
    try {
      const detail = await apiFetch<{ lines: PoLinePickOption[] }>(
        `/api/v1/procurement/purchase-orders/${poId}`,
      );
      selectedPoLines = detail.lines;
      const first = detail.lines[0];
      if (first) {
        selectedLinkPoLineId = first.id;
        linkBilledPrice = first.unit_price_tx;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load PO lines.");
    }
  }

  async function applyPoLink() {
    if (!draft || !selectedLinkPoId || !selectedLinkPoLineId || linkingPo) return;
    linkingPo = true;
    try {
      await apiFetch(`/api/v1/procurement/matching/draft/${draft.id}/link`, {
        method: "POST",
        body: JSON.stringify({
          links: [
            {
              documentLineNo: 1,
              purchaseOrderId: selectedLinkPoId,
              poLineId: selectedLinkPoLineId,
              matchedQty: linkMatchedQty.trim() || "1",
              billedUnitPriceTx: linkBilledPrice.trim() || amount || "0",
            },
          ],
        }),
      });
      toast.success("Linked bill draft to Purchase Order and evaluated 2-way/3-way match.");
      linkPickerOpen = false;
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to link PO.");
    } finally {
      linkingPo = false;
    }
  }

  async function clearPoLinks() {
    if (!draft) return;
    try {
      await apiFetch(`/api/v1/procurement/matching/draft/${draft.id}/links`, {
        method: "DELETE",
      });
      toast.info("Cleared PO links from bill draft.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to clear PO links.");
    }
  }

  function addAllocationRow() {
    const firstDoc = openDocs[0];
    allocations = [
      ...allocations,
      {
        documentId: firstDoc?.id ?? "",
        allocatedDocCcy: firstDoc?.open_balance_tx ?? "",
      },
    ];
  }

  function removeAllocationRow(idx: number) {
    allocations = allocations.filter((_, i) => i !== idx);
  }

  async function saveChanges(e: SubmitEvent) {
    e.preventDefault();
    if (!draft) return;
    conflict = null;
    saving = true;
    try {
      const normalizedCcy = currency.trim().toUpperCase();
      const nextPayload: Record<string, unknown> = {
        ...draft.payload,
        ...(contactId ? { contactId } : {}),
        docDate,
        currency: normalizedCcy,
        amount,
        description,
      };
      if (fxRate.trim()) {
        nextPayload.fxRate = fxRate.trim();
        if (isPaymentDraft) nextPayload.settlementFxRate = fxRate.trim();
      } else {
        delete nextPayload.fxRate;
        delete nextPayload.settlementFxRate;
      }

      if (isPaymentDraft) {
        nextPayload.paymentDate = docDate;
        nextPayload.netCashTx = amount;
        if (cashAccountId) nextPayload.cashAccountId = cashAccountId;
        const validAllocs = allocations.filter(
          (a) => a.documentId.trim().length > 0 && a.allocatedDocCcy.trim().length > 0,
        );
        if (validAllocs.length > 0) {
          nextPayload.allocations = validAllocs;
        }
      } else {
        if (accountId) nextPayload.accountId = accountId;
        if (dueDate) nextPayload.dueDate = dueDate;
      }

      draft = await apiFetch<DraftEnvelope>(`/api/v1/drafts/${draft.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: draft.version,
          payload: nextPayload,
        }),
      });
      hydrateFields(draft);
      toast.success(`${workspace.t.toasts.revisionSavedPrefix} v${draft.version}`);
    } catch (err) {
      if (err instanceof DraftConflictApiError) {
        conflict = err.conflict;
        toast.warning(workspace.t.toasts.draftConflict);
      } else {
        toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
      }
    } finally {
      saving = false;
    }
  }

  async function approve() {
    if (!draft) return;
    conflict = null;
    ledgerError = null;
    approving = true;
    try {
      await apiFetch(`/api/v1/drafts/${draft.id}/approve`, {
        method: "POST",
        idempotencyKey: `detail-approve-${draft.id}-v${draft.version}`,
        body: JSON.stringify({
          expectedVersion: draft.version,
          contentSha256: draft.contentSha256,
          ...(varianceOverrideReason.trim()
            ? { varianceOverrideReason: varianceOverrideReason.trim() }
            : {}),
        }),
      });
      toast.success(workspace.t.toasts.draftApprovedLedger);
      await goto("/inbox");
    } catch (err) {
      if (err instanceof DraftConflictApiError) conflict = err.conflict;
      else if (err instanceof StructuredLedgerApiError) ledgerError = err.structured;
      else toast.error(err instanceof Error ? err.message : workspace.t.toasts.approvalFailed);
    } finally {
      approving = false;
    }
  }

  async function rejectDraft() {
    if (!draft) return;
    try {
      await apiFetch(`/api/v1/drafts/${draft.id}/reject`, { method: "POST" });
      toast.info(workspace.t.inbox.draftRejectedToast);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.rejectFailed);
    }
  }

  async function restoreDraft() {
    if (!draft) return;
    try {
      draft = await apiFetch<DraftEnvelope>(`/api/v1/drafts/${draft.id}/restore`, {
        method: "POST",
      });
      hydrateFields(draft);
      toast.success(workspace.t.inbox.draftRestoredToast);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.restoreFailed);
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.draftDetail.title} · {workspace.t.appName}</title>
</svelte:head>

{#if loading}
  <div class="flex flex-col gap-6">
    <div class="flex items-center justify-between">
      <Skeleton class="h-8 w-64" />
      <Skeleton class="h-8 w-28" />
    </div>
    <div class="grid gap-6 lg:grid-cols-2">
      <Skeleton class="h-96 w-full rounded-xl" />
      <Skeleton class="h-96 w-full rounded-xl" />
    </div>
  </div>
{:else if draft}
  <div class="flex flex-col gap-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-col gap-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.draftDetail.title}</h1>
          <Badge variant="outline" class="font-mono text-xs">{draft.kind}</Badge>
          <Badge variant={draft.riskTier === "routine" ? "success" : "warning"}>
            {draft.riskTier === "routine"
              ? workspace.t.statuses.routine
              : workspace.t.statuses.needs_attention}
          </Badge>
          <Badge variant="secondary" class="font-numeric">v{draft.version}</Badge>
        </div>
        <p class="text-muted-foreground font-numeric text-xs">
          ID: {draft.id} · {workspace.t.inbox.sourcePrefix}: {draft.sourceChannel} · {draft.sourceActor}
        </p>
      </div>

      <Button href="/inbox" variant="outline" size="sm">
        <ArrowLeftIcon data-icon="inline-start" />
        {workspace.t.draftDetail.backToInbox}
      </Button>
    </div>

    <StructuredErrorRecovery
      {ledgerError}
      {conflict}
      onReloadDraft={load}
      onAction={(target) => {
        if (target === "open_period_picker") void goto("/ledger");
      }}
    />

    <div class="grid gap-6 lg:grid-cols-2">
      <ReceiptViewer
        srcUrl={draft.attachmentSha256 ? `/api/v1/attachments/${draft.attachmentSha256}` : undefined}
      />

      <Card.Root>
        <Card.Header>
          <Card.Title>{workspace.t.draftDetail.fieldsTitle}</Card.Title>
          <Card.Description>
            {workspace.t.draftDetail.fieldsDesc}
          </Card.Description>
        </Card.Header>

        <Card.Content>
          <form id="draft-editor-form" class="flex flex-col gap-4" onsubmit={saveChanges}>
            <Field.FieldGroup>
              <Field.Field>
                <Field.FieldLabel for="draft-contact">
                  {workspace.t.draftDetail.contactLabel}
                </Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={contactId}
                  onValueChange={(v) => {
                    contactId = v;
                  }}
                >
                  <Select.Trigger id="draft-contact" class="w-full">
                    <span class="truncate">
                      {contacts.find((c) => c.id === contactId)?.name ??
                        workspace.t.documents.selectCounterparty}
                    </span>
                  </Select.Trigger>
                  <Select.Content class="max-h-60">
                    {#each contacts as c (c.id)}
                      <Select.Item value={c.id} label={c.name}>{c.name}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </Field.Field>

              {#if isPaymentDraft}
                <Field.Field>
                  <Field.FieldLabel for="draft-bank-account">
                    {workspace.t.draftDetail.bankAccountLabel}
                  </Field.FieldLabel>
                  <Select.Root
                    type="single"
                    value={cashAccountId}
                    onValueChange={(v) => {
                      cashAccountId = v;
                    }}
                  >
                    <Select.Trigger id="draft-bank-account" class="w-full">
                      <span class="truncate">
                        {activeBanks.find((b) => b.glAccountId === cashAccountId)
                          ? `${activeBanks.find((b) => b.glAccountId === cashAccountId)?.glAccountCode} · ${activeBanks.find((b) => b.glAccountId === cashAccountId)?.name}`
                          : workspace.t.settlements.selectCashAccount}
                      </span>
                    </Select.Trigger>
                    <Select.Content class="max-h-60">
                      {#each activeBanks as bank (bank.id)}
                        <Select.Item
                          value={bank.glAccountId}
                          label={`${bank.glAccountCode} · ${bank.name} (${bank.currency})`}
                        >
                          <span class="font-numeric text-muted-foreground mr-2 text-xs">
                            {bank.glAccountCode}
                          </span>
                          <span class="truncate">{bank.name} ({bank.currency})</span>
                        </Select.Item>
                      {/each}
                    </Select.Content>
                  </Select.Root>
                </Field.Field>
              {:else}
                <Field.Field>
                  <Field.FieldLabel for="draft-account">
                    {workspace.t.draftDetail.accountLabel}
                  </Field.FieldLabel>
                  <Select.Root
                    type="single"
                    value={accountId}
                    onValueChange={(v) => {
                      accountId = v;
                    }}
                  >
                    <Select.Trigger id="draft-account" class="w-full">
                      <span class="truncate">
                        {activeAccounts.find((a) => a.id === accountId)
                          ? `${activeAccounts.find((a) => a.id === accountId)?.code} · ${activeAccounts.find((a) => a.id === accountId)?.name_en}`
                          : workspace.t.documents.selectAccount}
                      </span>
                    </Select.Trigger>
                    <Select.Content class="max-h-60">
                      {#each activeAccounts as acct (acct.id)}
                        <Select.Item value={acct.id} label={`${acct.code} · ${acct.name_en}`}>
                          <span class="font-numeric text-muted-foreground mr-2 text-xs">
                            {acct.code}
                          </span>
                          <span class="truncate">{acct.name_en}</span>
                        </Select.Item>
                      {/each}
                    </Select.Content>
                  </Select.Root>
                </Field.Field>
              {/if}

              <div class="grid gap-3 sm:grid-cols-2">
                <Field.Field>
                  <Field.FieldLabel for="draft-date">
                    {workspace.t.draftDetail.docDateLabel}
                  </Field.FieldLabel>
                  <Input
                    id="draft-date"
                    name="docDate"
                    type="date"
                    class="font-numeric"
                    bind:value={docDate}
                  />
                </Field.Field>

                {#if !isPaymentDraft}
                  <Field.Field>
                    <Field.FieldLabel for="draft-due-date">
                      {workspace.t.draftDetail.dueDateLabel}
                    </Field.FieldLabel>
                    <Input
                      id="draft-due-date"
                      name="dueDate"
                      type="date"
                      class="font-numeric"
                      bind:value={dueDate}
                    />
                  </Field.Field>
                {/if}
              </div>

              <div class="grid gap-3 sm:grid-cols-3">
                <Field.Field>
                  <Field.FieldLabel for="draft-amount">
                    {workspace.t.draftDetail.amountLabel}
                  </Field.FieldLabel>
                  <Input
                    id="draft-amount"
                    name="amount"
                    type="text"
                    inputmode="decimal"
                    autocomplete="off"
                    spellcheck={false}
                    class="font-numeric"
                    bind:value={amount}
                  />
                </Field.Field>

                <Field.Field>
                  <Field.FieldLabel for="draft-currency">
                    {workspace.t.draftDetail.currencyLabel}
                  </Field.FieldLabel>
                  <Input
                    id="draft-currency"
                    name="currency"
                    type="text"
                    maxlength={3}
                    class="font-numeric uppercase"
                    bind:value={currency}
                  />
                </Field.Field>

                <Field.Field>
                  <Field.FieldLabel for="draft-fx">
                    {workspace.t.draftDetail.fxRateLabel}
                  </Field.FieldLabel>
                  <Input
                    id="draft-fx"
                    name="fxRate"
                    type="text"
                    inputmode="decimal"
                    class="font-numeric"
                    placeholder="Auto"
                    bind:value={fxRate}
                  />
                </Field.Field>
              </div>

              <Field.Field>
                <Field.FieldLabel for="draft-desc">
                  {workspace.t.draftDetail.descLabel}
                </Field.FieldLabel>
                <Input
                  id="draft-desc"
                  name="description"
                  type="text"
                  autocomplete="off"
                  bind:value={description}
                  placeholder={workspace.t.draftDetail.descPlaceholder}
                />
              </Field.Field>

              {#if isPaymentDraft}
                <div class="bg-muted/30 flex flex-col gap-2.5 rounded-lg border p-3">
                  <div class="flex items-center justify-between">
                    <span class="text-xs font-medium">
                      {workspace.t.draftDetail.allocationsLabel}
                    </span>
                    <Button type="button" size="xs" variant="outline" onclick={addAllocationRow}>
                      <PlusIcon data-icon="inline-start" />
                      {workspace.t.draftDetail.addAllocation}
                    </Button>
                  </div>
                  {#each allocations as alloc, idx (idx)}
                    <div class="grid grid-cols-[1fr_7rem_auto] items-center gap-2">
                      <Select.Root
                        type="single"
                        value={alloc.documentId}
                        onValueChange={(v) => {
                          alloc.documentId = v;
                        }}
                      >
                        <Select.Trigger class="h-8 text-xs">
                          <span class="truncate">
                            {openDocs.find((d) => d.id === alloc.documentId)?.doc_number ??
                              alloc.documentId.slice(0, 8)}
                          </span>
                        </Select.Trigger>
                        <Select.Content class="max-h-48">
                          {#each openDocs as doc (doc.id)}
                            <Select.Item
                              value={doc.id}
                              label={`${doc.doc_number} (${doc.currency} ${doc.open_balance_tx})`}
                            >
                              {doc.doc_number} · {doc.currency} {doc.open_balance_tx}
                            </Select.Item>
                          {/each}
                        </Select.Content>
                      </Select.Root>
                      <Input
                        type="text"
                        inputmode="decimal"
                        class="font-numeric h-8 text-xs"
                        bind:value={alloc.allocatedDocCcy}
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        onclick={() => removeAllocationRow(idx)}
                      >
                        <Trash2Icon class="size-3.5" />
                      </Button>
                    </div>
                  {/each}
                </div>
              {/if}
            </Field.FieldGroup>

            {#if isBillDraft && (procurementLinks.length > 0 || draft.status === "pending")}
              <Separator />
              <div class="flex flex-col gap-2.5 rounded-lg border p-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="text-sm font-medium">Procurement PO / GRN Match</span>
                  <div class="flex items-center gap-1.5">
                    {#if procurementLinks.length > 0}
                      <Badge variant={hasProcurementVarianceHold ? "destructive" : "success"}>
                        {hasProcurementVarianceHold ? "Variance Hold" : "Matched"}
                      </Badge>
                    {/if}
                    {#if draft.status === "pending"}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="draft-link-po-toggle"
                        onclick={() => (linkPickerOpen = !linkPickerOpen)}
                      >
                        {procurementLinks.length > 0 ? "Relink PO" : "Link to Open PO"}
                      </Button>
                      {#if procurementLinks.length > 0}
                        <Button type="button" size="xs" variant="ghost" onclick={clearPoLinks}>
                          Unlink
                        </Button>
                      {/if}
                    {/if}
                  </div>
                </div>

                {#if linkPickerOpen && draft.status === "pending"}
                  <div class="bg-muted/30 flex flex-col gap-2 rounded-md border p-2.5 text-xs">
                    <div class="grid gap-2 sm:grid-cols-2">
                      <Select.Root
                        type="single"
                        value={selectedLinkPoId}
                        onValueChange={(v) => void onPickLinkPo(v)}
                      >
                        <Select.Trigger class="h-8 w-full text-xs">
                          {openPos.find((p) => p.id === selectedLinkPoId)?.po_number ??
                            "Select open PO"}
                        </Select.Trigger>
                        <Select.Content class="max-h-48">
                          {#each openPos as po (po.id)}
                            <Select.Item value={po.id} label={`${po.po_number} · ${po.vendor_name}`}>
                              {po.po_number} · {po.vendor_name}
                            </Select.Item>
                          {/each}
                        </Select.Content>
                      </Select.Root>

                      <Select.Root
                        type="single"
                        value={selectedLinkPoLineId}
                        onValueChange={(v) => {
                          selectedLinkPoLineId = v;
                          const picked = selectedPoLines.find((l) => l.id === v);
                          if (picked) linkBilledPrice = picked.unit_price_tx;
                        }}
                      >
                        <Select.Trigger class="h-8 w-full text-xs">
                          {selectedPoLines.find((l) => l.id === selectedLinkPoLineId)?.description ??
                            "Select PO line"}
                        </Select.Trigger>
                        <Select.Content class="max-h-48">
                          {#each selectedPoLines as pl (pl.id)}
                            <Select.Item value={pl.id} label={`#${pl.line_no} ${pl.description}`}>
                              #{pl.line_no} {pl.description} ({pl.match_mode === "three_way" ? "3-way" : "2-way"}, rec {pl.qty_received_net}/{pl.qty_ordered})
                            </Select.Item>
                          {/each}
                        </Select.Content>
                      </Select.Root>
                    </div>
                    <div class="grid items-center gap-2 sm:grid-cols-3">
                      <Input
                        class="font-numeric h-8 text-xs"
                        placeholder="Matched Qty"
                        bind:value={linkMatchedQty}
                      />
                      <Input
                        class="font-numeric h-8 text-xs"
                        placeholder="Billed Unit Price"
                        bind:value={linkBilledPrice}
                      />
                      <Button
                        type="button"
                        size="xs"
                        disabled={!selectedLinkPoLineId || linkingPo}
                        onclick={applyPoLink}
                      >
                        {linkingPo ? "Matching…" : "Link & Check Match"}
                      </Button>
                    </div>
                  </div>
                {/if}

                {#if procurementLinks.length > 0}
                  <div class="flex flex-col gap-1.5 text-xs">
                    {#each procurementLinks as link (link.id)}
                      <div class="bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded px-2.5 py-1.5">
                        <div class="flex flex-col">
                          <span class="font-medium">
                            {link.po_number} #{link.po_line_no} · {link.po_line_description}
                          </span>
                          <span class="text-muted-foreground font-numeric">
                            {link.match_mode === "three_way" ? "3-way" : "2-way"} · Qty {link.matched_qty}
                            · Bill {link.billed_unit_price_tx} vs PO {link.po_unit_price_tx}
                          </span>
                        </div>
                        <Badge
                          variant={link.match_status === "variance_hold"
                            ? "destructive"
                            : link.match_status === "override_approved"
                              ? "warning"
                              : "success"}
                        >
                          {link.match_status}
                        </Badge>
                      </div>
                    {/each}
                  </div>
                {/if}
                {#if hasProcurementVarianceHold && draft.status === "pending"}
                  <Field.Field>
                    <Field.FieldLabel for="variance-override-reason">
                      Admin / Owner Variance Override Reason
                    </Field.FieldLabel>
                    <Input
                      id="variance-override-reason"
                      bind:value={varianceOverrideReason}
                      placeholder="Required for admin/owner to post despite price or qty variance"
                    />
                  </Field.Field>
                {/if}
              </div>
            {/if}

            {#if workspace.viewMode === "cpa"}
              <Separator />
              <dl class="bg-muted/40 grid grid-cols-2 gap-3 rounded-lg border p-3 text-xs">
                <div>
                  <dt class="text-muted-foreground">{workspace.t.draftDetail.accountId}</dt>
                  <dd class="font-numeric mt-0.5 font-medium">
                    {String(
                      draft.payload.cashAccountId ??
                        draft.payload.accountId ??
                        workspace.t.inbox.unmapped,
                    )}
                  </dd>
                </div>
                <div>
                  <dt class="text-muted-foreground">{workspace.t.draftDetail.module}</dt>
                  <dd class="font-numeric mt-0.5 font-medium">{draft.moduleId}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-muted-foreground">{workspace.t.draftDetail.contentSha}</dt>
                  <dd class="font-numeric mt-0.5 truncate font-medium">{draft.contentSha256}</dd>
                </div>
              </dl>
            {/if}
          </form>
        </Card.Content>

        <Card.Footer class="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          {#if draft.status === "rejected"}
            <Button type="button" variant="outline" onclick={restoreDraft}>
              <RotateCcwIcon data-icon="inline-start" />
              {workspace.t.draftDetail.restoreDraft}
            </Button>
          {:else if draft.status === "pending"}
            <Button
              type="button"
              variant="ghost"
              onclick={rejectDraft}
              disabled={saving || approving}
            >
              <XIcon data-icon="inline-start" />
              {workspace.t.inbox.reject}
            </Button>
            <Button
              type="submit"
              form="draft-editor-form"
              variant="outline"
              disabled={saving || approving}
            >
              {#if saving}
                <Spinner data-icon="inline-start" />
                {workspace.t.common.saving}
              {:else}
                <SaveIcon data-icon="inline-start" />
                {workspace.t.draftDetail.saveRevision}
              {/if}
            </Button>
            <Button type="button" onclick={approve} disabled={saving || approving}>
              {#if approving}
                <Spinner data-icon="inline-start" />
                {workspace.t.documents.posting}
              {:else}
                <CheckIcon data-icon="inline-start" />
                {workspace.t.inbox.approve}
              {/if}
            </Button>
          {/if}
        </Card.Footer>
      </Card.Root>
    </div>
  </div>
{:else}
  <Card.Root>
    <Card.Content class="py-12 text-center">
      <p class="text-muted-foreground text-sm">{workspace.t.draftDetail.notFound}</p>
      <Button href="/inbox" variant="outline" size="sm" class="mt-4">
        {workspace.t.draftDetail.backToInbox}
      </Button>
    </Card.Content>
  </Card.Root>
{/if}
