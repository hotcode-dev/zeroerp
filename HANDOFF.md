# HANDOFF — Phase 2A (Global Launch, Plugin Ecosystem, Connectors & Thai E-Filing)

*   **Branch:** `feat/phase-2a-plugins-global`
*   **Base:** `main` @ `06314d18` (module system restored)
*   **Spec (EGM-reviewed, source of truth):** [docs/designs/zeroerp_v2a_global_launch_and_plugins.md](docs/designs/zeroerp_v2a_global_launch_and_plugins.md)
*   **Status:** Work in progress — **not typechecked as a whole**, do not merge yet.

---

## 1. What's Done

### Spec
*   Phase 2A design spec written and audited by a 5-reviewer EGM panel (design, codebase-details, implementation-readiness, zoom-out, structural). All P0/P1/P2 findings were folded back into the spec.
*   The spec was later extended with plugin **CLI commands**, **read-only MCP storage**, and **agent skills**.

### Milestone 2A.1 — Plugin SDK & Tier-1 UI (code complete, partially verified)
*   `packages/contracts/src/ui-schema.ts`: browser-safe Zod `Tier1UiSchema` (`summary_cards`, `table` + `createForm` / `deleteAction`), `Tier1RelativePathSchema`, `ModuleNavSlotSchema`, `ModuleUiManifestSchema`, and `rbacRoleSatisfies`. Re-exported from the `@zeroerp/contracts` root.
*   `packages/contracts/src/module.ts`: replaced the placeholder Tier-1/nav types and added:
    *   `ReadOnlyModuleStoragePort`
    *   `McpToolRegistrationContext.storage?`
    *   `ModuleCliCommand` / `ModuleCliContext` / `registerCliCommands?()`
    *   `ModuleSkillDefinition` / `skills?`
*   **New package `packages/plugin-sdk`:** `defineModule`, `defineTier1Screen`, `createModuleRouter` (`:param` routing + server-side `minRole` → `403`), `jsonResponse`, `InMemoryModuleStorage`, and `createPluginTestHarness` (routes, MCP tools, CLI commands). Tests: `test/plugin-sdk.test.ts` ✅.
*   **Dogfood module `packages/core/src/modules/budgets-module.ts` (`ext.budgets`):** routes `/summary`, `/records` (GET/POST), `/records/:id` (DELETE); Tier-1 screen `budgets`; MCP tool `list_budgets`; CLI command `list`; skill `budgets-tracking`. Registered in `apps/api/src/index.ts` and in the CLI.
*   `packages/runtime/src/module-registry.ts`:
    *   `listOrgModules(db, orgId, role)` now returns role-filtered `ui` for enabled modules.
    *   Added `createReadOnlyStorage(...)` and `listEnabledSkills(...)`.
*   `apps/api/src/routes/modules.ts`: rewritten with OpenAPI `createRoute` (GET list + PATCH). The GET response includes `ui`.
*   `apps/api/src/app.ts` (`POST /mcp`): passes scoped read-only `storage` to module MCP tools and adds a `list_module_skills` tool when enabled modules declare skills.
*   `apps/cli/src/index.ts`:
    *   `zeroerp mcp` now loads MCP tools from **all enabled modules**, matching `POST /mcp`.
    *   New `zeroerp m <moduleId> <command> --orgId --entityId [--argsJson] [--json]` command.
*   **SPA:**
    *   `workspace.svelte.ts`: added `modules`, `moduleNavItems`, `findTier1Screen`, and `refreshModules`.
    *   `+layout.svelte`: calls `refreshModules` on load and handles the `/modules/*` breadcrumb.
    *   `AppSidebar.svelte`: new "Extensions" group.
    *   New `Tier1ScreenRenderer.svelte` with loading, empty, error, and entity-switch states, a create dialog, and delete. It uses no `{@html}`.
    *   New `tier1-path.ts` (path confinement plus `encodeURIComponent` on `:id`), new route `routes/modules/[moduleId]/[screenId]/+page.svelte`, and i18n `nav.extensions` (EN/TH).
    *   Tests: `apps/app/test/tier1-renderer.test.ts` ✅.
*   **Tooling:**
    *   `.dependency-cruiser.cjs` adds `plugin-sdk-only-contracts`, lets core import `plugin-sdk`, and adds `ui-schema.ts` to `contracts-root-no-server-imports`.
    *   Root `package.json` test script now includes `packages/plugin-sdk`.
*   **Agent skill:** `.agents/skills/zeroerp-plugin/SKILL.md` documents how to author a plugin.

**Verified on the last run (before the final edits):** `bun test packages/contracts packages/plugin-sdk packages/core/test` ✅, `bun run test:app` (24/24) ✅, `bun run lint:deps` ✅.

### Milestone 2A.2 — pack-global & migration 0006 (IN PROGRESS)
*   ✅ `packages/db/migrations/0006_phase2a_global_and_connectors.sql`, **applied locally**, and `db.d.ts` regenerated:
    *   widens the `tax_regime` CHECKs to include `sales_tax`
    *   adds `sales_tax_output` to the `tax_type` CHECK
    *   widens `bank_statement_imports.source_format` to `csv|ofx|camt053|connector`
    *   makes `imported_by_user_id` nullable for connector batches
    *   adds the `ops.connector_connections` table (FORCE RLS, `p_mcp_entity`, composite FKs)
    *   adds the `SECURITY DEFINER` function `ops.resolve_connector_connection`
*   ✅ Contracts:
    *   `TaxRegime` now includes `'sales_tax'`.
    *   `TaxContextLine.explicitTaxRate?` added.
    *   `ComputedTaxLine.taxType` now includes `'sales_tax_output'`.
    *   Added `StatutoryFilingMeta`, `StatutoryTextExport`, and optional `StatutoryReportDefinition.formatText`.
    *   New shared `packages/contracts/src/csv.ts` (`csvCell`, `buildCsv`), re-exported from `/server`.
*   🟡 `packages/pack-global/` contains:
    *   `package.json`, `tsconfig.json`
    *   `src/coa.ts` (22 `SystemAccountRole`s)
    *   `src/formatters.ts`
    *   `src/tax-calculator.ts` (pure and synchronous; `sales_tax` outbound only, purchase sales tax non-recoverable)
    *   `src/reports.ts` (`global_tax_summary`, `amendments`)

---

## 2. What's NOT Done / Known Gaps (pick up here)

### Must fix first
1.  **Run `bun install && bun run typecheck`.** The full workspace has not been typechecked since 2A.1/2A.2 began. Likely breakages:
    *   **`TaxRegime` gained `'sales_tax'`:** exhaustive `switch`/`Record<TaxRegime, …>` usages in `pack-th`, runtime, API, and the SPA may now fail.
    *   **`ComputedTaxLine.taxType` gained `'sales_tax_output'`:** check `pack-th` posting rules and `posting.orchestrator.ts`.
    *   **`ModuleNavSlot.href`:** now validated by `Tier1RelativePathSchema`, and `ModuleNavSlot` / `Tier1UiSchema` are now Zod-inferred types from `ui-schema.ts`. Check any existing module `ui` declarations, including `pack-th` and `builtin-modules.ts`.
    *   **`apps/api/src/routes/modules.ts`:** rewritten with `app.openapi` plus `app.use(path, requireHuman(...))`. Verify that the middleware path scoping and response-typing compile, and that `apps/api/test/api-e2e.test.ts` module tests still pass.
    *   **`apps/app/src/lib/state/workspace.svelte.ts`:** imports types from `@zeroerp/contracts` (browser-safe root). Confirm `apps/app` has `@zeroerp/contracts` in its dependencies and that `lint:deps` stays green.
    *   **`Tier1ScreenRenderer.svelte`:** assumes the `$lib/components/ui/{dialog,skeleton,textarea,table,label,input,card,badge}` shadcn components exist. Add any missing ones via `shadcn-svelte`.
2.  **Finish `packages/pack-global`.** Still missing:
    *   `src/posting-rules.ts`: must handle all 12 `OpsEventType`s. Reference: `packages/pack-th/src/posting-rules.ts`.
    *   `src/index.ts`: exports `globalLocalizationPack` (`id: "pack.global"`, `countryCode: "XX"`, `kind: "localization"`, `packApiVersion: 1`, `requires` the core built-ins, same shape as `pack-th`'s `index.ts`).
    *   `test/pack-global.test.ts`
3.  **Wire the rest of 2A.2** (see spec §3 and the Implementation Plan):
    *   `packages/ledger/src/accounts.service.ts` `seedCoa`: keep `VAT_OUTPUT` active when the regime is `sales_tax` (currently a boolean `isVatRegistered` drives `inactiveInNonVat`).
    *   `packages/runtime/src/posting.orchestrator.ts`: pass `explicitTaxRate` (from `line.ext?.taxRate`) into `TaxContextLine`. Do not consume Thai tax-invoice sequences for `sales_tax_output`.
    *   `apps/api/src/routes/entities.ts`: add `initialTaxRegime` on create, and activate `VAT_OUTPUT` on a `sales_tax` cutover.
    *   `apps/api/src/routes/reports.ts`: add `GET /api/v1/reports/statutory` (pack report discovery).
    *   `apps/app/src/routes/reports/+page.svelte`: render dynamically from that endpoint (it currently hardcodes the Thai report IDs).
    *   Register `globalLocalizationPack` in `apps/api/src/index.ts`, `apps/api/src/worker.ts`, and the CLI.
    *   Add `packages/pack-global` to the root `package.json` test script and devDependencies, and to `scripts/check-financial-math.ts` `TARGET_GLOBS`.
    *   Add a `.dependency-cruiser.cjs` rule `pack-global-only-contracts`.
    *   Extend `tests/conformance/dual-pack-conformance.test.ts` to run against `pack.global`.
    *   Add RLS tests for `ops.connector_connections` in `packages/db/test/rls-and-immutability.test.ts`.
    *   Optionally refactor `pack-th/reports.ts` and `runtime/cpa-pack.service.ts` to use the shared `csv.ts`.

### Remaining milestones (fully specified in the spec)
*   **2A.3:** `@zeroerp/connectors` (Stripe webhook + pull, Wise pull, mock mode), `ConnectorSyncService` under `zeroerp_app` with `pg_advisory_xact_lock`, `apps/api/src/routes/connectors.ts`, the `/api/v1/webhooks/connectors/:connectorId/:connectionId` webhook route, and `statement-parser-xml.ts` (`fast-xml-parser`, OFX v1/v2 + camt.053, rejects XXE).
*   **2A.4:** `formatText` RD Prep for `pnd54`/`pp36` in `pack-th`, `counterpartyCountry` projection, `format=txt`, and `06-rd-prep/` in the CPA pack.

---

## 3. Verification Commands

```bash
bun install
bun run db:migrate && bun run db:codegen && bun run test:db
bun run test
bun run test:app
bun run lint && bun run lint:deps && bun run typecheck
bun run openapi:generate   # after API route changes
```

## 4. Notes
*   The local DB already has `0006` applied. On a fresh DB, run `bun run db:migrate`.
*   `.agents/skills/ui/` was already untracked before this work and is intentionally **not** committed. Only `.agents/skills/zeroerp-plugin/` is.
