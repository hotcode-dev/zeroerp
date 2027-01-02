import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyWithFeedback } from "../src/lib/clipboard.ts";

const { toastSuccessMock, toastErrorMock } = vi.hoisted(() => ({
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("svelte-sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

vi.mock("#lib/state/workspace.svelte.ts", () => ({
  workspace: { t: { common: { copyFailed: "COPY_FAILED" } } },
}));

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("copyWithFeedback (shared copy→toast→2s-reset helper)", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes the text, sets the copied flag true, and toasts the success message", async () => {
    const setCopied = vi.fn();

    await copyWithFeedback("digest-abc", "Copied digest.", setCopied);

    expect(writeText).toHaveBeenCalledWith("digest-abc");
    expect(setCopied).toHaveBeenNthCalledWith(1, true);
    expect(toastSuccessMock).toHaveBeenCalledWith("Copied digest.");
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("resets the copied flag at exactly 2000ms — not before", async () => {
    vi.useFakeTimers();
    const setCopied = vi.fn();

    await copyWithFeedback("tok", "Copied.", setCopied);
    expect(setCopied).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1999);
    expect(setCopied).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(setCopied).toHaveBeenCalledTimes(2);
    expect(setCopied).toHaveBeenNthCalledWith(2, false);
  });

  it("toasts the generic copyFailed error and leaves the flag untouched when the write fails", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const setCopied = vi.fn();

    await copyWithFeedback("tok", "Copied.", setCopied);

    expect(toastErrorMock).toHaveBeenCalledWith("COPY_FAILED");
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(setCopied).not.toHaveBeenCalled();
  });
});

// Deletion-only dedupe guards (Ponytail Rung 2): the 4 inline copy→toast→
// 2s-reset blocks were collapsed onto the shared helper above. These pin the
// file state so the duplicate blocks cannot silently re-enter, the guards stay
// in the components, and the two explicitly out-of-scope copy functions
// (McpSetupCard.copyWithKeyedFlag-style copySnippet, TeamRolesSettings
// copyLink — different shapes: keyed flag / toast.info fallback) stay as-is.
describe("clipboard copy-feedback dedupe (single-source guards)", () => {
  it("helper owns the write, success toast and 2s reset with the shared failure copy", () => {
    const helper = src("../src/lib/clipboard.ts");
    expect(helper).toContain("await navigator.clipboard.writeText(text);");
    expect(helper).toContain("toast.success(successMessage);");
    expect(helper).toContain("setTimeout(() => setCopied(false), 2000);");
    expect(helper).toContain("toast.error(workspace.t.common.copyFailed);");
  });

  it.each([
    ["../src/routes/consolidation/+page.svelte", "if (!tb?.sha256Digest) return;"],
    ["../src/routes/reports/+page.svelte", "if (!tbDigest) return;"],
    ["../src/lib/components/SettingsSystemTabs.svelte", "if (!mintedToken) return;"],
    ["../src/routes/settings/+page.svelte", "if (!pairingToken) return;"],
  ])("%s delegates to copyWithFeedback and keeps its guard", (rel, guard) => {
    const body = src(rel);
    expect(body).toContain("copyWithFeedback(");
    expect(body).not.toContain("navigator.clipboard.writeText");
    expect(body).toContain(guard);
  });

  it("out-of-scope McpSetupCard.copySnippet keeps its keyed-flag + toast.info shape", () => {
    const body = src("../src/lib/components/McpSetupCard.svelte");
    expect(body).toContain("async function copySnippet(id: string, text: string)");
    expect(body).toContain("await navigator.clipboard.writeText(text);");
    expect(body).toContain("toast.info(text);");
    expect(body).not.toContain("copyWithFeedback");
  });

  it("out-of-scope TeamRolesSettings.copyLink keeps its no-flag + toast.info shape", () => {
    const body = src("../src/lib/components/TeamRolesSettings.svelte");
    expect(body).toContain("async function copyLink(url: string)");
    expect(body).toContain("await navigator.clipboard.writeText(url);");
    expect(body).toContain("toast.info(url);");
    expect(body).not.toContain("copyWithFeedback");
  });
});
