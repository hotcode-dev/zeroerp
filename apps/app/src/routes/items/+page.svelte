<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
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
  import { Switch } from "$lib/components/ui/switch";
  import * as Table from "$lib/components/ui/table";
  import { translateCode } from "#lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import PackageIcon from "@lucide/svelte/icons/package";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SearchIcon from "@lucide/svelte/icons/search";
  import type { ItemType, TaxPoint } from "@zeroerp/contracts";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ItemRow {
    id: string;
    sku: string | null;
    name: string;
    name_local: string | null;
    item_type: ItemType;
    default_tax_point: TaxPoint;
    default_account_id: string | null;
    unit_price: string | null;
    currency: string | null;
    is_active: boolean;
  }

  interface AccountOption {
    id: string;
    code: string;
    name_en: string;
    is_active: boolean;
  }

  let items = $state<ItemRow[]>([]);
  let accounts = $state<AccountOption[]>([]);
  let loading = $state(true);
  let search = $state("");
  let includeArchived = $state(false);
  let togglingId = $state("");

  let dialogOpen = $state(false);
  let editingItem = $state<ItemRow | null>(null);
  let submitting = $state(false);
  let formError = $state("");

  let sku = $state("");
  let name = $state("");
  let nameLocal = $state("");
  let itemType = $state<ItemType>("goods");
  let defaultTaxPoint = $state<TaxPoint>("cash");
  let defaultAccountId = $state("");
  let unitPrice = $state("");
  let currency = $state("THB");

  const accountById = $derived(new Map(accounts.map((a) => [a.id, a])));
  const activeAccounts = $derived(accounts.filter((a) => a.is_active));

  const filteredItems = $derived.by(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        (i.sku?.toLowerCase().includes(q) ?? false) ||
        (i.name_local?.toLowerCase().includes(q) ?? false),
    );
  });

  async function load() {
    loading = true;
    try {
      const [itemsRes, acctsRes] = await Promise.all([
        apiFetch<{ items: ItemRow[] }>(
          `/api/v1/items?includeArchived=${includeArchived ? "true" : "false"}`,
        ),
        apiFetch<{ items: AccountOption[] }>("/api/v1/ledger/accounts"),
      ]);
      items = itemsRes.items;
      accounts = acctsRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  function openCreate() {
    editingItem = null;
    formError = "";
    sku = "";
    name = "";
    nameLocal = "";
    itemType = "goods";
    defaultTaxPoint = "cash";
    defaultAccountId = "";
    unitPrice = "";
    currency = workspace.activeEntity?.functionalCurrency ?? "THB";
    dialogOpen = true;
  }

  function openEdit(item: ItemRow) {
    editingItem = item;
    formError = "";
    sku = item.sku ?? "";
    name = item.name;
    nameLocal = item.name_local ?? "";
    itemType = item.item_type ?? "goods";
    defaultTaxPoint = item.default_tax_point;
    defaultAccountId = item.default_account_id ?? "";
    unitPrice = item.unit_price ?? "";
    currency = item.currency ?? workspace.activeEntity?.functionalCurrency ?? "THB";
    dialogOpen = true;
  }

  function accountLabel(id: string): string {
    const a = accountById.get(id);
    return a ? `${a.code} · ${a.name_en}` : workspace.t.items.noDefaultAccount;
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim() || submitting) return;
    formError = "";
    submitting = true;
    try {
      if (editingItem) {
        await apiFetch(`/api/v1/items/${editingItem.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: name.trim(),
            ...(nameLocal.trim() ? { nameLocal: nameLocal.trim() } : {}),
            itemType,
            defaultTaxPoint,
            ...(defaultAccountId ? { defaultAccountId } : {}),
            ...(unitPrice.trim() ? { unitPrice: unitPrice.trim() } : {}),
          }),
        });
        toast.success(`${workspace.t.toasts.itemUpdatedPrefix} ${name.trim()}`);
      } else {
        await apiFetch("/api/v1/items", {
          method: "POST",
          body: JSON.stringify({
            ...(sku.trim() ? { sku: sku.trim() } : {}),
            name: name.trim(),
            ...(nameLocal.trim() ? { nameLocal: nameLocal.trim() } : {}),
            itemType,
            defaultTaxPoint,
            ...(defaultAccountId ? { defaultAccountId } : {}),
            ...(unitPrice.trim() ? { unitPrice: unitPrice.trim() } : {}),
            ...(currency.trim().length === 3 ? { currency: currency.trim().toUpperCase() } : {}),
          }),
        });
        toast.success(`${workspace.t.toasts.itemCreatedPrefix} ${name.trim()}`);
      }
      dialogOpen = false;
      await load();
    } catch (err) {
      formError = err instanceof Error ? err.message : workspace.t.toasts.updateFailed;
    } finally {
      submitting = false;
    }
  }

  async function toggleArchive(item: ItemRow) {
    togglingId = item.id;
    const nextActive = !item.is_active;
    try {
      await apiFetch(`/api/v1/items/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextActive }),
      });
      toast.success(
        nextActive
          ? `${workspace.t.toasts.restoredPrefix} ${item.name}`
          : `${workspace.t.toasts.archivedPrefix} ${item.name}`,
      );
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      togglingId = "";
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.items} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.items.title}</h1>
      <p class="text-muted-foreground text-sm">
        {workspace.t.items.subtitle}
      </p>
    </div>

    <Button id="items-new-btn" data-testid="items-new-btn" size="sm" onclick={openCreate}>
      <PlusIcon data-icon="inline-start" />
      {workspace.t.items.newItem}
    </Button>
  </div>

  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="relative w-full sm:max-w-xs">
        <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input
          id="items-search-input"
          data-testid="items-search-input"
          type="search"
          bind:value={search}
          placeholder={workspace.t.items.searchPlaceholder}
          class="pl-9"
          aria-label={workspace.t.items.searchPlaceholder}
        />
      </div>

      <label class="flex min-h-11 items-center gap-2 text-xs font-medium sm:min-h-0">
        <Switch
          id="items-show-archived-switch"
          data-testid="items-show-archived-switch"
          bind:checked={includeArchived}
          onCheckedChange={() => void load()}
          aria-label={workspace.t.common.showArchived}
        />
        <span class="whitespace-nowrap">{workspace.t.common.showArchived}</span>
      </label>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if filteredItems.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <PackageIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.items.emptyTitle}</Empty.Title>
            <Empty.Description>
              {workspace.t.items.emptyDesc}
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head class="w-28">{workspace.t.items.colSku}</Table.Head>
                <Table.Head>{workspace.t.items.colName}</Table.Head>
                <Table.Head>{workspace.t.common.type}</Table.Head>
                <Table.Head>{workspace.t.items.colTaxPoint}</Table.Head>
                <Table.Head>{workspace.t.items.colDefaultAccount}</Table.Head>
                <Table.Head class="text-right">{workspace.t.items.colUnitPrice}</Table.Head>
                <Table.Head>{workspace.t.common.status}</Table.Head>
                <Table.Head class="text-right">{workspace.t.common.actions}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredItems as item (item.id)}
                <Table.Row class="transition-[opacity,background-color] duration-150 ease-[var(--ease-out)] {item.is_active ? '' : 'opacity-65'}">
                  <Table.Cell class="font-numeric text-xs font-medium">
                    {item.sku ?? "—"}
                  </Table.Cell>
                  <Table.Cell>
                    <div class="flex flex-col">
                      <span class="font-medium">{item.name}</span>
                      {#if item.name_local}
                        <span class="text-muted-foreground text-xs">{item.name_local}</span>
                      {/if}
                    </div>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant={item.item_type === "service" ? "secondary" : "outline"}>
                      {item.item_type === "service" ? "Service (2-way)" : "Goods (3-way)"}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant="outline">
                      {translateCode(workspace.t, item.default_tax_point)}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-muted-foreground text-xs">
                    {item.default_account_id ? accountLabel(item.default_account_id) : "—"}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right font-medium">
                    {item.unit_price
                      ? `${item.currency ?? ""} ${formatMoneyDisplay(item.unit_price)}`.trim()
                      : "—"}
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant={item.is_active ? "success" : "secondary"}>
                      {item.is_active ? workspace.t.common.active : workspace.t.common.archived}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex justify-end gap-1.5">
                      <Button
                        data-testid="items-edit-btn"
                        data-item-id={item.id}
                        variant="ghost"
                        size="xs"
                        onclick={() => openEdit(item)}
                      >
                        <PencilIcon data-icon="inline-start" />
                        {workspace.t.common.edit}
                      </Button>
                      <Button
                        data-testid="items-archive-btn"
                        data-item-id={item.id}
                        variant="outline"
                        size="xs"
                        disabled={togglingId === item.id}
                        onclick={() => toggleArchive(item)}
                      >
                        {#if item.is_active}
                          <ArchiveIcon data-icon="inline-start" />
                          {workspace.t.common.archive}
                        {:else}
                          <RotateCcwIcon data-icon="inline-start" />
                          {workspace.t.common.restore}
                        {/if}
                      </Button>
                    </div>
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
        <Dialog.Title>
          {editingItem ? workspace.t.items.editItem : workspace.t.items.newItem}
        </Dialog.Title>
        <Dialog.Description>
          {workspace.t.items.dialogDesc}
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>{workspace.t.items.saveFailed}</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <Field.FieldGroup>
          <div class="grid gap-3 sm:grid-cols-2">
            {#if !editingItem}
              <Field.Field>
                <Field.FieldLabel for="item-sku">{workspace.t.items.colSku}</Field.FieldLabel>
                <Input id="item-sku" class="font-numeric" bind:value={sku} placeholder="SRV-001" />
              </Field.Field>
            {/if}
            <Field.Field>
              <Field.FieldLabel for="item-type">Item Type (PO Match Mode)</Field.FieldLabel>
              <Select.Root
                type="single"
                value={itemType}
                onValueChange={(v) => {
                  if (v === "goods" || v === "service") itemType = v;
                }}
              >
                <Select.Trigger id="item-type" class="w-full">
                  {itemType === "service" ? "Service (2-way match)" : "Goods (3-way match)"}
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="goods" label="Goods (3-way match)">
                    Goods (3-way match)
                  </Select.Item>
                  <Select.Item value="service" label="Service (2-way match)">
                    Service (2-way match)
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="item-tax-point">
                {workspace.t.items.defaultTaxPoint}
              </Field.FieldLabel>
              <Select.Root
                type="single"
                value={defaultTaxPoint}
                onValueChange={(v) => {
                  if (v === "cash" || v === "accrual") defaultTaxPoint = v;
                }}
              >
                <Select.Trigger id="item-tax-point" class="w-full">
                  {defaultTaxPoint === "cash"
                    ? workspace.t.items.cashService
                    : workspace.t.items.accrualGoods}
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="cash" label={workspace.t.items.cashService}>
                    {workspace.t.items.cashService}
                  </Select.Item>
                  <Select.Item value="accrual" label={workspace.t.items.accrualGoods}>
                    {workspace.t.items.accrualGoods}
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Field.Field>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="item-name">{workspace.t.items.nameEn}</Field.FieldLabel>
              <Input id="item-name" bind:value={name} required placeholder="Consulting Sprint" />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="item-local">{workspace.t.items.nameLocal}</Field.FieldLabel>
              <Input
                id="item-local"
                bind:value={nameLocal}
                placeholder={workspace.t.contacts.localNamePlaceholder}
              />
            </Field.Field>
          </div>

          <Field.Field>
            <Field.FieldLabel for="item-account">{workspace.t.items.defaultAccount}</Field.FieldLabel>
            <Select.Root
              type="single"
              value={defaultAccountId}
              onValueChange={(v) => {
                defaultAccountId = v;
              }}
            >
              <Select.Trigger id="item-account" class="w-full">
                <span class="truncate">{accountLabel(defaultAccountId)}</span>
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
              <Field.FieldLabel for="item-price">{workspace.t.items.unitPrice}</Field.FieldLabel>
              <Input
                id="item-price"
                inputmode="decimal"
                class="font-numeric"
                bind:value={unitPrice}
                placeholder="0.00"
              />
            </Field.Field>
            {#if !editingItem}
              <Field.Field>
                <Field.FieldLabel for="item-currency">{workspace.t.common.currency}</Field.FieldLabel>
                <Input
                  id="item-currency"
                  maxlength={3}
                  class="font-numeric uppercase"
                  bind:value={currency}
                />
              </Field.Field>
            {/if}
          </div>
        </Field.FieldGroup>

        <Dialog.Footer>
          <Button
            id="items-dialog-cancel-btn"
            data-testid="items-dialog-cancel-btn"
            type="button"
            variant="outline"
            onclick={() => (dialogOpen = false)}
          >
            {workspace.t.common.cancel}
          </Button>
          <Button
            id="items-dialog-submit-btn"
            data-testid="items-dialog-submit-btn"
            type="submit"
            disabled={submitting || !name.trim()}
          >
            {#if submitting}
              <Spinner data-icon="inline-start" />
              {workspace.t.common.saving}
            {:else}
              {editingItem ? workspace.t.common.saveChanges : workspace.t.items.createItem}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
