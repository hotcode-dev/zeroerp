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
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import SearchIcon from "@lucide/svelte/icons/search";
  import TagIcon from "@lucide/svelte/icons/tag";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface CatalogRow {
    id: string;
    vendor_id: string;
    vendor_name: string;
    item_id: string;
    item_name: string;
    item_sku: string | null;
    vendor_sku: string | null;
    currency: string;
    unit_price: string;
    moq: string;
    lead_time_days: number;
    effective_from: string | null;
    effective_to: string | null;
    is_preferred: boolean;
    price_tiers_jsonb: Array<{ minQty: string; unitPrice: string }>;
    notes: string | null;
  }

  interface ContactOption {
    id: string;
    name: string;
    contact_type: string;
  }

  interface ItemOption {
    id: string;
    sku: string | null;
    name: string;
  }

  let catalog = $state<CatalogRow[]>([]);
  let vendors = $state<ContactOption[]>([]);
  let items = $state<ItemOption[]>([]);
  let loading = $state(true);
  let search = $state("");

  let dialogOpen = $state(false);
  let editing = $state<CatalogRow | null>(null);
  let submitting = $state(false);
  let formError = $state("");

  let vendorId = $state("");
  let itemId = $state("");
  let vendorSku = $state("");
  let currency = $state("THB");
  let unitPrice = $state("");
  let moq = $state("1");
  let leadTimeDays = $state("0");
  let effectiveFrom = $state("");
  let effectiveTo = $state("");
  let isPreferred = $state(false);
  let notes = $state("");
  let priceTiers = $state<Array<{ minQty: string; unitPrice: string }>>([]);

  const filtered = $derived.by(() => {
    const q = search.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (c) =>
        c.item_name.toLowerCase().includes(q) ||
        c.vendor_name.toLowerCase().includes(q) ||
        (c.vendor_sku?.toLowerCase().includes(q) ?? false),
    );
  });

  async function load() {
    loading = true;
    try {
      const [catRes, cRes, iRes] = await Promise.all([
        apiFetch<{ items: CatalogRow[] }>("/api/v1/procurement/catalog"),
        apiFetch<{ items: ContactOption[] }>("/api/v1/contacts"),
        apiFetch<{ items: ItemOption[] }>("/api/v1/items"),
      ]);
      catalog = catRes.items;
      vendors = cRes.items.filter((c) => c.contact_type === "vendor" || c.contact_type === "both");
      items = iRes.items;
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
    editing = null;
    formError = "";
    vendorId = vendors[0]?.id ?? "";
    itemId = items[0]?.id ?? "";
    vendorSku = "";
    currency = workspace.activeEntity?.functionalCurrency ?? "THB";
    unitPrice = "";
    moq = "1";
    leadTimeDays = "7";
    effectiveFrom = "";
    effectiveTo = "";
    isPreferred = false;
    notes = "";
    priceTiers = [];
    dialogOpen = true;
  }

  function openEdit(row: CatalogRow) {
    editing = row;
    formError = "";
    vendorId = row.vendor_id;
    itemId = row.item_id;
    vendorSku = row.vendor_sku ?? "";
    currency = row.currency;
    unitPrice = row.unit_price;
    moq = row.moq;
    leadTimeDays = String(row.lead_time_days);
    effectiveFrom = row.effective_from ?? "";
    effectiveTo = row.effective_to ?? "";
    isPreferred = row.is_preferred;
    notes = row.notes ?? "";
    priceTiers = Array.isArray(row.price_tiers_jsonb) ? [...row.price_tiers_jsonb] : [];
    dialogOpen = true;
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (submitting) return;
    formError = "";
    submitting = true;
    try {
      const cleanTiers = priceTiers.filter((t) => t.minQty.trim() && t.unitPrice.trim());
      if (editing) {
        await apiFetch(`/api/v1/procurement/catalog/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            vendorSku: vendorSku.trim() || null,
            currency: currency.trim().toUpperCase(),
            unitPrice: unitPrice.trim(),
            moq: moq.trim() || "1",
            leadTimeDays: Number(leadTimeDays || "0"),
            effectiveFrom: effectiveFrom.trim() || null,
            effectiveTo: effectiveTo.trim() || null,
            isPreferred,
            priceTiers: cleanTiers,
            notes: notes.trim() || null,
          }),
        });
        toast.success("Vendor catalog pricing updated.");
      } else {
        await apiFetch("/api/v1/procurement/catalog", {
          method: "POST",
          body: JSON.stringify({
            vendorId,
            itemId,
            ...(vendorSku.trim() ? { vendorSku: vendorSku.trim() } : {}),
            currency: currency.trim().toUpperCase(),
            unitPrice: unitPrice.trim(),
            moq: moq.trim() || "1",
            leadTimeDays: Number(leadTimeDays || "0"),
            ...(effectiveFrom.trim() ? { effectiveFrom: effectiveFrom.trim() } : {}),
            ...(effectiveTo.trim() ? { effectiveTo: effectiveTo.trim() } : {}),
            isPreferred,
            priceTiers: cleanTiers,
            ...(notes.trim() ? { notes: notes.trim() } : {}),
          }),
        });
        toast.success("Vendor catalog item added.");
      }
      dialogOpen = false;
      await load();
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to save catalog item.";
    } finally {
      submitting = false;
    }
  }

  async function handleDelete(id: string) {
    try {
      await apiFetch(`/api/v1/procurement/catalog/${id}`, { method: "DELETE" });
      toast.success("Catalog item deleted.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.vendorCatalog} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.vendorCatalog}</h1>
      <p class="text-muted-foreground text-sm">
        Manage vendor-specific SKUs, negotiated prices, MOQs, lead times, and quantity-break price tiers.
      </p>
    </div>

    <Button size="sm" onclick={openCreate}>
      <PlusIcon data-icon="inline-start" />
      Add Vendor Price
    </Button>
  </div>

  <Card.Root>
    <Card.Header>
      <div class="relative w-full sm:max-w-xs">
        <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input type="search" bind:value={search} placeholder="Search item, vendor, or SKU…" class="pl-9" />
      </div>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if filtered.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <TagIcon />
            </Empty.Media>
            <Empty.Title>No vendor catalog prices yet</Empty.Title>
            <Empty.Description>
              Add negotiated vendor prices to auto-populate Purchase Orders and compare supplier lead times.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40">
                <Table.Head>Item</Table.Head>
                <Table.Head>Vendor</Table.Head>
                <Table.Head>Vendor SKU</Table.Head>
                <Table.Head class="text-right">Unit Price</Table.Head>
                <Table.Head class="text-right">MOQ</Table.Head>
                <Table.Head class="text-right">Lead Time</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filtered as row (row.id)}
                <Table.Row>
                  <Table.Cell>
                    <div class="flex items-center gap-1.5">
                      <span class="font-medium">{row.item_name}</span>
                      {#if row.is_preferred}
                        <Badge variant="success" class="text-[10px]">Preferred</Badge>
                      {/if}
                    </div>
                  </Table.Cell>
                  <Table.Cell>{row.vendor_name}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{row.vendor_sku ?? "—"}</Table.Cell>
                  <Table.Cell class="font-numeric text-right font-medium">
                    {row.currency} {formatMoneyDisplay(row.unit_price)}
                    {#if Array.isArray(row.price_tiers_jsonb) && row.price_tiers_jsonb.length > 0}
                      <Badge variant="outline" class="ml-1 text-[10px]">
                        +{row.price_tiers_jsonb.length} tiers
                      </Badge>
                    {/if}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-right text-xs">{row.moq}</Table.Cell>
                  <Table.Cell class="font-numeric text-right text-xs">{row.lead_time_days}d</Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex justify-end gap-1">
                      <Button size="xs" variant="ghost" onclick={() => openEdit(row)}>
                        <PencilIcon data-icon="inline-start" />
                        Edit
                      </Button>
                      <Button size="xs" variant="ghost" onclick={() => handleDelete(row.id)}>
                        <Trash2Icon class="size-3.5" />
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

  <Dialog.Root open={dialogOpen} onOpenChange={(next) => { if (!next) dialogOpen = false; }}>
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <Dialog.Header>
        <Dialog.Title>{editing ? "Edit Vendor Price" : "Add Vendor Catalog Price"}</Dialog.Title>
        <Dialog.Description>
          Negotiated pricing and quantity breaks auto-fill when creating Purchase Orders.
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Save failed</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="cat-vendor">Vendor</Field.FieldLabel>
            <Select.Root
              type="single"
              value={vendorId}
              disabled={Boolean(editing)}
              onValueChange={(v) => (vendorId = v)}
            >
              <Select.Trigger id="cat-vendor" class="w-full">
                {vendors.find((v) => v.id === vendorId)?.name ?? "Select vendor"}
              </Select.Trigger>
              <Select.Content class="max-h-52">
                {#each vendors as v (v.id)}
                  <Select.Item value={v.id} label={v.name}>{v.name}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="cat-item">Item</Field.FieldLabel>
            <Select.Root
              type="single"
              value={itemId}
              disabled={Boolean(editing)}
              onValueChange={(v) => (itemId = v)}
            >
              <Select.Trigger id="cat-item" class="w-full">
                {items.find((i) => i.id === itemId)?.name ?? "Select item"}
              </Select.Trigger>
              <Select.Content class="max-h-52">
                {#each items as item (item.id)}
                  <Select.Item value={item.id} label={item.name}>{item.name}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>
        </div>

        <div class="grid gap-3 sm:grid-cols-3">
          <Field.Field>
            <Field.FieldLabel for="cat-vsku">Vendor SKU</Field.FieldLabel>
            <Input id="cat-vsku" class="font-numeric" bind:value={vendorSku} />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="cat-ccy">Currency</Field.FieldLabel>
            <Input id="cat-ccy" maxlength={3} class="font-numeric uppercase" bind:value={currency} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="cat-price">Base Unit Price</Field.FieldLabel>
            <Input id="cat-price" inputmode="decimal" class="font-numeric" bind:value={unitPrice} required />
          </Field.Field>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="cat-moq">MOQ</Field.FieldLabel>
            <Input id="cat-moq" inputmode="decimal" class="font-numeric" bind:value={moq} />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="cat-lead">Lead Time (Days)</Field.FieldLabel>
            <Input id="cat-lead" type="number" min="0" max="365" bind:value={leadTimeDays} />
          </Field.Field>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="cat-from">Effective From</Field.FieldLabel>
            <Input id="cat-from" type="date" bind:value={effectiveFrom} />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="cat-to">Effective To</Field.FieldLabel>
            <Input id="cat-to" type="date" bind:value={effectiveTo} />
          </Field.Field>
        </div>

        <label class="flex items-center gap-2 text-xs font-medium">
          <Switch bind:checked={isPreferred} />
          <span>Mark as preferred vendor for this item</span>
        </label>

        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between">
            <span class="text-xs font-medium">Quantity-Break Price Tiers</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onclick={() => (priceTiers = [...priceTiers, { minQty: "10", unitPrice }])}
            >
              <PlusIcon data-icon="inline-start" />
              Add Tier
            </Button>
          </div>
          {#each priceTiers as tier, i (i)}
            <div class="flex items-center gap-2">
              <Input
                class="font-numeric h-8 text-xs"
                inputmode="decimal"
                placeholder="Min Qty"
                bind:value={tier.minQty}
              />
              <Input
                class="font-numeric h-8 text-xs"
                inputmode="decimal"
                placeholder="Unit Price"
                bind:value={tier.unitPrice}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                onclick={() => (priceTiers = priceTiers.filter((_, idx) => idx !== i))}
              >
                <Trash2Icon class="size-3.5" />
              </Button>
            </div>
          {/each}
        </div>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (dialogOpen = false)}>Cancel</Button>
          <Button type="submit" disabled={submitting}>
            {#if submitting}
              <Spinner data-icon="inline-start" />
              Saving…
            {:else}
              Save
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
