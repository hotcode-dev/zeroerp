<script lang="ts">
  import "../app.css";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import {
    ClientUpgradeRequiredError,
    apiFetch,
    loadRuntimeConfig,
    setSessionExpiredHandler,
  } from "#lib/api/client.ts";
  import type { Locale, ViewMode } from "#lib/i18n/index.ts";
  import {
    bootstrapNativePlatform,
    getServerUrl,
    isNativePlatform,
    registerAndroidBackButton,
    syncStatusBarTheme,
  } from "#lib/platform/bridge.ts";
  import {
    checkAndStageOtaUpdate,
    installBootErrorSentinel,
    markBundleReady,
  } from "#lib/platform/ota.ts";
  import AppSidebar from "$lib/components/AppSidebar.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import * as Breadcrumb from "$lib/components/ui/breadcrumb";
  import { Button } from "$lib/components/ui/button";
  import { Separator } from "$lib/components/ui/separator";
  import * as Sidebar from "$lib/components/ui/sidebar";
  import { Toaster } from "$lib/components/ui/sonner";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertTriangleIcon from "@lucide/svelte/icons/alert-triangle";
  import MoonIcon from "@lucide/svelte/icons/moon";
  import SunIcon from "@lucide/svelte/icons/sun";
  import { ModeWatcher, mode, toggleMode } from "mode-watcher";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  installBootErrorSentinel();

  const { children } = $props();

  const isAuthPage = $derived(
    page.url.pathname === "/login" || page.url.pathname.startsWith("/invite/"),
  );

  const isEmployeeShell = $derived(
    workspace.authenticated &&
      (workspace.isEmployeeOnly || workspace.activeSurface === "employee"),
  );

  const currentBreadcrumb = $derived.by(() => {
    const p = page.url.pathname;
    if (p === "/portal") return { parent: null, current: "Employee Portal" };
    if (p === "/") return { parent: null, current: workspace.t.nav.closeCockpit };
    if (p.startsWith("/assistant")) return { parent: null, current: workspace.t.nav.assistant };
    if (p === "/inbox") return { parent: null, current: workspace.t.nav.inbox };
    if (p.startsWith("/drafts/")) {
      return {
        parent: { href: "/inbox", label: workspace.t.nav.inbox },
        current: workspace.t.common.draftReview,
      };
    }
    if (p.startsWith("/quotations")) return { parent: null, current: workspace.t.nav.quotations };
    if (p.startsWith("/approve/")) {
      return {
        parent: { href: "/inbox", label: workspace.t.nav.inbox },
        current: "Confirm Action",
      };
    }
    if (p.startsWith("/documents")) return { parent: null, current: workspace.t.nav.documents };
    if (p.startsWith("/settlements")) return { parent: null, current: workspace.t.nav.settlements };
    if (p.startsWith("/reconciliation")) {
      return { parent: null, current: workspace.t.nav.reconciliation };
    }
    if (p === "/procurement") {
      return { parent: null, current: workspace.t.nav.procurementOverview };
    }
    if (p.startsWith("/procurement/requisitions")) {
      return {
        parent: { href: "/procurement/requisitions", label: workspace.t.nav.procurement },
        current: workspace.t.nav.requisitions,
      };
    }
    if (p.startsWith("/procurement/rfqs")) {
      return {
        parent: { href: "/procurement/requisitions", label: workspace.t.nav.procurement },
        current: workspace.t.nav.rfqs,
      };
    }
    if (p.startsWith("/procurement/purchase-orders")) {
      return {
        parent: { href: "/procurement/purchase-orders", label: workspace.t.nav.procurement },
        current: workspace.t.nav.purchaseOrders,
      };
    }
    if (p.startsWith("/procurement/receipts")) {
      return {
        parent: { href: "/procurement/purchase-orders", label: workspace.t.nav.procurement },
        current: workspace.t.nav.receipts,
      };
    }
    if (p.startsWith("/procurement/catalog")) {
      return {
        parent: { href: "/procurement/purchase-orders", label: workspace.t.nav.procurement },
        current: workspace.t.nav.vendorCatalog,
      };
    }
    if (p.startsWith("/contacts")) return { parent: null, current: workspace.t.nav.contacts };
    if (p.startsWith("/items")) return { parent: null, current: workspace.t.nav.items };
    if (p.startsWith("/ledger")) return { parent: null, current: workspace.t.nav.ledger };
    if (p.startsWith("/reports")) return { parent: null, current: workspace.t.nav.reports };
    if (p.startsWith("/modules/")) return { parent: null, current: workspace.t.nav.extensions };
    if (p.startsWith("/settings")) return { parent: null, current: workspace.t.nav.settings };
    return { parent: null, current: workspace.t.appName };
  });

  $effect(() => {
    void syncStatusBarTheme(mode.current === "dark");
  });

  $effect(() => {
    if (!workspace.authenticated || !workspace.modulesLoaded || isAuthPage) return;
    if (workspace.isEmployeeOnly) {
      const p = page.url.pathname;
      const allowed = p === "/portal" || p.startsWith("/modules/") || p.startsWith("/m/");
      if (!allowed) {
        void goto("/portal");
      }
    }
  });

  async function handleWebUpgradeAction() {
    if (isNativePlatform()) {
      const staged = await checkAndStageOtaUpdate({ force: true }).catch(() => null);
      if (staged) {
        await staged.applyNow();
        return;
      }
    }
    window.location.reload();
  }

  onMount(() => {
    let cleanupBackButton: (() => void) | null = null;

    setSessionExpiredHandler(() => {
      workspace.reset();
      if (page.url.pathname !== "/login" && !page.url.pathname.startsWith("/invite/")) {
        void goto("/login");
      }
    });

    void (async () => {
      await bootstrapNativePlatform();
      // Mark OTA bundle ready based strictly on local hydration health (zero network dependency).
      await markBundleReady();
      cleanupBackButton = await registerAndroidBackButton(() => {
        if (window.history.length > 1) {
          window.history.back();
        }
      });

      void checkAndStageOtaUpdate()
        .then((staged) => {
          if (!staged) return;
          toast.info(workspace.t.common.otaUpdateReady, {
            action: {
              label: workspace.t.common.otaRestartNow,
              onClick: () => void staged.applyNow(),
            },
          });
        })
        .catch(() => undefined);

      if (isNativePlatform() && !getServerUrl()) {
        if (page.url.pathname !== "/login" && !page.url.pathname.startsWith("/invite/")) {
          const next = `${page.url.pathname}${page.url.search}`;
          const target =
            next && next !== "/" ? `/login?next=${encodeURIComponent(next)}` : "/login";
          await goto(target);
        }
        return;
      }

      await loadRuntimeConfig();
      if (page.url.pathname.startsWith("/invite/")) {
        return;
      }
      try {
        const me = await apiFetch<{
          user: { email: string; displayName?: string; hasPassword?: boolean };
          locale: Locale;
          defaultView: ViewMode;
          entities: Array<{
            id: string;
            legalName: string;
            functionalCurrency: string;
            activePackId: string;
          }>;
          roleAssignments?: Array<{
            roleId: string;
            roleSlug: string;
            roleName: string;
            entityId: string | null;
            permissions: string[];
          }>;
          orgPermissions?: string[];
          entityPermissions?: Record<string, string[]>;
        }>("/api/v1/auth/me");
        workspace.hydrate(me);
        void workspace.refreshModules();
        if (typeof document !== "undefined") {
          document.documentElement.lang = me.locale;
        }
      } catch (err) {
        if (err instanceof ClientUpgradeRequiredError) {
          workspace.upgradeRequired = err.message;
          workspace.upgradeTarget = err.upgradeTarget;
          return;
        }
        if (page.url.pathname !== "/login" && !page.url.pathname.startsWith("/invite/")) {
          const next = `${page.url.pathname}${page.url.search}`;
          const target =
            next && next !== "/" ? `/login?next=${encodeURIComponent(next)}` : "/login";
          await goto(target);
        }
      }
    })();

    return () => {
      setSessionExpiredHandler(null);
      cleanupBackButton?.();
    };
  });
</script>

<ModeWatcher defaultMode="light" />
<Toaster richColors closeButton position="bottom-right" />

<a
  href="#main-content"
  class="bg-primary text-primary-foreground focus:ring-ring sr-only fixed top-3 left-3 z-50 inline-flex min-h-11 items-center rounded-md px-4 py-2 text-sm font-medium focus:not-sr-only focus:ring-3 focus:outline-2 focus:outline-offset-2"
>
  {workspace.t.common.skipToMain}
</a>

{#if workspace.upgradeRequired}
  <div class="no-print safe-area-pt p-3">
    <Alert.Root variant="destructive" class="mx-auto max-w-5xl">
      <AlertTriangleIcon />
      <Alert.Title>{workspace.t.common.clientUpgradeRequired}</Alert.Title>
      <Alert.Description class="flex flex-wrap items-center justify-between gap-2">
        <span>{workspace.upgradeRequired}</span>
        {#if workspace.upgradeTarget === "native"}
          <span class="text-xs font-medium">{workspace.t.common.updateFromStore}</span>
        {:else}
          <Button
            id="upgrade-reload-btn"
            data-testid="upgrade-reload-btn"
            size="sm"
            variant="outline"
            onclick={() => void handleWebUpgradeAction()}
          >
            {workspace.t.common.reloadWorkspace}
          </Button>
        {/if}
      </Alert.Description>
    </Alert.Root>
  </div>
{/if}

<Tooltip.Provider delayDuration={300} skipDelayDuration={250}>
  {#if isAuthPage}
    <main id="main-content" class="bg-background min-h-screen w-full">
      {@render children()}
    </main>
  {:else}
    <Sidebar.Provider>
      <AppSidebar />
      <Sidebar.Inset>
        <header
          class="no-print bg-background/95 supports-backdrop-filter:bg-background/80 sticky top-0 z-20 flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 backdrop-blur-sm sm:px-6"
        >
          <div class="flex min-w-0 items-center gap-2">
            <Sidebar.Trigger
              id="header-sidebar-toggle"
              data-testid="header-sidebar-toggle"
              class="-ml-1"
              aria-label={workspace.t.common.toggleSidebar}
            />
            <Separator orientation="vertical" class="mr-1 h-4" />
            <Breadcrumb.Root>
              <Breadcrumb.List>
                {#if currentBreadcrumb.parent}
                  <Breadcrumb.Item class="hidden sm:inline-flex">
                    <Breadcrumb.Link href={currentBreadcrumb.parent.href}>
                      {currentBreadcrumb.parent.label}
                    </Breadcrumb.Link>
                  </Breadcrumb.Item>
                  <Breadcrumb.Separator class="hidden sm:inline-flex" />
                {/if}
                <Breadcrumb.Item>
                  <Breadcrumb.Page class="font-medium tracking-tight">
                    {currentBreadcrumb.current}
                  </Breadcrumb.Page>
                </Breadcrumb.Item>
              </Breadcrumb.List>
            </Breadcrumb.Root>
          </div>

          <div class="flex items-center gap-2">
            {#if !isEmployeeShell && workspace.hasErpSurface}
              <ToggleGroup.Root
                type="single"
                value={workspace.viewMode === "cpa" ? "cpa" : "founder"}
                onValueChange={(val) => {
                  if (val === "founder" || val === "cpa") {
                    void workspace.setViewMode(val);
                  }
                }}
                size="sm"
                class="bg-muted rounded-lg p-1"
                aria-label={workspace.t.common.workspacePerspective}
              >
                <ToggleGroup.Item
                  id="header-view-founder"
                  data-testid="header-view-founder"
                  value="founder"
                  class="min-w-11 px-3 text-xs sm:min-w-0"
                >
                  {workspace.t.views.founderShort}
                </ToggleGroup.Item>
                <ToggleGroup.Item
                  id="header-view-cpa"
                  data-testid="header-view-cpa"
                  value="cpa"
                  class="min-w-11 px-3 text-xs sm:min-w-0"
                >
                  {workspace.t.views.cpaShort}
                </ToggleGroup.Item>
              </ToggleGroup.Root>
            {/if}

            <ToggleGroup.Root
              type="single"
              value={workspace.locale}
              onValueChange={(val) => {
                if (val === "en" || val === "th") {
                  void workspace.setLocale(val);
                }
              }}
              size="sm"
              class="bg-muted flex rounded-lg p-1"
              aria-label={workspace.t.common.interfaceLanguage}
            >
              <ToggleGroup.Item
                id="header-locale-en"
                data-testid="header-locale-en"
                value="en"
                class="px-2 text-xs font-medium"
              >
                EN
              </ToggleGroup.Item>
              <ToggleGroup.Item
                id="header-locale-th"
                data-testid="header-locale-th"
                value="th"
                class="px-2 text-xs font-medium"
              >
                TH
              </ToggleGroup.Item>
            </ToggleGroup.Root>

            <Button
              id="header-theme-toggle"
              data-testid="header-theme-toggle"
              variant="ghost"
              size="icon-sm"
              onclick={toggleMode}
              aria-label={mode.current === "dark"
                ? workspace.t.common.switchToLight
                : workspace.t.common.switchToDark}
            >
              {#if mode.current === "dark"}
                <SunIcon />
              {:else}
                <MoonIcon />
              {/if}
            </Button>
          </div>
        </header>

        <main id="main-content" class="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 p-4 sm:p-6">
          {#if workspace.authenticated && workspace.modulesLoaded && workspace.surfaces.length === 0}
            <Alert.Root>
              <AlertTriangleIcon />
              <Alert.Title>No workspace access assigned</Alert.Title>
              <Alert.Description>
                Your account is signed in, but no roles or workspace permissions have been assigned yet. Contact your organization administrator.
              </Alert.Description>
            </Alert.Root>
          {:else}
            {@render children()}
          {/if}
        </main>
      </Sidebar.Inset>
    </Sidebar.Provider>
  {/if}
</Tooltip.Provider>
