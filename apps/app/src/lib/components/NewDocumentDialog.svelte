<script lang="ts">
  import type {
    ContactOption,
    DocumentAccountOption,
    DocumentDraftKind,
    NewDocumentSubmitInput,
  } from "#lib/api/documents.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { formatDecimalUnits, parseDecimalUnits } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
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
  let currency = $state("THB");
  let fxRate = $state("");
  let amount = $state("");
  let description = $state("");

  let addingContact = $state(false);
  let newContactName = $state("");
  let newContactLegalType = $state<"corporate" | "individual" | "foreign_corporate">("corporate");
  let creatingContact = $state(false);
  let submitMode = $state<"draft" | "post">("post");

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
    !needsFxRate || !fxRate.trim() || /^\d+(?:\.\d{1,6})?$/.test(fxRate.trim()),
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
      currency = (defaultCurrency || "THB").toUpperCase();
      fxRate = "";
      amount = "";
      description = "";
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

  function selectedContactLabel(): string {
    const found = contacts.find((c) => c.id === contactId);
    return found ? found.name : "Select counterparty…";
  }

  function selectedAccountLabel(): string {
    const found = activeAccounts.find((a) => a.id === accountId);
    return found ? `${found.code} · ${found.name_en}` : "Select account…";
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
        currency: normalizedCurrency,
        ...(needsFxRate && fxRate.trim() ? { fxRate: fxRate.trim() } : {}),
        amount: formatDecimalUnits(amountUnits),
        description: description.trim(),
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
      <Dialog.Title>New Document</Dialog.Title>
      <Dialog.Description>
        Create a vendor bill/expense or sales invoice draft, or post it straight to the ledger.
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
      {#if error}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>Document action failed</Alert.Title>
          <Alert.Description>{error}</Alert.Description>
        </Alert.Root>
      {/if}

      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel>Document Type</Field.FieldLabel>
          <ToggleGroup.Root
            type="single"
            value={kind}
            onValueChange={(v) => {
              if (v === "core.expense" || v === "core.invoice") {
                kind = v;
                accountId = "";
              }
            }}
            size="sm"
            class="bg-muted w-full rounded-lg p-1"
            aria-label="Document type"
          >
            <ToggleGroup.Item value="core.expense" class="flex-1 text-xs">
              Vendor Bill / Expense
            </ToggleGroup.Item>
            <ToggleGroup.Item value="core.invoice" class="flex-1 text-xs">
              Sales Invoice
            </ToggleGroup.Item>
          </ToggleGroup.Root>
        </Field.Field>

        <Field.Field>
          <div class="flex items-center justify-between">
            <Field.FieldLabel for="doc-contact">
              {kind === "core.invoice" ? "Customer" : "Vendor"}
            </Field.FieldLabel>
            {#if onCreateContact}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onclick={() => (addingContact = !addingContact)}
              >
                <UserPlusIcon data-icon="inline-start" />
                {addingContact ? "Select Existing" : "Quick Add"}
              </Button>
            {/if}
          </div>

          {#if addingContact && onCreateContact}
            <div class="bg-muted/40 flex flex-col gap-2 rounded-lg border p-3">
              <Input
                type="text"
                placeholder={kind === "core.invoice" ? "Customer name…" : "Vendor name…"}
                aria-label="New contact name"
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
                  <Select.Trigger class="h-8 w-40 text-xs" aria-label="Legal type">
                    {newContactLegalType === "corporate"
                      ? "Corporate"
                      : newContactLegalType === "foreign_corporate"
                        ? "Foreign Corporate"
                        : "Individual"}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="corporate" label="Corporate">Corporate</Select.Item>
                    <Select.Item value="individual" label="Individual">Individual</Select.Item>
                    <Select.Item value="foreign_corporate" label="Foreign Corporate">
                      Foreign Corporate
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
                <Button
                  type="button"
                  size="xs"
                  disabled={!newContactName.trim() || creatingContact}
                  onclick={handleQuickAddContact}
                >
                  {#if creatingContact}
                    <Spinner data-icon="inline-start" />
                    Adding…
                  {:else}
                    Add Contact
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
              <Select.Trigger id="doc-contact" aria-label="Counterparty" class="w-full">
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
            {kind === "core.invoice" ? "Revenue Account" : "Expense Account"}
          </Field.FieldLabel>
          <Select.Root
            type="single"
            value={accountId}
            onValueChange={(v) => {
              accountId = v;
            }}
          >
            <Select.Trigger id="doc-account" aria-label="Ledger account" class="w-full">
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

        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="doc-date">Document Date</Field.FieldLabel>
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
            <Field.FieldLabel for="doc-amount">Amount</Field.FieldLabel>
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
            <Field.FieldLabel for="doc-currency">Currency</Field.FieldLabel>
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
              <Field.FieldLabel for="doc-fx-rate">FX Rate (optional)</Field.FieldLabel>
              <Input
                id="doc-fx-rate"
                name="fxRate"
                type="text"
                inputmode="decimal"
                autocomplete="off"
                placeholder="Uses daily rate if blank"
                class="font-numeric"
                bind:value={fxRate}
              />
            </Field.Field>
          {/if}
        </div>

        <Field.Field>
          <Field.FieldLabel for="doc-description">Description</Field.FieldLabel>
          <Input
            id="doc-description"
            name="description"
            type="text"
            autocomplete="off"
            placeholder={kind === "core.invoice"
              ? "e.g. Consulting services…"
              : "e.g. Cloud hosting subscription…"}
            bind:value={description}
            required
          />
        </Field.Field>
      </Field.FieldGroup>

      <Dialog.Footer class="flex-wrap gap-2">
        <Button type="button" variant="outline" onclick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={submitting || !canSubmit}
          onclick={() => submitForm(false)}
        >
          {#if submitting && submitMode === "draft"}
            <Spinner data-icon="inline-start" />
            Saving…
          {:else}
            <FilePlus2Icon data-icon="inline-start" />
            Save as Draft
          {/if}
        </Button>
        <Button type="submit" disabled={submitting || !canSubmit}>
          {#if submitting && submitMode === "post"}
            <Spinner data-icon="inline-start" />
            Posting…
          {:else}
            <CheckIcon data-icon="inline-start" />
            Create &amp; Post
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
