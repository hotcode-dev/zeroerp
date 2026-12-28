<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { signOutClient } from "#lib/api/client.ts";
  import { isNativePlatform } from "#lib/platform/bridge.ts";
  import ChangePasswordDialog from "$lib/components/ChangePasswordDialog.svelte";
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
  import ClipboardListIcon from "@lucide/svelte/icons/clipboard-list";
  import FileBadge2Icon from "@lucide/svelte/icons/file-badge-2";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import InboxIcon from "@lucide/svelte/icons/inbox";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import LandmarkIcon from "@lucide/svelte/icons/landmark";
  import LayoutDashboardIcon from "@lucide/svelte/icons/layout-dashboard";
  import LogOutIcon from "@lucide/svelte/icons/log-out";
  import NetworkIcon from "@lucide/svelte/icons/network";
  import PackageIcon from "@lucide/svelte/icons/package";
  import PackageCheckIcon from "@lucide/svelte/icons/package-check";
  import PuzzleIcon from "@lucide/svelte/icons/puzzle";
  import Settings2Icon from "@lucide/svelte/icons/settings-2";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import ShoppingCartIcon from "@lucide/svelte/icons/shopping-cart";
  import TagIcon from "@lucide/svelte/icons/tag";
  import UsersIcon from "@lucide/svelte/icons/users";
  import { toast } from "svelte-sonner";

  const pathname = $derived(page.url.pathname);
  const inEmployeeMode = $derived(
    workspace.isEmployeeOnly || workspace.activeSurface === "employee",
  );

  const workspaceNav = $derived(
    [
      {
        href: "/",
        label: workspace.t.nav.closeCockpit,
        icon: LayoutDashboardIcon,
        active: pathname === "/",
        badge: null,
        permission: "dashboard:read",
      },
      {
        href: "/inbox",
        label: workspace.t.nav.inbox,
        icon: InboxIcon,
        active: pathname === "/inbox" || pathname.startsWith("/drafts/"),
        badge: workspace.pendingDraftCount,
        permission: "drafts:read",
      },
      {
        href: "/quotations",
        label: workspace.t.nav.quotations,
        icon: FileBadge2Icon,
        active: pathname.startsWith("/quotations"),
        badge: null,
        permission: "documents:read",
      },
      {
        href: "/documents",
        label: workspace.t.nav.documents,
        icon: FileTextIcon,
        active: pathname.startsWith("/documents"),
        badge: null,
        permission: "documents:read",
      },
      {
        href: "/settlements",
        label: workspace.t.nav.settlements,
        icon: ArrowLeftRightIcon,
        active: pathname.startsWith("/settlements"),
        badge: null,
        permission: "settlements:read",
      },
      {
        href: "/reconciliation",
        label: workspace.t.nav.reconciliation,
        icon: LandmarkIcon,
        active: pathname.startsWith("/reconciliation"),
        badge: null,
        permission: "bank:read",
      },
    ].filter((item) => workspace.hasPermission(item.permission)),
  );

  const procurementNav = $derived(
    [
      {
        href: "/procurement",
        label: workspace.t.nav.procurementOverview,
        icon: LayoutDashboardIcon,
        active: pathname === "/procurement",
        permission: "documents:read",
      },
      {
        href: "/procurement/requisitions",
        label: workspace.t.nav.requisitions,
        icon: ClipboardListIcon,
        active: pathname.startsWith("/procurement/requisitions"),
        permission: "documents:read",
      },
      {
        href: "/procurement/rfqs",
        label: workspace.t.nav.rfqs,
        icon: FileSpreadsheetIcon,
        active: pathname.startsWith("/procurement/rfqs"),
        permission: "documents:read",
      },
      {
        href: "/procurement/purchase-orders",
        label: workspace.t.nav.purchaseOrders,
        icon: ShoppingCartIcon,
        active: pathname.startsWith("/procurement/purchase-orders"),
        permission: "documents:read",
      },
      {
        href: "/procurement/receipts",
        label: workspace.t.nav.receipts,
        icon: PackageCheckIcon,
        active: pathname.startsWith("/procurement/receipts"),
        permission: "documents:read",
      },
      {
        href: "/procurement/catalog",
        label: workspace.t.nav.vendorCatalog,
        icon: TagIcon,
        active: pathname.startsWith("/procurement/catalog"),
        permission: "items:read",
      },
    ].filter((item) => workspace.hasPermission(item.permission)),
  );

  const directoryNav = $derived(
    [
      {
        href: "/contacts",
        label: workspace.t.nav.contacts,
        icon: UsersIcon,
        active: pathname.startsWith("/contacts"),
        permission: "contacts:read",
      },
      {
        href: "/items",
        label: workspace.t.nav.items,
        icon: PackageIcon,
        active: pathname.startsWith("/items"),
        permission: "items:read",
      },
    ].filter((item) => workspace.hasPermission(item.permission)),
  );

  const accountingNav = $derived(
    [
      {
        href: "/ledger",
        label: workspace.t.nav.ledger,
        icon: BookOpenCheckIcon,
        active: pathname.startsWith("/ledger"),
        permission: "ledger:read",
      },
      {
        href: "/reports",
        label: workspace.t.nav.reports,
        icon: BarChart3Icon,
        active: pathname.startsWith("/reports"),
        permission: "reports:read",
      },
      {
        href: "/consolidation",
        label: workspace.t.nav.consolidation,
        icon: NetworkIcon,
        active: pathname.startsWith("/consolidation"),
        permission: "ledger:read",
      },
    ].filter((item) => workspace.hasPermission(item.permission)),
  );

  const canAccessSettings = $derived(
    workspace.hasAnyPermission([
      "entities:manage",
      "modules:manage",
      "users:manage",
      "roles:manage",
      "connectors:read",
      "api_keys:manage",
    ]),
  );

  const systemNav = $derived(
    canAccessSettings
      ? [
          {
            href: "/settings",
            label: workspace.t.nav.settings,
            icon: Settings2Icon,
            active: pathname.startsWith("/settings"),
          },
        ]
      : [],
  );

  let changePasswordOpen = $state(false);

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
            <a
              id="nav-brand-home"
              data-testid="nav-brand-home"
              href={inEmployeeMode ? "/portal" : "/"}
              {...props}
            >
              <ZeroLogo />
              <div class="grid flex-1 text-left text-sm leading-tight">
                <span class="truncate font-semibold tracking-tight">{workspace.t.appName}</span>
                <span class="text-muted-foreground truncate text-xs">
                  {inEmployeeMode ? "Employee Portal" : workspace.t.common.doubleEntryLedger}
                </span>
              </div>
            </a>
          {/snippet}
        </Sidebar.MenuButton>
      </Sidebar.MenuItem>
    </Sidebar.Menu>

    {#if workspace.hasErpSurface && workspace.hasEmployeeSurface}
      <div class="flex gap-1 px-1 pt-1 group-data-[collapsible=icon]:hidden">
        <button
          id="nav-surface-erp"
          data-testid="nav-surface-erp"
          type="button"
          class="flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors {!inEmployeeMode
            ? 'bg-primary text-primary-foreground'
            : 'bg-muted text-muted-foreground hover:text-foreground'}"
          onclick={() => {
            workspace.setActiveSurface("erp");
            void goto("/");
          }}
        >
          ERP
        </button>
        <button
          id="nav-surface-employee"
          data-testid="nav-surface-employee"
          type="button"
          class="flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors {inEmployeeMode
            ? 'bg-primary text-primary-foreground'
            : 'bg-muted text-muted-foreground hover:text-foreground'}"
          onclick={() => {
            workspace.setActiveSurface("employee");
            void goto("/portal");
          }}
        >
          My Workspace
        </button>
      </div>
    {/if}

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
            id="nav-entity-switcher"
            data-testid="nav-entity-switcher"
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
    {#if inEmployeeMode}
      <Sidebar.Group>
        <Sidebar.GroupLabel>My Workspace</Sidebar.GroupLabel>
        <Sidebar.GroupContent>
          <Sidebar.Menu>
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={pathname === "/portal"} tooltipContent="Employee Portal">
                {#snippet child({ props })}
                  <a id="nav-portal-home" data-testid="nav-portal-home" href="/portal" {...props}>
                    <LayoutDashboardIcon />
                    <span>Home</span>
                  </a>
                {/snippet}
              </Sidebar.MenuButton>
            </Sidebar.MenuItem>
            {#each workspace.employeeModuleNavItems as item (`${item.moduleId}:${item.id}`)}
              {@const label = workspace.locale !== "en" && item.labelLocal ? item.labelLocal : item.labelEn}
              <Sidebar.MenuItem>
                <Sidebar.MenuButton isActive={pathname === item.href} tooltipContent={label}>
                  {#snippet child({ props })}
                    <a
                      id={`nav-employee-mod-${item.moduleId}-${item.id}`}
                      data-testid={`nav-employee-mod-${item.moduleId}-${item.id}`}
                      href={item.href}
                      {...props}
                    >
                      <PuzzleIcon />
                      <span>{label}</span>
                    </a>
                  {/snippet}
                </Sidebar.MenuButton>
              </Sidebar.MenuItem>
            {/each}
          </Sidebar.Menu>
        </Sidebar.GroupContent>
      </Sidebar.Group>
    {:else}
    {#if workspaceNav.length > 0}
    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.workspace}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each workspaceNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a
                    id={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    data-testid={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    href={item.href}
                    {...props}
                  >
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
    {/if}

    {#if directoryNav.length > 0}
    {#if procurementNav.length > 0}
    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.procurement}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each procurementNav as item (item.href)}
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
    {/if}

    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.directory}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each directoryNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a
                    id={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    data-testid={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    href={item.href}
                    {...props}
                  >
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
    {/if}

    {#if accountingNav.length > 0}
    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.compliance}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each accountingNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a
                    id={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    data-testid={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    href={item.href}
                    {...props}
                  >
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
    {/if}

    {#if workspace.erpModuleNavItems.length > 0 || (!isNativePlatform() && workspace.tier2NavItems.length > 0)}
      <Sidebar.Group>
        <Sidebar.GroupLabel>{workspace.t.nav.extensions}</Sidebar.GroupLabel>
        <Sidebar.GroupContent>
          <Sidebar.Menu>
            {#each workspace.erpModuleNavItems as item (`${item.moduleId}:${item.id}`)}
              {@const label = workspace.locale !== "en" && item.labelLocal ? item.labelLocal : item.labelEn}
              <Sidebar.MenuItem>
                <Sidebar.MenuButton isActive={pathname === item.href} tooltipContent={label}>
                  {#snippet child({ props })}
                    <a
                      id={`nav-erp-mod-${item.moduleId}-${item.id}`}
                      data-testid={`nav-erp-mod-${item.moduleId}-${item.id}`}
                      href={item.href}
                      {...props}
                    >
                      <PuzzleIcon />
                      <span>{label}</span>
                    </a>
                  {/snippet}
                </Sidebar.MenuButton>
              </Sidebar.MenuItem>
            {/each}
            {#if !isNativePlatform()}
              {#each workspace.tier2NavItems as item (`t2:${item.moduleId}:${item.id}`)}
                {@const label = workspace.locale !== "en" && item.labelLocal ? item.labelLocal : item.labelEn}
                <Sidebar.MenuItem>
                  <Sidebar.MenuButton isActive={pathname === item.href} tooltipContent={label}>
                    {#snippet child({ props })}
                      <a
                        id={`nav-tier2-mod-${item.moduleId}-${item.id}`}
                        data-testid={`nav-tier2-mod-${item.moduleId}-${item.id}`}
                        href={item.href}
                        {...props}
                      >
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

    {#if systemNav.length > 0}
    <Sidebar.Group>
      <Sidebar.GroupLabel>{workspace.t.nav.system}</Sidebar.GroupLabel>
      <Sidebar.GroupContent>
        <Sidebar.Menu>
          {#each systemNav as item (item.href)}
            {@const Icon = item.icon}
            <Sidebar.MenuItem>
              <Sidebar.MenuButton isActive={item.active} tooltipContent={item.label}>
                {#snippet child({ props })}
                  <a
                    id={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    data-testid={`nav-link-${item.href === "/" ? "dashboard" : item.href.replace(/^\//, "").replace(/\//g, "-")}`}
                    href={item.href}
                    {...props}
                  >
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
    {/if}
    {/if}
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
                  id="nav-user-menu-btn"
                  data-testid="nav-user-menu-btn"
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
                      {inEmployeeMode
                        ? "Employee Portal"
                        : workspace.viewMode === "founder"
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
                {#if workspace.hasPassword}
                  <DropdownMenu.Item
                    id="nav-change-password-btn"
                    data-testid="nav-change-password-btn"
                    onclick={() => (changePasswordOpen = true)}
                  >
                    <KeyRoundIcon />
                    <span>{workspace.t.nav.changePassword}</span>
                  </DropdownMenu.Item>
                {/if}
                <DropdownMenu.Item
                  id="nav-logout-btn"
                  data-testid="nav-logout-btn"
                  onclick={handleLogout}
                  variant="destructive"
                >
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

<ChangePasswordDialog
  open={changePasswordOpen}
  onOpenChange={(next) => (changePasswordOpen = next)}
/>
