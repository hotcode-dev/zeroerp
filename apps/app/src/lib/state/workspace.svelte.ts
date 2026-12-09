import { apiFetch, getActiveEntityId, setActiveEntityId } from "#lib/api/client.ts";
import { getDictionary, type Locale, type ViewMode } from "#lib/i18n/index.ts";

export interface WorkspaceEntity {
  id: string;
  legalName: string;
  functionalCurrency: string;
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

  t = $derived(getDictionary(this.locale));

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
    this.authenticated = false;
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
