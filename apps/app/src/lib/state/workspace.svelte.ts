import {
  type ModuleNavSlot,
  type ModuleUiManifest,
  permissionsSatisfy,
  type RoleAssignmentSummary,
  type Tier1UiSchema,
  type Tier2HtmlJsPage,
} from "@zeroerp/contracts";
import {
  apiFetch,
  getActiveEntityId,
  setActiveEntityId,
  type UpgradeTarget,
} from "#lib/api/client.ts";
import { getDictionary, type Locale, type ViewMode } from "#lib/i18n/index.ts";

export interface WorkspaceEntity {
  id: string;
  legalName: string;
  functionalCurrency: string;
  activePackId: string;
}

export interface WorkspaceModuleItem {
  moduleId: string;
  description?: string;
  version: string;
  kind: "system" | "feature" | "localization" | "connector";
  builtin: boolean;
  enabled: boolean;
  ui?: ModuleUiManifest;
}

const ERP_CORE_SIGNAL_PERMISSIONS = [
  "dashboard:read",
  "contacts:read",
  "items:read",
  "drafts:read",
  "documents:read",
  "settlements:read",
  "bank:read",
  "ledger:read",
  "reports:read",
  "entities:manage",
  "modules:manage",
  "connectors:read",
  "api_keys:manage",
  "users:manage",
  "roles:manage",
] as const;

class WorkspaceState {
  locale = $state<Locale>("en");
  viewMode = $state<ViewMode>("founder");
  entities = $state<WorkspaceEntity[]>([]);
  selectedEntityId = $state("");
  userEmail = $state("");
  userDisplayName = $state("");
  hasPassword = $state(true);
  roleAssignments = $state<RoleAssignmentSummary[]>([]);
  orgPermissions = $state<string[]>([]);
  entityPermissions = $state<Record<string, string[]>>({});
  activeSurface = $state<"erp" | "employee">("erp");
  pendingDraftCount = $state<number | null>(null);
  authenticated = $state(false);
  loaded = $state(false);
  upgradeRequired = $state("");
  upgradeTarget = $state<UpgradeTarget | null>(null);
  modules = $state<WorkspaceModuleItem[]>([]);
  modulesLoaded = $state(false);

  t = $derived(getDictionary(this.locale));

  effectivePermissions = $derived.by(() => {
    const entityId = this.selectedEntityId || this.entities[0]?.id || "";
    const entPerms = entityId ? (this.entityPermissions[entityId] ?? []) : [];
    return Array.from(new Set([...this.orgPermissions, ...entPerms]));
  });

  hasPermission(permission?: string): boolean {
    if (!permission) return true;
    return permissionsSatisfy(this.effectivePermissions, permission);
  }

  hasAnyPermission(permissions: readonly string[]): boolean {
    return permissions.some((p) => this.hasPermission(p));
  }

  moduleNavItems = $derived.by(() => {
    const items: Array<ModuleNavSlot & { moduleId: string }> = [];
    for (const mod of this.modules) {
      if (!mod.enabled || !mod.ui?.navItems) continue;
      for (const nav of mod.ui.navItems) {
        items.push({ ...nav, moduleId: mod.moduleId });
      }
    }
    return items;
  });

  erpModuleNavItems = $derived(
    this.moduleNavItems.filter((n) => (n.surface ?? "erp") === "erp" || n.surface === "both"),
  );

  employeeModuleNavItems = $derived(
    this.moduleNavItems.filter((n) => n.surface === "employee" || n.surface === "both"),
  );

  hasErpSurface = $derived(
    this.hasAnyPermission(ERP_CORE_SIGNAL_PERMISSIONS) || this.erpModuleNavItems.length > 0,
  );

  hasEmployeeSurface = $derived(
    this.employeeModuleNavItems.length > 0 ||
      this.roleAssignments.some((r) => r.roleSlug === "employee"),
  );

  surfaces = $derived.by(() => {
    const list: Array<"erp" | "employee"> = [];
    if (this.hasErpSurface) list.push("erp");
    if (this.hasEmployeeSurface) list.push("employee");
    return list;
  });

  isEmployeeOnly = $derived(this.hasEmployeeSurface && !this.hasErpSurface);

  findTier1Screen(moduleId: string, screenId: string): Tier1UiSchema | null {
    const mod = this.modules.find((m) => m.moduleId === moduleId && m.enabled);
    return mod?.ui?.tier1Schemas.find((s) => s.id === screenId) ?? null;
  }

  tier2NavItems = $derived.by(() => {
    const items: Array<Tier2HtmlJsPage & { moduleId: string; href: string }> = [];
    for (const mod of this.modules) {
      if (!mod.enabled || !mod.ui?.tier2Pages) continue;
      for (const p of mod.ui.tier2Pages) {
        items.push({ ...p, moduleId: mod.moduleId, href: `/m/${mod.moduleId}/${p.subpath}` });
      }
    }
    return items;
  });

  findTier2Page(moduleId: string, subpath: string): Tier2HtmlJsPage | null {
    const mod = this.modules.find((m) => m.moduleId === moduleId && m.enabled);
    return mod?.ui?.tier2Pages?.find((p) => p.subpath === subpath) ?? null;
  }

  async refreshModules() {
    try {
      const res = await apiFetch<{ items: WorkspaceModuleItem[] }>(
        `/api/v1/modules?locale=${encodeURIComponent(this.locale)}`,
      );
      this.modules = res.items ?? [];
    } catch {
      this.modules = [];
    } finally {
      this.modulesLoaded = true;
      if (this.isEmployeeOnly) {
        this.activeSurface = "employee";
      }
    }
  }

  activeEntity = $derived(
    this.entities.find((e) => e.id === this.selectedEntityId) ?? this.entities[0] ?? null,
  );

  userInitials = $derived.by(() => {
    const email = this.userEmail.trim();
    if (!email) return "ZE";
    const local = email.split("@")[0] ?? "ZE";
    const parts = local.split(/[._-]+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
    }
    return local.slice(0, 2).toUpperCase();
  });

  hydrate(me: {
    user: { email: string; displayName?: string; hasPassword?: boolean };
    locale: Locale;
    defaultView: ViewMode;
    entities: WorkspaceEntity[];
    roleAssignments?: RoleAssignmentSummary[];
    orgPermissions?: string[];
    entityPermissions?: Record<string, string[]>;
  }) {
    this.userEmail = me.user.email;
    this.userDisplayName = me.user.displayName ?? me.user.email;
    this.hasPassword = me.user.hasPassword ?? true;
    this.locale = me.locale;
    this.viewMode = me.defaultView;
    this.entities = me.entities;
    this.roleAssignments = me.roleAssignments ?? [];
    this.orgPermissions = me.orgPermissions ?? [];
    this.entityPermissions = me.entityPermissions ?? {};
    const stored = getActiveEntityId();
    this.selectedEntityId =
      me.entities.find((e) => e.id === stored)?.id ?? me.entities[0]?.id ?? "";
    if (this.selectedEntityId) {
      setActiveEntityId(this.selectedEntityId);
    }
    this.activeSurface =
      !this.hasErpSurface && this.hasEmployeeSurface
        ? "employee"
        : me.defaultView === "employee" && this.hasEmployeeSurface
          ? "employee"
          : "erp";
    this.authenticated = true;
    this.loaded = true;
  }

  reset() {
    this.userEmail = "";
    this.userDisplayName = "";
    this.hasPassword = true;
    this.entities = [];
    this.selectedEntityId = "";
    this.roleAssignments = [];
    this.orgPermissions = [];
    this.entityPermissions = {};
    this.activeSurface = "erp";
    this.pendingDraftCount = null;
    this.modules = [];
    this.modulesLoaded = false;
    this.authenticated = false;
    this.upgradeRequired = "";
    this.upgradeTarget = null;
  }

  setActiveSurface(next: "erp" | "employee") {
    this.activeSurface = next;
  }

  async setViewMode(next: ViewMode) {
    if (next === this.viewMode) return;
    this.viewMode = next;
    await apiFetch("/api/v1/auth/preferences", {
      method: "PATCH",
      body: JSON.stringify({ defaultView: next }),
    }).catch(() => undefined);
  }

  async setLocale(next: Locale) {
    if (next === this.locale) return;
    this.locale = next;
    if (typeof document !== "undefined") {
      document.documentElement.lang = next;
    }
    if (this.authenticated) {
      void this.refreshModules();
    }
    await apiFetch("/api/v1/auth/preferences", {
      method: "PATCH",
      body: JSON.stringify({ locale: next }),
    }).catch(() => undefined);
  }

  selectEntity(entityId: string) {
    if (!entityId || entityId === this.selectedEntityId) return;
    this.selectedEntityId = entityId;
    setActiveEntityId(entityId);
    void this.refreshModules();
  }
}

export const workspace = new WorkspaceState();
