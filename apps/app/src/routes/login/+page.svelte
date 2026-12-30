<script lang="ts">
  import { goto } from "$app/navigation";
  import { errMessage } from "$lib/utils.js";
  import { isSemverGte } from "@zeroerp/contracts";
  import { apiFetch, setActiveEntityId, signOutClient } from "#lib/api/client.ts";
  import type { Locale, ViewMode } from "#lib/i18n/index.ts";
  import {
    getDefaultServerUrl,
    getNativeVersion,
    getServerUrl,
    isNativePlatform,
    openSsoAuthorizeUrl,
    registerSsoDeepLinkListener,
    setServerUrl,
    tokenStore,
  } from "#lib/platform/bridge.ts";
  import { normalizeAndValidateServerUrl } from "#lib/platform/url.ts";
  import ZeroLogo from "$lib/components/ZeroLogo.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Separator } from "$lib/components/ui/separator";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import DatabaseIcon from "@lucide/svelte/icons/database";
  import FileCheck2Icon from "@lucide/svelte/icons/file-check-2";
  import LockIcon from "@lucide/svelte/icons/lock";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface PublicSsoProvider {
    orgId: string;
    orgSlug: string;
    providerId: string;
    protocol: string;
    displayName: string;
  }

  const native = isNativePlatform();
  let connectedServerUrl = $state(native ? getServerUrl() : "");
  let serverUrlInput = $state(native ? getServerUrl() || getDefaultServerUrl() : "");
  let serverVersion = $state("");
  let connectingServer = $state(false);
  let email = $state("founder@zeroerp.local");
  let password = $state("zeroerp-demo-password");
  let errorMsg = $state("");
  let submitting = $state(false);
  let ssoProviders = $state<PublicSsoProvider[]>([]);

  async function loadSsoProviders() {
    try {
      const params =
        typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
      const orgSlug = params?.get("orgSlug") ?? "";
      const ssoErr = params?.get("ssoError");
      if (ssoErr) {
        errorMsg = `SSO sign-in failed (${ssoErr}).`;
      }
      const query = orgSlug ? `?orgSlug=${encodeURIComponent(orgSlug)}` : "";
      const res = await apiFetch<{ providers: PublicSsoProvider[] }>(
        `/api/v1/auth/sso/providers${query}`,
      );
      ssoProviders = res.providers ?? [];
    } catch {
      ssoProviders = [];
    }
  }

  onMount(() => {
    if (!native || connectedServerUrl) {
      void loadSsoProviders();
    }
    const cleanup = registerSsoDeepLinkListener(async (exchangeCode) => {
      try {
        const res = await apiFetch<{
          accessToken: string;
          refreshToken: string;
        }>("/api/v1/auth/sso/exchange", {
          method: "POST",
          body: JSON.stringify({ exchangeCode }),
        });
        await tokenStore.setTokens({
          accessToken: res.accessToken,
          refreshToken: res.refreshToken,
        });
        toast.success(workspace.t.login.signedInToast);
        await goto("/");
      } catch (err) {
        errorMsg = errMessage(err, workspace.t.login.signInFailed);
      }
    });
    return cleanup;
  });

  async function onStartSso(provider: PublicSsoProvider) {
    errorMsg = "";
    const base = native ? connectedServerUrl.replace(/\/+$/, "") : "";
    const surface = native ? "jwt_bearer" : "web_cookie";
    const startUrl = `${base}/api/v1/auth/sso/${encodeURIComponent(provider.providerId)}/start?orgSlug=${encodeURIComponent(provider.orgSlug)}&surface=${surface}`;
    await openSsoAuthorizeUrl(startUrl);
  }

  async function onConnectServer(e: SubmitEvent) {
    e.preventDefault();
    errorMsg = "";
    const validated = normalizeAndValidateServerUrl(serverUrlInput, {
      allowInsecureDevLocalhost:
        Boolean(import.meta.env.DEV) || import.meta.env.MODE === "development",
    });
    if (!validated.ok) {
      errorMsg = validated.message;
      return;
    }
    connectingServer = true;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      let res: Response;
      try {
        res = await fetch(`${validated.origin}/api/v1/meta/compatibility`, {
          credentials: "omit",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!res.ok) {
        errorMsg = workspace.t.common.serverUnreachable;
        return;
      }
      const meta = (await res.json().catch(() => null)) as {
        apiVersion?: string;
        minNativeVersion?: string;
        serverVersion?: string;
      } | null;
      if (!meta || meta.apiVersion !== "1") {
        errorMsg = workspace.t.common.serverUnreachable;
        return;
      }
      const nativeVer = getNativeVersion();
      if (nativeVer && meta.minNativeVersion && !isSemverGte(nativeVer, meta.minNativeVersion)) {
        errorMsg = workspace.t.common.nativeVersionTooOld;
        return;
      }
      await setServerUrl(validated.origin);
      connectedServerUrl = validated.origin;
      serverVersion = meta.serverVersion ?? "";
    } catch {
      errorMsg = workspace.t.common.serverUnreachable;
    } finally {
      connectingServer = false;
    }
  }

  async function onSwitchServer() {
    errorMsg = "";
    await signOutClient({ clearServer: true });
    workspace.reset();
    connectedServerUrl = "";
    serverVersion = "";
  }

  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    errorMsg = "";
    submitting = true;
    try {
      const res = await apiFetch<{
        accessToken?: string;
        refreshToken?: string;
        user?: { email: string };
        locale?: Locale;
        defaultView?: ViewMode;
        entities: Array<{
          id: string;
          legalName?: string;
          functionalCurrency?: string;
          activePackId?: string;
        }>;
      }>("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email,
          password,
          surface: native ? "jwt_bearer" : "web_cookie",
        }),
      });
      if (native && res.accessToken && res.refreshToken) {
        await tokenStore.setTokens({
          accessToken: res.accessToken,
          refreshToken: res.refreshToken,
        });
      }
      if (res.entities[0]) {
        setActiveEntityId(res.entities[0].id);
      }
      if (res.user) {
        workspace.hydrate({
          user: res.user,
          locale: res.locale ?? "en",
          defaultView: res.defaultView ?? "founder",
          entities: res.entities.map((ent) => ({
            id: ent.id,
            legalName: ent.legalName ?? "Primary Entity",
            functionalCurrency: ent.functionalCurrency ?? "THB",
            activePackId: ent.activePackId ?? "",
          })),
        });
      }
      toast.success(workspace.t.login.signedInToast);
      const nextParam =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("next")
          : null;
      const safeNext =
        nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";
      await goto(safeNext);
    } catch (err) {
      errorMsg = errMessage(err, workspace.t.login.signInFailed);
    } finally {
      submitting = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.login.pageTitle} · {workspace.t.appName}</title>
</svelte:head>

<div class="relative grid min-h-screen lg:grid-cols-2">
  <div class="fixed top-[max(1rem,env(safe-area-inset-top))] right-4 z-20">
    <ToggleGroup.Root
      type="single"
      value={workspace.locale}
      onValueChange={(val) => {
        if (val === "en" || val === "th") {
          workspace.locale = val;
          if (typeof document !== "undefined") document.documentElement.lang = val;
        }
      }}
      size="sm"
      class="bg-muted rounded-lg p-1"
      aria-label={workspace.t.common.interfaceLanguage}
    >
      <ToggleGroup.Item id="login-locale-en" data-testid="login-locale-en" value="en" class="px-2 text-xs font-medium">EN</ToggleGroup.Item>
      <ToggleGroup.Item id="login-locale-th" data-testid="login-locale-th" value="th" class="px-2 text-xs font-medium">TH</ToggleGroup.Item>
    </ToggleGroup.Root>
  </div>

  <!-- Brand / Architecture Panel -->
  <section
    class="bg-card hidden flex-col justify-between border-r p-10 lg:flex"
    aria-label="ZeroERP"
  >
    <div class="flex items-center gap-3">
      <ZeroLogo class="size-9" />
      <div class="flex flex-col">
        <span class="text-base font-semibold tracking-tight">{workspace.t.appName}</span>
        <span class="text-muted-foreground text-xs">{workspace.t.login.kernelTagline}</span>
      </div>
    </div>

    <div class="flex max-w-md flex-col gap-6">
      <div class="flex flex-col gap-3">
        <h1 class="text-3xl font-semibold tracking-tight">
          {workspace.t.login.heroTitle}
        </h1>
        <p class="text-muted-foreground text-sm leading-relaxed">
          {workspace.t.login.heroDescription}
        </p>
        <Badge variant="outline" class="mt-1 w-fit gap-2">
          <DatabaseIcon class="text-primary size-3" />
          {workspace.t.login.pgBadge}
        </Badge>
      </div>

      <Separator />

      <ul class="flex flex-col gap-4 text-sm">
        <li class="flex items-start gap-3">
          <div class="bg-primary/10 text-primary mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md">
            <ShieldCheckIcon class="size-4" />
          </div>
          <div class="flex flex-col gap-0.5">
            <p class="font-medium">{workspace.t.login.feature1Title}</p>
            <p class="text-muted-foreground text-xs">
              {workspace.t.login.feature1Desc}
            </p>
          </div>
        </li>

        <li class="flex items-start gap-3">
          <div class="bg-primary/10 text-primary mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md">
            <FileCheck2Icon class="size-4" />
          </div>
          <div class="flex flex-col gap-0.5">
            <p class="font-medium">{workspace.t.login.feature2Title}</p>
            <p class="text-muted-foreground text-xs">
              {workspace.t.login.feature2Desc}
            </p>
          </div>
        </li>

        <li class="flex items-start gap-3">
          <div class="bg-primary/10 text-primary mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md">
            <LockIcon class="size-4" />
          </div>
          <div class="flex flex-col gap-0.5">
            <p class="font-medium">{workspace.t.login.feature3Title}</p>
            <p class="text-muted-foreground text-xs">
              {workspace.t.login.feature3Desc}
            </p>
          </div>
        </li>
      </ul>
    </div>

    <p class="text-muted-foreground text-xs">
      {workspace.t.login.footerNote}
    </p>
  </section>

  <!-- Sign-In Form Column -->
  <section class="flex flex-col items-center justify-center p-6 sm:p-10">
    <div class="flex w-full max-w-sm flex-col gap-6">
      <div class="flex items-center gap-3 lg:hidden">
        <ZeroLogo class="size-9" />
        <div class="flex flex-col">
          <span class="text-base font-semibold tracking-tight">{workspace.t.appName}</span>
          <span class="text-muted-foreground text-xs">{workspace.t.login.mobileSubtitle}</span>
        </div>
      </div>

      <Card.Root>
        <Card.Header>
          <Card.Title class="text-xl tracking-tight">
            {native && !connectedServerUrl
              ? workspace.t.common.connectServerTitle
              : workspace.t.login.cardTitle}
          </Card.Title>
          <Card.Description>
            {native && !connectedServerUrl
              ? workspace.t.common.connectServerDesc
              : workspace.t.login.cardDescription}
          </Card.Description>
        </Card.Header>

        <Card.Content class="flex flex-col gap-4">
          {#if errorMsg}
            <Alert.Root variant="destructive">
              <AlertCircleIcon />
              <Alert.Title>{workspace.t.login.authFailed}</Alert.Title>
              <Alert.Description>{errorMsg}</Alert.Description>
            </Alert.Root>
          {/if}

          {#if native && !connectedServerUrl}
            <form onsubmit={onConnectServer} class="flex flex-col gap-4">
              <Field.FieldGroup>
                <Field.Field>
                  <Field.FieldLabel for="server-url">{workspace.t.common.serverUrlLabel}</Field.FieldLabel>
                  <Input
                    id="server-url"
                    name="serverUrl"
                    type="url"
                    autocomplete="url"
                    spellcheck={false}
                    bind:value={serverUrlInput}
                    required
                    placeholder="https://erp.example.com"
                  />
                </Field.Field>
              </Field.FieldGroup>
              <Button
                id="login-connect-server-btn"
                data-testid="login-connect-server-btn"
                type="submit"
                disabled={connectingServer}
                size="lg"
                class="w-full"
              >
                {#if connectingServer}
                  <Spinner data-icon="inline-start" />
                  {workspace.t.common.connectingServer}
                {:else}
                  {workspace.t.common.connectServerAction}
                  <ArrowRightIcon data-icon="inline-end" />
                {/if}
              </Button>
            </form>
          {:else}
            {#if native && connectedServerUrl}
              <div class="bg-muted/60 flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                <span class="truncate">
                  {workspace.t.common.connectedToServer} <strong>{connectedServerUrl}</strong>
                  {#if serverVersion}
                    · v{serverVersion}
                  {/if}
                </span>
                <Button
                  id="login-switch-server-btn"
                  data-testid="login-switch-server-btn"
                  type="button"
                  variant="ghost"
                  size="sm"
                  onclick={() => void onSwitchServer()}
                >
                  {workspace.t.common.switchServer}
                </Button>
              </div>
            {/if}

            <form onsubmit={onSubmit} class="flex flex-col gap-4">
              <Field.FieldGroup>
                <Field.Field>
                  <Field.FieldLabel for="login-email">{workspace.t.login.emailLabel}</Field.FieldLabel>
                  <Input
                    id="login-email"
                    name="email"
                    type="email"
                    autocomplete="email"
                    spellcheck={false}
                    bind:value={email}
                    required
                    placeholder="founder@zeroerp.local"
                  />
                </Field.Field>

                <Field.Field>
                  <Field.FieldLabel for="login-password">{workspace.t.login.passwordLabel}</Field.FieldLabel>
                  <Input
                    id="login-password"
                    name="password"
                    type="password"
                    autocomplete="current-password"
                    bind:value={password}
                    required
                  />
                </Field.Field>
              </Field.FieldGroup>

              <Button
                id="login-submit-btn"
                data-testid="login-submit-btn"
                type="submit"
                disabled={submitting}
                size="lg"
                class="w-full"
              >
                {#if submitting}
                  <Spinner data-icon="inline-start" />
                  {workspace.t.login.signingIn}
                {:else}
                  {workspace.t.login.signIn}
                  <ArrowRightIcon data-icon="inline-end" />
                {/if}
              </Button>
            </form>

            {#if ssoProviders.length > 0}
              <div class="relative flex items-center py-1">
                <Separator class="flex-1" />
                <span class="text-muted-foreground px-3 text-xs uppercase">or</span>
                <Separator class="flex-1" />
              </div>
              <div class="flex flex-col gap-2">
                {#each ssoProviders as sp (sp.providerId)}
                  <Button
                    id={`login-sso-btn-${sp.providerId}`}
                    data-testid={`login-sso-btn-${sp.providerId}`}
                    type="button"
                    variant="outline"
                    size="lg"
                    class="w-full"
                    onclick={() => void onStartSso(sp)}
                  >
                    Continue with {sp.displayName}
                  </Button>
                {/each}
              </div>
            {/if}
          {/if}
        </Card.Content>

        <Card.Footer class="border-t pt-4">
          <p class="text-muted-foreground text-xs">
            {workspace.t.login.demoHint}
          </p>
        </Card.Footer>
      </Card.Root>
    </div>
  </section>
</div>
