import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

type Pkg = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

function readPkg(...segments: string[]): Pkg {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return JSON.parse(readFileSync(join(REPO_ROOT, ...segments, "package.json"), "utf8")) as Pkg;
}

/**
 * Guard for task zf-hdz-f9c57c59: dependency declarations must match actual usage.
 *
 * Full-tree search (every .ts/.svelte/.js file per package, excluding node_modules
 * and .svelte-kit) found zero source imports for the three declarations removed
 * here, so reintroducing them would re-bloat published installs / workspace
 * installs with unused packages (Ponytail Rung 5: dependency bloat).
 *
 * module-sdk's zod is test-only (sole importer: packages/module-sdk/test/
 * module-sdk.test.ts) and must stay resolvable from devDependencies — the
 * runtime `dependencies` of a published package must not carry it.
 *
 * Every package that actually imports zod declares it in its own dependencies,
 * so removing/moving these cannot break resolution for any consumer.
 */
describe("dependency declarations match actual usage (zf-hdz-f9c57c59)", () => {
  test("packages/runtime does not declare zod (zero zod imports in the package)", () => {
    const pkg = readPkg("packages", "runtime");
    expect(
      pkg.dependencies?.zod,
      "no file in packages/runtime imports zod; @zeroerp/runtime consumers must not install it",
    ).toBeUndefined();
    // Kept adjacent declarations must survive: guards against an over-broad delete.
    expect(pkg.dependencies?.["decimal.js"]).toBeTruthy();
    expect(pkg.dependencies?.["@zeroerp/contracts"]).toBe("workspace:*");
  });

  test("apps/app does not declare @tanstack/svelte-table (zero usages in the app)", () => {
    const pkg = readPkg("apps", "app");
    expect(
      pkg.dependencies?.["@tanstack/svelte-table"],
      "apps/app never imports @tanstack/svelte-table; the private app must not declare it",
    ).toBeUndefined();
    // tw-animate-css is imported in src/app.css and is deliberately out of scope:
    // assert it stays declared so a drive-by delete into siblings fails the suite.
    expect(pkg.dependencies?.["tw-animate-css"]).toBeTruthy();
    expect(pkg.dependencies?.["@zeroerp/contracts"]).toBe("workspace:*");
  });

  test("packages/module-sdk keeps zod as a devDependency only (test-only importer)", () => {
    const pkg = readPkg("packages", "module-sdk");
    expect(
      pkg.dependencies?.zod,
      "published runtime deps must not carry the test-only zod; it belongs in devDependencies",
    ).toBeUndefined();
    expect(
      pkg.devDependencies?.zod,
      "test/module-sdk.test.ts imports zod; devDependencies must keep it resolvable",
    ).toBeTruthy();
    expect(pkg.dependencies?.["@zeroerp/contracts"]).toBe("workspace:*");
  });

  test("packages/connectors does not declare @zeroerp/module-sdk (zero usages in the package)", () => {
    const pkg = readPkg("packages", "connectors");
    expect(
      pkg.dependencies?.["@zeroerp/module-sdk"],
      "no file in packages/connectors imports @zeroerp/module-sdk; the published " +
        "package's runtime deps must not carry it (core declares it itself)",
    ).toBeUndefined();
    // Adjacent declarations must survive: guards against an over-broad delete.
    expect(pkg.dependencies?.["@zeroerp/contracts"]).toBe("workspace:*");
    expect(pkg.dependencies?.["decimal.js"]).toBeTruthy();
    expect(pkg.dependencies?.zod).toBeTruthy();
  });
});
