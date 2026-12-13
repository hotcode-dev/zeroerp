<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { signOutClient } from "#lib/api/client.ts";
  import { isNativePlatform } from "#lib/platform/bridge.ts";
  import ZeroLogo from "$lib/components/ZeroLogo.svelte";
  import * as Avatar from "$lib/components/ui/avatar";
  import { Badge } from "$lib/components/ui/badge";
  import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
  import * as Select from "$lib/components/ui/select";
  import * as Sidebar from "$lib/components/ui/sidebar";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import ArrowLeftRightIcon from "@lucide/svelte/icons/arrow-left-right";
  import BarChart3Icon from "@lucide/svelte/icons/bar-chart-3";
  import BookOpenCheckIcon from "@lucide/svelte/icons/book-open-check";
  import Building2Icon from "@lucide/svelte/icons/building-2";
  import ChevronsUpDownIcon from "@lucide/svelte/icons/chevrons-up-down";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import InboxIcon from "@lucide/svelte/icons/inbox";
  import LandmarkIcon from "@lucide/svelte/icons/landmark";
  import LayoutDashboardIcon from "@lucide/svelte/icons/layout-dashboard";
  import LogOutIcon from "@lucide/svelte/icons/log-out";
  import PackageIcon from "@lucide/svelte/icons/package";
  import PuzzleIcon from "@lucide/svelte/icons/puzzle";
  import Settings2Icon from "@lucide/svelte/icons/settings-2";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import UsersIcon from "@lucide/svelte/icons/users";
  import { toast } from "svelte-sonner";

  const pathname = $derived(page.url.pathname);

  const workspaceNav = $derived([
    {
      href: "/",
      label: workspace.t.nav.closeCockpit,
      icon: LayoutDashboardIcon,
      active: pathname === "/",
      badge: null,
    },
    {
      href: "/inbox",
      label: workspace.t.nav.inbox,
      icon: InboxIcon,
      active: pathname === "/inbox" || pathname.startsWith("/drafts/"),
      badge: workspace.pendingDraftCount,
    },
    {
      href: "/documents",
      label: workspace.t.nav.documents,
      icon: FileTextIcon,
      active: pathname.startsWith("/documents"),
      badge: null,
    },
    {
      href: "/settlements",
      label: workspace.t.nav.settlements,
      icon: ArrowLeftRightIcon,
      active: pathname.startsWith("/settlements"),
      badge: null,
    },
    {
      href: "/reconciliation",
      label: workspace.t.nav.reconciliation,
      icon: LandmarkIcon,
      active: pathname.startsWith("/reconciliation"),
      badge: null,
    },
  ]);

  const directoryNav = $derived([
    {
      href: "/contacts",
      label: workspace.t.nav.contacts,
      icon: UsersIcon,
      active: pathname.startsWith("/contacts"),
    },
    {
      href: "/items",
      label: workspace.t.nav.items,
      icon: PackageIcon,
      active: pathname.startsWith("/items"),
    },
  ]);

  const accountingNav = $derived([
    {
      href: "/ledger",
      label: workspace.t.nav.ledger,
      icon: BookOpenCheckIcon,
      active: pathname.startsWith("/ledger"),
    },
    {
      href: "/reports",
      label: workspace.t.nav.reports,
      icon: BarChart3Icon,
      active: pathname.startsWith("/reports"),
    },
  ]);

  const systemNav = $derived([
    {
      href: "/settings",
      label: workspace.t.nav.settings,
      icon: Settings2Icon,
      active: pathname.startsWith("/settings"),
    },
  ]);

  async function handleLogout() {
    await signOutClient();
    workspace.reset();
    toast.success(workspace.t.common.signedOut);
    await goto("/login");
  }
</script>

<Sidebar.Root collapsible="icon" variant="inset" class="no-print">
  <Sidebar.Header>
    <Sidebar.Menu>
      <Sidebar.MenuItem>
        <Sidebar.MenuButton size="lg" tooltipContent={workspace.t.appName}>
          {#snippet child({ props })}
            <a href="/" {...props}>
              <ZeroLogo />
              <div class="grid flex-1 text-left text-sm leading-tight">
                <span class="truncate font-semibold tracking-tight">{workspace.t.appName}</span>
                <span class="text-muted-foreground truncate text-xs">
                  {workspace.t.common.doubleEntryLedger}
                </span>
              </div>
            </a>
          {/snippet}
        </Sidebar.MenuButton>
      </Sidebar.MenuItem>
    </Sidebar.Menu>

    {#if workspace.entities.length > 0}
      <div class="px-1 pt-1 group-data-[collapsible=icon]:hidden">
        <Select.Root
          type="single"
          value={workspace.selectedEntityId}
          onValueChange={(val) => {
            if (val) workspace.selectEntity(val);
          }}
        >
          <Select.Trigger
            aria-label={workspace.t.common.activeEntity}
            class="bg-background h-9 w-full justify-between text-xs font-medium"
          >
            <div class="flex min-w-0 items-center gap-2">
              <Building2Icon class="text-muted-foreground size-3.5 shrink-0" />
              <span class="truncate">
                {workspace.activeEntity?.legalName ?? workspace.t.common.selectEntity}
              </span>
            </div>
            {#if workspace.activeEntity}
              <Badge variant="secondary" class="font-numeric ml-1 shrink-0 text-[10px]">
                {workspace.activeEntity.functionalCurrency}
              </Badge>
            {/if}
          </Select.Trigger>
          <Select.Content>
            <Select.Group>
              <Select.Label>{workspace.t.common.legalEntities}</Select.Label>
              {#each workspace.entities as ent (ent.id)}
                <Select.Item value={ent.id} label={`${ent.legalName} (${ent.functionalCurrency})`}>
                  <div class="flex w-full items-center justify-between gap-2">
                    <span class="truncate">{ent.legalName}</span>
                    <span class="text-muted-foreground font-numeric text-xs">
                      {ent.functionalCurrency}
                    </span>
                  </div>
                </Select.Item>
              {/each}
            </Select.Group>
          </Select.Content>
        </Select.Root>
      </div>
    {/if}
  </Sidebar.Header>

  <Sidebar.Content>
    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.workspace}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each workspaceNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a href={item.href} {...props}>
                    <Icon />
                    <span>{item.label}</span>
                  </a>
                {/snippet}
              </Sidebar.MenuButton>
              {#if item.badge !== null && item.badge > 0}
                <Sidebar.MenuBadge class="font-numeric">{item.badge}</Sidebar.MenuBadge>
              {/if}
            </Sidebar.MenuItem>
          {/each}
        </Sidebar.Menu>
      </Sidebar.GroupContent>
    </Sidebar.Group>

    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.directory}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each directoryNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a href={item.href} {...props}>
                    <Icon />
                    <span>{item.label}</span>
                  </a>
                {/snippet}
              </Sidebar.MenuButton>
            </Sidebar.MenuItem>
          {/each}
        </Sidebar.Menu>
      </Sidebar.GroupContent>
    </Sidebar.Group>

    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.compliance}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each accountingNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a href={item.href} {...props}>
                    <Icon />
                    <span>{item.label}</span>
                  </a>
                {/snippet}
              </Sidebar.MenuButton>
            </Sidebar.MenuItem>
          {/each}
        </Sidebar.Menu>
      </Sidebar.GroupContent>
    </Sidebar.Group>

    {#if workspace.moduleNavItems.length > 0 || (!isNativePlatform() && workspace.tier2NavItems.length > 0)}
      <Sidebar.Group>
        <Sidebar.GroupLabel>{workspace.t.nav.extensions}</Sidebar.GroupLabel>
        <Sidebar.GroupContent>
          <Sidebar.Menu>
            {#each workspace.moduleNavItems as item (`${item.moduleId}:${item.id}`)}
              {@const label = workspace.locale === "th" && item.labelLocal ? item.labelLocal : item.labelEn}
              <Sidebar.MenuItem>
                <Sidebar.MenuButton isActive={pathname === item.href} tooltipContent={label}>
                  {#snippet child({ props })}
                    <a href={item.href} {...props}>
                      <PuzzleIcon />
                      <span>{label}</span>
                    </a>
                  {/snippet}
                </Sidebar.MenuButton>
              </Sidebar.MenuItem>
            {/each}
            {#if !isNativePlatform()}
              {#each workspace.tier2NavItems as item (`t2:${item.moduleId}:${item.id}`)}
                {@const label = workspace.locale === "th" && item.labelLocal ? item.labelLocal : item.labelEn}
                <Sidebar.MenuItem>
                  <Sidebar.MenuButton isActive={pathname === item.href} tooltipContent={label}>
                    {#snippet child({ props })}
                      <a href={item.href} {...props}>
                        <PuzzleIcon />
                        <span>{label}</span>
                      </a>
                    {/snippet}
                  </Sidebar.MenuButton>
                </Sidebar.MenuItem>
              {/each}
            {/if}
          </Sidebar.Menu>
        </Sidebar.GroupContent>
      </Sidebar.Group>
    {/if}

    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.system}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each systemNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a href={item.href} {...props}>
                    <Icon />
                    <span>{item.label}</span>
                  </a>
                {/snippet}
              </Sidebar.MenuButton>
            </Sidebar.MenuItem>
          {/each}
        </Sidebar.Menu>
      </Sidebar.GroupContent>
    </Sidebar.Group>
  </Sidebar.Content>

  <Sidebar.Footer>
    <div
      class="bg-muted/60 text-muted-foreground mx-1 mb-1 flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[11px] group-data-[collapsible=icon]:hidden"
    >
      <ShieldCheckIcon class="text-success size-3.5 shrink-0" />
      <span class="truncate">{workspace.t.common.pgLedgerActive}</span>
    </div>

    {#if workspace.userEmail}
      <Sidebar.Menu>
        <Sidebar.MenuItem>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Sidebar.MenuButton
                  size="lg"
                  class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                  tooltipContent={workspace.userEmail}
                  {...props}
                >
                  <Avatar.Root class="size-8 rounded-lg">
                    <Avatar.Fallback class="bg-primary/10 text-primary rounded-lg text-xs font-semibold">
                      {workspace.userInitials}
                    </Avatar.Fallback>
                  </Avatar.Root>
                  <div class="grid flex-1 text-left text-xs leading-tight">
                    <span class="truncate font-medium">{workspace.userEmail}</span>
                    <span class="text-muted-foreground truncate text-[11px]">
                      {workspace.viewMode === "founder"
                        ? workspace.t.views.founder
                        : workspace.t.views.cpa}
                    </span>
                  </div>
                  <ChevronsUpDownIcon class="ml-auto size-4" />
                </Sidebar.MenuButton>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content side="top" align="end" class="w-56">
              <DropdownMenu.Group>
                <DropdownMenu.Label class="font-normal">
                  <div class="flex flex-col gap-0.5">
                    <p class="truncate text-sm font-medium">{workspace.userEmail}</p>
                    <p class="text-muted-foreground text-xs">
                      {workspace.activeEntity?.legalName ?? "ZeroERP Workspace"}
                    </p>
                  </div>
                </DropdownMenu.Label>
              </DropdownMenu.Group>
              <DropdownMenu.Separator />
              <DropdownMenu.Group>
                <DropdownMenu.Item onclick={handleLogout} variant="destructive">
                  <LogOutIcon />
                  <span>{workspace.t.nav.logout}</span>
                </DropdownMenu.Item>
              </DropdownMenu.Group>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </Sidebar.MenuItem>
      </Sidebar.Menu>
    {/if}
  </Sidebar.Footer>

  <Sidebar.Rail />
</Sidebar.Root>
