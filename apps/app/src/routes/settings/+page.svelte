<script lang="ts">
  import { ApiClientError, apiFetch } from "#lib/api/client.ts";
  import ProcurementSettingsTab from "$lib/components/ProcurementSettingsTab.svelte";
  import SettingsSystemTabs from "$lib/components/SettingsSystemTabs.svelte";
  import SsoSettings from "$lib/components/SsoSettings.svelte";
  import TeamRolesSettings from "$lib/components/TeamRolesSettings.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Switch } from "$lib/components/ui/switch";
  import * as Table from "$lib/components/ui/table";
  import * as Tabs from "$lib/components/ui/tabs";
  import { translateCode } from "$lib/i18n/index.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import BlocksIcon from "@lucide/svelte/icons/blocks";
  import Building2Icon from "@lucide/svelte/icons/building-2";
  import CheckCircle2Icon from "@lucide/svelte/icons/check-circle-2";
  import CheckIcon from "@lucide/svelte/icons/check";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import GlobeIcon from "@lucide/svelte/icons/globe";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import LockIcon from "@lucide/svelte/icons/lock";
  import MessageSquareIcon from "@lucide/svelte/icons/message-square";
  import ReceiptPercentIcon from "@lucide/svelte/icons/percent";
  import ShieldIcon from "@lucide/svelte/icons/shield";
  import ShoppingCartIcon from "@lucide/svelte/icons/shopping-cart";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface OrgModuleRow {
    moduleId: string;
    description?: string;
    version: string;
    kind: string;
    builtin: boolean;
    enabled: boolean;
    requires: Record<string, string>;
  }

  interface EntityPackSummary {
    id: string;
    legal_name: string;
    active_pack_id: string;
    activePackVersion?: string | null;
    functional_currency: string;
  }

  interface TaxRegistrationRow {
    id: string;
    tax_regime: string;
    effective_from: string;
    effective_to: string | null;
    registration_number: string | null;
    branch_code: string;
  }

  let modules = $state<OrgModuleRow[]>([]);
  let entities = $state<EntityPackSummary[]>([]);
  let taxRegs = $state<TaxRegistrationRow[]>([]);
  let loadingModules = $state(true);
  let moduleError = $state("");
  let togglingModuleId = $state("");
  let pairingToken = $state("");
  let issuingToken = $state(false);
  let copiedToken = $state(false);
  let confirmToken = $state("");
  let confirmChannel = $state<"telegram" | "line">("telegram");
  let confirmExternalUserId = $state("");
  let confirmingPairing = $state(false);
  let vatDate = $state(new Date().toISOString().slice(0, 10));
  let vatRegime = $state<"vat_registered" | "non_vat">("vat_registered");
  let vatTaxId = $state("");
  let cutoverMsg = $state("");
  let cutoverIsError = $state(false);
  let submittingVat = $state(false);

  const activeEntity = $derived(
    entities.find((e) => e.id === workspace.activeEntityId) ?? entities[0] ?? null,
  );

  async function loadSettingsData() {
    try {
      const [entRes, taxRes] = await Promise.all([
        apiFetch<{ items: EntityPackSummary[] }>("/api/v1/entities").catch(() => ({
          items: [],
        })),
        apiFetch<{ items: TaxRegistrationRow[] }>("/api/v1/entities/tax-registrations").catch(
          () => ({
            items: [],
          }),
        ),
      ]);
      entities = entRes.items ?? [];
      taxRegs = taxRes.items ?? [];
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    }
  }

  async function loadModules(locale: string) {
    try {
      const res = await apiFetch<{ items: OrgModuleRow[] }>(
        `/api/v1/modules?locale=${encodeURIComponent(locale)}`,
      );
      modules = res.items;
    } catch (err) {
      moduleError = err instanceof Error ? err.message : workspace.t.toasts.loadFailed;
    } finally {
      loadingModules = false;
    }
  }

  onMount(() => {
    void loadSettingsData();
  });

  $effect(() => {
    void loadModules(workspace.locale);
  });

  async function toggle(m: OrgModuleRow, nextEnabled: boolean) {
    moduleError = "";
    togglingModuleId = m.moduleId;
    try {
      const { changedModules } = await apiFetch<{ changedModules: string[] }>(`/api/v1/modules/${m.moduleId}`, {
        method: "PATCH",
        body: JSON.stringify({
          enabled: nextEnabled,
          enableWithDependencies: nextEnabled,
          cascadeDisable: !nextEnabled,
        }),
      });
      for (const row of modules) {
        if (changedModules.includes(row.moduleId)) row.enabled = nextEnabled;
      }
      toast.success(
        `${m.moduleId} ${nextEnabled ? workspace.t.toasts.moduleEnabled : workspace.t.toasts.moduleDisabled}`,
      );
    } catch (err) {
      m.enabled = !nextEnabled;
      if (err instanceof ApiClientError) {
        const prefix = `${err.code}: `;
        moduleError = err.message.startsWith(prefix) ? err.message : `${prefix}${err.message}`;
      } else {
        moduleError = err instanceof Error ? err.message : workspace.t.toasts.updateFailed;
      }
    } finally {
      togglingModuleId = "";
    }
  }

  async function issuePairingToken() {
    issuingToken = true;
    try {
      const res = await apiFetch<{ token: string }>("/api/v1/auth/chat-pairing/token", {
        method: "POST",
      });
      pairingToken = res.token;
      toast.success(workspace.t.toasts.pairingTokenGenerated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      issuingToken = false;
    }
  }

  async function copyPairingCommand() {
    if (!pairingToken) return;
    try {
      await navigator.clipboard.writeText(`/pair ${pairingToken}`);
      copiedToken = true;
      toast.success(workspace.t.toasts.pairingCommandCopied);
      setTimeout(() => {
        copiedToken = false;
      }, 2000);
    } catch {
      toast.error(workspace.t.common.copyFailed);
    }
  }

  async function confirmChatPairing(e: SubmitEvent) {
    e.preventDefault();
    if (!confirmToken.trim() || !confirmExternalUserId.trim() || confirmingPairing) return;
    confirmingPairing = true;
    try {
      await apiFetch("/api/v1/auth/chat-pairing/confirm", {
        method: "POST",
        body: JSON.stringify({
          token: confirmToken.trim(),
          channel: confirmChannel,
          externalUserId: confirmExternalUserId.trim(),
        }),
      });
      toast.success(
        `${workspace.t.toasts.pairingConfirmedPrefix} ${confirmChannel} (${confirmExternalUserId.trim()})`,
      );
      confirmToken = "";
      confirmExternalUserId = "";
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      confirmingPairing = false;
    }
  }

  async function registerVatCutover(e: SubmitEvent) {
    e.preventDefault();
    cutoverMsg = "";
    cutoverIsError = false;
    submittingVat = true;
    try {
      await apiFetch("/api/v1/entities/tax-registrations", {
        method: "POST",
        body: JSON.stringify({
          taxRegime: vatRegime,
          effectiveFrom: vatDate,
          registrationNumber: vatTaxId || undefined,
          closePriorOpenEnded: true,
        }),
      });
      cutoverMsg = `${translateCode(workspace.t, vatRegime)} (${vatDate})`;
      toast.success(workspace.t.toasts.taxRegistrationSaved);
      await loadSettingsData();
    } catch (err) {
      cutoverIsError = true;
      cutoverMsg = err instanceof Error ? err.message : workspace.t.settings.cutoverFailed;
    } finally {
      submittingVat = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.settings.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.settings.title}</h1>
      <p class="text-muted-foreground text-sm">{workspace.t.settings.subtitle}</p>
    </div>

    {#if activeEntity}
      <div class="bg-muted/40 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs">
        <GlobeIcon class="text-muted-foreground size-3.5" />
        <span class="text-muted-foreground">{workspace.t.settings.activePackLabel}:</span>
        <span class="font-numeric font-semibold">{activeEntity.active_pack_id}</span>
        {#if activeEntity.activePackVersion}
          <Badge variant="outline" class="font-numeric text-[11px]">
            v{activeEntity.activePackVersion}
          </Badge>
        {/if}
        <Badge variant="secondary" class="font-numeric text-[11px]">
          {activeEntity.functional_currency}
        </Badge>
      </div>
    {/if}
  </div>

  <Tabs.Root value="entities" class="flex flex-col gap-4">
    <div class="max-w-full overflow-x-auto">
      <Tabs.List class="w-full sm:w-fit">
        <Tabs.Trigger id="settings-tab-entities" data-testid="settings-tab-entities" value="entities" class="px-2 text-xs sm:px-3 sm:text-sm">
          <Building2Icon data-icon="inline-start" class="hidden sm:inline" />
          {workspace.t.settings.tabEntities}
        </Tabs.Trigger>
        {#if workspace.hasAnyPermission(["users:manage", "roles:manage"])}
          <Tabs.Trigger id="settings-tab-team" data-testid="settings-tab-team" value="team" class="px-2 text-xs sm:px-3 sm:text-sm">
            <ShieldIcon data-icon="inline-start" class="hidden sm:inline" />
            Team & Roles
          </Tabs.Trigger>
        {/if}
        <Tabs.Trigger id="settings-tab-sso" data-testid="settings-tab-sso" value="sso" class="px-2 text-xs sm:px-3 sm:text-sm">
          <KeyRoundIcon data-icon="inline-start" class="hidden sm:inline" />
          Security / SSO
        </Tabs.Trigger>
        <Tabs.Trigger id="settings-tab-modules" data-testid="settings-tab-modules" value="modules" class="px-2 text-xs sm:px-3 sm:text-sm">
          <BlocksIcon data-icon="inline-start" class="hidden sm:inline" />
          {workspace.t.settings.tabModules}
        </Tabs.Trigger>
        <Tabs.Trigger id="settings-tab-apikeys" data-testid="settings-tab-apikeys" value="apikeys" class="px-2 text-xs sm:px-3 sm:text-sm">
          <ShieldIcon data-icon="inline-start" class="hidden sm:inline" />
          {workspace.t.settings.tabMcp}
        </Tabs.Trigger>
        <Tabs.Trigger id="settings-tab-pairing" data-testid="settings-tab-pairing" value="pairing" class="px-2 text-xs sm:px-3 sm:text-sm">
          <MessageSquareIcon data-icon="inline-start" class="hidden sm:inline" />
          {workspace.t.settings.tabPairing}
        </Tabs.Trigger>
        <Tabs.Trigger id="settings-tab-tax" data-testid="settings-tab-tax" value="tax" class="px-2 text-xs sm:px-3 sm:text-sm">
          <ReceiptPercentIcon data-icon="inline-start" class="hidden sm:inline" />
          {workspace.t.settings.tabTax}
        </Tabs.Trigger>
        <Tabs.Trigger id="settings-tab-procurement" data-testid="settings-tab-procurement" value="procurement" class="px-2 text-xs sm:px-3 sm:text-sm">
          <ShoppingCartIcon data-icon="inline-start" class="hidden sm:inline" />
          {workspace.t.nav.procurement}
        </Tabs.Trigger>
      </Tabs.List>
    </div>

    <!-- Team & Roles Tab -->
    {#if workspace.hasAnyPermission(["users:manage", "roles:manage"])}
      <Tabs.Content value="team">
        <TeamRolesSettings />
      </Tabs.Content>
    {/if}

    <Tabs.Content value="procurement">
      <ProcurementSettingsTab />
    </Tabs.Content>

    <Tabs.Content value="sso">
      <SsoSettings />
    </Tabs.Content>

    <!-- Module Manager Tab -->
    <Tabs.Content value="modules">
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{workspace.t.settings.modulesTitle}</Card.Title>
          <Card.Description>
            {workspace.t.settings.modulesDesc}
          </Card.Description>
        </Card.Header>

        <Card.Content class="flex flex-col gap-4">
          {#if moduleError}
            <Alert.Root variant="destructive">
              <AlertCircleIcon />
              <Alert.Title>{workspace.t.settings.moduleBlocked}</Alert.Title>
              <Alert.Description>{moduleError}</Alert.Description>
            </Alert.Root>
          {/if}

          {#if loadingModules}
            <div class="flex flex-col gap-3">
              <Skeleton class="h-14 w-full" />
              <Skeleton class="h-14 w-full" />
              <Skeleton class="h-14 w-full" />
            </div>
          {:else}
            <div class="flex flex-col rounded-lg border">
              {#each modules as m, idx (m.moduleId)}
                {#if idx > 0}
                  <Separator />
                {/if}
                <div class="flex flex-wrap items-center justify-between gap-4 p-4">
                  <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="font-numeric text-sm font-semibold">{m.moduleId}</span>
                      <Badge variant="outline" class="font-numeric text-[11px]">v{m.version}</Badge>
                      <Badge variant="secondary" class="text-[11px]">
                        {translateCode(workspace.t, m.kind)}
                      </Badge>
                    </div>
                    {#if m.description}
                      <p class="text-muted-foreground text-xs leading-relaxed">
                        {m.description}
                      </p>
                    {/if}
                    {#if Object.keys(m.requires).length > 0}
                      <p class="text-muted-foreground font-numeric text-xs">
                        {workspace.t.settings.requiresPrefix} {Object.entries(m.requires)
                          .map(([k, v]) => `${k}@${v}`)
                          .join(", ")}
                      </p>
                    {/if}
                  </div>

                  <div class="flex shrink-0 items-center gap-2">
                    {#if m.builtin}
                      <Badge variant="secondary">
                        <LockIcon data-icon="inline-start" />
                        {workspace.t.settings.builtinLocked}
                      </Badge>
                    {:else}
                      <Switch
                        id={`settings-module-toggle-${m.moduleId}`}
                        data-testid={`settings-module-toggle-${m.moduleId}`}
                        bind:checked={m.enabled}
                        disabled={!!togglingModuleId}
                        onCheckedChange={(nextEnabled) => toggle(m, nextEnabled)}
                        aria-label={workspace.locale === "th"
                          ? `สลับสถานะ ${m.moduleId}`
                          : `Toggle ${m.moduleId}`}
                      />
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </Card.Content>
      </Card.Root>
    </Tabs.Content>

    <SettingsSystemTabs />

    <!-- Chat Pairing Tab -->
    <Tabs.Content value="pairing">
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{workspace.t.settings.pairingTitle}</Card.Title>
          <Card.Description>
            {workspace.t.settings.pairingDesc}
          </Card.Description>
        </Card.Header>

        <Card.Content class="flex flex-col gap-4">
          <div>
            <Button
              id="settings-generate-pairing-btn"
              data-testid="settings-generate-pairing-btn"
              onclick={issuePairingToken}
              disabled={issuingToken}
            >
              {#if issuingToken}
                <Spinner data-icon="inline-start" />
                {workspace.t.settings.generating}
              {:else}
                <KeyRoundIcon data-icon="inline-start" />
                {workspace.t.settings.generatePairingToken}
              {/if}
            </Button>
          </div>

          {#if pairingToken}
            <div class="bg-muted/60 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
              <code class="font-numeric text-xs break-all">/pair {pairingToken}</code>
              <Button
                id="settings-copy-pairing-btn"
                data-testid="settings-copy-pairing-btn"
                variant="outline"
                size="xs"
                onclick={copyPairingCommand}
              >
                {#if copiedToken}
                  <CheckIcon data-icon="inline-start" />
                  {workspace.t.common.copied}
                {:else}
                  <CopyIcon data-icon="inline-start" />
                  {workspace.t.settings.copyCommand}
                {/if}
              </Button>
            </div>
          {/if}

          <Separator />

          <form class="flex flex-col gap-3" onsubmit={confirmChatPairing}>
            <h3 class="text-sm font-medium">{workspace.t.settings.manualPairingTitle}</h3>
            <div class="grid gap-3 sm:grid-cols-3">
              <Field.Field>
                <Field.FieldLabel for="pair-channel">{workspace.t.settings.channelLabel}</Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={confirmChannel}
                  onValueChange={(v) => {
                    if (v === "telegram" || v === "line") confirmChannel = v;
                  }}
                >
                  <Select.Trigger id="pair-channel" class="w-full capitalize">
                    {confirmChannel === "line" ? "LINE" : "Telegram"}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="telegram" label="Telegram">Telegram</Select.Item>
                    <Select.Item value="line" label="LINE">LINE</Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="pair-ext-user">
                  {workspace.t.settings.externalUserIdLabel}
                </Field.FieldLabel>
                <Input
                  id="pair-ext-user"
                  class="font-numeric"
                  bind:value={confirmExternalUserId}
                  placeholder="Telegram / LINE ID"
                  required
                />
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="pair-token">
                  {workspace.t.settings.pairingTokenLabel}
                </Field.FieldLabel>
                <Input
                  id="pair-token"
                  class="font-numeric"
                  bind:value={confirmToken}
                  placeholder={workspace.t.settings.pairingTokenLabel}
                  required
                />
              </Field.Field>
            </div>
            <div>
              <Button
                id="settings-confirm-pairing-btn"
                data-testid="settings-confirm-pairing-btn"
                type="submit"
                variant="outline"
                size="sm"
                disabled={confirmingPairing || !confirmToken.trim() || !confirmExternalUserId.trim()}
              >
                {confirmingPairing
                  ? workspace.t.settings.confirming
                  : workspace.t.settings.confirmPairing}
              </Button>
            </div>
          </form>
        </Card.Content>
      </Card.Root>
    </Tabs.Content>

    <!-- Mid-Year VAT Cutover Tab -->
    <Tabs.Content value="tax">
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{workspace.t.settings.taxTitle}</Card.Title>
          <Card.Description>
            {workspace.t.settings.taxDesc}
          </Card.Description>
        </Card.Header>

        <Card.Content class="flex flex-col gap-4">
          <form class="flex flex-col gap-4" onsubmit={registerVatCutover}>
            <Field.FieldGroup class="grid gap-4 sm:grid-cols-3">
              <Field.Field>
                <Field.FieldLabel for="vat-regime">
                  {workspace.t.settings.taxRegimeLabel}
                </Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={vatRegime}
                  onValueChange={(v) => {
                    if (v === "vat_registered" || v === "non_vat") vatRegime = v;
                  }}
                >
                  <Select.Trigger id="vat-regime" class="w-full">
                    {translateCode(workspace.t, vatRegime)}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item
                      value="vat_registered"
                      label={workspace.t.statuses.vat_registered}
                    >
                      {workspace.t.statuses.vat_registered}
                    </Select.Item>
                    <Select.Item value="non_vat" label={workspace.t.statuses.non_vat}>
                      {workspace.t.statuses.non_vat}
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="vat-effective-date">
                  {workspace.t.settings.effectiveDateLabel}
                </Field.FieldLabel>
                <Input
                  id="vat-effective-date"
                  name="vatDate"
                  type="date"
                  class="font-numeric"
                  bind:value={vatDate}
                  required
                />
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="vat-tax-id">
                  {workspace.t.settings.thaiTaxIdLabel}
                </Field.FieldLabel>
                <Input
                  id="vat-tax-id"
                  name="vatTaxId"
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  spellcheck={false}
                  class="font-numeric"
                  bind:value={vatTaxId}
                  placeholder="0105560000018"
                  maxlength={13}
                />
              </Field.Field>
            </Field.FieldGroup>

            <div>
              <Button type="submit" disabled={submittingVat}>
                {#if submittingVat}
                  <Spinner data-icon="inline-start" />
                  {workspace.t.common.saving}
                {:else}
                  {workspace.t.settings.saveTaxReg}
                {/if}
              </Button>
            </div>
          </form>

          {#if taxRegs.length > 0}
            <Separator />
            <div class="flex flex-col gap-2">
              <h3 class="text-sm font-medium">{workspace.t.settings.regHistoryTitle}</h3>
              <div class="overflow-x-auto rounded-lg border">
                <Table.Root>
                  <Table.Header>
                    <Table.Row class="bg-muted/40 hover:bg-muted/40">
                      <Table.Head>{workspace.t.settings.colRegime}</Table.Head>
                      <Table.Head>{workspace.t.settings.colEffectiveFrom}</Table.Head>
                      <Table.Head>{workspace.t.settings.colEffectiveTo}</Table.Head>
                      <Table.Head>{workspace.t.contacts.taxIdLabel}</Table.Head>
                      <Table.Head>{workspace.t.settings.colBranch}</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {#each taxRegs as reg (reg.id)}
                      <Table.Row>
                        <Table.Cell class="text-xs font-medium">
                          {translateCode(workspace.t, reg.tax_regime)}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-xs">{reg.effective_from}</Table.Cell>
                        <Table.Cell class="font-numeric text-muted-foreground text-xs">
                          {reg.effective_to ?? workspace.t.common.openEnded}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-xs">
                          {reg.registration_number ?? "—"}
                        </Table.Cell>
                        <Table.Cell class="font-numeric text-xs">{reg.branch_code}</Table.Cell>
                      </Table.Row>
                    {/each}
                  </Table.Body>
                </Table.Root>
              </div>
            </div>
          {/if}

          {#if cutoverMsg}
            <Alert.Root variant={cutoverIsError ? "destructive" : "success"}>
              {#if cutoverIsError}
                <AlertCircleIcon />
              {:else}
                <CheckCircle2Icon />
              {/if}
              <Alert.Title>
                {cutoverIsError ? workspace.t.settings.cutoverFailed : workspace.t.settings.cutoverSaved}
              </Alert.Title>
              <Alert.Description>{cutoverMsg}</Alert.Description>
            </Alert.Root>
          {/if}
        </Card.Content>
      </Card.Root>
    </Tabs.Content>
  </Tabs.Root>
</div>
