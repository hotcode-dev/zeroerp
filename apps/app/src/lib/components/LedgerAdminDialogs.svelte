<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { errMessage } from "$lib/utils.js";
  import * as Alert from "$lib/components/ui/alert";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Spinner } from "$lib/components/ui/spinner";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import { type AccountType, type NormalBalance, fiscalPeriodEnd, todayFiscalDate } from "@zeroerp/contracts";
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
  let acctType = $state<AccountType>("expense");
  let normalBalance = $state<NormalBalance>("debit");

  // Period fields
  let periodName = $state("");
  let startDate = $state("");
  let endDate = $state("");

  // FX fields
  let baseCurrency = $state("USD");
  let quoteCurrency = $state("THB");
  let rateDate = $state(todayFiscalDate());
  let rateType = $state<"central_bank_buy" | "central_bank_sell" | "mid" | "execution">("mid");
  let rate = $state("");
  let source = $state("manual_override");

  $effect(() => {
    formError = "";
    if (mode === "account") {
      acctCode = "";
      acctNameEn = "";
      acctNameLocal = "";
      acctType = "expense";
      normalBalance = "debit";
    } else if (mode === "period") {
      const ym = todayFiscalDate().slice(0, 7);
      periodName = ym;
      startDate = `${ym}-01`;
      endDate = fiscalPeriodEnd(ym);
    } else if (mode === "fx") {
      baseCurrency = defaultCurrency === "USD" ? "EUR" : "USD";
      quoteCurrency = defaultCurrency || "THB";
      rateDate = todayFiscalDate();
      rateType = "central_bank_buy";
      rate = "";
      source = "manual_override";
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
      toast.success(`${workspace.t.toasts.accountCreatedPrefix} ${acctCode.trim()} ${acctNameEn.trim()}`);
      onClose();
      await onSuccess();
    } catch (err) {
      formError = errMessage(err, workspace.t.toasts.updateFailed);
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
      toast.success(`${workspace.t.toasts.periodCreatedPrefix} ${periodName.trim()}`);
      onClose();
      await onSuccess();
    } catch (err) {
      formError = errMessage(err, workspace.t.toasts.updateFailed);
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
          source: source.trim() || "manual_override",
        }),
      });
      toast.success(
        `${workspace.t.toasts.fxRecordedPrefix} ${baseCurrency.toUpperCase()}/${quoteCurrency.toUpperCase()} ${rate.trim()}`,
      );
      onClose();
      await onSuccess();
    } catch (err) {
      formError = errMessage(err, workspace.t.toasts.updateFailed);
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
      <Dialog.Title>{workspace.t.ledger.newAccountTitle}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.ledger.newAccountDesc}
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={submitAccount}>
      {#if formError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.common.error}</Alert.Title>
          <Alert.Description>{formError}</Alert.Description>
        </Alert.Root>
      {/if}
      <Field.FieldGroup>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="acct-code">{workspace.t.ledger.accountCode}</Field.FieldLabel>
            <Input id="acct-code" class="font-numeric" bind:value={acctCode} placeholder="5310" required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="acct-type">{workspace.t.ledger.accountClass}</Field.FieldLabel>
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
              <Select.Trigger id="acct-type" class="w-full">{translateCode(workspace.t, acctType)}</Select.Trigger>
              <Select.Content>
                <Select.Item value="asset" label={workspace.t.statuses.asset}>{workspace.t.statuses.asset}</Select.Item>
                <Select.Item value="liability" label={workspace.t.statuses.liability}>{workspace.t.statuses.liability}</Select.Item>
                <Select.Item value="equity" label={workspace.t.statuses.equity}>{workspace.t.statuses.equity}</Select.Item>
                <Select.Item value="revenue" label={workspace.t.statuses.revenue}>{workspace.t.statuses.revenue}</Select.Item>
                <Select.Item value="expense" label={workspace.t.statuses.expense}>{workspace.t.statuses.expense}</Select.Item>
              </Select.Content>
            </Select.Root>
          </Field.Field>
        </div>
        <Field.Field>
          <Field.FieldLabel for="acct-name-en">{workspace.t.ledger.nameEnglish}</Field.FieldLabel>
          <Input id="acct-name-en" bind:value={acctNameEn} placeholder="Software Subscriptions" required />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="acct-name-local">{workspace.t.ledger.nameLocalLabel}</Field.FieldLabel>
          <Input id="acct-name-local" bind:value={acctNameLocal} placeholder={workspace.t.contacts.localNamePlaceholder} />
        </Field.Field>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose}>{workspace.t.common.cancel}</Button>
        <Button type="submit" disabled={submitting || !acctCode.trim() || !acctNameEn.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.common.creating}
          {:else}
            {workspace.t.ledger.createAccount}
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
      <Dialog.Title>{workspace.t.ledger.newPeriodTitle}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.ledger.newPeriodDesc}
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={submitPeriod}>
      {#if formError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.common.error}</Alert.Title>
          <Alert.Description>{formError}</Alert.Description>
        </Alert.Root>
      {/if}
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="period-name">{workspace.t.ledger.periodName}</Field.FieldLabel>
          <Input id="period-name" class="font-numeric" bind:value={periodName} placeholder="2027-01" required />
        </Field.Field>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="period-start">{workspace.t.ledger.startDate}</Field.FieldLabel>
            <Input id="period-start" type="date" class="font-numeric" bind:value={startDate} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="period-end">{workspace.t.ledger.endDate}</Field.FieldLabel>
            <Input id="period-end" type="date" class="font-numeric" bind:value={endDate} required />
          </Field.Field>
        </div>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose}>{workspace.t.common.cancel}</Button>
        <Button type="submit" disabled={submitting || !periodName.trim() || !startDate || !endDate}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.common.creating}
          {:else}
            {workspace.t.ledger.createPeriod}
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
      <Dialog.Title>{workspace.t.ledger.recordFxTitle}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.ledger.recordFxDesc}
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={submitFx}>
      {#if formError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.common.error}</Alert.Title>
          <Alert.Description>{formError}</Alert.Description>
        </Alert.Root>
      {/if}
      <Field.FieldGroup>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="fx-base">{workspace.t.ledger.baseCurrency}</Field.FieldLabel>
            <Input id="fx-base" maxlength={3} class="font-numeric uppercase" bind:value={baseCurrency} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="fx-quote">{workspace.t.ledger.quoteCurrency}</Field.FieldLabel>
            <Input id="fx-quote" maxlength={3} class="font-numeric uppercase" bind:value={quoteCurrency} required />
          </Field.Field>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="fx-date">{workspace.t.ledger.rateDate}</Field.FieldLabel>
            <Input id="fx-date" type="date" class="font-numeric" bind:value={rateDate} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="fx-rate">{workspace.t.ledger.rateLabel}</Field.FieldLabel>
            <Input id="fx-rate" inputmode="decimal" class="font-numeric" bind:value={rate} placeholder="35.1250" required />
          </Field.Field>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="fx-type">{workspace.t.ledger.rateType}</Field.FieldLabel>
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
                {translateCode(workspace.t, rateType)}
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="central_bank_buy" label={workspace.t.statuses.central_bank_buy}>
                  {workspace.t.statuses.central_bank_buy}
                </Select.Item>
                <Select.Item value="central_bank_sell" label={workspace.t.statuses.central_bank_sell}>
                  {workspace.t.statuses.central_bank_sell}
                </Select.Item>
                <Select.Item value="mid" label={workspace.t.statuses.mid}>{workspace.t.statuses.mid}</Select.Item>
                <Select.Item value="execution" label={workspace.t.statuses.execution}>{workspace.t.statuses.execution}</Select.Item>
              </Select.Content>
            </Select.Root>
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="fx-source">{workspace.t.ledger.sourceLabel}</Field.FieldLabel>
            <Input id="fx-source" bind:value={source} placeholder="manual_override" required />
          </Field.Field>
        </div>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose}>{workspace.t.common.cancel}</Button>
        <Button type="submit" disabled={submitting || !rate.trim()}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.common.saving}
          {:else}
            {workspace.t.ledger.recordRate}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
