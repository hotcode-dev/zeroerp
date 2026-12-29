import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const MCP_SETUP_CARD = join(
  REPO_ROOT,
  "apps",
  "app",
  "src",
  "lib",
  "components",
  "McpSetupCard.svelte",
);

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-2145f94c: the 5 structurally identical copy-button
 * blocks in the client tabs (claude, codex-cli, codex-toml, antigravity, json)
 * were collapsed onto the file-local `copyButton` Svelte snippet
 * (Ponytail Rung 2: code reuse).
 *
 * Re-inlining any of the 5 blocks would re-diverge the copy-button pattern
 * (icon/label flip, absolute positioning, clipboard call) across tabs; the
 * snippet must stay the single definition and every tab must keep rendering
 * it with its own key/command pair.
 *
 * The endpoint and npx buttons are deliberate variants (shrink-0 layout,
 * settings.copyCommand label) and are out of dedup scope — asserted here so a
 * drive-by edit that sweeps them into the snippet fails.
 */
describe("McpSetupCard copyButton snippet single source of truth (zf-hdz-2145f94c)", () => {
  test("copyButton snippet is defined exactly once with the shared pattern", () => {
    const src = readSource(MCP_SETUP_CARD);
    expect(countLiteral(src, "{#snippet copyButton(")).toBe(1);
    // The snippet body must keep encapsulating the full pattern.
    expect(src).toContain('class="absolute top-2.5 right-2.5"');
    expect(src).toContain("onclick={() => copySnippet(key, command)}");
    expect(src).toContain("{#if copiedKey === key}");
    expect(src).toContain('<CheckIcon data-icon="inline-start" />');
    expect(src).toContain("{workspace.t.common.copied}");
    expect(src).toContain('<CopyIcon data-icon="inline-start" />');
    expect(src).toContain("{workspace.t.common.copy}");
  });

  test("all 5 client tabs render the snippet with their key/command pair", () => {
    const src = readSource(MCP_SETUP_CARD);
    expect(countLiteral(src, "{@render copyButton(")).toBe(5);
    expect(src).toContain('{@render copyButton("claude", claudeCommand)}');
    expect(src).toContain('{@render copyButton("codex-cli", codexCommand)}');
    expect(src).toContain('{@render copyButton("codex-toml", codexToml)}');
    expect(src).toContain('{@render copyButton("antigravity", antigravityCommand)}');
    expect(src).toContain('{@render copyButton("json", genericJson)}');
  });

  test("the 5 inlined duplicate blocks are gone and do not come back", () => {
    const src = readSource(MCP_SETUP_CARD);
    // Removed content is absent: each tab-specific {#if copiedKey === "KEY"}
    // inline block was deleted; re-adding any would re-diverge the pattern.
    for (const key of ["claude", "codex-cli", "codex-toml", "antigravity", "json"]) {
      expect(src, `do not reintroduce the inlined block for ${key}`).not.toContain(
        `{#if copiedKey === "${key}"}`,
      );
    }
    // Only the two out-of-scope variants may keep a quoted-key {#if}:
    // endpoint and npx.
    expect(countLiteral(src, '{#if copiedKey === "')).toBe(2);
  });

  test("out-of-scope endpoint/npx variant buttons stay untouched", () => {
    const src = readSource(MCP_SETUP_CARD);
    // Endpoint bar: shrink-0 layout (not absolute) + common.copy label.
    expect(src).toContain('class="shrink-0"');
    expect(src).toContain('copySnippet("endpoint", mcpUrl)');
    // Quick-install bar: settings.copyCommand label variant.
    expect(src).toContain('copySnippet("npx", npxCommand)');
    expect(src).toContain("{workspace.t.settings.copyCommand}");
    expect(countLiteral(src, "{workspace.t.settings.copyCommand}")).toBe(1);
  });
});
