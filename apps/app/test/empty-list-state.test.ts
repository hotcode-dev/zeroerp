import { readFileSync } from "node:fs";
import { join } from "node:path";
import UsersIcon from "@lucide/svelte/icons/users";
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";

import EmptyListState from "../src/lib/components/EmptyListState.svelte";

const ROUTE_FILES = [
  "contacts",
  "items",
  "ledger",
  "settlements",
  "documents",
  "reports",
  "consolidation",
  "procurement/catalog",
  "procurement/purchase-orders",
  "procurement/rfqs",
  "procurement/requisitions",
  "procurement/receipts",
] as const;

describe("EmptyListState (deduped empty-state list block)", () => {
  afterEach(cleanup);

  function renderBlock(title: string, description: string) {
    const { container } = render(EmptyListState, {
      props: { icon: UsersIcon, title, description },
    });
    return container;
  }

  it("renders the dashed-border shell identical to the inlined blocks", () => {
    const root = renderBlock("No contacts", "Create one first.").querySelector(
      '[data-slot="empty"]',
    );
    expect(root).toBeTruthy();
    expect(root!.className).toContain("border");
    expect(root!.className).toContain("border-dashed");
    expect(root!.className).toContain("py-10");
  });

  it("renders the icon media with the icon variant", () => {
    const container = renderBlock("No contacts", "Create one first.");
    const media = container.querySelector('[data-slot="empty-icon"]');
    expect(media).toBeTruthy();
    expect(media!.className).toContain("bg-muted");
    // the icon component itself renders inside the media slot
    expect(media!.querySelector("svg")).toBeTruthy();
  });

  it("renders the title and description props", () => {
    const container = renderBlock("No RFQs yet", "Create an RFQ directly.");
    expect(container.querySelector('[data-slot="empty-title"]')?.textContent?.trim()).toBe(
      "No RFQs yet",
    );
    expect(container.querySelector('[data-slot="empty-description"]')?.textContent?.trim()).toBe(
      "Create an RFQ directly.",
    );
  });

  it("renders the header wrapper around media, title and description", () => {
    const container = renderBlock("No items", "Add one.");
    const header = container.querySelector('[data-slot="empty-header"]');
    expect(header).toBeTruthy();
    expect(header!.querySelector('[data-slot="empty-icon"]')).toBeTruthy();
    expect(header!.querySelector('[data-slot="empty-title"]')).toBeTruthy();
    expect(header!.querySelector('[data-slot="empty-description"]')).toBeTruthy();
  });
});

describe("route pages use the shared EmptyListState (no copy-paste drift)", () => {
  it.each(ROUTE_FILES)("%s: no inlined empty-state block, uses EmptyListState", (route) => {
    const src = readFileSync(join(process.cwd(), "src/routes", route, "+page.svelte"), "utf8");
    expect(src).not.toContain("border border-dashed py-10");
    expect(src).toContain('import EmptyListState from "$lib/components/EmptyListState.svelte"');
    expect(src).toContain("<EmptyListState ");
    // The `Empty` namespace import must exist iff the file still renders `Empty.*`
    // markup (ledger keeps py-8/py-6 blocks that are out of dedup scope). Svelte 5
    // compiles undeclared template identifiers to bare global refs without error and
    // tsc --noEmit skips .svelte templates, so a missing import is a runtime
    // ReferenceError every gate misses. Guard both directions: used-but-not-imported
    // (crash) and dangling import (dead code).
    const usesEmptyNamespace = /Empty\./.test(src);
    const hasEmptyImport = /import \* as Empty from/.test(src);
    expect(hasEmptyImport).toBe(usesEmptyNamespace);
  });
});
