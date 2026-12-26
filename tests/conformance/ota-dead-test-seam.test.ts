import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const OTA_SOURCE = join(REPO_ROOT, "apps", "app", "src", "lib", "platform", "ota.ts");
const MOBILE_CLIENT_TEST = join(REPO_ROOT, "apps", "app", "test", "mobile-client.test.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

/**
 * Guard for task zf-hdz-a99a1490: the dead `__markFatalBootErrorForTest` test
 * seam must stay removed from apps/app/src/lib/platform/ota.ts.
 *
 * Full-tree literal-name grep found zero references repo-wide (the only match
 * was its own declaration), and @zeroerp/app is a private package, so the
 * export was never public API. Reintroducing it would re-add dead code
 * (Ponytail Rung 1: YAGNI).
 *
 * The sibling seam `__resetOtaStateForTest` is live (imported and called by
 * apps/app/test/mobile-client.test.ts) and the production boot-error flow
 * (fatalBootError written by the sentinel handlers, read by markBundleReady)
 * must survive untouched — asserted here so an over-broad delete fails.
 */
describe("OTA dead test seam stays removed (zf-hdz-a99a1490)", () => {
  test("ota.ts does not declare __markFatalBootErrorForTest (zero references repo-wide)", () => {
    const src = readSource(OTA_SOURCE);
    expect(src, "the uncalled test seam was verified dead; do not reintroduce it").not.toContain(
      "__markFatalBootErrorForTest",
    );
  });

  test("ota.ts keeps the live sibling seam and the production boot-error flow", () => {
    const src = readSource(OTA_SOURCE);
    // Kept adjacent structure: guards against an over-broad delete.
    expect(src).toContain("export function __resetOtaStateForTest(): void {");
    expect(src).toContain("let fatalBootError = false;");
    // Production writers/readers of fatalBootError must survive: exactly the
    // two sentinel handlers write it, markBundleReady reads it.
    expect((src.match(/fatalBootError = true;/g) ?? []).length).toBe(2);
    expect(src).toContain("if (!isNativePlatform() || fatalBootError) return false;");
  });

  test("mobile-client.test.ts still uses the live __resetOtaStateForTest seam", () => {
    const src = readSource(MOBILE_CLIENT_TEST);
    // Out-of-scope file untouched: the live consumer of the sibling seam
    // (one import + one call site) must keep working after the deletion.
    expect((src.match(/__resetOtaStateForTest/g) ?? []).length).toBe(2);
  });
});
