import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePullContext } from "../../packages/connectors/src/pull-context.ts";
import { stripeConnector } from "../../packages/connectors/src/stripe.connector.ts";
import { wiseConnector } from "../../packages/connectors/src/wise.connector.ts";
import { CORE_BUILTIN_MODULES } from "../../packages/core/src/modules/builtin-modules.ts";
import { peopleModule } from "../../packages/core/src/modules/people-module.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const BUILTIN_MODULES_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "modules",
  "builtin-modules.ts",
);
const PEOPLE_MODULE_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "modules",
  "people-module.ts",
);
const PULL_CONTEXT_SOURCE = join(REPO_ROOT, "packages", "connectors", "src", "pull-context.ts");
const WISE_CONNECTOR_SOURCE = join(REPO_ROOT, "packages", "connectors", "src", "wise.connector.ts");
const STRIPE_CONNECTOR_SOURCE = join(
  REPO_ROOT,
  "packages",
  "connectors",
  "src",
  "stripe.connector.ts",
);

// The shared identity block every core builtin module must keep.
const EXPECTED_CORE_MODULE_IDS = [
  "core.parties",
  "core.invoicing",
  "core.expenses",
  "core.settlements",
  "core.procurement",
];

// The single displayName form field rendered by both people-module forms.
const EXPECTED_DISPLAY_NAME_FIELD = {
  name: "displayName",
  labelEn: "Display Name",
  labelLocal: "ชื่อที่แสดง",
  type: "text",
  required: true,
};

// The currency-normalization expression that must live only in pull-context.ts.
const CURRENCY_NEEDLE =
  'typeof input.config.currency === "string" ? input.config.currency.toUpperCase() : "USD"';

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-49dd8f67: three verified duplicate-literal clusters
 * were single-sourced (Ponytail Rung 2):
 *
 * 1. The five ZeroErpModule definitions in builtin-modules.ts repeated the
 *    identical identity block (moduleApiVersion/packageName/version/kind/
 *    builtin); they now spread one file-local CORE_MODULE_BASE (`as const`
 *    preserves the narrow literal types ZeroErpModule requires).
 * 2. The my-profile form and the directory create-form repeated the identical
 *    7-line displayName field object; both now reference one file-local
 *    displayNameField const.
 * 3. Both connectors' pullEvents repeated the identical 5-line
 *    credential/currency preamble; both now destructure one shared
 *    resolvePullContext helper (the connector bodies deliberately diverge
 *    right after the preamble and must NOT be merged).
 *
 * All changes are behavior-preserving: module metadata, form field shapes and
 * positions, and mock-mode pullEvents results are pinned field-level below.
 */
describe("module metadata + displayName field + pullEvents preamble single source (zf-hdz-49dd8f67)", () => {
  test("cluster 1: CORE_MODULE_BASE defined once and spread into all five modules", () => {
    const src = readSource(BUILTIN_MODULES_SOURCE);
    expect(countLiteral(src, "const CORE_MODULE_BASE = {")).toBe(1);
    expect(countLiteral(src, "...CORE_MODULE_BASE")).toBe(5);
    // The inlined per-module duplicates are gone: each identity literal
    // survives exactly once, inside the base const.
    expect(countLiteral(src, 'packageName: "@zeroerp/core"')).toBe(1);
    expect(countLiteral(src, "moduleApiVersion: 1")).toBe(1);
    expect(countLiteral(src, 'version: "0.1.0"')).toBe(1);
    expect(countLiteral(src, 'kind: "system"')).toBe(1);
    expect(countLiteral(src, "builtin: true")).toBe(1);
    // Per-module unique keys survive untouched.
    expect(countLiteral(src, 'id: "core.parties"')).toBe(1);
    expect(countLiteral(src, 'id: "core.procurement"')).toBe(1);
    // The exported list is declared once and untouched.
    expect(countLiteral(src, "CORE_BUILTIN_MODULES")).toBe(1);
  });

  test("cluster 1 runtime: all five modules keep the shared identity block", () => {
    expect(CORE_BUILTIN_MODULES.map((m) => m.id)).toEqual(EXPECTED_CORE_MODULE_IDS);
    for (const m of CORE_BUILTIN_MODULES) {
      expect(m.moduleApiVersion).toBe(1);
      expect(m.packageName).toBe("@zeroerp/core");
      expect(m.version).toBe("0.1.0");
      expect(m.kind).toBe("system");
      expect(m.builtin).toBe(true);
    }
  });

  test("cluster 2: displayNameField defined once and referenced by both forms", () => {
    const src = readSource(PEOPLE_MODULE_SOURCE);
    expect(countLiteral(src, "const displayNameField: Tier1Field = {")).toBe(1);
    // 1 definition + 2 form references.
    expect(countLiteral(src, "displayNameField")).toBe(3);
    // The inlined per-form duplicates are gone.
    expect(countLiteral(src, 'name: "displayName"')).toBe(1);
    expect(countLiteral(src, 'labelLocal: "ชื่อที่แสดง"')).toBe(1);
  });

  test("cluster 2 runtime: both forms render the single field at the same position", () => {
    const screens = new Map((peopleModule.ui?.tier1Schemas ?? []).map((s) => [s.id, s]));
    const myProfile = screens.get("my-profile");
    const directory = screens.get("directory");

    const form = myProfile?.blocks.find((b) => b.type === "form") as
      | { fields: Array<Record<string, unknown>> }
      | undefined;
    expect(form?.fields).toContainEqual(EXPECTED_DISPLAY_NAME_FIELD);
    // Position pin: 4th field, after the three read-only employment fields.
    expect(form?.fields.findIndex((f) => f.name === "displayName")).toBe(3);

    const table = (directory?.blocks ?? []).find((b) => b.type === "table") as
      | { createForm?: { fields: Array<Record<string, unknown>> } }
      | undefined;
    expect(table?.createForm?.fields).toContainEqual(EXPECTED_DISPLAY_NAME_FIELD);
    // Position pin: 3rd field, after userId + employeeCode.
    expect(table?.createForm?.fields.findIndex((f) => f.name === "displayName")).toBe(2);
  });

  test("cluster 3: resolvePullContext owns the preamble; connectors destructure it", () => {
    const helper = readSource(PULL_CONTEXT_SOURCE);
    expect(countLiteral(helper, "export function resolvePullContext(")).toBe(1);
    expect(countLiteral(helper, CURRENCY_NEEDLE)).toBe(1);
    expect(countLiteral(helper, "input.config.mode")).toBe(1);
    expect(countLiteral(helper, "input.secrets.apiKey")).toBe(1);

    for (const src of [readSource(WISE_CONNECTOR_SOURCE), readSource(STRIPE_CONNECTOR_SOURCE)]) {
      // Exactly one destructuring call site per connector; the inlined
      // preamble must not reappear.
      expect(
        countLiteral(src, "const { mode, apiKey, currency } = resolvePullContext(input);"),
      ).toBe(1);
      expect(countLiteral(src, CURRENCY_NEEDLE)).toBe(0);
      expect(countLiteral(src, "input.config.mode")).toBe(0);
      expect(countLiteral(src, "input.secrets.apiKey")).toBe(0);
    }
  });

  test("cluster 3 runtime: resolvePullContext normalizes currency, passes mode/apiKey through", () => {
    const live = resolvePullContext({
      config: { mode: "live", currency: "eur" },
      secrets: { apiKey: "sk-test" },
    });
    expect(live.mode).toBe("live");
    expect(live.apiKey).toBe("sk-test");
    expect(live.currency).toBe("EUR");

    const fallback = resolvePullContext({ config: {}, secrets: {} });
    expect(fallback.currency).toBe("USD");
    expect(fallback.apiKey).toBeUndefined();
    expect(fallback.mode).toBeUndefined();
  });

  test("cluster 3 runtime: mock-mode pullEvents keep default USD currency and event shapes", async () => {
    const wiseRes = await wiseConnector.pullEvents!({ config: {}, secrets: {}, cursor: {} });
    expect(wiseRes.events).toHaveLength(2);
    expect(wiseRes.events[0]?.currency).toBe("USD");
    expect(wiseRes.events[0]?.externalEventId).toBe("wise_mock_001_usd");
    expect(wiseRes.hasMore).toBe(false);

    const stripeRes = await stripeConnector.pullEvents!({ config: {}, secrets: {}, cursor: {} });
    expect(stripeRes.events).toHaveLength(2);
    expect(stripeRes.events[0]?.currency).toBe("USD");
    expect(stripeRes.events[0]?.externalEventId).toBe("txn_mock_stripe_001_usd");
    expect(stripeRes.hasMore).toBe(false);
  });
});
