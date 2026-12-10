<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Spinner } from "$lib/components/ui/spinner";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import { toast } from "svelte-sonner";

  export type LedgerAdminDialogMode = "account" | "period" | "fx" | null;

  interface Props {
    mode: LedgerAdminDialogMode;
    defaultCurrency: string;
    onClose: () => void;
    onSuccess: () => void | Promise<void>;
  }

  const { mode, defaultCurrency, onClose, onSuccess }: Props = $props();

  let submitting = $state(false);
  let formError = $state("");

  // Account fields
  let acctCode = $state("");
  let acctNameEn = $state("");
  let acctNameLocal = $state("");
  let acctType = $state<"asset" | "liability" | "equity" | "revenue" | "expense">("expense");
  let normalBalance = $state<"debit" | "credit">("debit");

  // Period fields
  let periodName = $state("");
  let startDate = $state("");
  let endDate = $state("");

  // FX fields
  let baseCurrency = $state("USD");
  let quoteCurrency = $state("THB");
  let rateDate = $state(new Date().toISOString().slice(0, 10));
  let rateType = $state<"central_bank_buy" | "central_bank_sell" | "mid" | "execution">("mid");
  let rate = $state("");
  let source = $state("manual");

  $effect(() => {
    formError = "";
    if (mode === "account") {
      acctCode = "";
      acctNameEn = "";
      acctNameLocal = "";
      acctType = "expense";
      normalBalance = "debit";
    } else if (mode === "period") {
      const ym = new Date().toISOString().slice(0, 7);
      periodName = ym;
      startDate = `${ym}-01`;
      endDate = `${ym}-28`;
    } else if (mode === "fx") {
      baseCurrency = defaultCurrency === "USD" ? "EUR" : "USD";
      quoteCurrency = defaultCurrency || "THB";
      rateDate = new Date().toISOString().slice(0, 10);
      rateType = "central_bank_buy";
      rate = "";
      source = "manual";
    }
  });

  async function submitAccount(e: SubmitEvent) {
    e.preventDefault();
    if (!acctCode.trim() || !acctNameEn.trim() || submitting) return;
    formError = "";
    submitting = true;
    try {
      await apiFetch("/api/v1/ledger/accounts", {
        method: "POST",
        body: JSON.stringify({
          code: acctCode.trim(),
          nameEn: acctNameEn.trim(),
          ...(acctNameLocal.trim() ? { nameLocal: acctNameLocal.trim() } : {}),
          accountType: acctType,
          normalBalance,
        }),
      });
      toast.success(`Created account ${acctCode.trim()} ${acctNameEn.trim()}.`);
      onClose();
      await onSuccess();
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to create account.";
    } finally {
      submitting = false;
    }
  }

  async function submitPeriod(e: SubmitEvent) {
    e.preventDefault();
    if (!periodName.trim() || !startDate || !endDate || submitting) return;
    formError = "";
    submitting = true;
    try {
      await apiFetch("/api/v1/ledger/periods", {
        method: "POST",
        body: JSON.stringify({
          name: periodName.trim(),
          startDate,
          endDate,
        }),
      });
      toast.success(`Created fiscal period ${periodName.trim()}.`);
      onClose();
      await onSuccess();
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to create fiscal period.";
    } finally {
      submitting = false;
    }
  }

  async function submitFx(e: SubmitEvent) {
    e.preventDefault();
    if (!rate.trim() || submitting) return;
    formError = "";
    submitting = true;
    try {
      await apiFetch("/api/v1/ledger/fx-rates", {
        method: "POST",
        body: JSON.stringify({
          baseCurrency: baseCurrency.trim().toUpperCase(),
          quoteCurrency: quoteCurrency.trim().toUpperCase(),
          rateDate,
          rateType,
          rate: rate.trim(),
          source: source.trim() || "manual",
        }),
      });
      toast.success(
        `Recorded ${baseCurrency.toUpperCase()}/${quoteCurrency.toUpperCase()} rate ${rate.trim()}.`,
      );
      onClose();
      await onSuccess();
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to record FX rate.";
    } finally {
      submitting = false;
    }
  }
</script>

<!-- New Ledger Account -->
<Dialog.Root
  open={mode === "account"}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>New Ledger Account</Dialog.Title>
      <Dialog.Description>
        Add an account to the Chart of Accounts. Accounts can be soft-archived and restored anytime.
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={submitAccount}>
      {#if formError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>Error</Alert.Title>
          <Alert.Description>{formError}</Alert.Description>
        </Alert.Root>
      {/if}
      <Field.FieldGroup>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="acct-code">Account Code</Field.FieldLabel>
            <Input id="acct-code" class="font-numeric" bind:value={acctCode} placeholder="5310" required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="acct-type">Account Class</Field.FieldLabel>
            <Select.Root
              type="single"
              value={acctType}
              onValueChange={(v) => {
                if (
                  v === "asset" ||
                  v === "liability" ||
                  v === "equity" ||
                  v === "revenue" ||
                  v === "expense"
                ) {
                  acctType = v;
                  normalBalance = v === "asset" || v === "expense" ? "debit" : "credit";
                }
              }}
            >
              <Select.Trigger id="acct-type" class="w-full capitalize">{acctType}</Select.Trigger>
              <Select.Content>
                <Select.Item value="asset" label="Asset">Asset</Select.Item>
                <Select.Item value="liability" label="Liability">Liability</Select.Item>
                <Select.Item value="equity" label="Equity">Equity</Select.Item>
                <Select.Item value="revenue" label="Revenue">Revenue</Select.Item>
                <Select.Item value="expense" label="Expense">Expense</Select.Item>
              </Select.Content>
            </Select.Root>
          </Field.Field>
        </div>
        <Field.Field>
          <Field.FieldLabel for="acct-name-en">Name (English)</Field.FieldLabel>
          <Input id="acct-name-en" bind:value={acctNameEn} placeholder="Software Subscriptions" required />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="acct-name-local">Name (Local / TH)</Field.FieldLabel>
          <Input id="acct-name-local" bind:value={acctNameLocal} placeholder="Optional Thai name" />
        </Field.Field>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose}>Cancel</Button>
        <Button type="submit" disabled={submitting || !acctCode.trim() || !acctNameEn.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            Creating…
          {:else}
            Create Account
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<!-- New Fiscal Period -->
<Dialog.Root
  open={mode === "period"}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>New Fiscal Period</Dialog.Title>
      <Dialog.Description>
        PostgreSQL GiST constraints guarantee non-overlapping fiscal date ranges.
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={submitPeriod}>
      {#if formError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>Error</Alert.Title>
          <Alert.Description>{formError}</Alert.Description>
        </Alert.Root>
      {/if}
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="period-name">Period Name</Field.FieldLabel>
          <Input id="period-name" class="font-numeric" bind:value={periodName} placeholder="2027-01" required />
        </Field.Field>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="period-start">Start Date</Field.FieldLabel>
            <Input id="period-start" type="date" class="font-numeric" bind:value={startDate} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="period-end">End Date</Field.FieldLabel>
            <Input id="period-end" type="date" class="font-numeric" bind:value={endDate} required />
          </Field.Field>
        </div>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose}>Cancel</Button>
        <Button type="submit" disabled={submitting || !periodName.trim() || !startDate || !endDate}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            Creating…
          {:else}
            Create Period
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<!-- Add FX Rate -->
<Dialog.Root
  open={mode === "fx"}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Record FX Exchange Rate</Dialog.Title>
      <Dialog.Description>
        Store an official central bank or execution rate for multi-currency postings and
        revaluations.
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={submitFx}>
      {#if formError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>Error</Alert.Title>
          <Alert.Description>{formError}</Alert.Description>
        </Alert.Root>
      {/if}
      <Field.FieldGroup>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="fx-base">Base Currency</Field.FieldLabel>
            <Input id="fx-base" maxlength={3} class="font-numeric uppercase" bind:value={baseCurrency} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="fx-quote">Quote Currency</Field.FieldLabel>
            <Input id="fx-quote" maxlength={3} class="font-numeric uppercase" bind:value={quoteCurrency} required />
          </Field.Field>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="fx-date">Rate Date</Field.FieldLabel>
            <Input id="fx-date" type="date" class="font-numeric" bind:value={rateDate} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="fx-rate">Rate</Field.FieldLabel>
            <Input id="fx-rate" inputmode="decimal" class="font-numeric" bind:value={rate} placeholder="35.1250" required />
          </Field.Field>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="fx-type">Rate Type</Field.FieldLabel>
            <Select.Root
              type="single"
              value={rateType}
              onValueChange={(v) => {
                if (
                  v === "central_bank_buy" ||
                  v === "central_bank_sell" ||
                  v === "mid" ||
                  v === "execution"
                ) {
                  rateType = v;
                }
              }}
            >
              <Select.Trigger id="fx-type" class="w-full text-xs">
                {rateType.replaceAll("_", " ")}
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="central_bank_buy" label="Central Bank Buy">
                  Central Bank Buy
                </Select.Item>
                <Select.Item value="central_bank_sell" label="Central Bank Sell">
                  Central Bank Sell
                </Select.Item>
                <Select.Item value="mid" label="Mid">Mid</Select.Item>
                <Select.Item value="execution" label="Execution">Execution</Select.Item>
              </Select.Content>
            </Select.Root>
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="fx-source">Source</Field.FieldLabel>
            <Input id="fx-source" bind:value={source} placeholder="BOT / manual" required />
          </Field.Field>
        </div>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose}>Cancel</Button>
        <Button type="submit" disabled={submitting || !rate.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            Saving…
          {:else}
            Record Rate
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
