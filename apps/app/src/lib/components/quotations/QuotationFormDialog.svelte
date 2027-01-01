<script lang="ts">
  import ModalShell from "#lib/components/ModalShell.svelte";
  import type {
    QuotationContactOption,
    QuotationDetail,
    QuotationItemOption,
    QuotationSavePayload,
  } from "#lib/components/quotations/types.ts";
  import type { AccountOption } from "#lib/api/accounts.ts";
  import * as Alert from "#lib/components/ui/alert";
  import { Button } from "#lib/components/ui/button";
  import * as Field from "#lib/components/ui/field";
  import { Input } from "#lib/components/ui/input";
  import * as Select from "#lib/components/ui/select";
  import { Separator } from "#lib/components/ui/separator";
  import { Spinner } from "#lib/components/ui/spinner";
  import { Textarea } from "#lib/components/ui/textarea";
  import { formatMoneyDisplay } from "#lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { type TaxPoint, todayFiscalDate } from "@zeroerp/contracts";

  interface DraftLine {
    itemId: string;
    description: string;
    accountId: string;
    quantity: string;
    unitPriceTx: string;
    discountTx: string;
    taxPoint: TaxPoint;
  }

  interface Props {
    open?: boolean;
    editingQuotation?: QuotationDetail | null;
    customers: QuotationContactOption[];
    items: QuotationItemOption[];
    accounts: AccountOption[];
    defaultCurrency?: string;
    submitting?: boolean;
    error?: string;
    onSubmit: (payload: QuotationSavePayload) => void | Promise<void>;
  }

  let {
    open = $bindable(false),
    editingQuotation = null,
    customers,
    items,
    accounts,
    defaultCurrency = "THB",
    submitting = false,
    error = "",
    onSubmit,
  }: Props = $props();

  const uid = $props.id();
  const formId = `${uid}-quotation-form`;

  let localError = $state("");
  let customerId = $state("");
  let issueDate = $state(todayFiscalDate());
  let validUntil = $state("");
  let currency = $state("THB");
  let taxRatePct = $state("7");
  let reference = $state("");
  let paymentTerms = $state("");
  let notes = $state("");
  let termsAndConditions = $state("");
  let draftLines = $state<DraftLine[]>([]);

  const revenueAccounts = $derived(
    accounts.filter((a) => a.is_active && a.account_type === "revenue"),
  );

  const displayError = $derived(localError || error);

  const liveTotals = $derived.by(() => {
    let subtotal = 0;
    let discountTotal = 0;
    for (const l of draftLines) {
      const qty = Number.parseFloat(l.quantity) || 0;
      const price = Number.parseFloat(l.unitPriceTx) || 0;
      const disc = Number.parseFloat(l.discountTx) || 0;
      subtotal += qty * price;
      discountTotal += disc;
    }
    const net = Math.max(0, subtotal - discountTotal);
    const rate = Math.max(0, Math.min(100, Number.parseFloat(taxRatePct) || 0)) / 100;
    const tax = net * rate;
    const grand = net + tax;
    return {
      subtotal: subtotal.toFixed(2),
      discountTotal: discountTotal.toFixed(2),
      tax: tax.toFixed(2),
      grand: grand.toFixed(2),
    };
  });

  function defaultValidUntil(fromDate: string): string {
    const d = new Date(`${fromDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() + 30);
    return d.toISOString().slice(0, 10);
  }

  function newEmptyLine(): DraftLine {
    return {
      itemId: "",
      description: "",
      accountId: revenueAccounts[0]?.id ?? "",
      quantity: "1",
      unitPriceTx: "0.00",
      discountTx: "0.00",
      taxPoint: "cash",
    };
  }

  function calcLineNet(line: DraftLine): string {
    const qty = Number.parseFloat(line.quantity) || 0;
    const price = Number.parseFloat(line.unitPriceTx) || 0;
    const disc = Number.parseFloat(line.discountTx) || 0;
    return Math.max(0, qty * price - disc).toFixed(2);
  }

  let hydratedForOpen = false;
  $effect(() => {
    if (!open) {
      hydratedForOpen = false;
      return;
    }
    if (hydratedForOpen) return;
    hydratedForOpen = true;
    localError = "";

    if (editingQuotation) {
      const h = editingQuotation.header;
      customerId = h.customer_id;
      issueDate = h.issue_date;
      validUntil = h.valid_until ?? "";
      currency = h.currency;
      taxRatePct = String(Math.round(Number.parseFloat(h.tax_rate) * 10000) / 100);
      reference = h.reference ?? "";
      paymentTerms = h.payment_terms ?? "";
      notes = h.notes ?? "";
      termsAndConditions = h.terms_and_conditions ?? "";
      draftLines = editingQuotation.lines.map((l) => ({
        itemId: l.item_id ?? "",
        description: l.description,
        accountId: l.account_id ?? "",
        quantity: String(Number.parseFloat(l.quantity)),
        unitPriceTx: Number.parseFloat(l.unit_price_tx).toFixed(2),
        discountTx: Number.parseFloat(l.discount_tx).toFixed(2),
        taxPoint: l.tax_point,
      }));
    } else {
      const today = todayFiscalDate();
      customerId = customers[0]?.id ?? "";
      issueDate = today;
      validUntil = defaultValidUntil(today);
      currency = defaultCurrency || "THB";
      taxRatePct = currency === "THB" ? "7" : "0";
      reference = "";
      paymentTerms = "";
      notes = "";
      termsAndConditions = "";
      draftLines = [newEmptyLine()];
    }
  });

  function handleCustomerChange(nextId: string) {
    customerId = nextId;
    if (editingQuotation || paymentTerms.trim()) return;
    const cust = customers.find((c) => c.id === nextId);
    if (!cust) return;
    if (cust.payment_terms_label) {
      paymentTerms = cust.payment_terms_label;
    } else if (cust.payment_terms_days !== null && cust.payment_terms_days !== undefined) {
      paymentTerms =
        cust.payment_terms_days === 0 ? "Due on Receipt" : `Net ${cust.payment_terms_days} days`;
    }
  }

  function handleItemSelect(index: number, nextItemId: string) {
    const line = draftLines[index];
    if (!line) return;
    line.itemId = nextItemId;
    const item = items.find((i) => i.id === nextItemId);
    if (!item) return;
    if (!line.description.trim()) line.description = item.name;
    if (item.unit_price) line.unitPriceTx = Number.parseFloat(item.unit_price).toFixed(2);
    if (item.default_account_id) line.accountId = item.default_account_id;
    line.taxPoint = item.default_tax_point ?? "cash";
  }

  function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    localError = "";
    if (!customerId) {
      localError = "Please select a customer.";
      return;
    }
    const validLines = draftLines.filter((l) => l.description.trim().length > 0);
    if (validLines.length === 0) {
      localError = "Add at least one line item with a description.";
      return;
    }
    const taxPctNum = Number.parseFloat(taxRatePct);
    const taxRate = Number.isFinite(taxPctNum)
      ? Math.max(0, Math.min(1, taxPctNum / 100)).toFixed(4)
      : "0";

    const payload: QuotationSavePayload = {
      customerId,
      issueDate,
      ...(validUntil ? { validUntil } : { validUntil: editingQuotation ? null : undefined }),
      currency: currency.trim().toUpperCase() || defaultCurrency || "THB",
      taxRate,
      ...(reference.trim()
        ? { reference: reference.trim() }
        : { reference: editingQuotation ? null : undefined }),
      ...(paymentTerms.trim()
        ? { paymentTerms: paymentTerms.trim() }
        : { paymentTerms: editingQuotation ? null : undefined }),
      ...(notes.trim() ? { notes: notes.trim() } : { notes: editingQuotation ? null : undefined }),
      ...(termsAndConditions.trim()
        ? { termsAndConditions: termsAndConditions.trim() }
        : { termsAndConditions: editingQuotation ? null : undefined }),
      lines: validLines.map((l) => ({
        ...(l.itemId ? { itemId: l.itemId } : {}),
        ...(l.accountId ? { accountId: l.accountId } : {}),
        description: l.description.trim(),
        quantity: l.quantity || "1",
        unitPriceTx: l.unitPriceTx || "0",
        discountTx: l.discountTx || "0",
        taxPoint: l.taxPoint,
      })),
    };

    void onSubmit(payload);
  }
</script>

<ModalShell
  bind:open
  title={editingQuotation
    ? `Edit ${editingQuotation.header.quotation_number}`
    : "New Sales Quotation"}
  description="Quotations are non-posting commercial proposals. Convert an accepted quote to stage an Invoice draft in Approval Inbox."
  size="4xl"
  footerClass="sm:justify-between"
>
  <form id={formId} class="space-y-6" onsubmit={handleSubmit}>
    {#if displayError}
      <Alert.Root variant="destructive">
        <AlertCircleIcon class="size-4" />
        <Alert.Description>{displayError}</Alert.Description>
      </Alert.Root>
    {/if}

    <!-- Header Details -->
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-12">
      <Field.Field class="sm:col-span-2 lg:col-span-6">
        <Field.FieldLabel for={`${uid}-customer`}>Customer</Field.FieldLabel>
        <Select.Root type="single" value={customerId} onValueChange={handleCustomerChange}>
          <Select.Trigger id={`${uid}-customer`} class="w-full">
            {customers.find((c) => c.id === customerId)?.name ?? "Select customer"}
          </Select.Trigger>
          <Select.Content>
            {#each customers as c (c.id)}
              <Select.Item value={c.id}>{c.name}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </Field.Field>

      <Field.Field class="lg:col-span-3">
        <Field.FieldLabel for={`${uid}-issue-date`}>Issue Date</Field.FieldLabel>
        <Input id={`${uid}-issue-date`} type="date" bind:value={issueDate} required />
      </Field.Field>

      <Field.Field class="lg:col-span-3">
        <Field.FieldLabel for={`${uid}-valid-until`}>Valid Until</Field.FieldLabel>
        <Input id={`${uid}-valid-until`} type="date" bind:value={validUntil} />
      </Field.Field>

      <Field.Field class="lg:col-span-4">
        <Field.FieldLabel for={`${uid}-reference`}>Reference</Field.FieldLabel>
        <Input id={`${uid}-reference`} bind:value={reference} placeholder="e.g. RFP-2026-04" />
      </Field.Field>

      <Field.Field class="lg:col-span-4">
        <Field.FieldLabel for={`${uid}-payment-terms`}>Payment Terms</Field.FieldLabel>
        <Input id={`${uid}-payment-terms`} bind:value={paymentTerms} placeholder="e.g. Net 30 days" />
      </Field.Field>

      <Field.Field class="lg:col-span-2">
        <Field.FieldLabel for={`${uid}-currency`}>Currency</Field.FieldLabel>
        <Input
          id={`${uid}-currency`}
          bind:value={currency}
          maxlength={3}
          placeholder="THB"
          class="uppercase"
        />
      </Field.Field>

      <Field.Field class="lg:col-span-2">
        <Field.FieldLabel for={`${uid}-tax-rate`}>Est. Tax (%)</Field.FieldLabel>
        <Input
          id={`${uid}-tax-rate`}
          type="number"
          step="0.01"
          min="0"
          max="100"
          bind:value={taxRatePct}
          class="font-numeric text-right"
        />
      </Field.Field>
    </div>

    <Separator />

    <!-- Line Items -->
    <div class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-semibold text-foreground">Line Items</h3>
          <p class="text-xs text-muted-foreground">
            Pick from your catalog or type a custom description.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onclick={() => (draftLines = [...draftLines, newEmptyLine()])}
        >
          <PlusIcon data-icon="inline-start" />
          Add Line
        </Button>
      </div>

      <!-- Desktop column header strip -->
      <div
        class="hidden lg:grid lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1.8fr)_4.25rem_6.25rem_5.5rem_5.75rem_2rem] lg:items-center lg:gap-2 lg:px-3 lg:text-[11px] lg:font-medium lg:tracking-wide lg:text-muted-foreground lg:uppercase"
      >
        <span>Item / Description</span>
        <span>Revenue Account</span>
        <span class="text-right">Qty</span>
        <span class="text-right">Unit Price</span>
        <span class="text-right">Discount</span>
        <span class="text-right">Line Net</span>
        <span class="sr-only">Actions</span>
      </div>

      <div class="space-y-2.5">
        {#each draftLines as line, idx (idx)}
          <div
            class="bg-muted/20 grid gap-2.5 rounded-lg border p-3 lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1.8fr)_4.25rem_6.25rem_5.5rem_5.75rem_2rem] lg:items-start lg:gap-2"
          >
            <!-- Item + Description -->
            <div class="space-y-1.5">
              <label
                for={`${uid}-line-desc-${idx}`}
                class="block text-xs font-medium text-muted-foreground lg:sr-only"
              >
                Description
              </label>
              <Input
                id={`${uid}-line-desc-${idx}`}
                bind:value={line.description}
                placeholder="Item or service description"
                required
              />
              {#if items.length > 0}
                <label for={`${uid}-line-item-${idx}`} class="sr-only">Catalog Item</label>
                <select
                  id={`${uid}-line-item-${idx}`}
                  class="border-input bg-background text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-md border px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none"
                  value={line.itemId}
                  onchange={(e) => handleItemSelect(idx, e.currentTarget.value)}
                >
                  <option value="">Catalog item (optional)</option>
                  {#each items as it (it.id)}
                    <option value={it.id}>{it.sku ? `${it.sku} · ` : ""}{it.name}</option>
                  {/each}
                </select>
              {/if}
            </div>

            <!-- Revenue Account -->
            <div>
              <label
                for={`${uid}-line-acct-${idx}`}
                class="mb-1 block text-xs font-medium text-muted-foreground lg:sr-only"
              >
                Revenue Account
              </label>
              <select
                id={`${uid}-line-acct-${idx}`}
                class="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full truncate rounded-lg border px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none sm:text-sm"
                bind:value={line.accountId}
              >
                <option value="">Auto-resolve</option>
                {#each revenueAccounts as a (a.id)}
                  <option value={a.id}>{a.code} · {a.name_en}</option>
                {/each}
              </select>
            </div>

            <!-- Qty -->
            <div>
              <label
                for={`${uid}-line-qty-${idx}`}
                class="mb-1 block text-xs font-medium text-muted-foreground lg:sr-only"
              >
                Qty
              </label>
              <Input
                id={`${uid}-line-qty-${idx}`}
                type="number"
                step="any"
                min="0.000001"
                bind:value={line.quantity}
                class="font-numeric px-2 text-right"
              />
            </div>

            <!-- Unit Price -->
            <div>
              <label
                for={`${uid}-line-price-${idx}`}
                class="mb-1 block text-xs font-medium text-muted-foreground lg:sr-only"
              >
                Unit Price
              </label>
              <Input
                id={`${uid}-line-price-${idx}`}
                type="number"
                step="0.01"
                min="0"
                bind:value={line.unitPriceTx}
                class="font-numeric px-2 text-right"
              />
            </div>

            <!-- Discount -->
            <div>
              <label
                for={`${uid}-line-disc-${idx}`}
                class="mb-1 block text-xs font-medium text-muted-foreground lg:sr-only"
              >
                Discount
              </label>
              <Input
                id={`${uid}-line-disc-${idx}`}
                type="number"
                step="0.01"
                min="0"
                bind:value={line.discountTx}
                class="font-numeric px-2 text-right"
              />
            </div>

            <!-- Line Net -->
            <div class="flex items-center justify-between lg:flex-col lg:items-end lg:pt-2">
              <span class="text-xs text-muted-foreground lg:hidden">Line Net</span>
              <span class="font-numeric text-sm font-medium text-foreground">
                {formatMoneyDisplay(calcLineNet(line))}
              </span>
            </div>

            <!-- Remove Line -->
            <div class="flex justify-end lg:pt-0.5">
              {#if draftLines.length > 1}
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove line ${idx + 1}`}
                  onclick={() => (draftLines = draftLines.filter((_, i) => i !== idx))}
                >
                  <Trash2Icon class="size-4 text-muted-foreground hover:text-destructive" />
                </Button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    </div>

    <Separator />

    <!-- Notes / Terms + Totals -->
    <div class="grid gap-5 lg:grid-cols-12">
      <div class="grid gap-4 sm:grid-cols-2 lg:col-span-7">
        <Field.Field>
          <Field.FieldLabel for={`${uid}-notes`}>Notes</Field.FieldLabel>
          <Textarea
            id={`${uid}-notes`}
            bind:value={notes}
            rows={3}
            placeholder="Visible on the exported PDF..."
          />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for={`${uid}-terms`}>Terms & Conditions</Field.FieldLabel>
          <Textarea
            id={`${uid}-terms`}
            bind:value={termsAndConditions}
            rows={3}
            placeholder="Validity, delivery, warranty terms..."
          />
        </Field.Field>
      </div>

      <div class="lg:col-span-5">
        <div class="bg-muted/30 space-y-2 rounded-lg border p-4 text-sm">
          <div class="flex items-center justify-between">
            <span class="text-muted-foreground">Subtotal</span>
            <span class="font-numeric">{currency} {formatMoneyDisplay(liveTotals.subtotal)}</span>
          </div>
          {#if Number.parseFloat(liveTotals.discountTotal) > 0}
            <div class="flex items-center justify-between">
              <span class="text-muted-foreground">Discount</span>
              <span class="font-numeric text-emerald-700 dark:text-emerald-400">
                − {currency} {formatMoneyDisplay(liveTotals.discountTotal)}
              </span>
            </div>
          {/if}
          <div class="flex items-center justify-between">
            <span class="text-muted-foreground">Est. Tax ({taxRatePct || "0"}%)</span>
            <span class="font-numeric">{currency} {formatMoneyDisplay(liveTotals.tax)}</span>
          </div>
          <Separator class="my-1.5" />
          <div class="flex items-baseline justify-between">
            <span class="font-semibold">Grand Total</span>
            <span class="font-numeric text-lg font-semibold tracking-tight">
              {currency} {formatMoneyDisplay(liveTotals.grand)}
            </span>
          </div>
        </div>
      </div>
    </div>
  </form>

  {#snippet footer()}
    <div class="hidden text-xs text-muted-foreground sm:block">
      {draftLines.length} line{draftLines.length === 1 ? "" : "s"} ·
      <span class="font-numeric font-medium text-foreground">
        {currency} {formatMoneyDisplay(liveTotals.grand)}
      </span>
    </div>
    <div class="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
      <Button type="button" variant="outline" disabled={submitting} onclick={() => (open = false)}>
        Cancel
      </Button>
      <Button type="submit" form={formId} disabled={submitting}>
        {#if submitting}
          <Spinner data-icon="inline-start" />
        {/if}
        {editingQuotation ? "Save Changes" : "Create Draft Quotation"}
      </Button>
    </div>
  {/snippet}
</ModalShell>
