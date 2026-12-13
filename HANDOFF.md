# HANDOFF — Phase 2A (Global Launch, Plugin Ecosystem, Connectors & Thai E-Filing)

*   **Branch:** `feat/phase-2a-plugins-global`
*   **Base:** `main` @ `06314d18` (module system restored)
*   **Spec (EGM-reviewed, source of truth):** [docs/designs/zeroerp_v2a_global_launch_and_plugins.md](docs/designs/zeroerp_v2a_global_launch_and_plugins.md)
*   **Status:** **All 4 milestones (2A.1–2A.4) complete and verified** — migrations, DB RLS tests, full workspace test suite, SPA tests, OpenAPI codegen, lint, depcruise, typecheck, and production build are all green.

---

## 1. Completed Milestones

### Spec
*   Phase 2A design spec written and audited by a 5-reviewer EGM panel (design, codebase-details, implementation-readiness, zoom-out, structural). All P0/P1/P2 findings folded back into the spec.

### Milestone 2A.1 — Plugin SDK & Tier-1 UI ✅
*   `packages/contracts/src/ui-schema.ts`: browser-safe Zod `Tier1UiSchema` (`summary_cards`, `table` + `createForm` / `deleteAction`), `Tier1RelativePathSchema`, `ModuleNavSlotSchema`, `ModuleUiManifestSchema`, and `rbacRoleSatisfies`.
*   `packages/contracts/src/module.ts`: `ReadOnlyModuleStoragePort`, `McpToolRegistrationContext.storage?`, `ModuleCliCommand`, `ModuleCliContext`, `ModuleSkillDefinition`.
*   `packages/plugin-sdk`: `defineModule`, `defineTier1Screen`, `createModuleRouter` (`:param` + server-side `minRole` → `403`), `jsonResponse`, `InMemoryModuleStorage`, `createPluginTestHarness`.
*   `packages/core/src/modules/budgets-module.ts` (`ext.budgets`): routes, Tier-1 screen, MCP tool, CLI command, skill.
*   `apps/api`, `apps/cli`, `apps/app`: module `ui` manifest on `GET /api/v1/modules`, enabled-module MCP parity, `zeroerp m <moduleId> <command>`, Extensions sidebar, `Tier1ScreenRenderer.svelte` (plus `ui/textarea` component), `tier1-path.ts`.
*   Agent skills: `.agents/skills/zeroerp-plugin/SKILL.md`, `.agents/skills/ui/SKILL.md`.

### Milestone 2A.2 — `@zeroerp/pack-global` & Migration `0006` ✅
*   `packages/db/migrations/0006_phase2a_global_and_connectors.sql` (applied locally, `db.d.ts` regenerated) + RLS & `ops.resolve_connector_connection` test in `packages/db/test/rls-and-immutability.test.ts`.
*   `packages/contracts/src/csv.ts`: shared formula-safe `csvCell` / `buildCsv` re-exported from `@zeroerp/contracts/server`.
*   `packages/pack-global`: complete 22-role IFRS/GAAP CoA (`src/coa.ts`), pure synchronous `computeGlobalDocumentTaxes` / `computeGlobalSettlementDeductions` (`src/tax-calculator.ts`), complete 12-event `buildGlobalPostingPlan` (`src/posting-rules.ts`), formatters, `GLOBAL_STATUTORY_REPORTS` (`global_tax_summary`, `amendments`), `globalLocalizationPack` (`src/index.ts`), and unit tests (`test/pack-global.test.ts`).
*   Wiring:
    *   `packages/ledger/src/accounts.service.ts`: `seedCoa` keeps `VAT_OUTPUT` active for `sales_tax`.
    *   `packages/runtime/src/posting.orchestrator.ts`: passes `explicitTaxRate` into `computeDocumentTaxes` and skips Thai Tax Invoice sequence on `sales_tax_output`.
    *   `apps/api/src/routes/entities.ts`: `initialTaxRegime` on create and `VAT_OUTPUT` activation on `sales_tax` cutover.
    *   `apps/api/src/routes/reports.ts`: OpenAPI `GET /api/v1/reports/statutory` discovery endpoint.
    *   `apps/app/src/routes/reports/+page.svelte`: dynamic statutory report list with `.xlsx`, `.csv`, and `RD Prep .txt` buttons.
    *   Registered `globalLocalizationPack` in `apps/api/src/index.ts`, `apps/api/src/worker.ts`, and `apps/cli/src/index.ts`.
    *   Extended `tests/conformance/dual-pack-conformance.test.ts` to run against `pack.global`, plus `.dependency-cruiser.cjs` and `scripts/check-financial-math.ts`.

### Milestone 2A.3 — `@zeroerp/connectors`, Stripe/Wise & OFX / `camt.053` Parsers ✅
*   `packages/contracts/src/module.ts`: `ExternalConnector` and `NormalizedConnectorEvent`.
*   `packages/connectors`: `stripeConnector` (HMAC-SHA256 webhook with 5-min replay tolerance, ISO-4217 minor-unit map, cursor pull-sync, deterministic mock mode), `wiseConnector` (cursor pull-sync, deterministic mock mode), `secret-resolver.ts` (`ZEROERP_CONN_*` allowlist, SSRF host pinning, `redirect: "error"`, 10s timeout, 5 MB cap), and `test/connectors.test.ts`.
*   `packages/core/src/statement-parser-xml.ts`: `fast-xml-parser` (`processEntities: false`, upfront `<!DOCTYPE`/`<!ENTITY` XXE `422` rejection), OFX v1 SGML closing-tag pre-pass + v2 XML, ISO 20022 `camt.053` (`BOOK` entries only, direct `<Amt>` without nested double-counting), currency mismatch `422`, and `test/statement-parser-formats.test.ts`.
*   `packages/core/src/bank-accounts.service.ts` & `packages/runtime/src/bank-reconciliation.service.ts` & `apps/api/src/routes/bank-accounts.ts`: widened `sourceFormat` (`csv|ofx|camt053|connector`), nullable `imported_by_user_id`, `format?: "auto" | "csv" | "ofx" | "camt053"`, `contentText` (with `csvText` alias), and `.ofx`/`.qfx`/`.xml` upload support in `apps/app/src/routes/reconciliation/+page.svelte`.
*   `packages/runtime/src/connector-sync.service.ts`: `pg_advisory_xact_lock`, deterministic `sha256("connector|...")` fingerprints shared across webhook & pull paths, locked-period skip with warnings, `ops.resolve_connector_connection` pre-auth webhook lookup, and `test/connector-sync.test.ts`.
*   `apps/api/src/routes/connectors.ts` & `apps/api/src/routes/webhooks.ts`: OpenAPI `/api/v1/connectors` CRUD + `POST /:id/sync` and `POST /api/v1/webhooks/connectors/:connectorId/:connectionId`. Registered `BUILTIN_CONNECTORS` in `apps/api/src/index.ts`.

### Milestone 2A.4 — Thai `ภ.ง.ด. 54` & `ภ.พ. 36` RD Prep E-Filing Generators ✅
*   `packages/contracts/src/ports.ts`: added `counterpartyCountry?: string` on `PersistedTaxLineSnapshot`.
*   `packages/runtime/src/close-cockpit.service.ts`: `LEFT JOIN ops.contacts` projecting `ext->>'countryCode'` into `counterpartyCountry`.
*   `packages/pack-th/src/reports.ts`: refactored to use shared `csv.ts` and implemented pipe-delimited (`|`, UTF-8 no BOM, CRLF, pipe/newline sanitization, Buddhist Era dates, Section 70 income codes, validation warnings) `formatText` on `pnd54` and `pp36`, tested in `packages/pack-th/test/pack-th-unit.test.ts`.
*   `apps/api/src/routes/reports.ts`: `format=txt` on `GET /api/v1/reports/statutory/:reportId` (`422 FORMAT_NOT_SUPPORTED` if unsupported, `200 text/plain; charset=utf-8` otherwise).
*   `packages/runtime/src/cpa-pack.service.ts`: bundles non-empty `formatText` outputs under `06-rd-prep/<reportId>-<taxMonth>.txt` and lists them in `00-README.txt`.

---

## 2. Verification Status

*   ✅ `bun run openapi:generate` (OpenAPI spec + `apps/app/src/lib/api/schema.d.ts` updated)
*   ✅ `bun run lint` (`biome check .`, `check-spa-purity.ts`, `check-financial-math.ts`)
*   ✅ `bun run lint:deps` (dependency-cruiser: 0 violations)
*   ✅ `bun run typecheck` (all workspace packages)
*   ✅ `bun run db:migrate` (`0006_phase2a_global_and_connectors.sql` applied cleanly)
*   ✅ `bun run test:db` (11/11 passed, including `ops.connector_connections` FORCE RLS, `p_mcp_entity`, and `ops.resolve_connector_connection`)
*   ✅ `bun run test` (94/94 passed across 24 files, including `pack.global` conformance, API E2E, CLI backup/restore, connectors, OFX/`camt.053`, and Thai RD Prep)
*   ✅ `bun run test:app` (24/24 Vitest SPA tests passed)
*   ✅ `bun run build` (SvelteKit production build)
