<script lang="ts">
  import { page } from "$app/state";
  import Tier1ScreenRenderer from "$lib/components/Tier1ScreenRenderer.svelte";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { workspace } from "$lib/state/workspace.svelte.ts";

  const moduleId = $derived(page.params.moduleId ?? "");
  const screenId = $derived(page.params.screenId ?? "");
  const screen = $derived(workspace.findTier1Screen(moduleId, screenId));

  $effect(() => {
    if (workspace.authenticated && !workspace.modulesLoaded) {
      void workspace.refreshModules();
    }
  });
</script>

{#if !workspace.modulesLoaded}
  <div class="space-y-4">
    <Skeleton class="h-8 w-56" />
    <Skeleton class="h-40 w-full" />
  </div>
{:else if !screen}
  <Card.Root>
    <Card.Header>
      <Card.Title>Module screen unavailable</Card.Title>
      <Card.Description>
        The module <code>{moduleId}</code> is either disabled for this organization, not installed,
        or requires a higher role.
      </Card.Description>
    </Card.Header>
    <Card.Content>
      <Button href="/settings" variant="outline">Manage Modules in Settings</Button>
    </Card.Content>
  </Card.Root>
{:else}
  <Tier1ScreenRenderer {moduleId} schema={screen} />
{/if}
