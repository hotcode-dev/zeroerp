import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspace } from "../src/lib/state/workspace.svelte.ts";
import SidebarHost from "./stubs/sidebar-host.svelte";

vi.mock("#lib/api/client.ts", () => ({
  apiFetch: vi.fn(() => Promise.resolve({ items: [] })),
  signOutClient: vi.fn(),
  getActiveEntityId: vi.fn(() => ""),
  setActiveEntityId: vi.fn(),
}));
vi.mock("#lib/platform/bridge.ts", () => ({ isNativePlatform: () => false }));

// Permissions that light up all four deduped nav sections
// (workspace / directory / accounting / system).
const NAV_PERMISSIONS = [
  "dashboard:read",
  "drafts:read",
  "documents:read",
  "settlements:read",
  "bank:read",
  "contacts:read",
  "items:read",
  "ledger:read",
  "reports:read",
  "entities:manage",
];

// [nav-link slug, href, en label] — one entry per rendered nav item.
const NAV_LINKS: Array<[string, string, string]> = [
  ["nav-link-dashboard", "/", "Close Cockpit"],
  ["nav-link-inbox", "/inbox", "Approval Inbox"],
  ["nav-link-quotations", "/quotations", "Quotations"],
  ["nav-link-documents", "/documents", "Documents"],
  ["nav-link-settlements", "/settlements", "Settlements"],
  ["nav-link-reconciliation", "/reconciliation", "Bank Reconciliation"],
  ["nav-link-assistant", "/assistant", "Assistant"],
  ["nav-link-contacts", "/contacts", "Contacts"],
  ["nav-link-items", "/items", "Items"],
  ["nav-link-ledger", "/ledger", "Ledger"],
  ["nav-link-reports", "/reports", "Reports"],
  ["nav-link-consolidation", "/consolidation", "Group Reports"],
  ["nav-link-settings", "/settings", "Settings"],
];

function badgeFor(testId: string): Element | null {
  return (
    screen.getByTestId(testId).closest("li")?.querySelector('[data-slot="sidebar-menu-badge"]') ??
    null
  );
}

describe("AppSidebar nav items (deduped navItem snippet)", () => {
  beforeEach(() => {
    workspace.reset();
    workspace.orgPermissions = NAV_PERMISSIONS;
    workspace.pendingDraftCount = 3;
  });

  afterEach(() => {
    cleanup();
    workspace.reset();
    vi.restoreAllMocks();
  });

  it("renders every nav link with matching data-testid, href and label", () => {
    render(SidebarHost);
    // Note: the anchor's `id` attribute is overridden at runtime by the
    // MenuButton/Tooltip props spread (pre-existing behavior, unchanged by
    // the dedupe); data-testid is the stable consumer contract.
    for (const [testId, href, label] of NAV_LINKS) {
      const link = screen.getByTestId(testId);
      expect(link.getAttribute("data-testid")).toBe(testId);
      expect(link.getAttribute("href")).toBe(href);
      expect(link.textContent).toContain(label);
    }
  });

  it("renders the draft badge only on the inbox item", () => {
    render(SidebarHost);
    expect(badgeFor("nav-link-inbox")?.textContent).toBe("3");
    expect(document.querySelectorAll('[data-slot="sidebar-menu-badge"]')).toHaveLength(1);
    for (const [testId] of NAV_LINKS) {
      if (testId === "nav-link-inbox") continue;
      expect(badgeFor(testId)).toBeNull();
    }
  });

  it("omits the badge when the draft count is zero or null", () => {
    workspace.pendingDraftCount = 0;
    const { unmount } = render(SidebarHost);
    expect(badgeFor("nav-link-inbox")).toBeNull();
    unmount();

    workspace.pendingDraftCount = null;
    render(SidebarHost);
    expect(badgeFor("nav-link-inbox")).toBeNull();
  });
});
