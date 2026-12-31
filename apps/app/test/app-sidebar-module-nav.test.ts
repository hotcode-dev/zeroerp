import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setPlatformTestOverride } from "#lib/platform/bridge.ts";
import { type WorkspaceModuleItem, workspace } from "../src/lib/state/workspace.svelte.ts";
import SidebarHost from "./stubs/sidebar-host.svelte";

vi.mock("#lib/api/client.ts", () => ({
  apiFetch: vi.fn(() => Promise.resolve({ items: [] })),
  signOutClient: vi.fn(),
  getActiveEntityId: vi.fn(() => ""),
  setActiveEntityId: vi.fn(),
}));

// One module exercising all three deduped module-nav render sites:
// surface-filtered nav items (erp / employee / both) plus one tier-2 page.
const FIXTURE_MODULE: WorkspaceModuleItem = {
  moduleId: "ext.fixtures",
  version: "1.0.0",
  kind: "feature",
  builtin: false,
  enabled: true,
  ui: {
    navItems: [
      { id: "erp-only", labelEn: "ERP Only", surface: "erp", href: "/m/ext.fixtures/erp-only" },
      {
        id: "emp-only",
        labelEn: "Employee Only",
        surface: "employee",
        href: "/m/ext.fixtures/emp-only",
      },
      {
        id: "both-surface",
        labelEn: "Both Surface",
        labelLocal: "Localized Both",
        surface: "both",
        href: "/m/ext.fixtures/both-surface",
      },
    ],
    tier1Schemas: [],
    tier2Pages: [
      {
        id: "tier2-reports",
        subpath: "tier2-reports",
        labelEn: "Tier2 Reports",
        esmUrl: "/api/v1/m/ext.fixtures/assets/tier2-reports.js",
        integritySha256: "sha256-AAAA",
      },
    ],
  },
};

describe("AppSidebar module nav items (deduped moduleNavItem snippet)", () => {
  beforeEach(() => {
    workspace.reset();
    workspace.locale = "en";
    workspace.modules = [FIXTURE_MODULE];
    __setPlatformTestOverride({ isNative: false });
  });

  afterEach(() => {
    cleanup();
    workspace.reset();
    __setPlatformTestOverride(null);
    vi.restoreAllMocks();
  });

  it("renders ERP and tier-2 module items with stable data-testid, href and label (web)", () => {
    render(SidebarHost);
    // Note: the anchor `id` attribute is overridden at runtime by the
    // MenuButton/Tooltip props spread (pre-existing behavior); data-testid
    // is the stable consumer contract — these are the ids the dedupe must
    // keep byte-identical (nav-erp-mod-… / nav-tier2-mod-…).
    const erp = screen.getByTestId("nav-erp-mod-ext.fixtures-erp-only");
    expect(erp.getAttribute("href")).toBe("/m/ext.fixtures/erp-only");
    expect(erp.textContent).toContain("ERP Only");

    const both = screen.getByTestId("nav-erp-mod-ext.fixtures-both-surface");
    expect(both.getAttribute("href")).toBe("/m/ext.fixtures/both-surface");
    expect(both.textContent).toContain("Both Surface");

    const tier2 = screen.getByTestId("nav-tier2-mod-ext.fixtures-tier2-reports");
    expect(tier2.getAttribute("href")).toBe("/m/ext.fixtures/tier2-reports");
    expect(tier2.textContent).toContain("Tier2 Reports");

    // Each item renders exactly once (each-key stability / no duplication).
    expect(screen.getAllByTestId("nav-erp-mod-ext.fixtures-erp-only")).toHaveLength(1);
    expect(screen.getAllByTestId("nav-erp-mod-ext.fixtures-both-surface")).toHaveLength(1);
    expect(screen.getAllByTestId("nav-tier2-mod-ext.fixtures-tier2-reports")).toHaveLength(1);
  });

  it("renders employee-surface module items under nav-employee-mod when the employee surface is active", () => {
    workspace.setActiveSurface("employee");
    render(SidebarHost);
    const emp = screen.getByTestId("nav-employee-mod-ext.fixtures-emp-only");
    expect(emp.getAttribute("href")).toBe("/m/ext.fixtures/emp-only");
    expect(emp.textContent).toContain("Employee Only");

    const both = screen.getByTestId("nav-employee-mod-ext.fixtures-both-surface");
    expect(both.getAttribute("href")).toBe("/m/ext.fixtures/both-surface");
    expect(both.textContent).toContain("Both Surface");

    // ERP/tier-2 blocks live in the sibling template branch and must not
    // render while the employee surface is active.
    expect(screen.queryAllByTestId(/^nav-erp-mod-/)).toHaveLength(0);
    expect(screen.queryAllByTestId(/^nav-tier2-mod-/)).toHaveLength(0);
  });

  it("prefers labelLocal over labelEn when the locale is not English", () => {
    workspace.locale = "th";
    render(SidebarHost);
    const both = screen.getByTestId("nav-erp-mod-ext.fixtures-both-surface");
    expect(both.textContent).toContain("Localized Both");
    expect(both.textContent).not.toContain("Both Surface");
    // Items without labelLocal keep the English label.
    expect(screen.getByTestId("nav-erp-mod-ext.fixtures-erp-only").textContent).toContain(
      "ERP Only",
    );
  });

  it("omits tier-2 module items on native platforms while keeping ERP module items", () => {
    __setPlatformTestOverride({ isNative: true });
    render(SidebarHost);
    // The {#if !isNativePlatform()} guard around the tier-2 loop is preserved.
    expect(screen.queryAllByTestId(/nav-tier2-mod-/)).toHaveLength(0);
    expect(screen.getByTestId("nav-erp-mod-ext.fixtures-erp-only")).toBeTruthy();
  });
});
