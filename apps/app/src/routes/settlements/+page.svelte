<script lang="ts">
  import { StructuredLedgerApiError, apiFetch } from "#lib/api/client.ts";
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
  import * as Table from "$lib/components/ui/table";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatDecimalUnits, formatMoneyDisplay, parseDecimalUnits } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import ArrowDownLeftIcon from "@lucide/svelte/icons/arrow-down-left";
  import ArrowLeftRightIcon from "@lucide/svelte/icons/arrow-left-right";
  import ArrowUpRightIcon from "@lucide/svelte/icons/arrow-up-right";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface PaymentRow {
    id: string;
    direction: "inbound" | "outbound";
    contact_id: string;
    payment_date: string;
    currency: string;
    gross_amount_tx: string;
    bank_fee_tx: string;
    wht_deducted_tx: string;
    net_cash_tx: string;
    journal_entry_id: string;
    status?: string;
  }

  interface ContactRow {
    id: string;
    name: string;
  }

  interface BankAccountOption {
    id: string;
    name: string;
    currency: string;
    glAccountId: string;
    glAccountCode: string;
    isActive: boolean;
  }

  interface OpenDocRow {
    id: string;
    doc_type: string;
    doc_number: string;
    contact_id: string;
    status: string;
    currency: string;
    open_balance_tx: string;
  }

  let payments = $state<PaymentRow[]>([]);
  let contacts = $state<ContactRow[]>([]);
  let bankAccounts = $state<BankAccountOption[]>([]);
  let openDocs = $state<OpenDocRow[]>([]);
  let loading = $state(true);

  let dialogOpen = $state(false);
  let submitting = $state(false);
  let formError = $state("");

  let reverseTarget = $state<PaymentRow | null>(null);
  let reverseReason = $state("");
  let reversing = $state(false);
  let reverseError = $state("");

  let direction = $state<"inbound" | "outbound">("inbound");
  let contactId = $state("");
  let documentId = $state("");
  let cashAccountId = $state("");
  let paymentDate = $state(new Date().toISOString().slice(0, 10));
  let currency = $state("THB");
  let grossAmountTx = $state("");
  let bankFeeTx = $state("0");
  let whtDeductedTx = $state("0");
  let taxBorneBy = $state<"payee" | "payer_one_time" | "payer_recurring">("payee");
  let settlementFxRate = $state("");

  const contactById = $derived(new Map(contacts.map((c) => [c.id, c])));
  const cashAccounts = $derived(bankAccounts.filter((b) => b.isActive));
  const candidateDocs = $derived.by(() => {
    const wantType = direction === "inbound" ? "invoice" : "bill";
    return openDocs.filter((d) => {
      const openUnits = parseDecimalUnits(String(d.open_balance_tx ?? "0")) ?? 0n;
      return openUnits > 0n && d.doc_type === wantType && (!contactId || d.contact_id === contactId);
    });
  });

  const netCashUnits = $derived.by(() => {
    const gross = parseDecimalUnits(grossAmountTx);
    const fee = parseDecimalUnits(bankFeeTx);
    const wht = parseDecimalUnits(whtDeductedTx);
    if (gross === null || fee === null || wht === null) return null;
    if (direction === "inbound") {
      return gross - fee - wht;
    }
    return taxBorneBy === "payee" ? gross + fee - wht : gross + fee;
  });

  const canSubmit = $derived(
    Boolean(contactId) &&
      Boolean(documentId) &&
      Boolean(cashAccountId) &&
      Boolean(paymentDate) &&
      netCashUnits !== null &&
      netCashUnits > 0n &&
      (parseDecimalUnits(grossAmountTx) ?? 0n) > 0n,
  );

  async function load() {
    loading = true;
    try {
      const [pRes, cRes, bRes, dRes] = await Promise.all([
        apiFetch<{ items: PaymentRow[] }>("/api/v1/settlements"),
        apiFetch<{ items: ContactRow[] }>("/api/v1/contacts?includeArchived=true"),
        apiFetch<{ items: BankAccountOption[] }>("/api/v1/bank-accounts"),
        apiFetch<{ items: OpenDocRow[] }>("/api/v1/documents"),
      ]);
      payments = pRes.items;
      contacts = cRes.items;
      bankAccounts = bRes.items;
      openDocs = dRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  function openDialog() {
    formError = "";
    direction = "inbound";
    contactId = contacts[0]?.id ?? "";
    documentId = "";
    cashAccountId = cashAccounts[0]?.glAccountId ?? "";
    paymentDate = new Date().toISOString().slice(0, 10);
    currency = workspace.activeEntity?.functionalCurrency ?? "THB";
    grossAmountTx = "";
    bankFeeTx = "0";
    whtDeductedTx = "0";
    taxBorneBy = "payee";
    settlementFxRate = "";
    dialogOpen = true;
  }

  function handleDocSelect(id: string) {
    documentId = id;
    const doc = openDocs.find((d) => d.id === id);
    if (doc) {
      contactId = doc.contact_id;
      currency = doc.currency;
      grossAmountTx = doc.open_balance_tx;
    }
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!canSubmit || submitting || netCashUnits === null) return;
    formError = "";
    submitting = true;
    try {
      const gross = formatDecimalUnits(parseDecimalUnits(grossAmountTx) ?? 0n);
      const fee = formatDecimalUnits(parseDecimalUnits(bankFeeTx) ?? 0n);
      const wht = formatDecimalUnits(parseDecimalUnits(whtDeductedTx) ?? 0n);
      const net = formatDecimalUnits(netCashUnits);
      const funcCcy = (workspace.activeEntity?.functionalCurrency ?? "THB").toUpperCase();
      const ccy = currency.trim().toUpperCase();

      await apiFetch("/api/v1/settlements", {
        method: "POST",
        idempotencyKey: `web-settlement-${documentId}-${Date.now()}`,
        body: JSON.stringify({
          direction,
          contactId,
          paymentDate,
          currency: ccy,
          grossAmountTx: gross,
          bankFeeTx: fee,
          whtDeductedTx: wht,
          netCashTx: net,
          ...(direction === "outbound" ? { taxBorneBy } : {}),
          ...(ccy !== funcCcy && settlementFxRate.trim()
            ? { settlementFxRate: settlementFxRate.trim(), settlementFxType: "execution" }
            : {}),
          cashAccountId,
          allocations: [{ documentId, allocatedDocCcy: gross }],
        }),
      });
      toast.success(workspace.t.toasts.settlementPosted);
      dialogOpen = false;
      await load();
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        formError = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        formError = err instanceof Error ? err.message : workspace.t.toasts.updateFailed;
      }
    } finally {
      submitting = false;
    }
  }

  function openReverseDialog(payment: PaymentRow) {
    reverseTarget = payment;
    reverseReason = "";
    reverseError = "";
  }

  async function handleReverseSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!reverseTarget || !reverseReason.trim() || reversing) return;
    reverseError = "";
    reversing = true;
    try {
      await apiFetch(`/api/v1/settlements/${reverseTarget.id}/reverse`, {
        method: "POST",
        body: JSON.stringify({ reason: reverseReason.trim() }),
      });
      toast.success(workspace.t.toasts.paymentReversed);
      reverseTarget = null;
      await load();
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        reverseError = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        reverseError = err instanceof Error ? err.message : workspace.t.toasts.updateFailed;
      }
    } finally {
      reversing = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.settlements} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.settlements.title}</h1>
      <p class="text-muted-foreground text-sm">
        {workspace.t.settlements.subtitle}
      </p>
    </div>

    <Button
      id="settlements-record-btn"
      data-testid="settlements-record-btn"
      size="sm"
      onclick={openDialog}
    >
      <PlusIcon data-icon="inline-start" />
      {workspace.t.settlements.recordSettlement}
    </Button>
  </div>

  <Card.Root>
    <Card.Header>
      <div class="flex items-center gap-2">
        <ArrowLeftRightIcon class="text-muted-foreground size-4" />
        <Card.Title class="text-base">{workspace.t.settlements.recordedTitle}</Card.Title>
        <Badge variant="secondary" class="font-numeric">{payments.length}</Badge>
      </div>
      <Card.Description>
        {workspace.t.settlements.recordedDesc}
      </Card.Description>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if payments.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <ArrowLeftRightIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.settlements.emptyTitle}</Empty.Title>
            <Empty.Description>
              {workspace.t.settlements.emptyDesc}
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head class="w-32">{workspace.t.common.date}</Table.Head>
                <Table.Head>{workspace.t.settlements.colDirection}</Table.Head>
                <Table.Head>{workspace.t.settlements.colCounterparty}</Table.Head>
                <Table.Head class="text-right">{workspace.t.settlements.colGross}</Table.Head>
                <Table.Head class="text-right">{workspace.t.settlements.colWht}</Table.Head>
                <Table.Head class="text-right">{workspace.t.settlements.colBankFee}</Table.Head>
                <Table.Head class="text-right">{workspace.t.settlements.colNetCash}</Table.Head>
                <Table.Head class="text-right">{workspace.t.common.actions}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each payments as p (p.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric text-xs font-medium">{p.payment_date}</Table.Cell>
                  <Table.Cell>
                    <div class="flex items-center gap-1.5">
                      <Badge variant={p.direction === "inbound" ? "success" : "outline"}>
                        {#if p.direction === "inbound"}
                          <ArrowDownLeftIcon data-icon="inline-start" />
                          {workspace.t.settlements.inbound}
                        {:else}
                          <ArrowUpRightIcon data-icon="inline-start" />
                          {workspace.t.settlements.outbound}
                        {/if}
                      </Badge>
                      {#if p.status === "reversed"}
                        <Badge variant="secondary">{workspace.t.statuses.reversed}</Badge>
                      {/if}
                    </div>
                  </Table.Cell>
                  <Table.Cell class="font-medium">
                    {contactById.get(p.contact_id)?.name ?? p.contact_id.slice(0, 8)}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right">
                    {p.currency} {formatMoneyDisplay(p.gross_amount_tx)}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-muted-foreground text-right">
                    {formatMoneyDisplay(p.wht_deducted_tx)}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-muted-foreground text-right">
                    {formatMoneyDisplay(p.bank_fee_tx)}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right font-semibold">
                    {p.currency} {formatMoneyDisplay(p.net_cash_tx)}
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    {#if p.status !== "reversed"}
                      <Button
                        size="xs"
                        variant="ghost"
                        onclick={() => openReverseDialog(p)}
                      >
                        <RotateCcwIcon data-icon="inline-start" />
                        {workspace.t.settlements.reversePayment}
                      </Button>
                    {/if}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <Dialog.Root
    open={dialogOpen}
    onOpenChange={(next) => {
      if (!next) dialogOpen = false;
    }}
  >
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.settlements.recordSettlement}</Dialog.Title>
        <Dialog.Description>
          {workspace.t.settlements.dialogDesc}
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>{workspace.t.settlements.settlementFailed}</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <Field.FieldGroup>
          <Field.Field>
            <Field.FieldLabel>{workspace.t.settlements.directionLabel}</Field.FieldLabel>
            <ToggleGroup.Root
              type="single"
              value={direction}
              onValueChange={(v) => {
                if (v === "inbound" || v === "outbound") {
                  direction = v;
                  documentId = "";
                }
              }}
              size="sm"
              class="bg-muted w-full rounded-lg p-1"
              aria-label={workspace.t.settlements.directionLabel}
            >
              <ToggleGroup.Item value="inbound" class="flex-1 text-xs">
                {workspace.t.settlements.inboundAr}
              </ToggleGroup.Item>
              <ToggleGroup.Item value="outbound" class="flex-1 text-xs">
                {workspace.t.settlements.outboundAp}
              </ToggleGroup.Item>
            </ToggleGroup.Root>
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="settle-doc">{workspace.t.settlements.openDocument}</Field.FieldLabel>
            <Select.Root
              type="single"
              value={documentId}
              onValueChange={(v) => {
                if (v) handleDocSelect(v);
              }}
            >
              <Select.Trigger id="settle-doc" class="w-full">
                <span class="truncate">
                  {openDocs.find((d) => d.id === documentId)?.doc_number ??
                    (candidateDocs.length === 0
                      ? workspace.t.settlements.noOpenDocs
                      : workspace.t.settlements.selectOpenDoc)}
                </span>
              </Select.Trigger>
              <Select.Content class="max-h-60">
                {#each candidateDocs as doc (doc.id)}
                  <Select.Item
                    value={doc.id}
                    label={`${doc.doc_number} (${doc.currency} ${doc.open_balance_tx})`}
                  >
                    <span class="font-numeric mr-2 font-medium">{doc.doc_number}</span>
                    <span class="text-muted-foreground font-numeric text-xs">
                      {doc.currency} {formatMoneyDisplay(doc.open_balance_tx)}
                    </span>
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>

          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="settle-date">{workspace.t.settlements.paymentDate}</Field.FieldLabel>
              <Input id="settle-date" type="date" class="font-numeric" bind:value={paymentDate} required />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="settle-cash-acct">
                {workspace.t.settlements.cashBankAccount}
              </Field.FieldLabel>
              <Select.Root
                type="single"
                value={cashAccountId}
                onValueChange={(v) => {
                  cashAccountId = v;
                }}
              >
                <Select.Trigger id="settle-cash-acct" class="w-full">
                  <span class="truncate">
                    {cashAccounts.find((b) => b.glAccountId === cashAccountId)
                      ? `${cashAccounts.find((b) => b.glAccountId === cashAccountId)?.glAccountCode} · ${cashAccounts.find((b) => b.glAccountId === cashAccountId)?.name} (${cashAccounts.find((b) => b.glAccountId === cashAccountId)?.currency})`
                      : cashAccounts.length === 0
                        ? workspace.t.settlements.noBankAccountsHint
                        : workspace.t.settlements.selectCashAccount}
                  </span>
                </Select.Trigger>
                <Select.Content class="max-h-60">
                  {#each cashAccounts as bank (bank.id)}
                    <Select.Item
                      value={bank.glAccountId}
                      label={`${bank.glAccountCode} · ${bank.name} (${bank.currency})`}
                    >
                      <span class="font-numeric text-muted-foreground mr-2 text-xs">
                        {bank.glAccountCode}
                      </span>
                      <span class="truncate">{bank.name}</span>
                      <Badge variant="secondary" class="font-numeric ml-auto text-[10px]">
                        {bank.currency}
                      </Badge>
                    </Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </Field.Field>
          </div>

          <div class="grid gap-3 sm:grid-cols-3">
            <Field.Field>
              <Field.FieldLabel for="settle-gross">
                {workspace.t.settlements.colGross} ({currency})
              </Field.FieldLabel>
              <Input
                id="settle-gross"
                inputmode="decimal"
                class="font-numeric"
                bind:value={grossAmountTx}
                required
              />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="settle-wht">{workspace.t.settlements.whtDeducted}</Field.FieldLabel>
              <Input
                id="settle-wht"
                inputmode="decimal"
                class="font-numeric"
                bind:value={whtDeductedTx}
              />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="settle-fee">{workspace.t.settlements.bankFee}</Field.FieldLabel>
              <Input
                id="settle-fee"
                inputmode="decimal"
                class="font-numeric"
                bind:value={bankFeeTx}
              />
            </Field.Field>
          </div>

          {#if direction === "outbound" && (parseDecimalUnits(whtDeductedTx) ?? 0n) > 0n}
            <Field.Field>
              <Field.FieldLabel for="settle-tax-borne">
                {workspace.t.documents.taxBorneByLabel}
              </Field.FieldLabel>
              <Select.Root
                type="single"
                value={taxBorneBy}
                onValueChange={(v) => {
                  if (v === "payee" || v === "payer_one_time" || v === "payer_recurring") {
                    taxBorneBy = v;
                  }
                }}
              >
                <Select.Trigger id="settle-tax-borne" class="w-full text-xs">
                  <span class="truncate">
                    {taxBorneBy === "payer_one_time"
                      ? workspace.t.documents.taxBornePayerOneTime
                      : taxBorneBy === "payer_recurring"
                        ? workspace.t.documents.taxBornePayerRecurring
                        : workspace.t.documents.taxBornePayee}
                  </span>
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="payee" label={workspace.t.documents.taxBornePayee}>
                    {workspace.t.documents.taxBornePayee}
                  </Select.Item>
                  <Select.Item
                    value="payer_one_time"
                    label={workspace.t.documents.taxBornePayerOneTime}
                  >
                    {workspace.t.documents.taxBornePayerOneTime}
                  </Select.Item>
                  <Select.Item
                    value="payer_recurring"
                    label={workspace.t.documents.taxBornePayerRecurring}
                  >
                    {workspace.t.documents.taxBornePayerRecurring}
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Field.Field>
          {/if}

          {#if currency.trim().toUpperCase() !== (workspace.activeEntity?.functionalCurrency ?? "THB").toUpperCase()}
            <Field.Field>
              <Field.FieldLabel for="settle-fx">{workspace.t.settlements.settlementFx}</Field.FieldLabel>
              <Input
                id="settle-fx"
                inputmode="decimal"
                class="font-numeric"
                bind:value={settlementFxRate}
                placeholder={workspace.t.settlements.settlementFxPlaceholder}
              />
            </Field.Field>
          {/if}

          <div class="bg-muted/40 flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
            <span class="text-muted-foreground">{workspace.t.settlements.calculatedNetCash}</span>
            <strong class="font-numeric text-sm">
              {currency} {netCashUnits !== null ? formatMoneyDisplay(formatDecimalUnits(netCashUnits)) : "—"}
            </strong>
          </div>
        </Field.FieldGroup>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (dialogOpen = false)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={submitting || !canSubmit}>
            {#if submitting}
              <Spinner data-icon="inline-start" />
              {workspace.t.documents.posting}
            {:else}
              {workspace.t.settlements.postSettlement}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <Dialog.Root
    open={Boolean(reverseTarget)}
    onOpenChange={(next) => {
      if (!next) reverseTarget = null;
    }}
  >
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.settlements.reverseTitle}</Dialog.Title>
        <Dialog.Description>{workspace.t.settlements.reverseDesc}</Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleReverseSubmit}>
        {#if reverseError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>{workspace.t.common.error}</Alert.Title>
            <Alert.Description>{reverseError}</Alert.Description>
          </Alert.Root>
        {/if}
        <Field.Field>
          <Field.FieldLabel for="reverse-payment-reason">
            {workspace.t.settlements.reverseReason}
          </Field.FieldLabel>
          <Input
            id="reverse-payment-reason"
            bind:value={reverseReason}
            placeholder={workspace.t.settlements.reverseReasonPlaceholder}
            required
          />
        </Field.Field>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (reverseTarget = null)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" variant="destructive" disabled={reversing || !reverseReason.trim()}>
            {#if reversing}
              <Spinner data-icon="inline-start" />
              {workspace.t.settlements.reversing}
            {:else}
              <RotateCcwIcon data-icon="inline-start" />
              {workspace.t.settlements.confirmReverse}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
