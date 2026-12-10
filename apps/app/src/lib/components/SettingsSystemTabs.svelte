<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Switch } from "$lib/components/ui/switch";
  import * as Table from "$lib/components/ui/table";
  import * as Tabs from "$lib/components/ui/tabs";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import Building2Icon from "@lucide/svelte/icons/building-2";
  import CheckIcon from "@lucide/svelte/icons/check";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface EntityRow {
    id: string;
    legal_name: string;
    legal_name_local: string | null;
    legal_type: string;
    functional_currency: string;
    active_pack_id: string;
    tax_id: string | null;
    branch_code: string;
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
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load entities and API keys.");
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
      toast.success(`Created entity ${legalName.trim()}.`);
      entityDialogOpen = false;
      legalName = "";
      legalNameLocal = "";
      taxId = "";
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create entity.");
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
      toast.success(`Completed incorporation cutover to ${incLegalName.trim()}.`);
      cutoverDialogOpen = false;
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Incorporation cutover failed.");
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
      toast.success(ent.is_active ? `Archived ${ent.legal_name}.` : `Restored ${ent.legal_name}.`);
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update entity.");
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
      toast.success("Created entity-scoped API key.");
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create API key.");
    } finally {
      creatingKey = false;
    }
  }

  async function toggleKeyRevoke(key: ApiKeyRow) {
    busyId = key.id;
    try {
      if (key.revoked_at) {
        await apiFetch(`/api/v1/auth/api-keys/${key.id}/restore`, { method: "POST" });
        toast.success(`Restored API key ${key.name}.`);
      } else {
        await apiFetch(`/api/v1/auth/api-keys/${key.id}`, { method: "DELETE" });
        toast.info(`Revoked API key ${key.name} (can be restored anytime).`);
      }
      await loadSystem();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update API key.");
    } finally {
      busyId = "";
    }
  }

  async function copyMintedToken() {
    if (!mintedToken) return;
    try {
      await navigator.clipboard.writeText(mintedToken);
      copiedMinted = true;
      toast.success("Copied API key token.");
      setTimeout(() => (copiedMinted = false), 2000);
    } catch {
      toast.error("Unable to copy to clipboard.");
    }
  }
</script>

<!-- Legal Entities Tab -->
<Tabs.Content value="entities">
  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <Card.Title class="text-base">Legal Entities</Card.Title>
        <Card.Description>
          Create standalone legal entities, run incorporation cutovers, or soft-archive/restore
          entities.
        </Card.Description>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button variant="outline" size="xs" onclick={() => (cutoverDialogOpen = true)}>
          <Building2Icon data-icon="inline-start" />
          Incorporation Cutover
        </Button>
        <Button size="xs" onclick={() => (entityDialogOpen = true)}>
          <PlusIcon data-icon="inline-start" />
          New Entity
        </Button>
      </div>
    </Card.Header>
    <Card.Content>
      <div class="overflow-x-auto rounded-lg border">
        <Table.Root>
          <Table.Header>
            <Table.Row class="bg-muted/40 hover:bg-muted/40">
              <Table.Head>Legal Name</Table.Head>
              <Table.Head>Type</Table.Head>
              <Table.Head>Currency</Table.Head>
              <Table.Head>Pack</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head class="text-right">Actions</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each entities as ent (ent.id)}
              <Table.Row class={ent.is_active ? "" : "opacity-65"}>
                <Table.Cell class="font-medium">
                  <div class="flex flex-col">
                    <span>{ent.legal_name}</span>
                    {#if ent.tax_id}
                      <span class="font-numeric text-muted-foreground text-xs">
                        Tax ID: {ent.tax_id} ({ent.branch_code})
                      </span>
                    {/if}
                  </div>
                </Table.Cell>
                <Table.Cell class="text-xs capitalize">
                  {ent.legal_type.replaceAll("_", " ")}
                </Table.Cell>
                <Table.Cell class="font-numeric text-xs">{ent.functional_currency}</Table.Cell>
                <Table.Cell class="font-numeric text-xs">{ent.active_pack_id}</Table.Cell>
                <Table.Cell>
                  <Badge variant={ent.is_active ? "success" : "secondary"}>
                    {ent.is_active ? "Active" : "Archived"}
                  </Badge>
                </Table.Cell>
                <Table.Cell class="text-right">
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={busyId === ent.id}
                    onclick={() => toggleEntityArchive(ent)}
                  >
                    {#if ent.is_active}
                      <ArchiveIcon data-icon="inline-start" />
                      Archive
                    {:else}
                      <RotateCcwIcon data-icon="inline-start" />
                      Restore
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
</Tabs.Content>

<!-- MCP API Keys Tab -->
<Tabs.Content value="apikeys">
  <Card.Root>
    <Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex flex-col gap-1">
        <Card.Title class="text-base">MCP &amp; Service API Keys</Card.Title>
        <Card.Description>
          Entity-scoped Bearer tokens for AI MCP clients. Revoked keys are soft-revoked and can be
          restored.
        </Card.Description>
      </div>
      <Button size="xs" onclick={() => (keyDialogOpen = true)}>
        <KeyRoundIcon data-icon="inline-start" />
        Create API Key
      </Button>
    </Card.Header>
    <Card.Content class="flex flex-col gap-4">
      {#if mintedToken}
        <Alert.Root variant="warning">
          <ShieldAlertIcon />
          <Alert.Title>Copy your new API token now</Alert.Title>
          <Alert.Description class="flex flex-wrap items-center justify-between gap-2">
            <code class="font-numeric text-xs break-all">{mintedToken}</code>
            <Button variant="outline" size="xs" onclick={copyMintedToken}>
              {#if copiedMinted}
                <CheckIcon data-icon="inline-start" />
                Copied
              {:else}
                <CopyIcon data-icon="inline-start" />
                Copy Token
              {/if}
            </Button>
          </Alert.Description>
        </Alert.Root>
      {/if}

      <div class="overflow-x-auto rounded-lg border">
        <Table.Root>
          <Table.Header>
            <Table.Row class="bg-muted/40 hover:bg-muted/40">
              <Table.Head>Name</Table.Head>
              <Table.Head>Prefix</Table.Head>
              <Table.Head>Actor</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head class="text-right">Actions</Table.Head>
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
                    {k.revoked_at ? "Revoked" : "Active"}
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
                      Restore
                    {:else}
                      <ArchiveIcon data-icon="inline-start" />
                      Revoke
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
      <Dialog.Title>New Legal Entity</Dialog.Title>
      <Dialog.Description>Seeds a dedicated Chart of Accounts and tax registration.</Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={createEntity}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="ent-name">Legal Name (EN)</Field.FieldLabel>
          <Input id="ent-name" bind:value={legalName} required placeholder="ZeroERP Holdings Co., Ltd." />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="ent-local">Local Name (TH)</Field.FieldLabel>
          <Input id="ent-local" bind:value={legalNameLocal} placeholder="Optional Thai name" />
        </Field.Field>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="ent-type">Legal Type</Field.FieldLabel>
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
                {legalType.replaceAll("_", " ")}
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="thai_co_ltd" label="Thai Co., Ltd.">Thai Co., Ltd.</Select.Item>
                <Select.Item value="sole_proprietor" label="Sole Proprietor">
                  Sole Proprietor
                </Select.Item>
                <Select.Item value="other_corporate" label="Other Corporate">
                  Other Corporate
                </Select.Item>
              </Select.Content>
            </Select.Root>
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="ent-ccy">Functional Currency</Field.FieldLabel>
            <Input id="ent-ccy" maxlength={3} class="font-numeric uppercase" bind:value={functionalCurrency} />
          </Field.Field>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="ent-tax">Tax ID</Field.FieldLabel>
            <Input id="ent-tax" class="font-numeric" bind:value={taxId} placeholder="13 digits" />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="ent-branch">Branch Code</Field.FieldLabel>
            <Input id="ent-branch" class="font-numeric" bind:value={branchCode} />
          </Field.Field>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <Switch bind:checked={isVatRegistered} aria-label="VAT Registered" />
          <span>VAT 7% Registered</span>
        </label>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => (entityDialogOpen = false)}>Cancel</Button>
        <Button type="submit" disabled={creatingEntity || !legalName.trim()}>
          {#if creatingEntity}
            <Spinner data-icon="inline-start" />
            Creating…
          {:else}
            Create Entity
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
      <Dialog.Title>Incorporation Cutover</Dialog.Title>
      <Dialog.Description>
        Transition a pre-incorporation entity into a new Thai Co., Ltd. while preserving audit
        lineage.
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={runIncorporationCutover}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="inc-name">New Corporate Legal Name</Field.FieldLabel>
          <Input id="inc-name" bind:value={incLegalName} required />
        </Field.Field>
        <div class="grid gap-3 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="inc-tax">Corporate Tax ID</Field.FieldLabel>
            <Input id="inc-tax" class="font-numeric" bind:value={incTaxId} required />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="inc-date">Incorporation Date</Field.FieldLabel>
            <Input id="inc-date" type="date" class="font-numeric" bind:value={incDate} required />
          </Field.Field>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <Switch bind:checked={incVat} aria-label="Initial VAT Registered" />
          <span>Start as VAT 7% Registered</span>
        </label>
      </Field.FieldGroup>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => (cutoverDialogOpen = false)}>
          Cancel
        </Button>
        <Button type="submit" disabled={runningCutover || !incLegalName.trim() || !incTaxId.trim()}>
          {#if runningCutover}
            <Spinner data-icon="inline-start" />
            Running Cutover…
          {:else}
            Run Cutover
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
      <Dialog.Title>Create Entity-Scoped API Key</Dialog.Title>
      <Dialog.Description>
        Generate a Bearer token for Claude, Cursor, or another MCP client bound strictly to the
        active entity.
      </Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-4" onsubmit={createApiKey}>
      <Field.FieldGroup>
        <Field.Field>
          <Field.FieldLabel for="key-name">Key Name</Field.FieldLabel>
          <Input id="key-name" bind:value={keyName} placeholder="Claude Desktop MCP" required />
        </Field.Field>
        <Field.Field>
          <Field.FieldLabel for="key-actor">Actor Type</Field.FieldLabel>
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
        <Button type="button" variant="outline" onclick={() => (keyDialogOpen = false)}>Cancel</Button>
        <Button type="submit" disabled={creatingKey || !keyName.trim()}>
          {#if creatingKey}
            <Spinner data-icon="inline-start" />
            Generating…
          {:else}
            Generate Key
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
