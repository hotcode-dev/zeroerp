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
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { translateCode } from "#lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SearchIcon from "@lucide/svelte/icons/search";
  import UsersIcon from "@lucide/svelte/icons/users";
  import { type CounterpartyLegalType, CounterpartyLegalTypeSchema } from "@zeroerp/contracts";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ContactRow {
    id: string;
    contact_type: "customer" | "vendor" | "both";
    legal_type: CounterpartyLegalType;
    name: string;
    name_local: string | null;
    tax_id: string | null;
    sub_unit_code: string | null;
    bank_code: string | null;
    bank_account_last4: string | null;
    is_active: boolean;
  }

  let contacts = $state<ContactRow[]>([]);
  let loading = $state(true);
  let search = $state("");
  let typeFilter = $state("all");
  let includeArchived = $state(false);
  let togglingId = $state("");

  let dialogOpen = $state(false);
  let editingContact = $state<ContactRow | null>(null);
  let submitting = $state(false);
  let formError = $state("");

  let name = $state("");
  let nameLocal = $state("");
  let contactType = $state<"customer" | "vendor" | "both">("vendor");
  let legalType = $state<CounterpartyLegalType>("corporate");
  let taxId = $state("");
  let subUnitCode = $state("00000");
  let bankCode = $state("");
  let bankAccountNo = $state("");

  const filteredContacts = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return contacts.filter((c) => {
      if (typeFilter !== "all" && c.contact_type !== typeFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.name_local?.toLowerCase().includes(q) ?? false) ||
        (c.tax_id?.toLowerCase().includes(q) ?? false)
      );
    });
  });

  async function load() {
    loading = true;
    try {
      const res = await apiFetch<{ items: ContactRow[] }>(
        `/api/v1/contacts?includeArchived=${includeArchived ? "true" : "false"}`,
      );
      contacts = res.items;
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
    editingContact = null;
    formError = "";
    name = "";
    nameLocal = "";
    contactType = "vendor";
    legalType = "corporate";
    taxId = "";
    subUnitCode = "00000";
    bankCode = "";
    bankAccountNo = "";
    dialogOpen = true;
  }

  function openEdit(c: ContactRow) {
    editingContact = c;
    formError = "";
    name = c.name;
    nameLocal = c.name_local ?? "";
    contactType = c.contact_type;
    legalType = c.legal_type;
    taxId = c.tax_id ?? "";
    subUnitCode = c.sub_unit_code ?? "";
    bankCode = c.bank_code ?? "";
    bankAccountNo = "";
    dialogOpen = true;
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim() || submitting) return;
    formError = "";
    submitting = true;
    try {
      if (editingContact) {
        const res = await apiFetch<{ id: string; bankAccountChanged: boolean }>(
          `/api/v1/contacts/${editingContact.id}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              name: name.trim(),
              ...(nameLocal.trim() ? { nameLocal: nameLocal.trim() } : {}),
              ...(taxId.trim() ? { taxId: taxId.trim() } : {}),
              ...(subUnitCode.trim() ? { subUnitCode: subUnitCode.trim() } : {}),
              ...(bankCode.trim() && bankAccountNo.trim()
                ? { bankCode: bankCode.trim(), bankAccountNo: bankAccountNo.trim() }
                : {}),
            }),
          },
        );
        toast.success(
          res.bankAccountChanged
            ? `${workspace.t.toasts.contactUpdatedPrefix} ${name.trim()} (${workspace.t.toasts.contactBankChangedSuffix})`
            : `${workspace.t.toasts.contactUpdatedPrefix} ${name.trim()}`,
        );
      } else {
        await apiFetch("/api/v1/contacts", {
          method: "POST",
          body: JSON.stringify({
            contactType,
            legalType,
            name: name.trim(),
            ...(nameLocal.trim() ? { nameLocal: nameLocal.trim() } : {}),
            ...(taxId.trim() ? { taxId: taxId.trim() } : {}),
            ...(subUnitCode.trim() ? { subUnitCode: subUnitCode.trim() } : {}),
            ...(bankCode.trim() ? { bankCode: bankCode.trim() } : {}),
            ...(bankAccountNo.trim() ? { bankAccountNo: bankAccountNo.trim() } : {}),
          }),
        });
        toast.success(`${workspace.t.toasts.contactCreatedPrefix} ${name.trim()}`);
      }
      dialogOpen = false;
      await load();
    } catch (err) {
      formError = err instanceof Error ? err.message : workspace.t.toasts.updateFailed;
    } finally {
      submitting = false;
    }
  }

  async function toggleArchive(c: ContactRow) {
    togglingId = c.id;
    const nextActive = !c.is_active;
    try {
      await apiFetch(`/api/v1/contacts/${c.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextActive }),
      });
      toast.success(
        nextActive
          ? `${workspace.t.toasts.restoredPrefix} ${c.name}`
          : `${workspace.t.toasts.archivedPrefix} ${c.name}`,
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
  <title>{workspace.t.nav.contacts} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.contacts.title}</h1>
      <p class="text-muted-foreground text-sm">
        {workspace.t.contacts.subtitle}
      </p>
    </div>

    <Button id="contacts-new-btn" data-testid="contacts-new-btn" size="sm" onclick={openCreate}>
      <PlusIcon data-icon="inline-start" />
      {workspace.t.contacts.newContact}
    </Button>
  </div>

  <Card.Root>
    <Card.Header class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div class="relative w-full lg:max-w-xs">
        <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input
          id="contacts-search-input"
          data-testid="contacts-search-input"
          type="search"
          bind:value={search}
          placeholder={workspace.t.contacts.searchPlaceholder}
          class="pl-9"
          aria-label={workspace.t.contacts.searchPlaceholder}
        />
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <ToggleGroup.Root
          type="single"
          value={typeFilter}
          onValueChange={(v) => {
            if (v) typeFilter = v;
          }}
          size="sm"
          class="bg-muted rounded-lg p-1"
          aria-label={workspace.t.contacts.colRole}
        >
          <ToggleGroup.Item id="contacts-filter-all" data-testid="contacts-filter-all" value="all" class="px-3 text-xs">{workspace.t.common.all}</ToggleGroup.Item>
          <ToggleGroup.Item id="contacts-filter-vendor" data-testid="contacts-filter-vendor" value="vendor" class="px-3 text-xs">{workspace.t.statuses.vendor}</ToggleGroup.Item>
          <ToggleGroup.Item id="contacts-filter-customer" data-testid="contacts-filter-customer" value="customer" class="px-3 text-xs">{workspace.t.statuses.customer}</ToggleGroup.Item>
          <ToggleGroup.Item id="contacts-filter-both" data-testid="contacts-filter-both" value="both" class="px-3 text-xs">{workspace.t.statuses.both}</ToggleGroup.Item>
        </ToggleGroup.Root>

        <label class="flex min-h-11 items-center gap-2 text-xs font-medium sm:min-h-0">
          <Switch
            id="contacts-show-archived-switch"
            data-testid="contacts-show-archived-switch"
            bind:checked={includeArchived}
            onCheckedChange={() => void load()}
            aria-label={workspace.t.common.showArchived}
          />
          <span class="whitespace-nowrap">{workspace.t.common.showArchived}</span>
        </label>
      </div>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      {:else if filteredContacts.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <UsersIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.contacts.emptyTitle}</Empty.Title>
            <Empty.Description>
              {workspace.t.contacts.emptyDesc}
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head>{workspace.t.contacts.colName}</Table.Head>
                <Table.Head>{workspace.t.contacts.colRole}</Table.Head>
                <Table.Head>{workspace.t.contacts.colLegalType}</Table.Head>
                <Table.Head>{workspace.t.contacts.colTaxBranch}</Table.Head>
                <Table.Head>{workspace.t.contacts.colBank}</Table.Head>
                <Table.Head>{workspace.t.common.status}</Table.Head>
                <Table.Head class="text-right">{workspace.t.common.actions}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredContacts as c (c.id)}
                <Table.Row class="transition-[opacity,background-color] duration-150 ease-[var(--ease-out)] {c.is_active ? '' : 'opacity-65'}">
                  <Table.Cell>
                    <div class="flex flex-col">
                      <span class="font-medium">{c.name}</span>
                      {#if c.name_local}
                        <span class="text-muted-foreground text-xs">{c.name_local}</span>
                      {/if}
                    </div>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant="outline">{translateCode(workspace.t, c.contact_type)}</Badge>
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground text-xs">
                    {translateCode(workspace.t, c.legal_type)}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-xs">
                    {c.tax_id ?? "—"}
                    {#if c.sub_unit_code}
                      <span class="text-muted-foreground ml-1">({c.sub_unit_code})</span>
                    {/if}
                  </Table.Cell>
                  <Table.Cell class="font-numeric text-muted-foreground text-xs">
                    {c.bank_code ? `${c.bank_code} ·•••${c.bank_account_last4 ?? ""}` : "—"}
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant={c.is_active ? "success" : "secondary"}>
                      {c.is_active ? workspace.t.common.active : workspace.t.common.archived}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex justify-end gap-1.5">
                      <Button
                        data-testid="contacts-edit-btn"
                        data-contact-id={c.id}
                        variant="ghost"
                        size="xs"
                        onclick={() => openEdit(c)}
                      >
                        <PencilIcon data-icon="inline-start" />
                        {workspace.t.common.edit}
                      </Button>
                      <Button
                        data-testid="contacts-archive-btn"
                        data-contact-id={c.id}
                        variant="outline"
                        size="xs"
                        disabled={togglingId === c.id}
                        onclick={() => toggleArchive(c)}
                      >
                        {#if c.is_active}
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
          {editingContact ? workspace.t.contacts.editContact : workspace.t.contacts.newContact}
        </Dialog.Title>
        <Dialog.Description>
          {editingContact
            ? workspace.t.contacts.dialogDescEdit
            : workspace.t.contacts.dialogDescCreate}
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>{workspace.t.contacts.saveFailed}</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <Field.FieldGroup>
          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="contact-name">{workspace.t.contacts.legalNameEn}</Field.FieldLabel>
              <Input id="contact-name" bind:value={name} required placeholder="Acme Cloud Co., Ltd." />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="contact-local">{workspace.t.contacts.localNameTh}</Field.FieldLabel>
              <Input
                id="contact-local"
                bind:value={nameLocal}
                placeholder={workspace.t.contacts.localNamePlaceholder}
              />
            </Field.Field>
          </div>

          {#if !editingContact}
            <div class="grid gap-3 sm:grid-cols-2">
              <Field.Field>
                <Field.FieldLabel for="contact-type">{workspace.t.contacts.roleLabel}</Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={contactType}
                  onValueChange={(v) => {
                    if (v === "customer" || v === "vendor" || v === "both") contactType = v;
                  }}
                >
                  <Select.Trigger id="contact-type" class="w-full">
                    {translateCode(workspace.t, contactType)}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="vendor" label={workspace.t.statuses.vendor}>
                      {workspace.t.statuses.vendor}
                    </Select.Item>
                    <Select.Item value="customer" label={workspace.t.statuses.customer}>
                      {workspace.t.statuses.customer}
                    </Select.Item>
                    <Select.Item value="both" label={workspace.t.statuses.both}>
                      {workspace.t.statuses.both}
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="contact-legal-type">
                  {workspace.t.contacts.legalTypeLabel}
                </Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={legalType}
                  onValueChange={(v) => {
                    if (CounterpartyLegalTypeSchema.safeParse(v).success) {
                      legalType = v;
                    }
                  }}
                >
                  <Select.Trigger id="contact-legal-type" class="w-full">
                    {translateCode(workspace.t, legalType)}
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
              </Field.Field>
            </div>
          {/if}

          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="contact-tax-id">{workspace.t.contacts.taxIdLabel}</Field.FieldLabel>
              <Input
                id="contact-tax-id"
                class="font-numeric"
                bind:value={taxId}
                placeholder={workspace.t.contacts.taxIdPlaceholder}
              />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="contact-branch">
                {workspace.t.contacts.branchCodeLabel}
              </Field.FieldLabel>
              <Input
                id="contact-branch"
                class="font-numeric"
                bind:value={subUnitCode}
                placeholder="00000"
              />
            </Field.Field>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="contact-bank-code">
                {workspace.t.contacts.bankCodeLabel}
              </Field.FieldLabel>
              <Input
                id="contact-bank-code"
                class="font-numeric uppercase"
                bind:value={bankCode}
                placeholder="KBANK, SCB"
              />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="contact-bank-acct">
                {workspace.t.contacts.bankAccountLabel}{editingContact
                  ? workspace.t.contacts.optionalUpdate
                  : ""}
              </Field.FieldLabel>
              <Input
                id="contact-bank-acct"
                class="font-numeric"
                autocomplete="off"
                bind:value={bankAccountNo}
                placeholder={editingContact?.bank_account_last4
                  ? `••••${editingContact.bank_account_last4}`
                  : "000-0-00000-0"}
              />
            </Field.Field>
          </div>
        </Field.FieldGroup>

        <Dialog.Footer>
          <Button
            id="contacts-dialog-cancel-btn"
            data-testid="contacts-dialog-cancel-btn"
            type="button"
            variant="outline"
            onclick={() => (dialogOpen = false)}
          >
            {workspace.t.common.cancel}
          </Button>
          <Button
            id="contacts-dialog-submit-btn"
            data-testid="contacts-dialog-submit-btn"
            type="submit"
            disabled={submitting || !name.trim()}
          >
            {#if submitting}
              <Spinner data-icon="inline-start" />
              {workspace.t.common.saving}
            {:else}
              {editingContact ? workspace.t.common.saveChanges : workspace.t.contacts.createContact}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
