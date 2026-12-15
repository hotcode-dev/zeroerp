<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { apiFetch } from "#lib/api/client.ts";
  import ZeroLogo from "$lib/components/ZeroLogo.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import CheckCircle2Icon from "@lucide/svelte/icons/check-circle-2";
  import { onMount } from "svelte";

  interface PublicSsoProvider {
    providerId: string;
    displayName: string;
  }

  interface InvitePreview {
    orgName: string;
    email: string;
    displayName: string;
    kind: "invite" | "password_reset";
    hasExistingUser: boolean;
    expiresAt: string;
  }

  const token = $derived(page.params.token ?? "");
  let preview = $state<InvitePreview | null>(null);
  let loading = $state(true);
  let submitting = $state(false);
  let errorMsg = $state("");
  let successMsg = $state("");
  let displayName = $state("");
  let password = $state("");
  let confirmPassword = $state("");
  let ssoProviders = $state<PublicSsoProvider[]>([]);

  onMount(() => {
    void (async () => {
      try {
        const res = await apiFetch<InvitePreview>(
          `/api/v1/auth/invites/${encodeURIComponent(token)}`,
        );
        preview = res;
        displayName = res.displayName || "";
        if (res.kind === "invite") {
          const ssoRes = await apiFetch<{ providers: PublicSsoProvider[] }>(
            "/api/v1/auth/sso/providers",
          ).catch(() => ({ providers: [] }));
          ssoProviders = ssoRes.providers ?? [];
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : "Invite link is invalid or expired.";
      } finally {
        loading = false;
      }
    })();
  });

  async function handleAcceptWithSso(providerId: string) {
    errorMsg = "";
    submitting = true;
    try {
      const res = await apiFetch<{ authorizeUrl: string }>(
        `/api/v1/auth/sso/${encodeURIComponent(providerId)}/invite-start`,
        {
          method: "POST",
          body: JSON.stringify({ inviteToken: token, surface: "web_cookie" }),
        },
      );
      window.location.href = res.authorizeUrl;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Unable to start SSO sign-in.";
      submitting = false;
    }
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    errorMsg = "";
    if (!preview) return;
    if (password.length < 12) {
      errorMsg = "Password must be at least 12 characters long.";
      return;
    }
    if (!preview.hasExistingUser && password !== confirmPassword) {
      errorMsg = "Passwords do not match.";
      return;
    }
    if (preview.kind === "password_reset" && password !== confirmPassword) {
      errorMsg = "Passwords do not match.";
      return;
    }

    submitting = true;
    try {
      const res = await apiFetch<{ ok: boolean; kind: string; redirectTo?: string }>(
        `/api/v1/auth/invites/${encodeURIComponent(token)}/accept`,
        {
          method: "POST",
          body: JSON.stringify({
            password,
            ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
            surface: "web_cookie",
          }),
        },
      );
      if (res.kind === "password_reset") {
        successMsg = "Password updated. Redirecting to sign in…";
        setTimeout(() => void goto("/login"), 1000);
      } else {
        window.location.href = "/";
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Unable to complete request.";
    } finally {
      submitting = false;
    }
  }
</script>

<svelte:head>
  <title>{preview?.kind === "password_reset" ? "Reset Password" : "Accept Invitation"} · ZeroERP</title>
</svelte:head>

<div class="flex min-h-screen items-center justify-center p-4">
  <Card.Root class="w-full max-w-md">
    <Card.Header class="space-y-2 text-center">
      <div class="mx-auto flex items-center justify-center gap-2">
        <ZeroLogo />
        <span class="text-lg font-semibold tracking-tight">ZeroERP</span>
      </div>
      {#if preview}
        <Card.Title>
          {preview.kind === "password_reset"
            ? "Reset your password"
            : `Join ${preview.orgName}`}
        </Card.Title>
        <Card.Description>
          {preview.kind === "password_reset"
            ? `Choose a new password for ${preview.email}.`
            : preview.hasExistingUser
              ? `Enter your existing ZeroERP password to join ${preview.orgName} as ${preview.email}.`
              : `Create your password to join ${preview.orgName} as ${preview.email}.`}
        </Card.Description>
      {:else}
        <Card.Title>Invitation</Card.Title>
      {/if}
    </Card.Header>

    <Card.Content>
      {#if loading}
        <p class="text-muted-foreground py-4 text-center text-sm">Verifying link…</p>
      {:else if successMsg}
        <Alert.Root>
          <CheckCircle2Icon />
          <Alert.Title>Done</Alert.Title>
          <Alert.Description>{successMsg}</Alert.Description>
        </Alert.Root>
      {:else if !preview}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>Invalid Link</Alert.Title>
          <Alert.Description>{errorMsg}</Alert.Description>
        </Alert.Root>
      {:else}
        <form onsubmit={handleSubmit} class="space-y-4">
          {#if errorMsg}
            <Alert.Root variant="destructive">
              <AlertCircleIcon />
              <Alert.Description>{errorMsg}</Alert.Description>
            </Alert.Root>
          {/if}

          {#if preview.kind === "invite" && !preview.hasExistingUser}
            <Field.Field>
              <Field.FieldLabel for="invite-name">Display Name</Field.FieldLabel>
              <Input id="invite-name" bind:value={displayName} placeholder="Jane Doe" required />
            </Field.Field>
          {/if}

          <Field.Field>
            <Field.FieldLabel for="invite-password">
              {preview.kind === "invite" && preview.hasExistingUser
                ? "Existing Password"
                : "Password (min 12 characters)"}
            </Field.FieldLabel>
            <Input
              id="invite-password"
              type="password"
              bind:value={password}
              minlength={12}
              required
              autocomplete={preview.hasExistingUser ? "current-password" : "new-password"}
            />
          </Field.Field>

          {#if preview.kind === "password_reset" || !preview.hasExistingUser}
            <Field.Field>
              <Field.FieldLabel for="invite-confirm">Confirm Password</Field.FieldLabel>
              <Input
                id="invite-confirm"
                type="password"
                bind:value={confirmPassword}
                minlength={12}
                required
                autocomplete="new-password"
              />
            </Field.Field>
          {/if}

          <Button
            id="invite-submit-btn"
            data-testid="invite-submit-btn"
            type="submit"
            class="w-full"
            disabled={submitting}
          >
            {submitting
              ? "Saving…"
              : preview.kind === "password_reset"
                ? "Update Password"
                : "Accept Invitation"}
          </Button>

          {#if preview.kind === "invite" && ssoProviders.length > 0}
            <div class="space-y-2 border-t pt-3">
              <p class="text-muted-foreground text-center text-xs">Or accept with SSO</p>
              {#each ssoProviders as sp (sp.providerId)}
                <Button
                  id={`invite-sso-btn-${sp.providerId}`}
                  data-testid={`invite-sso-btn-${sp.providerId}`}
                  type="button"
                  variant="outline"
                  class="w-full"
                  disabled={submitting}
                  onclick={() => void handleAcceptWithSso(sp.providerId)}
                >
                  Continue with {sp.displayName}
                </Button>
              {/each}
            </div>
          {/if}
        </form>
      {/if}
    </Card.Content>
  </Card.Root>
</div>
