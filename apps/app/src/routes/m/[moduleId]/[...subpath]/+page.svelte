<script lang="ts">
  import { page } from "$app/state";
  import ZeroModuleHost from "$lib/components/ZeroModuleHost.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";

  const moduleId = $derived(page.params.moduleId ?? "");
  const subpath = $derived(page.params.subpath ?? "");
  const tier2Page = $derived(workspace.findTier2Page(moduleId, subpath));
</script>

<svelte:head>
  <title>
    {tier2Page ? (workspace.locale === "th" && tier2Page.labelLocal ? tier2Page.labelLocal : tier2Page.labelEn) : workspace.t.nav.extensions}
    · {workspace.t.appName}
  </title>
</svelte:head>

<div class="flex flex-col gap-4">
  {#if tier2Page}
    {#key `${moduleId}:${subpath}`}
      <ZeroModuleHost {moduleId} page={tier2Page} />
    {/key}
  {:else if workspace.modulesLoaded}
    <Alert.Root variant="destructive">
      <AlertCircleIcon />
      <Alert.Title>{workspace.t.common.error}</Alert.Title>
      <Alert.Description>
        Tier-2 module page <code>{moduleId}/{subpath}</code> is not available or Tier-2 modules are disabled.
      </Alert.Description>
    </Alert.Root>
  {:else}
    <p class="text-muted-foreground text-sm">{workspace.t.common.loading}</p>
  {/if}
</div>
