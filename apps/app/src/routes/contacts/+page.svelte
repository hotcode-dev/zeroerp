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
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SearchIcon from "@lucide/svelte/icons/search";
  import UsersIcon from "@lucide/svelte/icons/users";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ContactRow {
    id: string;
    contact_type: "customer" | "vendor" | "both";
    legal_type: "individual" | "corporate" | "foreign_corporate";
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
  let legalType = $state<"individual" | "corporate" | "foreign_corporate">("corporate");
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
      toast.error(err instanceof Error ? err.message : "Failed to load contacts.");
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
            ? `Updated ${name.trim()} (bank account change recorded for review).`
            : `Updated ${name.trim()}.`,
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
        toast.success(`Created contact ${name.trim()}.`);
      }
      dialogOpen = false;
      await load();
    } catch (err) {
      formError = err instanceof Error ? err.message : "Failed to save contact.";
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
      toast.success(nextActive ? `Restored ${c.name}.` : `Archived ${c.name}.`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update contact.");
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
      <h1 class="text-2xl font-semibold tracking-tight">Contacts</h1>
      <p class="text-muted-foreground text-sm">
        Manage customers, vendors, tax IDs, and bank accounts. Archived contacts can always be
        restored.
      </p>
    </div>

    <Button size="sm" onclick={openCreate}>
      <PlusIcon data-icon="inline-start" />
      New Contact
    </Button>
  </div>

  <Card.Root>
    <Card.Header class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div class="relative w-full lg:max-w-xs">
        <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input
          type="search"
          bind:value={search}
          placeholder="Search name, local name, or tax ID…"
          class="pl-9"
          aria-label="Search contacts"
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
          aria-label="Filter contacts by type"
        >
          <ToggleGroup.Item value="all" class="px-3 text-xs">All</ToggleGroup.Item>
          <ToggleGroup.Item value="vendor" class="px-3 text-xs">Vendor</ToggleGroup.Item>
          <ToggleGroup.Item value="customer" class="px-3 text-xs">Customer</ToggleGroup.Item>
          <ToggleGroup.Item value="both" class="px-3 text-xs">Both</ToggleGroup.Item>
        </ToggleGroup.Root>

        <label class="flex min-h-11 items-center gap-2 text-xs font-medium sm:min-h-0">
          <Switch
            bind:checked={includeArchived}
            onCheckedChange={() => void load()}
            aria-label="Show archived contacts"
          />
          <span class="whitespace-nowrap">Show archived</span>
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
            <Empty.Title>No matching contacts</Empty.Title>
            <Empty.Description>
              Add a customer or vendor to issue invoices, bills, and WHT certificates.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head>Name</Table.Head>
                <Table.Head>Role</Table.Head>
                <Table.Head>Legal Type</Table.Head>
                <Table.Head>Tax ID / Branch</Table.Head>
                <Table.Head>Bank</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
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
                    <Badge variant="outline" class="capitalize">{c.contact_type}</Badge>
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground text-xs capitalize">
                    {c.legal_type.replaceAll("_", " ")}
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
                      {c.is_active ? "Active" : "Archived"}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex justify-end gap-1.5">
                      <Button variant="ghost" size="xs" onclick={() => openEdit(c)}>
                        <PencilIcon data-icon="inline-start" />
                        Edit
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={togglingId === c.id}
                        onclick={() => toggleArchive(c)}
                      >
                        {#if c.is_active}
                          <ArchiveIcon data-icon="inline-start" />
                          Archive
                        {:else}
                          <RotateCcwIcon data-icon="inline-start" />
                          Restore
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
        <Dialog.Title>{editingContact ? "Edit Contact" : "New Contact"}</Dialog.Title>
        <Dialog.Description>
          {editingContact
            ? "Update counterparty details. Changing bank account details triggers a payment verification warning."
            : "Add a vendor or customer to this legal entity."}
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-4" onsubmit={handleSubmit}>
        {#if formError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>Unable to save contact</Alert.Title>
            <Alert.Description>{formError}</Alert.Description>
          </Alert.Root>
        {/if}

        <Field.FieldGroup>
          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="contact-name">Legal Name (EN)</Field.FieldLabel>
              <Input id="contact-name" bind:value={name} required placeholder="Acme Cloud Co., Ltd." />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="contact-local">Local Name (TH)</Field.FieldLabel>
              <Input id="contact-local" bind:value={nameLocal} placeholder="Optional Thai name" />
            </Field.Field>
          </div>

          {#if !editingContact}
            <div class="grid gap-3 sm:grid-cols-2">
              <Field.Field>
                <Field.FieldLabel for="contact-type">Role</Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={contactType}
                  onValueChange={(v) => {
                    if (v === "customer" || v === "vendor" || v === "both") contactType = v;
                  }}
                >
                  <Select.Trigger id="contact-type" class="w-full capitalize">
                    {contactType}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="vendor" label="Vendor">Vendor</Select.Item>
                    <Select.Item value="customer" label="Customer">Customer</Select.Item>
                    <Select.Item value="both" label="Both">Both</Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="contact-legal-type">Legal Type</Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={legalType}
                  onValueChange={(v) => {
                    if (v === "corporate" || v === "individual" || v === "foreign_corporate") {
                      legalType = v;
                    }
                  }}
                >
                  <Select.Trigger id="contact-legal-type" class="w-full capitalize">
                    {legalType.replaceAll("_", " ")}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="corporate" label="Corporate">Corporate</Select.Item>
                    <Select.Item value="individual" label="Individual">Individual</Select.Item>
                    <Select.Item value="foreign_corporate" label="Foreign Corporate">
                      Foreign Corporate
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>
            </div>
          {/if}

          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="contact-tax-id">Tax ID</Field.FieldLabel>
              <Input
                id="contact-tax-id"
                class="font-numeric"
                bind:value={taxId}
                placeholder="13-digit Tax ID"
              />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="contact-branch">Branch Code</Field.FieldLabel>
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
              <Field.FieldLabel for="contact-bank-code">Bank Code</Field.FieldLabel>
              <Input
                id="contact-bank-code"
                class="font-numeric uppercase"
                bind:value={bankCode}
                placeholder="e.g. KBANK, SCB"
              />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="contact-bank-acct">
                Bank Account No.{editingContact ? " (optional update)" : ""}
              </Field.FieldLabel>
              <Input
                id="contact-bank-acct"
                class="font-numeric"
                autocomplete="off"
                bind:value={bankAccountNo}
                placeholder={editingContact?.bank_account_last4
                  ? `••••${editingContact.bank_account_last4}`
                  : "Account number"}
              />
            </Field.Field>
          </div>
        </Field.FieldGroup>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (dialogOpen = false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting || !name.trim()}>
            {#if submitting}
              <Spinner data-icon="inline-start" />
              Saving…
            {:else}
              {editingContact ? "Save Changes" : "Create Contact"}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
