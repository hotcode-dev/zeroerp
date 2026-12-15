<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Switch } from "$lib/components/ui/switch";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import Link2Icon from "@lucide/svelte/icons/link-2";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  type ProviderId = "auth.google" | "auth.microsoft" | "auth.oidc";

  interface OrgSsoProvider {
    id: string;
    providerId: ProviderId;
    displayName: string;
    enabled: boolean;
    config: {
      clientId?: string;
      tenantId?: string;
      issuerUrl?: string;
    };
    hasSecret: boolean;
    allowedDomains: string[];
    jitProvisioning: boolean;
    defaultRoleId: string | null;
  }

  interface RoleOption {
    id: string;
    name: string;
    slug: string;
  }

  interface LinkedIdentity {
    id: string;
    provider_id: string;
    email: string;
    email_verified: boolean;
    last_login_at: string;
  }

  const canManageUsers = $derived(workspace.hasPermission("users:manage"));

  let providers = $state<OrgSsoProvider[]>([]);
  let roles = $state<RoleOption[]>([]);
  let identities = $state<LinkedIdentity[]>([]);
  let loading = $state(true);

  let selectedProviderId = $state<ProviderId>("auth.google");
  let displayName = $state("Google Workspace");
  let enabled = $state(true);
  let clientId = $state("");
  let clientSecret = $state("");
  let tenantId = $state("");
  let issuerUrl = $state("");
  let allowedDomainsText = $state("");
  let jitProvisioning = $state(false);
  let defaultRoleId = $state("");
  let saving = $state(false);

  const DEFAULT_NAMES: Record<ProviderId, string> = {
    "auth.google": "Google Workspace",
    "auth.microsoft": "Microsoft Entra ID",
    "auth.oidc": "Corporate OIDC",
  };

  function populateForm(pid: ProviderId) {
    selectedProviderId = pid;
    const existing = providers.find((p) => p.providerId === pid);
    if (existing) {
      displayName = existing.displayName;
      enabled = existing.enabled;
      clientId = existing.config.clientId ?? "";
      clientSecret = "";
      tenantId = existing.config.tenantId ?? "";
      issuerUrl = existing.config.issuerUrl ?? "";
      allowedDomainsText = existing.allowedDomains.join(", ");
      jitProvisioning = existing.jitProvisioning;
      defaultRoleId = existing.defaultRoleId ?? "";
    } else {
      displayName = DEFAULT_NAMES[pid];
      enabled = false;
      clientId = "";
      clientSecret = "";
      tenantId = "";
      issuerUrl = "";
      allowedDomainsText = "";
      jitProvisioning = false;
      defaultRoleId = roles.find((r) => r.slug === "member")?.id ?? "";
    }
  }

  async function refreshAll() {
    loading = true;
    try {
      const promises: Promise<unknown>[] = [
        apiFetch<{ items: LinkedIdentity[] }>("/api/v1/sso/identities").then((r) => {
          identities = r.items ?? [];
        }),
      ];
      if (canManageUsers) {
        promises.push(
          apiFetch<{ items: OrgSsoProvider[] }>("/api/v1/sso/providers").then((r) => {
            providers = r.items ?? [];
          }),
          apiFetch<{ items: RoleOption[] }>("/api/v1/roles")
            .then((r) => {
              roles = r.items ?? [];
            })
            .catch(() => {
              roles = [];
            }),
        );
      }
      await Promise.all(promises);
      if (canManageUsers) {
        populateForm(selectedProviderId);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load SSO settings.");
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void refreshAll();
  });

  async function handleSaveProvider(e: SubmitEvent) {
    e.preventDefault();
    saving = true;
    try {
      const allowedDomains = allowedDomainsText
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await apiFetch(`/api/v1/sso/providers/${selectedProviderId}`, {
        method: "PUT",
        body: JSON.stringify({
          displayName: displayName.trim(),
          enabled,
          config: {
            clientId: clientId.trim(),
            ...(selectedProviderId === "auth.microsoft" && tenantId.trim()
              ? { tenantId: tenantId.trim() }
              : {}),
            ...(selectedProviderId === "auth.oidc" && issuerUrl.trim()
              ? { issuerUrl: issuerUrl.trim() }
              : {}),
          },
          ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
          allowedDomains,
          jitProvisioning,
          defaultRoleId: jitProvisioning && defaultRoleId ? defaultRoleId : null,
        }),
      });
      clientSecret = "";
      toast.success(`Saved SSO configuration for ${displayName}.`);
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save SSO provider.");
    } finally {
      saving = false;
    }
  }

  async function handleDeleteProvider(pid: ProviderId) {
    try {
      await apiFetch(`/api/v1/sso/providers/${pid}`, { method: "DELETE" });
      toast.success(`Removed ${pid}.`);
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete provider.");
    }
  }

  async function handleLinkProvider(pid: ProviderId) {
    try {
      const res = await apiFetch<{ authorizeUrl: string }>(`/api/v1/sso/${pid}/link/start`, {
        method: "POST",
      });
      window.location.href = res.authorizeUrl;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start SSO linking.");
    }
  }

  async function handleUnlinkIdentity(id: string) {
    try {
      await apiFetch(`/api/v1/sso/identities/${id}`, { method: "DELETE" });
      toast.success("Unlinked SSO identity.");
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to unlink identity.");
    }
  }
</script>

<div class="flex flex-col gap-6">
  <Card.Root>
    <Card.Header>
      <Card.Title class="flex items-center gap-2 text-base">
        <Link2Icon class="size-4" />
        Your Linked SSO Accounts
      </Card.Title>
      <Card.Description>
        Connect or disconnect OIDC single sign-on accounts linked to your ZeroERP profile.
      </Card.Description>
    </Card.Header>
    <Card.Content class="space-y-4">
      {#if loading}
        <p class="text-muted-foreground text-sm">Loading linked identities…</p>
      {:else if identities.length === 0}
        <p class="text-muted-foreground text-sm">No external SSO accounts linked yet.</p>
      {:else}
        <div class="divide-y rounded-lg border">
          {#each identities as ident (ident.id)}
            <div class="flex flex-wrap items-center justify-between gap-3 p-3">
              <div class="space-y-0.5">
                <div class="flex items-center gap-2 text-sm font-medium">
                  <span>{ident.provider_id}</span>
                  <Badge variant="secondary" class="text-[11px]">{ident.email}</Badge>
                </div>
                <p class="text-muted-foreground text-xs">
                  Last sign-in: {new Date(ident.last_login_at).toLocaleString()}
                </p>
              </div>
              <Button
                data-testid={`sso-unlink-${ident.provider_id}`}
                size="sm"
                variant="outline"
                onclick={() => void handleUnlinkIdentity(ident.id)}
              >
                <Trash2Icon class="mr-1.5 size-3.5" />
                Unlink
              </Button>
            </div>
          {/each}
        </div>
      {/if}

      {#if providers.some((p) => p.enabled)}
        <div class="flex flex-wrap gap-2">
          {#each providers.filter((p) => p.enabled) as p (p.providerId)}
            <Button
              id={`sso-link-${p.providerId}`}
              data-testid={`sso-link-${p.providerId}`}
              size="sm"
              variant="outline"
              onclick={() => void handleLinkProvider(p.providerId)}
            >
              Link {p.displayName}
            </Button>
          {/each}
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  {#if canManageUsers}
    <Card.Root>
      <Card.Header>
        <Card.Title class="flex items-center gap-2 text-base">
          <KeyRoundIcon class="size-4" />
          Organization OIDC SSO Providers
        </Card.Title>
        <Card.Description>
          Configure Google Workspace, Microsoft Entra ID, or generic OIDC with PKCE and verified-domain rules.
        </Card.Description>
      </Card.Header>
      <Card.Content class="space-y-6">
        <div class="flex flex-wrap gap-2">
          {#each (["auth.google", "auth.microsoft", "auth.oidc"] as ProviderId[]) as pid (pid)}
            {@const configured = providers.find((p) => p.providerId === pid)}
            <Button
              id={`sso-select-provider-${pid}`}
              data-testid={`sso-select-provider-${pid}`}
              type="button"
              size="sm"
              variant={selectedProviderId === pid ? "default" : "outline"}
              onclick={() => populateForm(pid)}
            >
              {DEFAULT_NAMES[pid]}
              {#if configured?.enabled}
                <Badge variant="secondary" class="ml-1.5 text-[10px]">Active</Badge>
              {/if}
            </Button>
          {/each}
        </div>

        <form onsubmit={handleSaveProvider} class="grid gap-4 rounded-lg border p-4 sm:grid-cols-2">
          <Field.Field>
            <Field.FieldLabel for="sso-display-name">Display Name</Field.FieldLabel>
            <Input id="sso-display-name" bind:value={displayName} required />
          </Field.Field>

          <Field.Field class="flex flex-row items-center justify-between rounded-md border px-3 py-2">
            <div>
              <Field.FieldLabel for="sso-enabled">Enabled</Field.FieldLabel>
              <p class="text-muted-foreground text-xs">Show on the sign-in screen</p>
            </div>
            <Switch id="sso-enabled" bind:checked={enabled} />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="sso-client-id">OIDC Client ID</Field.FieldLabel>
            <Input id="sso-client-id" bind:value={clientId} required placeholder="client-id" />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="sso-client-secret">
              OIDC Client Secret
              {#if providers.find((p) => p.providerId === selectedProviderId)?.hasSecret}
                <span class="text-muted-foreground text-xs">(stored; leave blank to keep)</span>
              {/if}
            </Field.FieldLabel>
            <Input
              id="sso-client-secret"
              type="password"
              bind:value={clientSecret}
              placeholder="••••••••"
              autocomplete="new-password"
            />
          </Field.Field>

          {#if selectedProviderId === "auth.microsoft"}
            <Field.Field class="sm:col-span-2">
              <Field.FieldLabel for="sso-tenant-id">Entra Tenant ID</Field.FieldLabel>
              <Input
                id="sso-tenant-id"
                bind:value={tenantId}
                required
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              />
            </Field.Field>
          {/if}

          {#if selectedProviderId === "auth.oidc"}
            <Field.Field class="sm:col-span-2">
              <Field.FieldLabel for="sso-issuer-url">OIDC Issuer URL</Field.FieldLabel>
              <Input
                id="sso-issuer-url"
                type="url"
                bind:value={issuerUrl}
                required
                placeholder="https://idp.company.com/realms/main"
              />
            </Field.Field>
          {/if}

          <Field.Field class="sm:col-span-2">
            <Field.FieldLabel for="sso-domains">Allowed Email Domains (comma-separated)</Field.FieldLabel>
            <Input
              id="sso-domains"
              bind:value={allowedDomainsText}
              placeholder="acme.co, acme.co.th"
            />
          </Field.Field>

          <Field.Field class="flex flex-row items-center justify-between rounded-md border px-3 py-2">
            <div>
              <Field.FieldLabel for="sso-jit">JIT Provisioning</Field.FieldLabel>
              <p class="text-muted-foreground text-xs">Auto-create users on verified domain match</p>
            </div>
            <Switch id="sso-jit" bind:checked={jitProvisioning} />
          </Field.Field>

          <Field.Field>
            <Field.FieldLabel for="sso-default-role">Default Role (for JIT)</Field.FieldLabel>
            <select
              id="sso-default-role"
              bind:value={defaultRoleId}
              disabled={!jitProvisioning}
              class="border-input bg-background h-9 w-full rounded-md border px-3 text-sm disabled:opacity-50"
            >
              <option value="">Select role…</option>
              {#each roles as r (r.id)}
                <option value={r.id}>{r.name}</option>
              {/each}
            </select>
          </Field.Field>

          <div class="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
            {#if providers.some((p) => p.providerId === selectedProviderId)}
              <Button
                id="sso-remove-provider-btn"
                data-testid="sso-remove-provider-btn"
                type="button"
                variant="destructive"
                size="sm"
                onclick={() => void handleDeleteProvider(selectedProviderId)}
              >
                Remove Provider
              </Button>
            {:else}
              <span></span>
            {/if}
            <Button
              id="sso-save-provider-btn"
              data-testid="sso-save-provider-btn"
              type="submit"
              disabled={saving}
            >
              {saving ? "Saving…" : "Save SSO Provider"}
            </Button>
          </div>
        </form>
      </Card.Content>
    </Card.Root>
  {/if}
</div>
