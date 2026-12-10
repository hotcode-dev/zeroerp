<script lang="ts">
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Spinner } from "$lib/components/ui/spinner";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatDecimalUnits, formatMoneyDisplay, parseDecimalUnits } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";

  export interface JournalAccountOption {
    id: string;
    code: string;
    name_en: string;
    account_type: string;
    is_active: boolean;
  }

  export type ManualJournalEntryType = "standard" | "opening_balance" | "fx_revaluation" | "closing";

  export interface ManualJournalPayload {
    entryDate: string;
    entryType: ManualJournalEntryType;
    lines: Array<{
      accountId: string;
      txCurrency: string;
      txDebit: string;
      txCredit: string;
      fxRate: string;
      fxRateType: "identity";
      fxRateSource: string;
      fxRateDate: string;
      baseDebit: string;
      baseCredit: string;
      isFunctionalAdjustment: false;
    }>;
  }

  interface DraftLine {
    key: number;
    accountId: string;
    debit: string;
    credit: string;
  }

  interface Props {
    open: boolean;
    accounts: JournalAccountOption[];
    defaultCurrency: string;
    submitting?: boolean;
    error?: string;
    onClose: () => void;
    onSubmit: (payload: ManualJournalPayload) => void | Promise<void>;
  }

  const {
    open,
    accounts,
    defaultCurrency,
    submitting = false,
    error = "",
    onClose,
    onSubmit,
  }: Props = $props();

  const entryTypes = $derived<Array<{ value: ManualJournalEntryType; label: string }>>([
    { value: "standard", label: workspace.t.statuses.standard },
    { value: "opening_balance", label: workspace.t.statuses.opening_balance },
    { value: "fx_revaluation", label: workspace.t.statuses.fx_revaluation },
    { value: "closing", label: workspace.t.statuses.closing },
  ]);

  let nextLineKey = 1;
  let entryDate = $state(new Date().toISOString().slice(0, 10));
  let entryType = $state<ManualJournalEntryType>("standard");
  let lines = $state<DraftLine[]>([]);

  const activeAccounts = $derived(accounts.filter((a) => a.is_active));

  function makeEmptyLine(): DraftLine {
    const key = nextLineKey++;
    return { key, accountId: "", debit: "", credit: "" };
  }

  $effect(() => {
    if (open) {
      entryDate = new Date().toISOString().slice(0, 10);
      entryType = "standard";
      lines = [makeEmptyLine(), makeEmptyLine()];
    }
  });

  const totals = $derived.by(() => {
    let debit = 0n;
    let credit = 0n;
    let validLines = lines.length >= 2;

    for (const line of lines) {
      const dr = parseDecimalUnits(line.debit);
      const cr = parseDecimalUnits(line.credit);
      if (dr === null || cr === null) {
        validLines = false;
        continue;
      }
      if (!line.accountId || (dr === 0n && cr === 0n) || (dr > 0n && cr > 0n)) {
        validLines = false;
      }
      debit += dr;
      credit += cr;
    }

    const diff = debit >= credit ? debit - credit : credit - debit;
    const balanced = debit > 0n && debit === credit;
    return {
      debit,
      credit,
      diff,
      balanced,
      canSubmit: validLines && balanced && Boolean(entryDate),
    };
  });

  function accountLabel(accountId: string): string {
    const found = activeAccounts.find((a) => a.id === accountId);
    return found ? `${found.code} · ${found.name_en}` : workspace.t.documents.selectAccount;
  }

  function addLine() {
    lines = [...lines, makeEmptyLine()];
  }

  function removeLine(key: number) {
    if (lines.length <= 2) return;
    lines = lines.filter((l) => l.key !== key);
  }

  function normalizeAmount(raw: string): string {
    const units = parseDecimalUnits(raw);
    if (units === null || units === 0n) return "0";
    return formatDecimalUnits(units);
  }

  function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!totals.canSubmit || submitting) return;

    const currency = (defaultCurrency || "THB").toUpperCase();
    void onSubmit({
      entryDate,
      entryType,
      lines: lines.map((l) => {
        const debit = normalizeAmount(l.debit);
        const credit = normalizeAmount(l.credit);
        return {
          accountId: l.accountId,
          txCurrency: currency,
          txDebit: debit,
          txCredit: credit,
          fxRate: "1",
          fxRateType: "identity",
          fxRateSource: "manual",
          fxRateDate: entryDate,
          baseDebit: debit,
          baseCredit: credit,
          isFunctionalAdjustment: false,
        };
      }),
    });
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.ledger.manualJournalTitle}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.ledger.manualJournalDesc} ({defaultCurrency})
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
      {#if error}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.ledger.unableToPost}</Alert.Title>
          <Alert.Description>{error}</Alert.Description>
        </Alert.Root>
      {/if}

      <div class="grid gap-4 sm:grid-cols-2">
        <Field.Field>
          <Field.FieldLabel for="journal-entry-date">{workspace.t.ledger.entryDate}</Field.FieldLabel>
          <Input
            id="journal-entry-date"
            name="entryDate"
            type="date"
            class="font-numeric"
            bind:value={entryDate}
            required
          />
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="journal-entry-type">{workspace.t.ledger.entryType}</Field.FieldLabel>
          <Select.Root
            type="single"
            value={entryType}
            onValueChange={(v) => {
              if (v) entryType = v as ManualJournalEntryType;
            }}
          >
            <Select.Trigger id="journal-entry-type" class="w-full">
              {entryTypes.find((t) => t.value === entryType)?.label ?? workspace.t.statuses.standard}
            </Select.Trigger>
            <Select.Content>
              {#each entryTypes as opt (opt.value)}
                <Select.Item value={opt.value} label={opt.label}>{opt.label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </Field.Field>
      </div>

      <div class="flex flex-col gap-2.5">
        <div class="flex items-center justify-between">
          <span class="text-sm font-medium">{workspace.t.ledger.journalLines}</span>
          <Button type="button" variant="outline" size="xs" onclick={addLine}>
            <PlusIcon data-icon="inline-start" />
            {workspace.t.ledger.addLine}
          </Button>
        </div>

        <div class="flex flex-col gap-2 rounded-lg border p-3">
          <div class="text-muted-foreground hidden grid-cols-[1fr_7.5rem_7.5rem_2rem] gap-2 text-xs font-medium sm:grid">
            <span>{workspace.t.ledger.accountCol}</span>
            <span class="text-right">{workspace.t.ledger.debitCol} ({defaultCurrency})</span>
            <span class="text-right">{workspace.t.ledger.creditCol} ({defaultCurrency})</span>
            <span></span>
          </div>

          {#each lines as line, idx (line.key)}
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_7.5rem_7.5rem_2rem] sm:items-center">
              <Select.Root
                type="single"
                value={line.accountId}
                onValueChange={(v) => {
                  line.accountId = v;
                }}
              >
                <Select.Trigger
                  aria-label={workspace.locale === "th"
                    ? `บัญชีรายการที่ ${idx + 1}`
                    : `Line ${idx + 1} account`}
                  class="w-full truncate text-left"
                >
                  <span class="truncate">{accountLabel(line.accountId)}</span>
                </Select.Trigger>
                <Select.Content class="max-h-64">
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

              <Input
                type="text"
                inputmode="decimal"
                autocomplete="off"
                spellcheck={false}
                placeholder="0.00"
                aria-label={workspace.locale === "th"
                  ? `เดบิตรายการที่ ${idx + 1}`
                  : `Line ${idx + 1} debit`}
                class="font-numeric text-right"
                bind:value={line.debit}
                oninput={() => {
                  if (line.debit.trim()) line.credit = "";
                }}
              />

              <Input
                type="text"
                inputmode="decimal"
                autocomplete="off"
                spellcheck={false}
                placeholder="0.00"
                aria-label={workspace.locale === "th"
                  ? `เครดิตรายการที่ ${idx + 1}`
                  : `Line ${idx + 1} credit`}
                class="font-numeric text-right"
                bind:value={line.credit}
                oninput={() => {
                  if (line.credit.trim()) line.debit = "";
                }}
              />

              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={lines.length <= 2}
                onclick={() => removeLine(line.key)}
                aria-label={workspace.locale === "th"
                  ? `ลบรายการที่ ${idx + 1}`
                  : `Remove line ${idx + 1}`}
              >
                <Trash2Icon class="size-4" />
              </Button>
            </div>
          {/each}
        </div>

        <div class="bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
          <div class="flex flex-wrap items-center gap-4">
            <span>
              {workspace.t.ledger.totalDebit}
              <strong class="font-numeric ml-1">
                {defaultCurrency} {formatMoneyDisplay(formatDecimalUnits(totals.debit))}
              </strong>
            </span>
            <span>
              {workspace.t.ledger.totalCredit}
              <strong class="font-numeric ml-1">
                {defaultCurrency} {formatMoneyDisplay(formatDecimalUnits(totals.credit))}
              </strong>
            </span>
          </div>

          {#if totals.balanced}
            <Badge variant="success">{workspace.t.ledger.balanced}</Badge>
          {:else if totals.diff > 0n}
            <Badge variant="destructive" class="font-numeric">
              {workspace.t.ledger.offBy} {defaultCurrency} {formatMoneyDisplay(formatDecimalUnits(totals.diff))}
            </Badge>
          {:else}
            <Badge variant="secondary">{workspace.t.ledger.enterAmounts}</Badge>
          {/if}
        </div>
      </div>

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onClose} disabled={submitting}>
          {workspace.t.common.cancel}
        </Button>
        <Button type="submit" disabled={submitting || !totals.canSubmit}>
          {#if submitting}
            <Spinner data-icon="inline-start" />
            {workspace.t.documents.posting}
          {:else}
            {workspace.t.ledger.postJournalEntry}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
