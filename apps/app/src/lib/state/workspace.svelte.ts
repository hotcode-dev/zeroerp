import type {
  ModuleNavSlot,
  ModuleUiManifest,
  Tier1UiSchema,
  Tier2HtmlJsPage,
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
}

export interface WorkspaceModuleItem {
  moduleId: string;
  version: string;
  kind: "system" | "feature" | "localization" | "connector";
  builtin: boolean;
  enabled: boolean;
  ui?: ModuleUiManifest;
}

class WorkspaceState {
  locale = $state<Locale>("en");
  viewMode = $state<ViewMode>("founder");
  entities = $state<WorkspaceEntity[]>([]);
  selectedEntityId = $state("");
  userEmail = $state("");
  pendingDraftCount = $state<number | null>(null);
  authenticated = $state(false);
  loaded = $state(false);
  upgradeRequired = $state("");
  upgradeTarget = $state<UpgradeTarget | null>(null);
  modules = $state<WorkspaceModuleItem[]>([]);
  modulesLoaded = $state(false);

  t = $derived(getDictionary(this.locale));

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
      const res = await apiFetch<{ items: WorkspaceModuleItem[] }>("/api/v1/modules");
      this.modules = res.items ?? [];
    } catch {
      this.modules = [];
    } finally {
      this.modulesLoaded = true;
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
    user: { email: string };
    locale: Locale;
    defaultView: ViewMode;
    entities: WorkspaceEntity[];
  }) {
    this.userEmail = me.user.email;
    this.locale = me.locale;
    this.viewMode = me.defaultView;
    this.entities = me.entities;
    const stored = getActiveEntityId();
    this.selectedEntityId =
      me.entities.find((e) => e.id === stored)?.id ?? me.entities[0]?.id ?? "";
    if (this.selectedEntityId) {
      setActiveEntityId(this.selectedEntityId);
    }
    this.authenticated = true;
    this.loaded = true;
  }

  reset() {
    this.userEmail = "";
    this.entities = [];
    this.selectedEntityId = "";
    this.pendingDraftCount = null;
    this.modules = [];
    this.modulesLoaded = false;
    this.authenticated = false;
    this.upgradeRequired = "";
    this.upgradeTarget = null;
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
    await apiFetch("/api/v1/auth/preferences", {
      method: "PATCH",
      body: JSON.stringify({ locale: next }),
    }).catch(() => undefined);
  }

  selectEntity(entityId: string) {
    if (!entityId || entityId === this.selectedEntityId) return;
    this.selectedEntityId = entityId;
    setActiveEntityId(entityId);
    window.location.reload();
  }
}

export const workspace = new WorkspaceState();
