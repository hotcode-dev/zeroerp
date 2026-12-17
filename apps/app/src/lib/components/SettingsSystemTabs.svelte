<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import McpSetupCard from "$lib/components/McpSetupCard.svelte";
  import McpToolsCard from "$lib/components/McpToolsCard.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Separator } from "$lib/components/ui/separator";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Switch } from "$lib/components/ui/switch";
  import * as Table from "$lib/components/ui/table";
  import * as Tabs from "$lib/components/ui/tabs";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import Building2Icon from "@lucide/svelte/icons/building-2";
  import CheckIcon from "@lucide/svelte/icons/check";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SaveIcon from "@lucide/svelte/icons/save";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import { onMount, tick } from "svelte";
  import { toast } from "svelte-sonner";

  interface EntityAddress {
    line1?: string;
    line2?: string;
    subdistrict?: string;
    district?: string;
    province?: string;
    postalCode?: string;
    country?: string;
    phone?: string;
    email?: string;
  }

  interface EntityRow {
    id: string;
    legal_name: string;
    legal_name_local: string | null;
    legal_type: string;
    timezone?: string;
    functional_currency: string;
    functional_currency_scale?: number;
    active_pack_id: string;
    tax_id: string | null;
    branch_code: string;
    address_jsonb?: EntityAddress | string | null;
    is_active: boolean;
  }

  interface ApiKeyRow {
    id: string;
    name: string;
    key_prefix: string;
    actor_type: string;
    last_used_at: string | null;
    revoked_at: string | null;
    created_at: string;
  }

  let entities = $state<EntityRow[]>([]);
  let apiKeys = $state<ApiKeyRow[]>([]);
  let busyId = $state("");

  // Active / Selected Legal Entity Settings editor
  let editingEntityId = $state("");
  let savingSettings = $state(false);
  let editLegalName = $state("");
  let editLegalNameLocal = $state("");
  let editLegalType = $state<"sole_proprietor" | "thai_co_ltd" | "other_corporate">("thai_co_ltd");
  let editTimezone = $state("Asia/Bangkok");
  let editTaxId = $state("");
  let editBranchCode = $state("00000");
  let editAddrLine1 = $state("");
  let editAddrLine2 = $state("");
  let editSubdistrict = $state("");
  let editDistrict = $state("");
  let editProvince = $state("");
  let editPostalCode = $state("");
  let editCountry = $state("Thailand");
  let editPhone = $state("");
  let editEmail = $state("");

  const editingEntity = $derived(entities.find((e) => e.id === editingEntityId) ?? null);

  function parseAddress(raw: EntityRow["address_jsonb"]): EntityAddress {
    if (!raw) return {};
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as EntityAddress) : {};
      } catch {
        return {};
      }
    }
    return raw;
  }

  function populateEntityEditor(ent: EntityRow) {
    editingEntityId = ent.id;
    editLegalName = ent.legal_name;
    editLegalNameLocal = ent.legal_name_local ?? "";
    editLegalType =
      ent.legal_type === "sole_proprietor" ||
      ent.legal_type === "thai_co_ltd" ||
      ent.legal_type === "other_corporate"
        ? ent.legal_type
        : "thai_co_ltd";
    editTimezone = ent.timezone || "Asia/Bangkok";
    editTaxId = ent.tax_id ?? "";
    editBranchCode = ent.branch_code || "00000";
    const addr = parseAddress(ent.address_jsonb);
    editAddrLine1 = addr.line1 ?? "";
    editAddrLine2 = addr.line2 ?? "";
    editSubdistrict = addr.subdistrict ?? "";
    editDistrict = addr.district ?? "";
    editProvince = addr.province ?? "";
    editPostalCode = addr.postalCode ?? "";
    editCountry = addr.country ?? "";
    editPhone = addr.phone ?? "";
    editEmail = addr.email ?? "";
  }

  async function editEntity(ent: EntityRow) {
    populateEntityEditor(ent);
    await tick();
    const input = document.getElementById("edit-ent-name") as HTMLInputElement | null;
    if (!input) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    input.closest("form")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    input.focus({ preventScroll: true });
    input.select();
  }

  function syncWorkspaceEntities(rows: EntityRow[]) {
    if (rows.length === 0) return;
    const active = rows
      .filter((e) => e.is_active)
      .map((e) => ({
        id: e.id,
        legalName: e.legal_name,
        functionalCurrency: e.functional_currency,
      }));
    if (active.length > 0 && workspace.entities.length > 0) {
      workspace.entities = active;
    }
  }

  // New Entity dialog
  let entityDialogOpen = $state(false);
  let creatingEntity = $state(false);
  let legalName = $state("");
  let legalNameLocal = $state("");
  let legalType = $state<"sole_proprietor" | "thai_co_ltd" | "other_corporate">("thai_co_ltd");
  let functionalCurrency = $state("THB");
  let taxId = $state("");
  let branchCode = $state("00000");
  let isVatRegistered = $state(false);

  // Incorporation Cutover dialog
  let cutoverDialogOpen = $state(false);
  let runningCutover = $state(false);
  let incLegalName = $state("");
  let incTaxId = $state("");
  let incDate = $state(new Date().toISOString().slice(0, 10));
  let incVat = $state(true);

  // New API Key dialog
  let keyDialogOpen = $state(false);
  let creatingKey = $state(false);
  let keyName = $state("");
  let keyActorType = $state<"agent_mcp" | "service">("agent_mcp");
  let mintedToken = $state("");
  let copiedMinted = $state(false);

  async function loadSystem() {
    try {
      const [eRes, kRes] = await Promise.all([
        apiFetch<{ items: EntityRow[] }>("/api/v1/entities"),
        apiFetch<{ items: ApiKeyRow[] }>("/api/v1/auth/api-keys").catch(() => ({ items: [] })),
      ]);
      entities = eRes.items ?? [];
      apiKeys = kRes.items ?? [];
      syncWorkspaceEntities(entities);
      const target =
        entities.find((e) => e.id === editingEntityId) ??
        entities.find((e) => e.id === workspace.selectedEntityId) ??
        entities[0];
      if (target) {
        populateEntityEditor(target);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    }
  }

  async function saveEntitySettings(e: SubmitEvent) {
    e.preventDefault();
    if (!editingEntityId || !editLegalName.trim() || savingSettings) return;
    savingSettings = true;
    try {
      const addressJsonb: EntityAddress = {};
      if (editAddrLine1.trim()) addressJsonb.line1 = editAddrLine1.trim();
      if (editAddrLine2.trim()) addressJsonb.line2 = editAddrLine2.trim();
      if (editSubdistrict.trim()) addressJsonb.subdistrict = editSubdistrict.trim();
      if (editDistrict.trim()) addressJsonb.district = editDistrict.trim();
      if (editProvince.trim()) addressJsonb.province = editProvince.trim();
      if (editPostalCode.trim()) addressJsonb.postalCode = editPostalCode.trim();
      if (editCountry.trim()) addressJsonb.country = editCountry.trim();
      if (editPhone.trim()) addressJsonb.phone = editPhone.trim();
      if (editEmail.trim()) addressJsonb.email = editEmail.trim();

      await apiFetch(`/api/v1/entities/${editingEntityId}`, {
        method: "PATCH",
        body: JSON.stringify({
          legalName: editLegalName.trim(),
          legalNameLocal: editLegalNameLocal.trim() || null,
          legalType: editLegalType,
          timezone: editTimezone.trim() || "Asia/Bangkok",
          taxId: editTaxId.trim() || null,
          branchCode: editBranchCode.trim() || "00000",
          addressJsonb,
        }),
      });
      toast.success(`${workspace.t.toasts.entityUpdatedPrefix} ${editLegalName.trim()}`);
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      savingSettings = false;
    }
  }

  onMount(() => {
    void loadSystem();
  });

  async function createEntity(e: SubmitEvent) {
    e.preventDefault();
    if (!legalName.trim() || creatingEntity) return;
    creatingEntity = true;
    try {
      await apiFetch("/api/v1/entities", {
        method: "POST",
        body: JSON.stringify({
          legalName: legalName.trim(),
          ...(legalNameLocal.trim() ? { legalNameLocal: legalNameLocal.trim() } : {}),
          legalType,
          functionalCurrency: functionalCurrency.trim().toUpperCase() || "THB",
          ...(taxId.trim() ? { taxId: taxId.trim() } : {}),
          branchCode: branchCode.trim() || "00000",
          isVatRegistered,
        }),
      });
      toast.success(`${workspace.t.toasts.entityCreatedPrefix} ${legalName.trim()}`);
      entityDialogOpen = false;
      legalName = "";
      legalNameLocal = "";
      taxId = "";
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      creatingEntity = false;
    }
  }

  async function runIncorporationCutover(e: SubmitEvent) {
    e.preventDefault();
    if (!incLegalName.trim() || !incTaxId.trim() || runningCutover) return;
    runningCutover = true;
    try {
      await apiFetch("/api/v1/entities/cutover/incorporation", {
        method: "POST",
        body: JSON.stringify({
          legalName: incLegalName.trim(),
          taxId: incTaxId.trim(),
          incorporationDate: incDate,
          initialTaxRegime: incVat ? "vat_registered" : "non_vat",
        }),
      });
      toast.success(`${workspace.t.toasts.incCutoverDonePrefix} ${incLegalName.trim()}`);
      cutoverDialogOpen = false;
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      runningCutover = false;
    }
  }

  async function toggleEntityArchive(ent: EntityRow) {
    busyId = ent.id;
    try {
      await apiFetch(`/api/v1/entities/${ent.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !ent.is_active }),
      });
      toast.success(
        ent.is_active
          ? `${workspace.t.toasts.archivedPrefix} ${ent.legal_name}`
          : `${workspace.t.toasts.restoredPrefix} ${ent.legal_name}`,
      );
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      busyId = "";
    }
  }

  async function createApiKey(e: SubmitEvent) {
    e.preventDefault();
    if (!keyName.trim() || creatingKey) return;
    creatingKey = true;
    try {
      const res = await apiFetch<{ plaintextKey?: string; token?: string }>("/api/v1/auth/api-keys", {
        method: "POST",
        body: JSON.stringify({ name: keyName.trim(), actorType: keyActorType }),
      });
      mintedToken = res.plaintextKey ?? res.token ?? "";
      keyDialogOpen = false;
      keyName = "";
      toast.success(workspace.t.toasts.apiKeyCreated);
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      creatingKey = false;
    }
  }

  async function toggleKeyRevoke(key: ApiKeyRow) {
    busyId = key.id;
    try {
      if (key.revoked_at) {
        await apiFetch(`/api/v1/auth/api-keys/${key.id}/restore`, { method: "POST" });
        toast.success(`${workspace.t.toasts.apiKeyRestoredPrefix} ${key.name}`);
      } else {
        await apiFetch(`/api/v1/auth/api-keys/${key.id}`, { method: "DELETE" });
        toast.info(`${workspace.t.toasts.apiKeyRevokedPrefix} ${key.name}`);
      }
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      busyId = "";
    }
  }

  async function copyMintedToken() {
    if (!mintedToken) return;
    try {
      await navigator.clipboard.writeText(mintedToken);
      copiedMinted = true;
      toast.success(workspace.t.toasts.apiKeyTokenCopied);
      setTimeout(() => (copiedMinted = false), 2000);
    } catch {
      toast.error(workspace.t.common.copyFailed);
    }
  }
</script>

<!-- Legal Entities Tab -->
<Tabs.Content value="entities" class="flex flex-col gap-4">
  {#if editingEntity}
    <Card.Root>
      <Card.Header class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div class="flex flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <Card.Title class="text-base">{workspace.t.settings.entitySettingsTitle}</Card.Title>
            {#if editingEntity.id === workspace.selectedEntityId}
              <Badge variant="success">{workspace.t.settings.activeBadge}</Badge>
            {:else}
              <Badge variant="outline">
                {workspace.t.settings.editingEntityLabel}: {editingEntity.legal_name}
              </Badge>
            {/if}
          </div>
          <Card.Description>{workspace.t.settings.entitySettingsDesc}</Card.Description>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" class="font-numeric text-xs">
            {editingEntity.functional_currency}
          </Badge>
          <Badge variant="outline" class="font-numeric text-xs">
            {editingEntity.active_pack_id}
          </Badge>
        </div>
      </Card.Header>

      <Card.Content>
        <form class="flex flex-col gap-5" onsubmit={saveEntitySettings}>
          <Field.FieldGroup>
            <div class="grid gap-4 sm:grid-cols-2">
              <Field.Field>
                <Field.FieldLabel for="edit-ent-name">
                  {workspace.t.contacts.legalNameEn}
                </Field.FieldLabel>
                <Input id="edit-ent-name" bind:value={editLegalName} required />
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="edit-ent-local">
                  {workspace.t.contacts.localNameTh}
                </Field.FieldLabel>
                <Input
                  id="edit-ent-local"
                  bind:value={editLegalNameLocal}
                  placeholder={workspace.t.contacts.localNamePlaceholder}
                />
              </Field.Field>
            </div>

            <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field.Field>
                <Field.FieldLabel for="edit-ent-type">
                  {workspace.t.contacts.legalTypeLabel}
                </Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={editLegalType}
                  onValueChange={(v) => {
                    if (
                      v === "sole_proprietor" ||
                      v === "thai_co_ltd" ||
                      v === "other_corporate"
                    ) {
                      editLegalType = v;
                    }
                  }}
                >
                  <Select.Trigger id="edit-ent-type" class="w-full text-xs">
                    {translateCode(workspace.t, editLegalType)}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="thai_co_ltd" label={workspace.t.statuses.thai_co_ltd}>
                      {workspace.t.statuses.thai_co_ltd}
                    </Select.Item>
                    <Select.Item
                      value="sole_proprietor"
                      label={workspace.t.statuses.sole_proprietor}
                    >
                      {workspace.t.statuses.sole_proprietor}
                    </Select.Item>
                    <Select.Item
                      value="other_corporate"
                      label={workspace.t.statuses.other_corporate}
                    >
                      {workspace.t.statuses.other_corporate}
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="edit-ent-tz">
                  {workspace.t.settings.timezoneLabel}
                </Field.FieldLabel>
                <Input
                  id="edit-ent-tz"
                  list="zeroerp-timezones"
                  class="font-numeric"
                  bind:value={editTimezone}
                  placeholder="Asia/Bangkok"
                  required
                />
                <datalist id="zeroerp-timezones">
                  <option value="Asia/Bangkok"></option>
                  <option value="Asia/Singapore"></option>
                  <option value="Asia/Tokyo"></option>
                  <option value="UTC"></option>
                  <option value="Europe/London"></option>
                  <option value="America/New_York"></option>
                </datalist>
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="edit-ent-tax">
                  {workspace.t.contacts.taxIdLabel}
                </Field.FieldLabel>
                <Input
                  id="edit-ent-tax"
                  class="font-numeric"
                  inputmode="numeric"
                  maxlength={13}
                  bind:value={editTaxId}
                  placeholder={workspace.t.contacts.taxIdPlaceholder}
                />
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="edit-ent-branch">
                  {workspace.t.contacts.branchCodeLabel}
                </Field.FieldLabel>
                <Input
                  id="edit-ent-branch"
                  class="font-numeric"
                  maxlength={5}
                  bind:value={editBranchCode}
                  placeholder="00000"
                  required
                />
              </Field.Field>
            </div>
          </Field.FieldGroup>

          <Separator />

          <div class="flex flex-col gap-3">
            <h3 class="text-sm font-medium">{workspace.t.settings.registeredAddressTitle}</h3>
            <Field.FieldGroup>
              <div class="grid gap-4 sm:grid-cols-2">
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-line1">
                    {workspace.t.settings.addressLine1}
                  </Field.FieldLabel>
                  <Input
                    id="edit-addr-line1"
                    bind:value={editAddrLine1}
                    placeholder={workspace.t.settings.addressLine1Placeholder}
                  />
                </Field.Field>
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-line2">
                    {workspace.t.settings.addressLine2}
                  </Field.FieldLabel>
                  <Input
                    id="edit-addr-line2"
                    bind:value={editAddrLine2}
                    placeholder={workspace.t.settings.addressLine2Placeholder}
                  />
                </Field.Field>
              </div>

              <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-subdistrict">
                    {workspace.t.settings.subdistrictLabel}
                  </Field.FieldLabel>
                  <Input id="edit-addr-subdistrict" bind:value={editSubdistrict} />
                </Field.Field>
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-district">
                    {workspace.t.settings.districtLabel}
                  </Field.FieldLabel>
                  <Input id="edit-addr-district" bind:value={editDistrict} />
                </Field.Field>
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-province">
                    {workspace.t.settings.provinceLabel}
                  </Field.FieldLabel>
                  <Input id="edit-addr-province" bind:value={editProvince} />
                </Field.Field>
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-postal">
                    {workspace.t.settings.postalCodeLabel}
                  </Field.FieldLabel>
                  <Input id="edit-addr-postal" class="font-numeric" bind:value={editPostalCode} />
                </Field.Field>
              </div>

              <div class="grid gap-4 sm:grid-cols-3">
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-country">
                    {workspace.t.settings.countryLabel}
                  </Field.FieldLabel>
                  <Input id="edit-addr-country" bind:value={editCountry} />
                </Field.Field>
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-phone">
                    {workspace.t.settings.phoneLabel}
                  </Field.FieldLabel>
                  <Input id="edit-addr-phone" type="tel" class="font-numeric" bind:value={editPhone} />
                </Field.Field>
                <Field.Field>
                  <Field.FieldLabel for="edit-addr-email">
                    {workspace.t.settings.emailLabel}
                  </Field.FieldLabel>
                  <Input id="edit-addr-email" type="email" bind:value={editEmail} />
                </Field.Field>
              </div>
            </Field.FieldGroup>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p class="text-muted-foreground text-xs">{workspace.t.settings.immutableBasisNote}</p>
            <Button type="submit" disabled={savingSettings || !editLegalName.trim()}>
              {#if savingSettings}
                <Spinner data-icon="inline-start" />
                {workspace.t.common.saving}
              {:else}
                <SaveIcon data-icon="inline-start" />
                {workspace.t.settings.entitySettingsSave}
              {/if}
            </Button>
          </div>
        </form>
      </Card.Content>
    </Card.Root>
  {/if}

  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <Card.Title class="text-base">{workspace.t.settings.entitiesTitle}</Card.Title>
        <Card.Description>
          {workspace.t.settings.entitiesDesc}
        </Card.Description>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button variant="outline" size="xs" onclick={() => (cutoverDialogOpen = true)}>
          <Building2Icon data-icon="inline-start" />
          {workspace.t.settings.incorporationCutover}
        </Button>
        <Button size="xs" onclick={() => (entityDialogOpen = true)}>
          <PlusIcon data-icon="inline-start" />
          {workspace.t.settings.newEntity}
        </Button>
      </div>
    </Card.Header>
    <Card.Content>
      <div class="overflow-x-auto rounded-lg border">
        <Table.Root>
          <Table.Header>
            <Table.Row class="bg-muted/40 hover:bg-muted/40">
              <Table.Head>{workspace.t.settings.colLegalName}</Table.Head>
              <Table.Head>{workspace.t.common.type}</Table.Head>
              <Table.Head>{workspace.t.common.currency}</Table.Head>
              <Table.Head>{workspace.t.settings.colPack}</Table.Head>
              <Table.Head>{workspace.t.common.status}</Table.Head>
              <Table.Head class="text-right">{workspace.t.common.actions}</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each entities as ent (ent.id)}
              <Table.Row
                class={`${ent.is_active ? "" : "opacity-65"} ${ent.id === editingEntityId ? "bg-muted/35" : ""}`}
              >
                <Table.Cell class="font-medium">
                  <div class="flex flex-col">
                    <span>{ent.legal_name}</span>
                    {#if ent.legal_name_local}
                      <span class="text-muted-foreground text-xs">{ent.legal_name_local}</span>
                    {/if}
                    {#if ent.tax_id}
                      <span class="font-numeric text-muted-foreground text-xs">
                        {workspace.t.contacts.taxIdLabel}: {ent.tax_id} ({ent.branch_code})
                      </span>
                    {/if}
                  </div>
                </Table.Cell>
                <Table.Cell class="text-xs">
                  {translateCode(workspace.t, ent.legal_type)}
                </Table.Cell>
                <Table.Cell class="font-numeric text-xs">{ent.functional_currency}</Table.Cell>
                <Table.Cell class="font-numeric text-xs">{ent.active_pack_id}</Table.Cell>
                <Table.Cell>
                  <Badge variant={ent.is_active ? "success" : "secondary"}>
                    {ent.is_active ? workspace.t.common.active : workspace.t.common.archived}
                  </Badge>
                </Table.Cell>
                <Table.Cell class="text-right">
                  <div class="flex justify-end gap-1.5">
                    <Button
                      variant={ent.id === editingEntityId ? "secondary" : "ghost"}
                      size="xs"
                      onclick={() => editEntity(ent)}
                    >
                      <PencilIcon data-icon="inline-start" />
                      {workspace.t.common.edit}
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busyId === ent.id}
                      onclick={() => toggleEntityArchive(ent)}
                    >
                      {#if ent.is_active}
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
    </Card.Content>
  </Card.Root>
</Tabs.Content>

<!-- MCP Tab -->
<Tabs.Content value="apikeys">
  <div class="flex flex-col gap-4">
    <Card.Root>
      <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex flex-col gap-1">
          <Card.Title class="text-base">{workspace.t.settings.mcpApiKeysTitle}</Card.Title>
          <Card.Description>
            {workspace.t.settings.apiKeysDesc}
          </Card.Description>
        </div>
        <Button size="xs" onclick={() => (keyDialogOpen = true)}>
          <KeyRoundIcon data-icon="inline-start" />
          {workspace.t.settings.createApiKey}
        </Button>
      </Card.Header>
      <Card.Content class="flex flex-col gap-4">
        {#if mintedToken}
          <Alert.Root variant="warning">
            <ShieldAlertIcon />
            <Alert.Title>{workspace.t.settings.copyTokenTitle}</Alert.Title>
            <Alert.Description class="flex flex-wrap items-center justify-between gap-2">
              <code class="font-numeric text-xs break-all">{mintedToken}</code>
              <Button variant="outline" size="xs" onclick={copyMintedToken}>
                {#if copiedMinted}
                  <CheckIcon data-icon="inline-start" />
                  {workspace.t.common.copied}
                {:else}
                  <CopyIcon data-icon="inline-start" />
                  {workspace.t.settings.copyToken}
                {/if}
              </Button>
            </Alert.Description>
          </Alert.Root>
        {/if}

        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head>{workspace.t.contacts.colName}</Table.Head>
                <Table.Head>{workspace.t.settings.colPrefix}</Table.Head>
                <Table.Head>{workspace.t.settings.colActor}</Table.Head>
                <Table.Head>{workspace.t.common.status}</Table.Head>
                <Table.Head class="text-right">{workspace.t.common.actions}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each apiKeys as k (k.id)}
                <Table.Row class={k.revoked_at ? "opacity-65" : ""}>
                  <Table.Cell class="font-medium">{k.name}</Table.Cell>
                  <Table.Cell class="font-numeric text-xs">{k.key_prefix}…</Table.Cell>
                  <Table.Cell>
                    <Badge variant="outline" class="font-mono text-[11px]">{k.actor_type}</Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant={k.revoked_at ? "secondary" : "success"}>
                      {k.revoked_at ? workspace.t.common.revoked : workspace.t.common.active}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busyId === k.id}
                      onclick={() => toggleKeyRevoke(k)}
                    >
                      {#if k.revoked_at}
                        <RotateCcwIcon data-icon="inline-start" />
                        {workspace.t.common.restore}
                      {:else}
                        <ArchiveIcon data-icon="inline-start" />
                        {workspace.t.settings.revoke}
                      {/if}
                    </Button>
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      </Card.Content>
    </Card.Root>

    <McpSetupCard token={mintedToken} />
    <McpToolsCard />
  </div>
</Tabs.Content>

<!-- New Entity Dialog -->
<Dialog.Root
  open={entityDialogOpen}
  onOpenChange={(next) => {
    if (!next) entityDialogOpen = false;
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.settings.newEntityTitle}</Dialog.Title>
      <Dialog.Description>{workspace.t.settings.newEntityDesc}</Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={createEntity}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="ent-name">{workspace.t.contacts.legalNameEn}</Field.FieldLabel>
          <Input id="ent-name" bind:value={legalName} required placeholder="ZeroERP Holdings Co., Ltd." />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="ent-local">{workspace.t.contacts.localNameTh}</Field.FieldLabel>
          <Input id="ent-local" bind:value={legalNameLocal} placeholder={workspace.t.contacts.localNamePlaceholder} />
        </Field.Field>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="ent-type">{workspace.t.contacts.legalTypeLabel}</Field.FieldLabel>
            <Select.Root
              type="single"
              value={legalType}
              onValueChange={(v) => {
                if (v === "sole_proprietor" || v === "thai_co_ltd" || v === "other_corporate") {
                  legalType = v;
                }
              }}
            >
              <Select.Trigger id="ent-type" class="w-full text-xs">
                {translateCode(workspace.t, legalType)}
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="thai_co_ltd" label={workspace.t.statuses.thai_co_ltd}>
                  {workspace.t.statuses.thai_co_ltd}
                </Select.Item>
                <Select.Item value="sole_proprietor" label={workspace.t.statuses.sole_proprietor}>
                  {workspace.t.statuses.sole_proprietor}
                </Select.Item>
                <Select.Item value="other_corporate" label={workspace.t.statuses.other_corporate}>
                  {workspace.t.statuses.other_corporate}
                </Select.Item>
              </Select.Content>
            </Select.Root>
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="ent-ccy">{workspace.t.settings.functionalCurrency}</Field.FieldLabel>
            <Input id="ent-ccy" maxlength={3} class="font-numeric uppercase" bind:value={functionalCurrency} />
          </Field.Field>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="ent-tax">{workspace.t.contacts.taxIdLabel}</Field.FieldLabel>
            <Input id="ent-tax" class="font-numeric" bind:value={taxId} placeholder={workspace.t.contacts.taxIdPlaceholder} />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="ent-branch">{workspace.t.contacts.branchCodeLabel}</Field.FieldLabel>
            <Input id="ent-branch" class="font-numeric" bind:value={branchCode} />
          </Field.Field>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <Switch bind:checked={isVatRegistered} aria-label={workspace.t.settings.vatRegisteredLabel} />
          <span>{workspace.t.settings.vatRegisteredLabel}</span>
        </label>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => (entityDialogOpen = false)}>
          {workspace.t.common.cancel}
        </Button>
        <Button type="submit" disabled={creatingEntity || !legalName.trim()}>
          {#if creatingEntity}
            <Spinner data-icon="inline-start" />
            {workspace.t.common.creating}
          {:else}
            {workspace.t.settings.createEntity}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<!-- Incorporation Cutover Dialog -->
<Dialog.Root
  open={cutoverDialogOpen}
  onOpenChange={(next) => {
    if (!next) cutoverDialogOpen = false;
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.settings.incCutoverTitle}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.settings.incCutoverDesc}
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={runIncorporationCutover}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="inc-name">{workspace.t.settings.newCorporateName}</Field.FieldLabel>
          <Input id="inc-name" bind:value={incLegalName} required />
        </Field.Field>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="inc-tax">{workspace.t.settings.corporateTaxId}</Field.FieldLabel>
            <Input id="inc-tax" class="font-numeric" bind:value={incTaxId} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="inc-date">{workspace.t.settings.incorporationDate}</Field.FieldLabel>
            <Input id="inc-date" type="date" class="font-numeric" bind:value={incDate} required />
          </Field.Field>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <Switch bind:checked={incVat} aria-label={workspace.t.settings.startAsVat} />
          <span>{workspace.t.settings.startAsVat}</span>
        </label>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => (cutoverDialogOpen = false)}>
          {workspace.t.common.cancel}
        </Button>
        <Button type="submit" disabled={runningCutover || !incLegalName.trim() || !incTaxId.trim()}>
          {#if runningCutover}
            <Spinner data-icon="inline-start" />
            {workspace.t.settings.runningCutover}
          {:else}
            {workspace.t.settings.runCutover}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<!-- Create API Key Dialog -->
<Dialog.Root
  open={keyDialogOpen}
  onOpenChange={(next) => {
    if (!next) keyDialogOpen = false;
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{workspace.t.settings.createKeyTitle}</Dialog.Title>
      <Dialog.Description>
        {workspace.t.settings.createKeyDesc}
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={createApiKey}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="key-name">{workspace.t.settings.keyNameLabel}</Field.FieldLabel>
          <Input id="key-name" bind:value={keyName} placeholder="Claude Desktop MCP" required />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="key-actor">{workspace.t.settings.actorTypeLabel}</Field.FieldLabel>
          <Select.Root
            type="single"
            value={keyActorType}
            onValueChange={(v) => {
              if (v === "agent_mcp" || v === "service") keyActorType = v;
            }}
          >
            <Select.Trigger id="key-actor" class="w-full font-mono text-xs">
              {keyActorType}
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="agent_mcp" label="agent_mcp">agent_mcp</Select.Item>
              <Select.Item value="service" label="service">service</Select.Item>
            </Select.Content>
          </Select.Root>
        </Field.Field>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => (keyDialogOpen = false)}>
          {workspace.t.common.cancel}
        </Button>
        <Button type="submit" disabled={creatingKey || !keyName.trim()}>
          {#if creatingKey}
            <Spinner data-icon="inline-start" />
            {workspace.t.settings.generating}
          {:else}
            {workspace.t.settings.generateKey}
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
