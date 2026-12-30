import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";

import TableRowsSkeleton from "../src/lib/components/TableRowsSkeleton.svelte";

// Pages that inlined the 2-row skeleton block before the dedupe.
const TWO_ROW_ROUTES = [
  "items",
  "settlements",
  "procurement/catalog",
  "procurement/purchase-orders",
  "procurement/receipts",
  "procurement/requisitions",
] as const;
// Pages that inlined the 3-row variant (same wrapper, one extra row).
const THREE_ROW_ROUTES = ["contacts", "documents"] as const;

describe("TableRowsSkeleton (deduped table loading skeleton)", () => {
  afterEach(cleanup);

  function skeletonRows(props: { rows?: number }) {
    const { container } = render(TableRowsSkeleton, { props });
    return {
      container,
      rows: [...container.querySelectorAll('[data-slot="skeleton"]')],
    };
  }

  it("renders 2 full-width h-10 rows inside the flex gap-2.5 wrapper by default", () => {
    const { rows } = skeletonRows({});
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.className).toContain("h-10");
      expect(row.className).toContain("w-full");
      expect(row.className).toContain("bg-muted");
    }
    // All rows sit in the one wrapper div with the byte-identical classes.
    const wrappers = new Set(rows.map((row) => row.parentElement));
    expect(wrappers.size).toBe(1);
    const wrapper = rows[0]!.parentElement!;
    expect(wrapper.className).toContain("flex");
    expect(wrapper.className).toContain("flex-col");
    expect(wrapper.className).toContain("gap-2.5");
  });

  it("renders rows={3} for the contacts/documents variant", () => {
    const { rows } = skeletonRows({ rows: 3 });
    expect(rows).toHaveLength(3);
  });

  it("renders a single row for rows={1}", () => {
    const { rows } = skeletonRows({ rows: 1 });
    expect(rows).toHaveLength(1);
  });

  it("renders no rows for rows={0}", () => {
    const { rows } = skeletonRows({ rows: 0 });
    expect(rows).toHaveLength(0);
  });
});

describe("route pages use the shared TableRowsSkeleton (no copy-paste drift)", () => {
  function pageSrc(route: string) {
    return readFileSync(join(process.cwd(), "src/routes", route, "+page.svelte"), "utf8");
  }

  it.each(TWO_ROW_ROUTES)("%s: 2-row block deduped, default rows kept", (route) => {
    const src = pageSrc(route);
    expect(src).not.toContain("flex flex-col gap-2.5");
    expect(src).toContain(
      'import TableRowsSkeleton from "$lib/components/TableRowsSkeleton.svelte"',
    );
    expect(src).toContain("<TableRowsSkeleton />");
    expect(src).not.toContain("<TableRowsSkeleton rows");
  });

  it.each(THREE_ROW_ROUTES)("%s: 3-row block deduped onto rows={3}", (route) => {
    const src = pageSrc(route);
    expect(src).not.toContain("flex flex-col gap-2.5");
    expect(src).toContain(
      'import TableRowsSkeleton from "$lib/components/TableRowsSkeleton.svelte"',
    );
    expect(src).toContain("<TableRowsSkeleton rows={3} />");
  });

  it.each([...TWO_ROW_ROUTES, ...THREE_ROW_ROUTES])(
    "%s: Skeleton import matches Skeleton usage (no dangling import, no missing import)",
    (route) => {
      const src = pageSrc(route);
      // Svelte 5 compiles undeclared template identifiers to bare global refs
      // without error and tsc --noEmit skips .svelte templates, so a missing
      // import is a runtime ReferenceError every gate misses. Guard both
      // directions: used-but-not-imported (crash) and dangling import (dead
      // code the biome gate cannot see because it excludes *.svelte).
      const usesSkeleton = /<Skeleton[\s/>]/.test(src);
      const hasSkeletonImport = /import \{ Skeleton \}/.test(src);
      expect(hasSkeletonImport).toBe(usesSkeleton);
    },
  );
});
