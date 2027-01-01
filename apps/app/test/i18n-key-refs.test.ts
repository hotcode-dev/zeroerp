import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { en } from "../src/lib/i18n/en.ts";
import { th } from "../src/lib/i18n/th.ts";

// Source guard for i18n key references inside .svelte templates. Plain `tsc`
// does not type-check .svelte files, so a `workspace.t.<ns>.<key>` reference to
// a nonexistent dictionary key (e.g. the `toasts.saveFailed` fallback used by
// the reconciliation connector create/delete error toasts, which resolved to
// `undefined` and rendered an empty toast) is invisible to typecheck/lint/build
// and only surfaces at runtime. This test statically resolves every such
// reference against the `en` dictionary so the class of bug fails CI.

/** Recursively collect .svelte source files (Dirent-based; no stat races). */
function collectSvelteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSvelteFiles(full));
    } else if (entry.name.endsWith(".svelte")) {
      out.push(full);
    }
  }
  return out;
}

const WORKSPACE_T_REF_RE = /workspace\.t\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/g;

describe("workspace.t.* references in .svelte templates", () => {
  test("every static i18n key reference resolves to a non-empty string in en", () => {
    // Same convention as the fiscal-today source guard: vitest runs with
    // cwd = apps/app.
    const srcDir = join(process.cwd(), "src");
    const dict = en as unknown as Record<string, Record<string, unknown>>;
    const violations: string[] = [];
    for (const file of collectSvelteFiles(srcDir)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(WORKSPACE_T_REF_RE)) {
        // Regex guarantees both capture groups; assertions match the
        // conformance-test convention (m[1]!) under noUncheckedIndexedAccess.
        const ns = match[1]!;
        const key = match[2]!;
        const value = dict[ns]?.[key];
        if (typeof value !== "string" || value.length === 0) {
          violations.push(`${file}: workspace.t.${ns}.${key} -> ${String(value)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("toasts.saveFailed (reconciliation connector error fallback)", () => {
  test("exists as a non-empty string in both en and th", () => {
    expect(typeof en.toasts.saveFailed).toBe("string");
    expect(en.toasts.saveFailed.length).toBeGreaterThan(0);
    expect(typeof th.toasts.saveFailed).toBe("string");
    expect(th.toasts.saveFailed.length).toBeGreaterThan(0);
  });
});
