<script lang="ts">
  import { Badge } from "$lib/components/ui/badge";
  import * as Card from "$lib/components/ui/card";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import Building2Icon from "@lucide/svelte/icons/building-2";
  import PuzzleIcon from "@lucide/svelte/icons/puzzle";
</script>

<svelte:head>
  <title>Employee Portal · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight">
      Welcome, {workspace.userDisplayName || workspace.userEmail}
    </h1>
    <p class="text-muted-foreground text-sm">
      {#if workspace.activeEntity}
        <span class="inline-flex items-center gap-1.5">
          <Building2Icon class="size-3.5" />
          {workspace.activeEntity.legalName}
          <Badge variant="secondary" class="text-[10px]">
            {workspace.activeEntity.functionalCurrency}
          </Badge>
        </span>
      {:else}
        Employee Self-Service Workspace
      {/if}
    </p>
  </div>

  {#if workspace.employeeModuleNavItems.length > 0}
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {#each workspace.employeeModuleNavItems as item (`${item.moduleId}:${item.id}`)}
        {@const label = workspace.locale !== "en" && item.labelLocal ? item.labelLocal : item.labelEn}
        <a
          id={`portal-card-${item.moduleId}-${item.id}`}
          data-testid={`portal-card-${item.moduleId}-${item.id}`}
          href={item.href}
          class="group block"
        >
          <Card.Root class="hover:border-primary/50 h-full transition-colors">
            <Card.Header class="flex flex-row items-center justify-between space-y-0 pb-2">
              <Card.Title class="text-base font-medium">{label}</Card.Title>
              <PuzzleIcon class="text-muted-foreground size-4" />
            </Card.Header>
            <Card.Content class="flex items-center justify-between pt-2">
              <span class="text-muted-foreground text-xs">{item.moduleId}</span>
              <ArrowRightIcon
                class="text-muted-foreground group-hover:text-primary size-4 transition-transform group-hover:translate-x-0.5"
              />
            </Card.Content>
          </Card.Root>
        </a>
      {/each}
    </div>
  {:else}
    <Card.Root>
      <Card.Header>
        <Card.Title class="text-base">Your self-service tools</Card.Title>
        <Card.Description>
          No employee self-service modules are enabled yet. Once your administrator enables modules like People or Reimbursements, they will appear here automatically.
        </Card.Description>
      </Card.Header>
    </Card.Root>
  {/if}
</div>
