<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import MailIcon from "@lucide/svelte/icons/mail";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import ShieldIcon from "@lucide/svelte/icons/shield";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import UserPlusIcon from "@lucide/svelte/icons/user-plus";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface RoleAssignment {
    roleId: string;
    roleSlug: string;
    roleName: string;
    entityId: string | null;
    permissions: string[];
  }

  interface OrgUser {
    userId: string;
    membershipId: string;
    email: string;
    displayName: string;
    isActive: boolean;
    createdAt: string;
    roleAssignments: RoleAssignment[];
  }

  interface RoleItem {
    id: string;
    slug: string;
    name: string;
    description: string;
    sourceModuleId: string | null;
    isSystem: boolean;
    isLocked: boolean;
    permissions: string[];
    memberCount: number;
  }

  interface InviteItem {
    id: string;
    email: string;
    displayName: string;
    kind: "invite" | "password_reset";
    expiresAt: string;
    consumedAt: string | null;
    revokedAt: string | null;
  }

  interface PermissionCatalog {
    core: Array<{ key: string; group: string; scope: "org" | "entity" }>;
    modules: Array<{
      moduleId: string;
      key: string;
      labelEn: string;
      scope: "org" | "entity" | "own";
    }>;
  }

  const canManageUsers = $derived(workspace.hasPermission("users:manage"));
  const canManageRoles = $derived(workspace.hasPermission("roles:manage"));

  let users = $state<OrgUser[]>([]);
  let roles = $state<RoleItem[]>([]);
  let invites = $state<InviteItem[]>([]);
  let catalog = $state<PermissionCatalog>({ core: [], modules: [] });
  let loading = $state(true);

  // Invite form state
  let inviteEmail = $state("");
  let inviteName = $state("");
  let inviteRoleId = $state("");
  let inviteEntityId = $state(""); // "" = org-wide
  let generatedLink = $state("");
  let generatedDeliveryStatus = $state<"sent" | "skipped" | "failed" | null>(null);
  let generatedDeliveryError = $state<string | null>(null);
  let inviteBusy = $state(false);
  let testEmailBusy = $state(false);

  // Role builder state
  let editingRoleId = $state<string | null>(null);
  let roleSlug = $state("");
  let roleName = $state("");
  let roleDesc = $state("");
  let selectedPerms = $state<string[]>([]);
  let roleBusy = $state(false);

  async function refreshAll() {
    loading = true;
    try {
      const promises: Promise<unknown>[] = [];
      if (canManageUsers) {
        promises.push(
          apiFetch<{ items: OrgUser[] }>("/api/v1/users").then((r) => {
            users = r.items ?? [];
          }),
          apiFetch<{ items: InviteItem[] }>("/api/v1/users/invites").then((r) => {
            invites = r.items ?? [];
          }),
        );
      }
      if (canManageRoles) {
        promises.push(
          apiFetch<{ items: RoleItem[] }>("/api/v1/roles").then((r) => {
            roles = r.items ?? [];
            if (!inviteRoleId && roles.length > 0) {
              inviteRoleId = roles.find((x) => x.slug === "member")?.id ?? roles[0]!.id;
            }
          }),
          apiFetch<PermissionCatalog>("/api/v1/permissions").then((r) => {
            catalog = r;
          }),
        );
      }
      await Promise.all(promises);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load team & roles.");
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void refreshAll();
  });

  async function handleInvite(e: SubmitEvent) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    inviteBusy = true;
    generatedLink = "";
    generatedDeliveryStatus = null;
    generatedDeliveryError = null;
    try {
      const roleAssignments = inviteRoleId
        ? [{ roleId: inviteRoleId, entityId: inviteEntityId || null }]
        : [];
      const res = await apiFetch<{
        inviteUrl: string;
        deliveryStatus?: "sent" | "skipped" | "failed";
        deliveryError?: string;
      }>("/api/v1/users/invites", {
        method: "POST",
        body: JSON.stringify({
          email: inviteEmail.trim(),
          ...(inviteName.trim() ? { displayName: inviteName.trim() } : {}),
          roleAssignments,
        }),
      });
      generatedLink = res.inviteUrl;
      generatedDeliveryStatus = res.deliveryStatus ?? "skipped";
      generatedDeliveryError = res.deliveryError ?? null;
      inviteEmail = "";
      inviteName = "";
      if (generatedDeliveryStatus === "sent") {
        toast.success("Invite emailed and link ready as backup.");
      } else if (generatedDeliveryStatus === "failed") {
        toast.warning("Invite created, but email delivery failed — copy and share the link.");
      } else {
        toast.success("Invite link created — copy and share it with your teammate.");
      }
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create invite.");
    } finally {
      inviteBusy = false;
    }
  }

  async function handleToggleUserStatus(u: OrgUser) {
    try {
      await apiFetch(`/api/v1/users/${u.userId}/status`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      toast.success(u.isActive ? `Deactivated ${u.email}` : `Reactivated ${u.email}`);
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update user status.");
    }
  }

  async function handleResetPassword(u: OrgUser) {
    try {
      const res = await apiFetch<{
        resetUrl: string;
        deliveryStatus?: "sent" | "skipped" | "failed";
        deliveryError?: string;
      }>(`/api/v1/users/${u.userId}/reset-password`, {
        method: "POST",
      });
      generatedLink = res.resetUrl;
      generatedDeliveryStatus = res.deliveryStatus ?? "skipped";
      generatedDeliveryError = res.deliveryError ?? null;
      if (generatedDeliveryStatus === "sent") {
        toast.success(`Password reset link emailed to ${u.email}.`);
      } else if (generatedDeliveryStatus === "failed") {
        toast.warning(`Reset link generated, but email failed — copy the link for ${u.email}.`);
      } else {
        toast.success(`Password reset link generated for ${u.email}.`);
      }
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to generate reset link.");
    }
  }

  async function handleSendTestEmail() {
    testEmailBusy = true;
    try {
      const res = await apiFetch<{
        provider: string;
        to: string;
        status: "sent" | "skipped" | "failed";
        error?: string;
      }>("/api/v1/users/email-test", {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (res.status === "sent") {
        toast.success(`Test email sent to ${res.to} via ${res.provider}.`);
      } else if (res.status === "skipped") {
        toast.info("Email delivery is disabled (ZEROERP_EMAIL_PROVIDER=none).");
      } else {
        toast.error(`Test email failed (${res.error ?? "EMAIL_PROVIDER_ERROR"}).`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send test email.");
    } finally {
      testEmailBusy = false;
    }
  }

  async function handleRevokeInvite(inviteId: string) {
    try {
      await apiFetch(`/api/v1/users/invites/${inviteId}`, { method: "DELETE" });
      toast.success("Invite revoked.");
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke invite.");
    }
  }

  function startNewRole() {
    editingRoleId = null;
    roleSlug = "";
    roleName = "";
    roleDesc = "";
    selectedPerms = [];
  }

  function startEditRole(role: RoleItem) {
    editingRoleId = role.id;
    roleSlug = role.slug;
    roleName = role.name;
    roleDesc = role.description;
    selectedPerms = [...role.permissions];
  }

  function togglePerm(perm: string) {
    if (selectedPerms.includes(perm)) {
      selectedPerms = selectedPerms.filter((p) => p !== perm);
    } else {
      selectedPerms = [...selectedPerms, perm];
    }
  }

  async function handleSaveRole(e: SubmitEvent) {
    e.preventDefault();
    roleBusy = true;
    try {
      if (editingRoleId) {
        await apiFetch(`/api/v1/roles/${editingRoleId}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: roleName.trim(),
            description: roleDesc.trim(),
            permissions: selectedPerms,
          }),
        });
        toast.success(`Updated role '${roleName}'.`);
      } else {
        await apiFetch("/api/v1/roles", {
          method: "POST",
          body: JSON.stringify({
            slug: roleSlug.trim().toLowerCase(),
            name: roleName.trim(),
            description: roleDesc.trim(),
            permissions: selectedPerms,
          }),
        });
        toast.success(`Created role '${roleName}'.`);
        startNewRole();
      }
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save role.");
    } finally {
      roleBusy = false;
    }
  }

  async function handleDeleteRole(role: RoleItem) {
    try {
      await apiFetch(`/api/v1/roles/${role.id}`, { method: "DELETE" });
      toast.success(`Deleted role '${role.name}'.`);
      if (editingRoleId === role.id) startNewRole();
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete role.");
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Copied link to clipboard.");
    } catch {
      toast.info(url);
    }
  }
</script>

{#if canManageUsers || canManageRoles}
  <div class="flex flex-col gap-6">
    {#if generatedLink}
      <Alert.Root>
        <KeyRoundIcon />
        <Alert.Title class="flex flex-wrap items-center gap-2">
          <span>One-Time Access Link (share privately)</span>
          {#if generatedDeliveryStatus === "sent"}
            <Badge variant="secondary" class="text-[11px]">Email Sent</Badge>
          {:else if generatedDeliveryStatus === "failed"}
            <Badge variant="destructive" class="text-[11px]">
              Email Failed{generatedDeliveryError ? ` (${generatedDeliveryError})` : ""} — Copy Link
            </Badge>
          {:else if generatedDeliveryStatus === "skipped"}
            <Badge variant="outline" class="text-[11px]">Manual Link Only</Badge>
          {/if}
        </Alert.Title>
        <Alert.Description class="mt-1 flex flex-wrap items-center justify-between gap-2">
          <code class="bg-muted rounded px-2 py-1 text-xs break-all">{generatedLink}</code>
          <Button
            id="team-copy-invite-link-btn"
            data-testid="team-copy-invite-link-btn"
            size="sm"
            variant={generatedDeliveryStatus === "failed" ? "default" : "outline"}
            onclick={() => void copyLink(generatedLink)}
          >
            <CopyIcon class="mr-1.5 size-3.5" />
            Copy Link
          </Button>
        </Alert.Description>
      </Alert.Root>
    {/if}

    {#if canManageUsers}
      <Card.Root>
        <Card.Header class="flex flex-row flex-wrap items-start justify-between gap-3">
          <div class="space-y-1">
            <Card.Title class="flex items-center gap-2 text-base">
              <UserPlusIcon class="size-4" />
              Team Members & Invitations
            </Card.Title>
            <Card.Description>
              Invite teammates with one-time links (emailed automatically when SMTP/Resend is configured), scope roles per entity, or revoke access immediately.
            </Card.Description>
          </div>
          <Button
            id="team-send-test-email-btn"
            data-testid="team-send-test-email-btn"
            size="sm"
            variant="outline"
            disabled={testEmailBusy}
            onclick={() => void handleSendTestEmail()}
          >
            <MailIcon class="mr-1.5 size-3.5" />
            {testEmailBusy ? "Testing…" : "Send Test Email"}
          </Button>
        </Card.Header>
        <Card.Content class="space-y-6">
          <form onsubmit={handleInvite} class="grid gap-3 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-5">
            <Field.Field>
              <Field.FieldLabel for="inv-email">Email</Field.FieldLabel>
              <Input id="inv-email" type="email" bind:value={inviteEmail} placeholder="alice@company.com" required />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="inv-name">Display Name</Field.FieldLabel>
              <Input id="inv-name" bind:value={inviteName} placeholder="Alice" />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="inv-role">Initial Role</Field.FieldLabel>
              <select
                id="inv-role"
                bind:value={inviteRoleId}
                class="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              >
                {#each roles as r (r.id)}
                  <option value={r.id}>{r.name}</option>
                {/each}
              </select>
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="inv-entity">Entity Scope</Field.FieldLabel>
              <select
                id="inv-entity"
                bind:value={inviteEntityId}
                class="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              >
                <option value="">All Entities (Org-Wide)</option>
                {#each workspace.entities as ent (ent.id)}
                  <option value={ent.id}>{ent.legalName}</option>
                {/each}
              </select>
            </Field.Field>
            <div class="flex items-end">
              <Button
                id="team-generate-invite-btn"
                data-testid="team-generate-invite-btn"
                type="submit"
                class="w-full"
                disabled={inviteBusy}
              >
                {inviteBusy ? "Generating…" : "Generate Invite Link"}
              </Button>
            </div>
          </form>

          {#if loading}
            <p class="text-muted-foreground text-sm">Loading team members…</p>
          {:else}
            <div class="divide-y rounded-lg border">
              {#each users as u (u.userId)}
                <div class="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div class="min-w-0 space-y-1">
                    <div class="flex items-center gap-2">
                      <span class="font-medium text-sm">{u.displayName}</span>
                      <span class="text-muted-foreground text-xs">{u.email}</span>
                      {#if !u.isActive}
                        <Badge variant="destructive" class="text-[10px]">Deactivated</Badge>
                      {/if}
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                      {#each u.roleAssignments as ra (`${ra.roleId}:${ra.entityId ?? "*"}`)}
                        <Badge variant="secondary" class="text-[11px]">
                          {ra.roleName}
                          {#if ra.entityId}
                            · {workspace.entities.find((e) => e.id === ra.entityId)?.legalName ?? "Entity"}
                          {:else}
                            · Org-wide
                          {/if}
                        </Badge>
                      {/each}
                    </div>
                  </div>
                  <div class="flex items-center gap-2">
                    <Button
                      data-testid="team-user-reset-password-btn"
                      data-user-id={u.userId}
                      size="sm"
                      variant="outline"
                      onclick={() => void handleResetPassword(u)}
                    >
                      Reset Password
                    </Button>
                    <Button
                      data-testid="team-user-toggle-status-btn"
                      data-user-id={u.userId}
                      size="sm"
                      variant={u.isActive ? "destructive" : "secondary"}
                      onclick={() => void handleToggleUserStatus(u)}
                    >
                      {u.isActive ? "Deactivate" : "Reactivate"}
                    </Button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          {#if invites.some((i) => !i.consumedAt && !i.revokedAt)}
            <div class="space-y-2">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Active Invite / Reset Links
              </h3>
              <div class="divide-y rounded-lg border">
                {#each invites.filter((i) => !i.consumedAt && !i.revokedAt) as inv (inv.id)}
                  <div class="flex items-center justify-between gap-3 p-2.5 text-sm">
                    <div>
                      <span class="font-medium">{inv.email}</span>
                      <Badge variant="outline" class="ml-2 text-[10px]">{inv.kind}</Badge>
                    </div>
                    <Button
                      data-testid="team-revoke-invite-btn"
                      data-invite-id={inv.id}
                      size="sm"
                      variant="ghost"
                      onclick={() => void handleRevokeInvite(inv.id)}
                    >
                      Revoke
                    </Button>
                  </div>
                {/each}
              </div>
            </div>
          {/if}
        </Card.Content>
      </Card.Root>
    {/if}

    {#if canManageRoles}
      <Card.Root>
        <Card.Header class="flex flex-row items-center justify-between">
          <div>
            <Card.Title class="flex items-center gap-2 text-base">
              <ShieldIcon class="size-4" />
              Roles & Permission Builder
            </Card.Title>
            <Card.Description>
              Customize built-in preset roles or create custom roles using core and enabled-module permissions.
            </Card.Description>
          </div>
          <Button
            id="roles-new-btn"
            data-testid="roles-new-btn"
            size="sm"
            variant="outline"
            onclick={startNewRole}
          >
            <PlusIcon class="mr-1 size-3.5" />
            New Role
          </Button>
        </Card.Header>
        <Card.Content class="grid gap-6 lg:grid-cols-2">
          <div class="divide-y rounded-lg border">
            {#each roles as r (r.id)}
              <div class="flex items-center justify-between gap-2 p-3">
                <div class="min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="font-medium text-sm">{r.name}</span>
                    <code class="text-muted-foreground text-[11px]">{r.slug}</code>
                    {#if r.isLocked}
                      <Badge variant="secondary" class="text-[10px]">Locked</Badge>
                    {:else if r.sourceModuleId}
                      <Badge variant="outline" class="text-[10px]">{r.sourceModuleId}</Badge>
                    {/if}
                  </div>
                  <p class="text-muted-foreground text-xs">
                    {r.permissions.includes("*") ? "All permissions (*)" : `${r.permissions.length} permissions`} · {r.memberCount} members
                  </p>
                </div>
                <div class="flex items-center gap-1">
                  {#if !r.isLocked}
                    <Button
                      data-testid={`roles-edit-btn-${r.slug}`}
                      size="sm"
                      variant="outline"
                      onclick={() => startEditRole(r)}
                    >
                      Edit
                    </Button>
                    {#if !r.isSystem}
                      <Button
                        data-testid={`roles-delete-btn-${r.slug}`}
                        size="icon-sm"
                        variant="ghost"
                        onclick={() => void handleDeleteRole(r)}
                        aria-label="Delete role"
                      >
                        <Trash2Icon class="size-4" />
                      </Button>
                    {/if}
                  {/if}
                </div>
              </div>
            {/each}
          </div>

          <form onsubmit={handleSaveRole} class="space-y-4 rounded-lg border p-4">
            <h3 class="font-medium text-sm">
              {editingRoleId ? `Edit Role: ${roleName}` : "Create Custom Role"}
            </h3>
            <div class="grid gap-3 sm:grid-cols-2">
              <Field.Field>
                <Field.FieldLabel for="role-slug">Slug</Field.FieldLabel>
                <Input
                  id="role-slug"
                  bind:value={roleSlug}
                  placeholder="sales_ops"
                  disabled={Boolean(editingRoleId)}
                  required
                />
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="role-name">Display Name</Field.FieldLabel>
                <Input id="role-name" bind:value={roleName} placeholder="Sales Ops" required />
              </Field.Field>
            </div>
            <Field.Field>
              <Field.FieldLabel for="role-desc">Description</Field.FieldLabel>
              <Input id="role-desc" bind:value={roleDesc} placeholder="Draft invoices and manage contacts" />
            </Field.Field>

            <div class="space-y-2">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Core Permissions
              </p>
              <div class="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto rounded border p-2 text-xs">
                {#each catalog.core as item (item.key)}
                  <label class="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={selectedPerms.includes(item.key)}
                      onchange={() => togglePerm(item.key)}
                    />
                    <span class="truncate">{item.key}</span>
                  </label>
                {/each}
              </div>
            </div>

            {#if catalog.modules.length > 0}
              <div class="space-y-2">
                <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Module Permissions
                </p>
                <div class="grid max-h-36 grid-cols-2 gap-1.5 overflow-y-auto rounded border p-2 text-xs">
                  {#each catalog.modules as item (item.key)}
                    <label class="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={selectedPerms.includes(item.key)}
                        onchange={() => togglePerm(item.key)}
                      />
                      <span class="truncate" title={item.labelEn}>{item.key}</span>
                    </label>
                  {/each}
                </div>
              </div>
            {/if}

            <Button
              id="roles-save-btn"
              data-testid="roles-save-btn"
              type="submit"
              disabled={roleBusy}
            >
              {roleBusy ? "Saving…" : editingRoleId ? "Save Role Changes" : "Create Role"}
            </Button>
          </form>
        </Card.Content>
      </Card.Root>
    {/if}
  </div>
{/if}
