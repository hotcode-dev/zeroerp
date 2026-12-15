<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import type {
    ContactOption,
    DocumentAccountOption,
    DocumentDraftKind,
    NewDocumentSubmitInput,
  } from "#lib/api/documents.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatDecimalUnits, parseDecimalUnits } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import AlertTriangleIcon from "@lucide/svelte/icons/triangle-alert";
  import CheckIcon from "@lucide/svelte/icons/check";
  import FilePlus2Icon from "@lucide/svelte/icons/file-plus-2";
  import UserPlusIcon from "@lucide/svelte/icons/user-plus";

  interface Props {
    open: boolean;
    contacts: ContactOption[];
    accounts: DocumentAccountOption[];
    defaultCurrency: string;
    submitting?: boolean;
    error?: string;
    onClose: () => void;
    onCreateContact?: (input: {
      name: string;
      contactType: "vendor" | "customer";
      legalType: "corporate" | "individual" | "foreign_corporate";
    }) => Promise<string | null>;
    onSubmit: (input: NewDocumentSubmitInput) => void | Promise<void>;
  }

  const {
    open,
    contacts,
    accounts,
    defaultCurrency,
    submitting = false,
    error = "",
    onClose,
    onCreateContact,
    onSubmit,
  }: Props = $props();

  let kind = $state<DocumentDraftKind>("core.expense");
  let contactId = $state("");
  let accountId = $state("");
  let docDate = $state(new Date().toISOString().slice(0, 10));
  let dueDate = $state("");
  let currency = $state("THB");
  let fxRate = $state("");
  let amount = $state("");
  let description = $state("");
  let taxPoint = $state<"cash" | "accrual">("accrual");
  let taxDeductibility = $state<"deductible" | "non_deductible" | "exempt">("deductible");
  let isReverseCharge = $state(false);
  let taxBorneBy = $state<"payee" | "payer_one_time" | "payer_recurring">("payee");
  let isContinuousContract = $state(false);
  let whtIncomeType = $state("none");

  interface FxQuoteResult {
    rate: string;
    rateType: string;
    rateDate: string;
    source: string;
    lagWeekdays: number;
    staleWarning: boolean;
    botFetchDegraded: boolean;
  }

  let addingContact = $state(false);
  let newContactName = $state("");
  let newContactLegalType = $state<"corporate" | "individual" | "foreign_corporate">("corporate");
  let creatingContact = $state(false);
  let submitMode = $state<"draft" | "post">("post");
  let fxQuote = $state<FxQuoteResult | null>(null);
  let fxQuoteLoading = $state(false);
  let fxQuoteError = $state("");

  const activeAccounts = $derived.by(() => {
    const preferredType = kind === "core.invoice" ? "revenue" : "expense";
    return accounts
      .filter((a) => a.is_active)
      .toSorted((a, b) => {
        const aPref = a.account_type === preferredType ? 0 : 1;
        const bPref = b.account_type === preferredType ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
        return a.code.localeCompare(b.code);
      });
  });

  const needsFxRate = $derived(
    currency.trim().toUpperCase().length === 3 &&
      currency.trim().toUpperCase() !== (defaultCurrency || "THB").toUpperCase(),
  );

  const amountUnits = $derived(parseDecimalUnits(amount));
  const fxRateValid = $derived(
    !needsFxRate ||
      !fxRate.trim() ||
      (/^\d+(?:\.\d{1,10})?$/.test(fxRate.trim()) && !/^0(?:\.0+)?$/.test(fxRate.trim())),
  );
  const currencyValid = $derived(/^[A-Za-z]{3}$/.test(currency.trim()));

  const canSubmit = $derived(
    Boolean(contactId) &&
      Boolean(accountId) &&
      Boolean(docDate) &&
      Boolean(description.trim()) &&
      currencyValid &&
      fxRateValid &&
      amountUnits !== null &&
      amountUnits > 0n,
  );

  $effect(() => {
    if (open) {
      kind = "core.expense";
      contactId = contacts[0]?.id ?? "";
      accountId = "";
      docDate = new Date().toISOString().slice(0, 10);
      dueDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
      currency = (defaultCurrency || "THB").toUpperCase();
      fxRate = "";
      amount = "";
      description = "";
      taxPoint = "accrual";
      taxDeductibility = "deductible";
      isReverseCharge = false;
      taxBorneBy = "payee";
      isContinuousContract = false;
      whtIncomeType = "none";
      addingContact = contacts.length === 0;
      newContactName = "";
      newContactLegalType = "corporate";
    }
  });

  $effect(() => {
    if (open && !accountId && activeAccounts.length > 0) {
      accountId = activeAccounts[0]?.id ?? "";
    }
  });

  $effect(() => {
    const ccy = currency.trim().toUpperCase();
    const dateVal = docDate;
    const side = kind === "core.invoice" ? "ar" : "ap";

    if (!open || !needsFxRate || !/^[A-Z]{3}$/.test(ccy) || !/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) {
      fxQuote = null;
      fxQuoteLoading = false;
      fxQuoteError = "";
      return;
    }

    let cancelled = false;
    fxQuoteLoading = true;
    fxQuoteError = "";

    void (async () => {
      try {
        const res = await apiFetch<FxQuoteResult>(
          `/api/v1/ledger/fx-rates/quote?currency=${encodeURIComponent(ccy)}&date=${encodeURIComponent(dateVal)}&side=${side}`,
        );
        if (!cancelled) {
          fxQuote = res;
          fxQuoteError = "";
        }
      } catch (err) {
        if (!cancelled) {
          fxQuote = null;
          fxQuoteError =
            err instanceof Error && err.message ? err.message : workspace.t.documents.fxQuoteUnavailable;
        }
      } finally {
        if (!cancelled) {
          fxQuoteLoading = false;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  });

  function selectedContactLabel(): string {
    const found = contacts.find((c) => c.id === contactId);
    return found ? found.name : workspace.t.documents.selectCounterparty;
  }

  function selectedAccountLabel(): string {
    const found = activeAccounts.find((a) => a.id === accountId);
    return found ? `${found.code} · ${found.name_en}` : workspace.t.documents.selectAccount;
  }

  async function handleQuickAddContact() {
    if (!onCreateContact || !newContactName.trim() || creatingContact) return;
    creatingContact = true;
    try {
      const createdId = await onCreateContact({
        name: newContactName.trim(),
        contactType: kind === "core.invoice" ? "customer" : "vendor",
        legalType: newContactLegalType,
      });
      if (createdId) {
        contactId = createdId;
        newContactName = "";
        addingContact = false;
      }
    } finally {
      creatingContact = false;
    }
  }

  function submitForm(postImmediately: boolean) {
    if (!canSubmit || submitting || amountUnits === null) return;
    submitMode = postImmediately ? "post" : "draft";
    const contact = contacts.find((c) => c.id === contactId);
    const contactName = contact?.name ?? "";
    const normalizedCurrency = currency.trim().toUpperCase();

    void onSubmit({
      moduleId: kind === "core.invoice" ? "core.invoicing" : "core.expenses",
      kind,
      postImmediately,
      payload: {
        contactId,
        contactName,
        ...(kind === "core.expense" ? { vendorName: contactName } : {}),
        accountId,
        docDate,
        ...(dueDate ? { dueDate } : {}),
        currency: normalizedCurrency,
        ...(needsFxRate && fxRate.trim() ? { fxRate: fxRate.trim() } : {}),
        amount: formatDecimalUnits(amountUnits),
        description: description.trim(),
        taxPoint,
        ...(kind === "core.expense"
          ? { taxDeductibility, isReverseCharge }
          : { taxDeductibility: "deductible", isReverseCharge: false }),
        taxBorneBy,
        isContinuousContract,
        ...(whtIncomeType !== "none" ? { whtIncomeType } : {}),
      },
    });
  }

  function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    submitForm(true);
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.documents.newDocument}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.documents.newDocDesc}
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
      {#if error}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.documents.docActionFailed}</Alert.Title>
          <Alert.Description>{error}</Alert.Description>
        </Alert.Root>
      {/if}

      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel>{workspace.t.documents.docTypeLabel}</Field.FieldLabel>
          <ToggleGroup.Root
            type="single"
            value={kind}
            onValueChange={(v) => {
              if (v === "core.expense" || v === "core.invoice") {
                kind = v;
                accountId = "";
                taxPoint = v === "core.invoice" ? "cash" : "accrual";
                if (v === "core.invoice") {
                  taxDeductibility = "deductible";
                  isReverseCharge = false;
                }
              }
            }}
            size="sm"
            class="bg-muted w-full rounded-lg p-1"
            aria-label={workspace.t.documents.docTypeLabel}
          >
            <ToggleGroup.Item
              id="new-doc-type-expense"
              data-testid="new-doc-type-expense"
              value="core.expense"
              class="flex-1 text-xs"
            >
              {workspace.t.documents.vendorBillExpense}
            </ToggleGroup.Item>
            <ToggleGroup.Item
              id="new-doc-type-invoice"
              data-testid="new-doc-type-invoice"
              value="core.invoice"
              class="flex-1 text-xs"
            >
              {workspace.t.documents.salesInvoice}
            </ToggleGroup.Item>
          </ToggleGroup.Root>
        </Field.Field>

        <Field.Field>
          <div class="flex items-center justify-between">
            <Field.FieldLabel for="doc-contact">
              {kind === "core.invoice" ? workspace.t.statuses.customer : workspace.t.statuses.vendor}
            </Field.FieldLabel>
            {#if onCreateContact}
              <Button
                id="new-doc-quick-add-contact-toggle"
                data-testid="new-doc-quick-add-contact-toggle"
                type="button"
                variant="ghost"
                size="xs"
                onclick={() => (addingContact = !addingContact)}
              >
                <UserPlusIcon data-icon="inline-start" />
                {addingContact
                  ? workspace.t.documents.selectExisting
                  : workspace.t.documents.quickAdd}
              </Button>
            {/if}
          </div>

          {#if addingContact && onCreateContact}
            <div class="bg-muted/40 flex flex-col gap-2 rounded-lg border p-3">
              <Input
                id="new-doc-quick-contact-name"
                data-testid="new-doc-quick-contact-name"
                type="text"
                placeholder={kind === "core.invoice"
                  ? workspace.t.documents.customerNamePlaceholder
                  : workspace.t.documents.vendorNamePlaceholder}
                aria-label={workspace.t.documents.addContact}
                bind:value={newContactName}
              />
              <div class="flex items-center justify-between gap-2">
                <Select.Root
                  type="single"
                  value={newContactLegalType}
                  onValueChange={(v) => {
                    if (v === "corporate" || v === "individual" || v === "foreign_corporate") {
                      newContactLegalType = v;
                    }
                  }}
                >
                  <Select.Trigger class="h-8 w-40 text-xs" aria-label={workspace.t.contacts.legalTypeLabel}>
                    {newContactLegalType === "corporate"
                      ? workspace.t.statuses.corporate
                      : newContactLegalType === "foreign_corporate"
                        ? workspace.t.statuses.foreign_corporate
                        : workspace.t.statuses.individual}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="corporate" label={workspace.t.statuses.corporate}>
                      {workspace.t.statuses.corporate}
                    </Select.Item>
                    <Select.Item value="individual" label={workspace.t.statuses.individual}>
                      {workspace.t.statuses.individual}
                    </Select.Item>
                    <Select.Item
                      value="foreign_corporate"
                      label={workspace.t.statuses.foreign_corporate}
                    >
                      {workspace.t.statuses.foreign_corporate}
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
                <Button
                  id="new-doc-quick-add-contact-submit"
                  data-testid="new-doc-quick-add-contact-submit"
                  type="button"
                  size="xs"
                  disabled={!newContactName.trim() || creatingContact}
                  onclick={handleQuickAddContact}
                >
                  {#if creatingContact}
                    <Spinner data-icon="inline-start" />
                    {workspace.t.documents.adding}
                  {:else}
                    {workspace.t.documents.addContact}
                  {/if}
                </Button>
              </div>
            </div>
          {:else}
            <Select.Root
              type="single"
              value={contactId}
              onValueChange={(v) => {
                contactId = v;
              }}
            >
              <Select.Trigger id="doc-contact" aria-label={workspace.t.inbox.colCounterparty} class="w-full">
                <span class="truncate">{selectedContactLabel()}</span>
              </Select.Trigger>
              <Select.Content class="max-h-64">
                {#each contacts as c (c.id)}
                  <Select.Item value={c.id} label={c.name}>
                    <span class="truncate">{c.name}</span>
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          {/if}
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="doc-account">
            {kind === "core.invoice"
              ? workspace.t.documents.revenueAccount
              : workspace.t.documents.expenseAccount}
          </Field.FieldLabel>
          <Select.Root
            type="single"
            value={accountId}
            onValueChange={(v) => {
              accountId = v;
            }}
          >
            <Select.Trigger id="doc-account" aria-label={workspace.t.ledger.accountCol} class="w-full">
              <span class="truncate">{selectedAccountLabel()}</span>
            </Select.Trigger>
            <Select.Content class="max-h-64">
              {#each activeAccounts as acct (acct.id)}
                <Select.Item value={acct.id} label={`${acct.code} · ${acct.name_en}`}>
                  <span class="font-numeric text-muted-foreground mr-2 text-xs">{acct.code}</span>
                  <span class="truncate">{acct.name_en}</span>
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </Field.Field>

        <div class="grid gap-3 sm:grid-cols-3">
          <Field.Field>
            <Field.FieldLabel for="doc-date">{workspace.t.documents.docDateLabel}</Field.FieldLabel>
            <Input
              id="doc-date"
              name="docDate"
              type="date"
              class="font-numeric"
              bind:value={docDate}
              required
            />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="doc-due-date">{workspace.t.documents.dueDateLabel}</Field.FieldLabel>
            <Input
              id="doc-due-date"
              name="dueDate"
              type="date"
              class="font-numeric"
              bind:value={dueDate}
            />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="doc-amount">{workspace.t.common.amount}</Field.FieldLabel>
            <Input
              id="doc-amount"
              name="amount"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              spellcheck={false}
              placeholder="0.00"
              class="font-numeric"
              bind:value={amount}
              required
            />
          </Field.Field>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="doc-currency">{workspace.t.common.currency}</Field.FieldLabel>
            <Input
              id="doc-currency"
              name="currency"
              type="text"
              maxlength={3}
              autocomplete="off"
              class="font-numeric uppercase"
              bind:value={currency}
              required
            />
          </Field.Field>

          {#if needsFxRate}
            <Field.Field>
              <Field.FieldLabel for="doc-fx-rate">{workspace.t.documents.fxRateOptional}</Field.FieldLabel>
              <Input
                id="doc-fx-rate"
                name="fxRate"
                type="text"
                inputmode="decimal"
                autocomplete="off"
                placeholder={fxQuote?.rate ?? workspace.t.documents.fxRatePlaceholder}
                class="font-numeric"
                bind:value={fxRate}
              />
              {#if !fxRateValid}
                <p class="text-destructive text-xs">{workspace.t.documents.fxRateInvalid}</p>
              {/if}
            </Field.Field>
          {/if}
        </div>

        {#if needsFxRate}
          {#if fxQuoteLoading}
            <div class="text-muted-foreground flex items-center gap-2 text-xs">
              <Spinner class="size-3.5" />
              <span>{workspace.t.documents.fxQuoteLoading}</span>
            </div>
          {:else if fxQuote}
            <div class="bg-muted/30 flex flex-col gap-1.5 rounded-lg border px-3 py-2 text-xs">
              <div class="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary" class="font-numeric">
                  {workspace.t.documents.fxQuotedBadge}: {fxQuote.rate}
                </Badge>
                <Badge variant="outline">
                  {translateCode(workspace.t, fxQuote.rateType)} · {fxQuote.rateDate}
                </Badge>
                <Badge variant="outline">
                  {translateCode(workspace.t, fxQuote.source)}
                </Badge>
              </div>
              {#if fxQuote.staleWarning}
                <div
                  role="status"
                  class="flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangleIcon class="size-3.5 shrink-0" />
                  <span>{workspace.t.documents.fxStaleWarning}</span>
                </div>
              {/if}
              {#if fxQuote.botFetchDegraded}
                <p class="text-muted-foreground">{workspace.t.documents.fxDegradedNotice}</p>
              {/if}
            </div>
          {:else if fxQuoteError}
            <p class="text-muted-foreground text-xs">{fxQuoteError}</p>
          {/if}
        {/if}

        <Field.Field>
          <Field.FieldLabel for="doc-description">{workspace.t.common.description}</Field.FieldLabel>
          <Input
            id="doc-description"
            name="description"
            type="text"
            autocomplete="off"
            placeholder={kind === "core.invoice"
              ? workspace.t.documents.descPlaceholderInvoice
              : workspace.t.documents.descPlaceholderExpense}
            bind:value={description}
            required
          />
        </Field.Field>

        <div class="bg-muted/30 flex flex-col gap-3 rounded-lg border p-3">
          <p class="text-xs font-medium">{workspace.t.documents.taxOptionsTitle}</p>

          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="doc-tax-point">{workspace.t.documents.taxPointLabel}</Field.FieldLabel>
              <Select.Root
                type="single"
                value={taxPoint}
                onValueChange={(v) => {
                  if (v === "cash" || v === "accrual") taxPoint = v;
                }}
              >
                <Select.Trigger id="doc-tax-point" class="w-full text-xs">
                  <span class="truncate">
                    {taxPoint === "accrual"
                      ? workspace.t.documents.taxPointAccrual
                      : workspace.t.documents.taxPointCash}
                  </span>
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="cash" label={workspace.t.documents.taxPointCash}>
                    {workspace.t.documents.taxPointCash}
                  </Select.Item>
                  <Select.Item value="accrual" label={workspace.t.documents.taxPointAccrual}>
                    {workspace.t.documents.taxPointAccrual}
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Field.Field>

            {#if kind === "core.expense"}
              <Field.Field>
                <Field.FieldLabel for="doc-tax-deduct">
                  {workspace.t.documents.taxDeductibilityLabel}
                </Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={taxDeductibility}
                  onValueChange={(v) => {
                    if (v === "deductible" || v === "non_deductible" || v === "exempt") {
                      taxDeductibility = v;
                    }
                  }}
                >
                  <Select.Trigger id="doc-tax-deduct" class="w-full text-xs">
                    <span class="truncate">
                      {taxDeductibility === "non_deductible"
                        ? workspace.t.documents.taxNonDeductible
                        : taxDeductibility === "exempt"
                          ? workspace.t.documents.taxExempt
                          : workspace.t.documents.taxDeductible}
                    </span>
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="deductible" label={workspace.t.documents.taxDeductible}>
                      {workspace.t.documents.taxDeductible}
                    </Select.Item>
                    <Select.Item
                      value="non_deductible"
                      label={workspace.t.documents.taxNonDeductible}
                    >
                      {workspace.t.documents.taxNonDeductible}
                    </Select.Item>
                    <Select.Item value="exempt" label={workspace.t.documents.taxExempt}>
                      {workspace.t.documents.taxExempt}
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>
            {/if}
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="doc-wht-type">
                {workspace.t.documents.whtIncomeTypeLabel}
              </Field.FieldLabel>
              <Select.Root
                type="single"
                value={whtIncomeType}
                onValueChange={(v) => {
                  whtIncomeType = v;
                }}
              >
                <Select.Trigger id="doc-wht-type" class="w-full text-xs">
                  <span class="truncate">
                    {whtIncomeType === "transport"
                      ? workspace.t.documents.whtTransport
                      : whtIncomeType === "advertising"
                        ? workspace.t.documents.whtAdvertising
                        : whtIncomeType === "service_professional"
                          ? workspace.t.documents.whtService
                          : whtIncomeType === "contractor"
                            ? workspace.t.documents.whtContractor
                            : whtIncomeType === "rent_property"
                              ? workspace.t.documents.whtRent
                              : whtIncomeType === "prize"
                                ? workspace.t.documents.whtPrize
                                : whtIncomeType === "foreign_service_pnd54"
                                  ? workspace.t.documents.whtForeignPnd54
                                  : workspace.t.documents.whtNone}
                  </span>
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="none" label={workspace.t.documents.whtNone}>
                    {workspace.t.documents.whtNone}
                  </Select.Item>
                  <Select.Item value="transport" label={workspace.t.documents.whtTransport}>
                    {workspace.t.documents.whtTransport}
                  </Select.Item>
                  <Select.Item value="advertising" label={workspace.t.documents.whtAdvertising}>
                    {workspace.t.documents.whtAdvertising}
                  </Select.Item>
                  <Select.Item
                    value="service_professional"
                    label={workspace.t.documents.whtService}
                  >
                    {workspace.t.documents.whtService}
                  </Select.Item>
                  <Select.Item value="contractor" label={workspace.t.documents.whtContractor}>
                    {workspace.t.documents.whtContractor}
                  </Select.Item>
                  <Select.Item value="rent_property" label={workspace.t.documents.whtRent}>
                    {workspace.t.documents.whtRent}
                  </Select.Item>
                  <Select.Item value="prize" label={workspace.t.documents.whtPrize}>
                    {workspace.t.documents.whtPrize}
                  </Select.Item>
                  <Select.Item
                    value="foreign_service_pnd54"
                    label={workspace.t.documents.whtForeignPnd54}
                  >
                    {workspace.t.documents.whtForeignPnd54}
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Field.Field>

            <Field.Field>
              <Field.FieldLabel for="doc-tax-borne">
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
                <Select.Trigger id="doc-tax-borne" class="w-full text-xs">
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
          </div>

          <div class="flex flex-col gap-2 text-xs">
            {#if kind === "core.expense"}
              <label class="flex items-center gap-2">
                <input
                  id="doc-reverse-charge"
                  type="checkbox"
                  bind:checked={isReverseCharge}
                  class="accent-primary size-3.5 rounded"
                />
                <span>{workspace.t.documents.reverseChargeLabel}</span>
              </label>
            {/if}
            <label class="flex items-center gap-2">
              <input
                id="doc-continuous-contract"
                type="checkbox"
                bind:checked={isContinuousContract}
                class="accent-primary size-3.5 rounded"
              />
              <span>{workspace.t.documents.continuousContractLabel}</span>
            </label>
          </div>
        </div>
      </Field.FieldGroup>

      <Dialog.Footer class="flex-wrap gap-2">
        <Button
          id="new-doc-cancel-btn"
          data-testid="new-doc-cancel-btn"
          type="button"
          variant="outline"
          onclick={onClose}
          disabled={submitting}
        >
          {workspace.t.common.cancel}
        </Button>
        <Button
          id="new-doc-save-draft-btn"
          data-testid="new-doc-save-draft-btn"
          type="button"
          variant="secondary"
          disabled={submitting || !canSubmit}
          onclick={() => submitForm(false)}
        >
          {#if submitting && submitMode === "draft"}
            <Spinner data-icon="inline-start" />
            {workspace.t.common.saving}
          {:else}
            <FilePlus2Icon data-icon="inline-start" />
            {workspace.t.documents.saveAsDraft}
          {/if}
        </Button>
        <Button
          id="new-doc-create-post-btn"
          data-testid="new-doc-create-post-btn"
          type="submit"
          disabled={submitting || !canSubmit}
        >
          {#if submitting && submitMode === "post"}
            <Spinner data-icon="inline-start" />
            {workspace.t.documents.posting}
          {:else}
            <CheckIcon data-icon="inline-start" />
            {workspace.t.documents.createAndPost}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
