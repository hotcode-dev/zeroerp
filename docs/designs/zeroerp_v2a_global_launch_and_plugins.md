# ZeroERP Phase 2A Design Specification: Global Launch, Plugin Ecosystem, Connectors & Thai E-Filing

*   **Author:** ZeroERP Engineering
*   **Status:** EGM Reviewed & Hardened (Ready for Implementation)
*   **Date:** 2026-12-12
*   **Baseline:** [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) (Phase 1A/1B) + [zeroerp_v2_operational_close.md](./zeroerp_v2_operational_close.md) (Phase 2.0–2.3) + Module System Restoration (`0005_modules.sql`, commit `06314d18`)

---

## Overview

Phase 1 delivered ZeroERP's immutable double-entry ledger, Thailand localization pack (`@zeroerp/pack-th`), Artificial Intelligence (AI) / Model Context Protocol (MCP) draft staging, and SvelteKit Single-Page Application (SPA). Phase 2 delivered operational monthly close (bank reconciliation, Bank of Thailand [BOT] Foreign Exchange [FX] cache, Close Cockpit, and streaming Certified Public Accountant [CPA] Review Pack) and restored the unified `ZeroErpModule` registry (`sys.org_modules`, `ops.module_records`, `/api/v1/modules`, `/api/v1/m/:moduleId/*`, and the read-only `list_modules` MCP tool).

**Phase 2A** evolves ZeroERP from a Thailand-only operational accounting tool into a **globally usable, extensible open-source Enterprise Resource Planning (ERP) platform** across four incremental milestones:
1.  **Milestone 2A.1 — Public Plugin SDK & Tier-1 Declarative UI (`@zeroerp/plugin-sdk` + SPA Renderer):** Enables first-party and third-party modules to register Application Programming Interface (API) routes, scoped storage, MCP tools, and safe declarative User Interface (UI) screens (Key Performance Indicator [KPI] summary cards and tables with create/delete actions) with zero custom frontend builds or untrusted client JavaScript.
2.  **Milestone 2A.2 — Global Localization Pack (`@zeroerp/pack-global`):** Adds an International Financial Reporting Standards (IFRS) / Generally Accepted Accounting Principles (GAAP) Chart of Accounts (CoA) covering all 22 `SystemAccountRole` bindings, manual Sales Tax and generic Value-Added Tax (VAT) support, international formatters, and dynamic `/reports` discovery.
3.  **Milestone 2A.3 — External Connectors & Multi-Format Bank Statements (`@zeroerp/connectors` + OFX / `camt.053`):** Introduces the `ExternalConnector` module contract with Stripe (webhook + pull-sync) and Wise (pull-sync) connectors into `ops.external_events` and bank statement lines, plus Open Financial Exchange (OFX v1 Standard Generalized Markup Language [SGML] / v2 XML) and International Organization for Standardization (ISO) 20022 `camt.053` XML statement parsers.
4.  **Milestone 2A.4 — Automated Thai `ภ.ง.ด. 54` & `ภ.พ. 36` RD Prep E-Filing Generators:** Upgrades `@zeroerp/pack-th` with Thai Revenue Department e-Filing preparation utility (RD Prep) pipe-delimited `.txt` generators for foreign corporate Withholding Tax (WHT, `ภ.ง.ด. 54` / Section 70) and foreign-service reverse-charge VAT (`ภ.พ. 36`), downloadable from `/reports` and automatically bundled in `06-rd-prep/` inside the CPA Review Pack ZIP.

---

## The Problem

Four concrete gaps block ZeroERP's global open-source launch and plugin ecosystem today:
1.  **Modules have no UI surface or ergonomic SDK:** Although `0005_modules.sql` restored `ModuleRegistry` and `/api/v1/m/:moduleId/*`, `Tier1UiSchema` is an unvalidated placeholder, `apps/app` cannot render module screens or sidebar items, and plugin authors have no public SDK or test harness.
2.  **Entities are locked to Thailand (`pack.th`):** `apps/api/src/index.ts` only registers `thaiLocalizationPack`, `apps/api/src/routes/entities.ts` only supports `non_vat` / `vat_registered`, `ops.document_tax_lines` lacks a `sales_tax_output` tax type, and `apps/app/src/routes/reports/+page.svelte` hardcodes the 6 Thai statutory report IDs.
3.  **Bank feeds require manual CSV exports:** `statement-parser.ts` only parses RFC 4180 Comma-Separated Values (CSV) (`ops.bank_statement_imports.source_format CHECK (source_format IN ('csv'))`), blocking banks that export OFX or ISO 20022 `camt.053` XML and forcing manual downloads for Stripe and Wise accounts.
4.  **Cross-border Thai filings require manual re-keying into RD Prep:** `@zeroerp/pack-th` exports `pnd54` and `pp36` summary CSV/XLSX tables, but lacks pipe-delimited RD Prep `.txt` files with Buddhist Era dates, payer Tax ID, foreign vendor ISO-2 country codes, and Section 70 income codes.

---

## Goals

### Milestone 2A.1 — `@zeroerp/plugin-sdk` v1.0 & Tier-1 Declarative UI Renderer
*   **G2A.1.1 (Minimal Public Plugin SDK & MCP/CLI Hooks):** Ship `@zeroerp/plugin-sdk` (Layer 1, depends only on `@zeroerp/contracts` and `zod`) exporting `defineModule`, `defineTier1Screen`, `createModuleRouter` (with per-route Role-Based Access Control [RBAC] enforcement), Zod schemas, and `createPluginTestHarness`. Extend `ZeroErpModule` with optional `registerCliCommands?()` (mounted under `zeroerp m <moduleId> <command>`), expose read-only `storage` (`get`/`list`) on `McpToolRegistrationContext`, and bring `zeroerp mcp` stdio to parity with `POST /mcp` for enabled modules.
*   **G2A.1.2 (Normative Tier-1 UI Schema):** Replace the placeholder `Tier1UiSchema` with a browser-safe, Zod-validated schema in `packages/contracts/src/ui-schema.ts` supporting `summary_cards` and `table` (with optional `createForm` modal and `delete` row action)—strictly data-driven with zero `eval`, zero `{@html}`, and strict `/api/v1/m/:moduleId/*` path confinement.
*   **G2A.1.3 (Dynamic SPA Renderer & Dogfood Module):** Attach role-filtered `ui` (`navItems`, `tier1Schemas`) to `GET /api/v1/modules` (registered via OpenAPI `createRoute`), render enabled module links in `AppSidebar.svelte`, render screens at `/modules/[moduleId]/[screenId]` using `shadcn-svelte`, and prove the full loop with an opt-in `ext.budgets` module backed by `ops.module_records`.

### Milestone 2A.2 — `@zeroerp/pack-global` & Migration `0006`
*   **G2A.2.1 (IFRS/GAAP Global Pack):** Ship `@zeroerp/pack-global` (`id: "pack.global"`, `countryCode: "XX"`) with a 22-role IFRS/GAAP CoA, pure synchronous `computeDocumentTaxes` / `computeSettlementDeductions`, complete 12-event `buildPostingPlan`, English/ISO formatters, and `global_tax_summary` + `amendments` statutory reports.
*   **G2A.2.2 (Sales Tax Regime & Dynamic `/reports`):** Extend `TaxRegime` with `'sales_tax'` and `document_tax_lines.tax_type` with `'sales_tax_output'` via forward-only migration `0006_phase2a_global_and_connectors.sql`. Add `explicitTaxRate?: DecimalString` to `TaxContextLine` so `computeDocumentTaxes` remains 100% pure and synchronous inside DB transactions. Update `POST /api/v1/entities`, `AccountService.seedCoa`, and add `GET /api/v1/reports/statutory` for dynamic pack report discovery.
*   **G2A.2.3 (Dual-Pack Conformance):** Register `globalLocalizationPack` alongside `thaiLocalizationPack` in `apps/api/src/index.ts` and `apps/api/src/worker.ts`, and run `tests/conformance/dual-pack-conformance.test.ts` against both real packs.

### Milestone 2A.3 — `@zeroerp/connectors`, Stripe/Wise Sync & OFX / `camt.053` Parsers
*   **G2A.3.1 (`ExternalConnector` Contract & Persistence):** Define `ExternalConnector` (`kind: "connector"`, `connectorApiVersion: 1`) in `@zeroerp/contracts/server`, backed by `ops.connector_connections` (in `0006`, with `FORCE RLS`, `p_mcp_entity`, composite entity FKs, and a `SECURITY DEFINER` pre-auth webhook resolver `ops.resolve_connector_connection`).
*   **G2A.3.2 (Stripe & Wise Connectors):** Ship `connector.stripe` (HMAC-SHA256 webhook with 5-minute replay tolerance + cursor pull-sync) and `connector.wise` (cursor pull-sync) in `@zeroerp/connectors`, defaulting to deterministic mock mode when credentials are unset, with SSRF host pinning, `pg_advisory_xact_lock` sync serialization, and deterministic connector statement fingerprints.
*   **G2A.3.3 (OFX & ISO 20022 `camt.053` Statement Parsers):** Add `packages/core/src/statement-parser-xml.ts` using `fast-xml-parser` (`processEntities: false`, rejecting `<!DOCTYPE`/`<!ENTITY`) plus an OFX v1 SGML closing-tag pre-pass, wired into `POST /api/v1/bank-accounts/:id/imports` and `/imports/preview` (`format?: "auto" | "csv" | "ofx" | "camt053"`).

### Milestone 2A.4 — Automated Thai `ภ.ง.ด. 54` & `ภ.พ. 36` RD Prep E-Filing Generators
*   **G2A.4.1 (RD Prep Text Exports & Data Plumbing):** Extend `StatutoryReportDefinition` with optional `formatText(rows, meta?: StatutoryFilingMeta)`, project `counterpartyCountry` from `ops.contacts.ext->>'countryCode'` in `listTaxSnapshotsInTx`, and implement pipe-delimited (`|`) RD Prep text exports for `pnd54` (Section 70 codes, Buddhist Era dates, `tax_borne_by`) and `pp36` (structured foreign-service 7% reverse-charge VAT summary) with validation warnings and delimiter sanitization.
*   **G2A.4.2 (Download & CPA Pack Bundling):** Support `format=txt` on `GET /api/v1/reports/statutory/:reportId`, add a **Download RD Prep (.txt)** button in `/reports`, and bundle non-empty outputs under `06-rd-prep/<reportId>-<taxMonth>.txt` in `CpaPackService` (listed in `00-README.txt`).

---

## Non-Goals

The following are explicitly out of scope for Phase 2A:
*   **Phase 2B:** Native Capacitor iOS/Android mobile apps and clean-room Apache 2.0 `@zeroerp/ota`.
*   **Phase 2C:** Electronic Transactions Development Agency (ETDA) PDF/A-3 + United Nations Centre for Trade Facilitation and Electronic Business (UN/CEFACT) Cross-Industry Invoice (CII) XML signing, Universal Business Language (UBL) 2.1 / PEPPOL BIS 3.0 transport, and self-hosted Web Tier-2 pure HTML/CSS/JS plugin pages (`/p/[pluginId]/[...subpath]`).
*   **Phase 3 (Out-of-Tree Commercial Cloud):** Multi-tenant SaaS provisioning, subscription billing, S3 Object Lock Write-Once-Read-Many (WORM) promotion, and multi-client CPA agency portals.
*   **Deferred Phase 2A+ Items:**
    *   Async external tax-quote APIs (Stripe Tax / Avalara) — `explicitTaxRate` on `TaxContextLine` keeps posting pure and synchronous; async quoting will be added at draft-staging time when a live provider is built.
    *   Scheduled background `pg-boss` polling (`connector.sync`) and a separate `ops.connector_sync_runs` audit table — Phase 2A uses synchronous manual sync (`POST /api/v1/connectors/:id/sync`) + webhooks under `zeroerp_app`, keeping `zeroerp_worker_ro_draft` strictly read-only on connector and bank-statement tables.
    *   Wise RSA-SHA256 webhook verification (Stripe webhook + pull-sync and Wise pull-sync ship in Phase 2A; Wise webhooks follow when live Wise webhook keys are provisioned).
    *   Tier-1 `action_bar`, standalone `form`, `restore`, and arbitrary `POST`/`PATCH` row-action interpolation (deferred until a concrete plugin requires them).
    *   In-app conversational AI chat UI + custom Markdown `::directive` parser, and multi-entity consolidation views.

---

## Open Questions

*   **Question 1 (Thai RD Prep Encoding — Owner: Founder/CPA, Gate: Milestone 2A.4):** Confirm whether the target Thai CPA imports RD Prep files as UTF-8 (RD Prep v2+) or legacy TIS-620 / Windows-874. *Phase 2A default:* Emit UTF-8 without Byte Order Mark (BOM) with CRLF line endings; keep encoding conversion cleanly isolated in `formatText` if a `TIS-620` toggle is later requested.
*   **Question 2 (Official `ภ.พ. 36` Bulk Upload Layout — Owner: Founder/CPA, Gate: Milestone 2A.4):** Unlike `ภ.ง.ด. 54`, `ภ.พ. 36` is typically keyed per transaction in the RD e-Filing web portal. *Phase 2A default:* Emit a clearly labeled, deterministic pipe-delimited structured filing summary for `pp36` alongside the exact RD Prep pipe-delimited layout for `pnd54`.

---

## Critical User Journeys (CUJs)

### CUJ 1: Enabling a Tier-1 Plugin (`ext.budgets`) & CRUD via Declarative UI
*   **Given:** An org admin signs in to the SPA with `ext.budgets` disabled in `sys.org_modules`.
*   **When:** The admin enables `ext.budgets` in **Settings → Modules**, refreshes navigation, clicks **Budgets** in the sidebar (`/modules/ext.budgets/budgets`), creates a monthly budget (`2026-12`, `Software`, `50000.00` THB) via the Tier-1 modal form, and later soft-deletes a test row.
*   **Then:** `GET /api/v1/modules` returns the `ext.budgets` nav item and validated `Tier1UiSchema`; `POST /api/v1/m/ext.budgets/records` persists the record in `ops.module_records` under `FORCE RLS`; KPI summary cards and table rows update without a page reload; and disabling `ext.budgets` removes it from the sidebar and returns `403`/`404` on direct `/modules/ext.budgets/budgets` navigation.

### CUJ 2: Global Entity Onboarding on `@zeroerp/pack-global` (`sales_tax`)
*   **Given:** A founder creates a US/global legal entity (`activePackId: "pack.global"`, `functionalCurrency: "USD"`, `initialTaxRegime: "sales_tax"`).
*   **When:** The founder creates and approves a `$1,000.00` customer invoice with `explicitTaxRate: "0.0825"` (`8.25%` sales tax) and a `$200.00` vendor bill (with non-recoverable purchase sales tax included in line expense), then opens `/reports`.
*   **Then:** The invoice posts balanced GL lines (`Dr 1100 AR 1,082.50`, `Cr 4000 Revenue 1,000.00`, `Cr 2200 Sales Tax Payable 82.50`) without consuming Thai Tax Invoice sequences; the vendor bill books `Dr 5100 Operating Expenses 200.00 / Cr 2000 AP 200.00` (zero `VAT_INPUT`); and `/reports` dynamically discovers and exports `global_tax_summary` CSV/XLSX.

### CUJ 3: Stripe/Wise Connector Sync & OFX / `camt.053` Statement Reconciliation
*   **Given:** An entity has a USD bank account linked to `connector.stripe` (mock or live mode) and a EUR bank account receiving ISO 20022 `camt.053` XML or OFX statements.
*   **When:** A Stripe webhook arrives at `POST /api/v1/webhooks/connectors/connector.stripe/:connectionId` (or the accountant clicks **Sync Now** → `POST /api/v1/connectors/:id/sync`), and the accountant uploads a `.ofx` or `.xml` (`camt.053`) statement on `/reconciliation`.
*   **Then:** Stripe events are verified, deduplicated via `ops.external_events` and deterministic connector fingerprints, and inserted into `ops.bank_statement_lines` (skipping any `locked` period dates with a warning); OFX/`camt.053` statements parse booked (`BOOK`) entries into the same reconciliation table and reconcile to `0.00` native-currency variance.

### CUJ 4: Thai `ภ.ง.ด. 54` & `ภ.พ. 36` RD Prep Export & CPA Review Pack Bundling
*   **Given:** A Thai entity (`pack.th`) has posted a USD foreign-service bill (`isReverseCharge: true`, vendor `ext.countryCode: "US"`) and settled it with 15% PND 54 WHT (`whtIncomeType: "foreign_service_pnd54"`).
*   **When:** The accountant downloads `GET /api/v1/reports/statutory/pnd54?taxMonth=2026-12&format=txt` and `GET /api/v1/reports/statutory/pp36?taxMonth=2026-12&format=txt` from `/reports`, and exports the monthly CPA Review Pack ZIP (`GET /api/v1/reports/cpa-pack`).
*   **Then:** Both `.txt` downloads contain pipe-delimited rows with 13-digit payer Tax ID, Buddhist Era dates (`DD/MM/BBBB`), ISO-2 country code (`US`), Section 70 code, and Decimal-exact THB amounts; and the CPA Review Pack ZIP includes `06-rd-prep/pnd54-2026-12.txt` and `06-rd-prep/pp36-2026-12.txt` listed in `00-README.txt`.

---

## Architecture & Technical Design

### 1. Workspace Dependency Graph (4-Layer Acyclic Model)

Preserves the 4-layer architecture from [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) enforced by `.dependency-cruiser.cjs`:

```mermaid
flowchart TD
  L1_C["Layer 1: @zeroerp/contracts"]
  L1_SDK["Layer 1: @zeroerp/plugin-sdk"]
  L1_DB["Layer 1: @zeroerp/db"]
  L2_CORE["Layer 2: @zeroerp/core"]
  L2_LEDGER["Layer 2: @zeroerp/ledger"]
  L3_TH["Layer 3: @zeroerp/pack-th"]
  L3_GL["Layer 3: @zeroerp/pack-global"]
  L3_CONN["Layer 3: @zeroerp/connectors"]
  L3_RT["Layer 3: @zeroerp/runtime"]
  L4_API["Layer 4: apps/api"]
  L4_APP["Layer 4: apps/app (SPA)"]

  L1_SDK --> L1_C
  L1_DB --> L1_C
  L2_CORE --> L1_C
  L2_CORE --> L1_DB
  L2_CORE --> L1_SDK
  L2_LEDGER --> L1_C
  L2_LEDGER --> L1_DB
  L3_TH --> L1_C
  L3_GL --> L1_C
  L3_CONN --> L1_C
  L3_CONN --> L1_SDK
  L3_RT --> L1_C
  L3_RT --> L1_DB
  L3_RT --> L2_CORE
  L3_RT --> L2_LEDGER
  L4_API --> L3_RT
  L4_API --> L3_TH
  L4_API --> L3_GL
  L4_API --> L3_CONN
  L4_APP --> L1_C
```

`.dependency-cruiser.cjs` updates:
*   `contracts-root-no-server-imports`: extend `from` regex to `^packages/contracts/src/(index|primitives|events|drafts|ui-schema)\.ts$` so `ui-schema.ts` stays strictly browser-safe.
*   `plugin-sdk-only-contracts`: `packages/plugin-sdk/src` may only import `packages/contracts` and `packages/plugin-sdk`.
*   `core-no-ledger-or-layer3`: allow `packages/core/src` to import `contracts|db|plugin-sdk|core` (Layer 1 peers) so `ext.budgets` uses `defineModule` / `createModuleRouter`.
*   `pack-global-only-contracts`: `packages/pack-global/src` may only import `packages/contracts` and `packages/pack-global`.
*   `connectors-only-contracts-and-sdk`: `packages/connectors/src` may only import `packages/contracts`, `packages/plugin-sdk`, and `packages/connectors`.

---

### 2. Milestone 2A.1 — `@zeroerp/plugin-sdk` & Tier-1 Declarative UI

#### Normative `Tier1UiSchema` (`packages/contracts/src/ui-schema.ts`)
Browser-safe Zod contract re-exported from `@zeroerp/contracts` (root) and referenced by `ZeroErpModule.ui.tier1Schemas`:

```ts
// Strict relative path: leading '/', no '..', no '%', no '//', no query/protocol
export const Tier1RelativePathSchema = z
  .string()
  .regex(/^\/[a-zA-Z0-9/_:-]*$/)
  .refine((p) => !p.includes("..") && !p.includes("//"), "Path traversal disallowed");

export const Tier1FieldSchema = z.object({
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
  labelEn: z.string().min(1),
  labelLocal: z.string().min(1).optional(),
  type: z.enum(["text", "textarea", "decimal", "integer", "date", "boolean", "select", "currency"]),
  required: z.boolean().default(false),
  placeholder: z.string().optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z
    .array(z.object({ value: z.string(), labelEn: z.string(), labelLocal: z.string().optional() }))
    .optional(),
});

export const Tier1SummaryCardsBlockSchema = z.object({
  type: z.literal("summary_cards"),
  id: z.string().min(1),
  sourcePath: Tier1RelativePathSchema,
  cards: z.array(
    z.object({
      key: z.string().min(1),
      labelEn: z.string().min(1),
      labelLocal: z.string().min(1).optional(),
      format: z.enum(["text", "decimal", "currency", "integer", "badge"]).default("text"),
      currencyKey: z.string().optional(),
    }),
  ).min(1),
});

export const Tier1TableBlockSchema = z.object({
  type: z.literal("table"),
  id: z.string().min(1),
  titleEn: z.string().min(1),
  titleLocal: z.string().min(1).optional(),
  sourcePath: Tier1RelativePathSchema,
  idKey: z.string().default("id"),
  emptyMessageEn: z.string().optional(),
  emptyMessageLocal: z.string().optional(),
  columns: z.array(
    z.object({
      key: z.string().min(1),
      labelEn: z.string().min(1),
      labelLocal: z.string().min(1).optional(),
      format: z.enum(["text", "decimal", "currency", "integer", "date", "badge"]).default("text"),
      currencyKey: z.string().optional(),
      align: z.enum(["left", "right"]).default("left"),
    }),
  ).min(1),
  createForm: z.object({
    buttonLabelEn: z.string().min(1),
    buttonLabelLocal: z.string().min(1).optional(),
    titleEn: z.string().min(1),
    titleLocal: z.string().min(1).optional(),
    submitPath: Tier1RelativePathSchema,
    minRole: RbacRoleSchema.default("member"),
    fields: z.array(Tier1FieldSchema).min(1),
  }).optional(),
  deleteAction: z.object({
    pathTemplate: Tier1RelativePathSchema, // e.g. "/records/:id"
    minRole: RbacRoleSchema.default("accountant"),
    confirmEn: z.string().min(1),
    confirmLocal: z.string().min(1).optional(),
  }).optional(),
});

export const Tier1UiSchema = z.object({
  schemaVersion: z.literal(1),
  id: ModuleSlugSchema,
  titleEn: z.string().min(1),
  titleLocal: z.string().min(1).optional(),
  descriptionEn: z.string().optional(),
  descriptionLocal: z.string().optional(),
  minRole: RbacRoleSchema.default("member"),
  blocks: z.array(z.discriminatedUnion("type", [Tier1SummaryCardsBlockSchema, Tier1TableBlockSchema])).min(1),
});
```

#### `@zeroerp/plugin-sdk` Exports & MCP / CLI Plugin Hooks
*   `defineModule(spec)` — validates slug, semver, `moduleApiVersion: 1`, and `ui.tier1Schemas` via Zod.
*   `defineTier1Screen(spec)` — validates and returns a typed `Tier1UiSchema`.
*   `createModuleRouter(routes)` — lightweight Web Standard `Request -> Response` router supporting `:param` segments and **per-route `minRole?: RbacRole` enforcement** against `ctx.role` (returning `403 FORBIDDEN` when unauthorized, preventing UI-only RBAC bypass).
*   `createPluginTestHarness(module)` — in-memory `ModuleStoragePort`, `ModuleRouteContext`, `ModuleDraftContext`, `McpToolRegistrationContext`, and `ModuleCliContext` harness for zero-DB unit testing.
*   **MCP & CLI Hooks on `ZeroErpModule` (`packages/contracts/src/module.ts`):**
    *   `McpToolRegistrationContext` adds optional read-only `storage?: Pick<ModuleStoragePort, "get" | "list">` (scoped to the module's own `ops.module_records` under `zeroerp_mcp_ro_draft`). Both `POST /mcp` (`apps/api/src/app.ts`) and `zeroerp mcp` stdio (`apps/cli/src/index.ts`) load `registerMcpTools` from all enabled modules in `runtime.moduleRegistry`.
    *   `registerCliCommands?(): readonly ModuleCliCommand[]` (`{ name, description, argsSchema, run(args, ctx) }` where `ctx` provides `{ orgId, entityId, storage, json }`, zero `citty` dependency in `@zeroerp/contracts`). `apps/cli/src/index.ts` exposes `zeroerp m <moduleId> <command>` checking org module enablement before execution.

#### SPA Rendering, State Matrix & Dogfood Module (`ext.budgets`)
*   **Manifest delivery:** `GET /api/v1/modules` (registered via OpenAPI `createRoute`) includes an optional `ui?: { navItems: ModuleNavSlot[]; tier1Schemas: Tier1UiSchema[] }` on each enabled module, filtered server-side by `minRole <= principal.role`. (Avoids a separate `/ui-manifest` route and eliminates route-shadowing.)
*   **Path confinement in `Tier1ScreenRenderer.svelte`:** All API calls construct `new URL(\`/api/v1/m/${encodeURIComponent(moduleId)}${resolvedPath}\`, origin)`, encode every `:id` with `encodeURIComponent(String(id))`, verify `url.pathname.startsWith(\`/api/v1/m/${encodeURIComponent(moduleId)}/\`)`, and never use `{@html}`.
*   **SPA State Matrix for `/modules/[moduleId]/[screenId]`:**
    *   *Loading:* Per-block skeleton cards/rows while fetching.
    *   *Empty:* Renders `emptyMessageEn`/`emptyMessageLocal` (or default i18n empty label).
    *   *Submitting:* Disables submit button and shows spinner to prevent double-submit; decimal inputs serialize as strings (never JS `Number`).
    *   *Errors:* `403` renders access-denied card; `404` / disabled module renders module-unavailable card with link to `/settings`; `422`/`400` renders inline form validation error; `500` shows toast + retry button.
    *   *Entity Switch:* Reactive `$effect` keyed on `workspace.activeEntityId` re-fetches all blocks cleanly.
*   **Reference Dogfood Module (`ext.budgets` in `packages/core/src/modules/budgets-module.ts`):**
    *   `id: "ext.budgets"`, `kind: "feature"`, `builtin: false`, `requires: { "core.ledger": "^0.1.0" }`.
    *   Record type `"budget_line"` in `ops.module_records`: `{ periodMonth: "YYYY-MM", category: string, currency: CurrencyCode, limitAmount: DecimalString, notes?: string }`.
    *   Routes via `createModuleRouter`: `GET /summary` (`member`), `GET /records` (`member`), `POST /records` (`accountant`), `DELETE /records/:id` (`accountant`).
    *   Tier-1 screen `id: "budgets"` (`summary_cards` + `table` with `createForm` & `deleteAction`), read-only MCP tool `list_budgets`, and CLI command `list` (`zeroerp m ext.budgets list`).

---

### 3. Milestone 2A.2 — Migration `0006` & `@zeroerp/pack-global`

#### Forward-Only Migration `0006_phase2a_global_and_connectors.sql`
Never rewrites `0001`–`0005`. Exact DDL:
1.  **Widen `tax_regime`, `tax_type`, and `bank_statement_imports` constraints:**
    ```sql
    ALTER TABLE ops.entity_tax_registrations
      DROP CONSTRAINT entity_tax_registrations_tax_regime_check,
      ADD CONSTRAINT entity_tax_registrations_tax_regime_check
        CHECK (tax_regime IN ('non_vat', 'vat_registered', 'sales_tax'));

    ALTER TABLE ops.commercial_documents
      DROP CONSTRAINT commercial_documents_tax_regime_check,
      ADD CONSTRAINT commercial_documents_tax_regime_check
        CHECK (tax_regime IN ('non_vat', 'vat_registered', 'sales_tax'));

    ALTER TABLE ops.document_tax_lines
      DROP CONSTRAINT document_tax_lines_tax_type_check,
      ADD CONSTRAINT document_tax_lines_tax_type_check
        CHECK (tax_type IN (
          'vat_output', 'vat_output_deferred', 'vat_input', 'vat_input_deferred',
          'vat_non_deductible', 'vat_reverse_charge', 'wht_payable', 'wht_receivable',
          'sales_tax_output'
        ));

    ALTER TABLE ops.bank_statement_imports
      DROP CONSTRAINT bank_statement_imports_source_format_check,
      ADD CONSTRAINT bank_statement_imports_source_format_check
        CHECK (source_format IN ('csv', 'ofx', 'camt053', 'connector'));

    ALTER TABLE ops.bank_statement_imports
      ALTER COLUMN imported_by_user_id DROP NOT NULL,
      ADD CONSTRAINT bank_statement_imports_importer_check
        CHECK (imported_by_user_id IS NOT NULL OR source_format = 'connector');
    ```
2.  **`ops.connector_connections` + `SECURITY DEFINER` pre-auth webhook resolver:**
    ```sql
    CREATE TABLE ops.connector_connections (
      id                      UUID PRIMARY KEY,
      org_id                  UUID NOT NULL,
      entity_id               UUID NOT NULL,
      connector_id            TEXT NOT NULL,
      display_name            TEXT NOT NULL,
      bank_account_id         UUID,
      status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'error')),
      config_jsonb            JSONB NOT NULL DEFAULT '{}'::jsonb,
      cursor_jsonb            JSONB NOT NULL DEFAULT '{}'::jsonb,
      last_sync_status        TEXT CHECK (last_sync_status IN ('succeeded', 'failed')),
      last_sync_counts_jsonb  JSONB NOT NULL DEFAULT '{}'::jsonb,
      last_synced_at          TIMESTAMPTZ,
      last_error              TEXT,
      created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
      deleted_at              TIMESTAMPTZ,
      UNIQUE (entity_id, id),
      FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
      FOREIGN KEY (entity_id, bank_account_id) REFERENCES ops.bank_accounts (entity_id, id)
    );

    CREATE UNIQUE INDEX uq_ops_connector_connections_name
      ON ops.connector_connections (entity_id, connector_id, display_name)
      WHERE deleted_at IS NULL;
    CREATE INDEX idx_ops_connector_connections_active
      ON ops.connector_connections (entity_id, connector_id)
      WHERE deleted_at IS NULL;

    ALTER TABLE ops.connector_connections ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ops.connector_connections FORCE ROW LEVEL SECURITY;
    CREATE POLICY p_org_isolation ON ops.connector_connections FOR ALL TO PUBLIC
      USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
    CREATE POLICY p_mcp_entity ON ops.connector_connections AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
      USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
      WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

    GRANT SELECT, INSERT, UPDATE ON ops.connector_connections TO zeroerp_app;
    GRANT SELECT ON ops.connector_connections TO zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;

    -- Pre-auth webhook lookup (mirrors sys.resolve_chat_binding) so FORCE RLS stays fail-closed.
    CREATE OR REPLACE FUNCTION ops.resolve_connector_connection(
      p_connector_id TEXT,
      p_connection_id UUID
    )
    RETURNS TABLE (
      id UUID,
      org_id UUID,
      entity_id UUID,
      bank_account_id UUID,
      status TEXT,
      config_jsonb JSONB
    )
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = pg_catalog, ops
    AS $$
      SELECT c.id, c.org_id, c.entity_id, c.bank_account_id, c.status, c.config_jsonb
      FROM ops.connector_connections c
      WHERE c.id = p_connection_id
        AND c.connector_id = p_connector_id
        AND c.deleted_at IS NULL
        AND c.status = 'active'
      LIMIT 1;
    $$;
    REVOKE ALL ON FUNCTION ops.resolve_connector_connection(TEXT, UUID) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION ops.resolve_connector_connection(TEXT, UUID) TO zeroerp_app;
    ```
    *Soft-delete semantics:* `DELETE /api/v1/connectors/:id` sets `deleted_at = now()` and `status = 'paused'`; deleted connections are excluded from list queries, manual syncs (`404`), and `ops.resolve_connector_connection` (`404`).

#### `@zeroerp/pack-global` — Complete 22-Role IFRS/GAAP CoA & Tax Semantics
*   **Full 22-role `SystemAccountRole` mapping (`packages/pack-global/src/coa.ts`):**

| Code | Name | Type | Normal | SystemAccountRole | Inactive in Non-VAT |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `1010` | Cash & Bank (Default) | asset | debit | `CASH_DEFAULT` | false |
| `1020` | Payout Clearing / Transit | asset | debit | `PAYOUT_CLEARING` | false |
| `1100` | Accounts Receivable | asset | debit | `AR_CONTROL` | false |
| `1200` | Vendor Advances & Deposits | asset | debit | `VENDOR_ADVANCES` | false |
| `1300` | Input VAT Receivable | asset | debit | `VAT_INPUT` | true |
| `1310` | Deferred Input VAT | asset | debit | `VAT_INPUT_DEFERRED` | true |
| `1320` | Withholding Tax Receivable | asset | debit | `WHT_RECEIVABLE` | false |
| `2000` | Accounts Payable | liability | credit | `AP_CONTROL` | false |
| `2100` | Customer Advances / Unearned Revenue | liability | credit | `ADVANCE_DEPOSIT_LIABILITY` | false |
| `2200` | Sales Tax / Output VAT Payable | liability | credit | `VAT_OUTPUT` | true (kept active in `sales_tax`) |
| `2210` | Deferred Output VAT | liability | credit | `VAT_OUTPUT_DEFERRED` | true |
| `2300` | Withholding Tax Payable | liability | credit | `WHT_PAYABLE` | false |
| `3000` | Owner Equity | equity | credit | `OWNER_EQUITY` | false |
| `3100` | Retained Earnings | equity | credit | `RETAINED_EARNINGS` | false |
| `3900` | Opening Balance Equity | equity | credit | `OPENING_BALANCE_EQUITY` | false |
| `4000` | Operating Revenue | revenue | credit | — | false |
| `4910` | Realized FX Gain | revenue | credit | `FX_GAIN_REALIZED` | false |
| `4920` | Unrealized FX Gain | revenue | credit | `FX_GAIN_UNREALIZED` | false |
| `5000` | Cost of Services | expense | debit | — | false |
| `5100` | Operating Expenses | expense | debit | — | false |
| `5200` | Bank & Payment Processing Fees | expense | debit | `BANK_FEES_EXPENSE` | false |
| `5300` | Absorbed Withholding Tax Expense | expense | debit | `WHT_ABSORBED_EXPENSE` | false |
| `5910` | Realized FX Loss | expense | debit | `FX_LOSS_REALIZED` | false |
| `5920` | Unrealized FX Loss | expense | debit | `FX_LOSS_UNREALIZED` | false |
| `5990` | Rounding Variance | expense | debit | `ROUNDING_VARIANCE` | false |

*   **Pure Synchronous Tax Calculation (`computeDocumentTaxes`):**
    *   Add optional `explicitTaxRate?: DecimalString` to `TaxContextLine` (`packages/contracts/src/localization.ts`), populated from `line.ext?.taxRate` in `PostingOrchestrator`.
    *   `non_vat`: `0%` tax on all documents.
    *   `sales_tax`: Outbound (`invoice`, `receipt`, `credit_note`, `debit_note`) computes `sales_tax_output = round2(lineAmountTx * explicitTaxRate)` (0 if unset) and posts to `2200` (`VAT_OUTPUT` role) without consuming Thai Tax Invoice sequences. Inbound (`bill`) sales tax is **non-recoverable** (included in the line's expense/asset amount, zero `VAT_INPUT`).
    *   `vat_registered`: Outbound computes `vat_output`, inbound computes `vat_input` (when `taxDeductibility === "deductible"`) using `explicitTaxRate` (default `"0.00"`).
    *   `computeSettlementDeductions`: returns `0.00` WHT (no Thai WHT deductions).
*   **Complete 12-Event Posting Engine (`packages/pack-global/src/posting-rules.ts`):** Handles all 12 `OpsEventType` variants (`SalesInvoicePosted`, `PurchaseBillPosted`, `SettlementPosted`, `BankTransactionPosted`, `AdvanceReceived`, `AdvanceApplied`, `CreditNotePosted`, `DebitNotePosted`, `TaxInvoiceAttached`, `ManualJournalPosted`, `EntryReversed`, `PeriodFXRevaluationPosted`) using `Decimal.js` half-up rounding.
*   **Shared CSV Helper:** Extract `csvCell` / `buildCsv` into `packages/contracts/src/csv.ts` (re-exported from `@zeroerp/contracts/server`) so `pack-th`, `pack-global`, and `cpa-pack.service.ts` share one formula-injection-safe implementation.
*   **Entity Creation & Cutover Plumbing:** Update `apps/api/src/routes/entities.ts` (`POST /api/v1/entities` accepts optional `initialTaxRegime?: TaxRegime` alongside `isVatRegistered`; `POST /api/v1/entities/tax-registrations` activates `VAT_OUTPUT` on `sales_tax` cutover) and `packages/ledger/src/accounts.service.ts` (`seedCoa` keeps `VAT_OUTPUT` active when `taxRegime === "sales_tax"`).

---

### 4. Milestone 2A.3 — `@zeroerp/connectors`, Stripe/Wise & OFX / `camt.053` Parsers

#### `ExternalConnector` Contract (`packages/contracts/src/module.ts`)
```ts
export interface NormalizedConnectorEvent {
  externalEventId: string;
  eventDate: FiscalDate;
  amountTx: DecimalString; // Net cash movement (positive credit, negative debit)
  currency: CurrencyCode;
  description: string;
  reference?: string;
  feeTx?: DecimalString;
  rawPayload: Record<string, unknown>;
}

export interface ExternalConnector extends ZeroErpModule {
  readonly kind: "connector";
  readonly connectorApiVersion: 1;
  readonly provider: string; // "stripe" | "wise"
  verifyWebhook?(
    req: Request,
    rawBody: ArrayBuffer,
    secrets: Readonly<Record<string, string>>,
  ): Promise<boolean>;
  parseWebhookEvent?(rawBody: string): NormalizedConnectorEvent[];
  pullEvents?(input: {
    config: Readonly<Record<string, unknown>>;
    secrets: Readonly<Record<string, string>>;
    cursor: Readonly<Record<string, unknown>>;
    sinceDate?: FiscalDate;
    maxPages?: number;
  }): Promise<{
    events: NormalizedConnectorEvent[];
    nextCursor: Record<string, unknown>;
    hasMore: boolean;
  }>;
}
```
*   **Secret Resolution & SSRF Guard:**
    *   `config_jsonb` stores non-secret config plus optional env-var key names (`apiKeyEnvVar`, `webhookSecretEnvVar`). Every env-var key name MUST match `/^ZEROERP_CONN_[A-Z0-9_]+$/` (preventing arbitrary process env exfiltration); defaults fall back to `ZEROERP_CONN_STRIPE_API_KEY`, `ZEROERP_CONN_STRIPE_WEBHOOK_SECRET`, `ZEROERP_CONN_WISE_API_KEY`.
    *   Live HTTP calls pin official hostnames (`https://api.stripe.com`, `https://api.transferwise.com`), enforce `redirect: "error"`, `AbortSignal.timeout(10_000)`, and a `5 MB` response size cap.
    *   When credentials are unset (or `config.mode === "mock"`), both connectors use deterministic offline mock fixtures for zero-credential local/CI testing.
*   **Stripe (`connector.stripe`) & Wise (`connector.wise`):**
    *   Stripe verifies `Stripe-Signature` (`t=...,v1=...` HMAC-SHA256 with `<= 300s` replay tolerance) and converts minor units using an explicit ISO-4217 exponent map (`0` for `JPY`/`KRW`/`VND`, `3` for `KWD`/`BHD`/`OMR`, `2` default) with `amountTx` set to **net** cash movement (`balance_transaction.net`) and `feeTx` separate.
    *   Wise implements cursor-paginated pull-sync (`since` ISO timestamp, `maxPages` default `5`).
*   **`ConnectorSyncService` (`packages/runtime/src/connector-sync.service.ts`):**
    *   Runs under `zeroerp_app` inside `runInOrgTx`, acquiring `pg_advisory_xact_lock(hashtext(connectionId))` to serialize concurrent syncs.
    *   Records every event idempotently in `ops.external_events`.
    *   When `bank_account_id` is set and events are non-empty, checks `FOR SHARE` fiscal period lock (skipping with warning any event falling in a `locked` period), creates an `ops.bank_statement_imports` batch (`source_format: "connector"`, `preset_used: "connector:" + provider`, `imported_by_user_id: userId ?? null`), and inserts `ops.bank_statement_lines` using deterministic fingerprint `sha256("connector|" + bankAccountId + "|" + provider + "|" + externalEventId)` shared identically across webhook and pull-sync paths.

#### OFX & ISO 20022 `camt.053` Statement Parsers (`packages/core/src/statement-parser-xml.ts`)
*   Uses `fast-xml-parser` (`processEntities: false`, `allowBooleanAttributes: true`) with an upfront check rejecting `<!DOCTYPE` or `<!ENTITY` (`422 STATEMENT_XXE_REJECTED`).
*   Enforces `MAX_STATEMENT_BYTES` (`10 MB`) and `MAX_STATEMENT_ROWS` (`10,000`).
*   **OFX v1 (SGML) & v2 (XML):** Pre-pass closes unclosed SGML leaf tags (`<TAG>value\n` → `<TAG>value</TAG>`), handles `CHARSET:1252` fallback, decodes XML entities, combines `<NAME>` + `<MEMO>`, normalizes `YYYYMMDD[HHMMSS[TZ]]` to `FiscalDate`, uses `<FITID>` as `reference`, and rejects `422` if `<CURDEF>` mismatches `expectedCurrency`.
*   **ISO 20022 `camt.053` XML:** Parses direct `<Ntry>` child `<Amt Ccy="...">` (avoiding nested `<TxDtls>`/`<Chrgs>` double-counting), applies `<CdtDbtInd>` (`CRDT` positive / `DBIT` negative), supports both `<BookgDt><Dt>` and `<BookgDt><DtTm>`, filters strictly to booked (`BOOK`) entries (emitting a warning for skipped `PDNG`/`INFO` entries), and rejects `422` on currency mismatch.
*   **API & Service Plumbing:** `StatementParseConfig.mapper` becomes optional (required only when `format === "csv"`). `POST /api/v1/bank-accounts/:id/imports` and `/imports/preview` accept `contentText` (with `csvText` preserved as alias) and `format?: "auto" | "csv" | "ofx" | "camt053"`, passing resolved format through `BankReconciliationService` → `BankAccountsService.createImport`.

---

### 5. Milestone 2A.4 — Automated Thai `ภ.ง.ด. 54` & `ภ.พ. 36` RD Prep E-Filing Generators

#### `StatutoryFilingMeta` & Data Plumbing
*   Add to `packages/contracts/src/localization.ts`:
    ```ts
    export interface StatutoryFilingMeta {
      readonly payerTaxId?: string;
      readonly payerBranch?: string;
      readonly payerLegalName?: string;
      readonly taxMonth: string; // YYYY-MM
    }
    ```
*   Add optional `formatText?(rows: readonly PersistedTaxLineSnapshot[], meta?: StatutoryFilingMeta): { content: string; filenameSuffix: string; warnings: string[] }` on `StatutoryReportDefinition`.
*   Add optional `counterpartyCountry?: string` to `PersistedTaxLineSnapshot` (`packages/contracts/src/ports.ts`), populated in `listTaxSnapshotsInTx` (`packages/runtime/src/close-cockpit.service.ts`) via `LEFT JOIN ops.contacts` reading `ext->>'countryCode'`.
*   Select `sys.entities.tax_id`, `branch_code`, `legal_name` in `apps/api/src/routes/reports.ts` and `packages/runtime/src/cpa-pack.service.ts` to populate `StatutoryFilingMeta`.

#### Exact Pipe-Delimited (`|`) Layouts & Sanitization
*   **Encoding & Sanitization:** UTF-8 (no BOM), CRLF (`\r\n`), data rows only (no header row), every text cell stripped of `|`, `\r`, `\n`. Buddhist Era date helper: `DD/MM/BBBB` (`year + 543`) and filing month `MM/BBBB`.
*   **`pnd54` (`ภ.ง.ด. 54` RD Prep, 11 pipe-delimited columns per row):**
    1. `seq` (`1..N`) | 2. `payer_tax_id` (13 digits; warns if missing/invalid) | 3. `filing_period_be` (`MM/BBBB`) | 4. `payment_date_be` (`DD/MM/BBBB`) | 5. `recipient_name` | 6. `recipient_country_iso2` (2-letter ISO code; defaults `"XX"` + warning if missing) | 7. `section70_income_code` (`40(2)`–`40(6)` via explicit map: `foreign_service_pnd54` → `"40(2)"`, `royalty` → `"40(3)"`, `interest`/`dividend` → `"40(4)"`, `rent` → `"40(5)"`, `professional` → `"40(6)"`; warns & defaults `"40(2)"` if unmapped) | 8. `wht_rate_pct` (`2` dp) | 9. `tax_borne_by_code` (`1` payee, `2` payer recurring, `3` payer one-time) | 10. `assessable_income_thb` (`2` dp) | 11. `wht_amount_thb` (`2` dp).
*   **`pp36` (`ภ.พ. 36` structured filing summary, 11 pipe-delimited columns per row):**
    1. `seq` | 2. `payer_tax_id` | 3. `filing_period_be` (`MM/BBBB`) | 4. `payment_date_be` (`DD/MM/BBBB`) | 5. `doc_number` | 6. `vendor_name` | 7. `vendor_country_iso2` (warns if missing) | 8. `currency` | 9. `tx_amount` (`2` dp) | 10. `fx_rate` (`4` dp; warns if missing) | 11. `reverse_charge_vat_thb` (`2` dp).
*   **API & CPA Pack:**
    *   `GET /api/v1/reports/statutory` returns `{ items: [{ id, titleEn, titleLocal, supportsXlsx, supportsText }] }` for the active entity's pack.
    *   `GET /api/v1/reports/statutory/:reportId?taxMonth=YYYY-MM&format=csv|xlsx|txt` returns `422 FORMAT_NOT_SUPPORTED` if `format=txt` is requested on a report lacking `formatText`, and `200 text/plain; charset=utf-8` otherwise.
    *   `CpaPackService` bundles non-empty `formatText` outputs under `06-rd-prep/<reportId>-<taxMonth>.txt` and lists them (with any validation warning count) in `00-README.txt`.

---

### 6. Five-Role PostgreSQL Privilege Matrix (Phase 2A Delta)

| Object | `zeroerp_migrator` | `zeroerp_app` | `zeroerp_ledger_writer` | `zeroerp_mcp_ro_draft` | `zeroerp_worker_ro_draft` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ops.connector_connections` | `ALL` (owner) | `SELECT, INSERT, UPDATE` | None | `SELECT` (+ `p_mcp_entity`) | `SELECT` |
| `ops.resolve_connector_connection(...)` | `ALL` (owner) | `EXECUTE` | None | None | None |
| `ops.bank_statement_imports` / `lines` | `ALL` (owner) | `SELECT, INSERT, UPDATE` (unchanged) | None | `SELECT` (+ `p_mcp_entity`) | `SELECT` (unchanged — no new worker writes) |

---

### 7. HTTP Endpoint Contracts & OpenAPI Registration

All new routes are registered via `createRoute` + `app.openapi(...)` outside any `if (!runtime)` guard so `bun run openapi:generate` emits typed client definitions:

| Method & Path | Auth / RBAC | Purpose & Status Codes |
| :--- | :--- | :--- |
| `GET /api/v1/modules` | Human `member` | Existing list extended with role-filtered `ui?: { navItems, tier1Schemas }` on enabled modules (`200`). |
| `GET /api/v1/reports/statutory` | Human `member` + Entity | Lists active pack's statutory reports + `supportsXlsx` / `supportsText` flags (`200`). |
| `GET /api/v1/reports/statutory/:reportId` | Human `member` + Entity | Extended with `format=txt` (`200 text/plain`, `404` unknown report, `422` unsupported format). |
| `GET /api/v1/connectors` | Human `member` + Entity | Lists active (`deleted_at IS NULL`) connections for entity (`200`, secrets never returned). |
| `POST /api/v1/connectors` | Human `admin` + Entity | Creates connection; validates connector ID, bank account FK, and `ZEROERP_CONN_*` env-var allowlist (`201`, `400`, `409`). |
| `PATCH /api/v1/connectors/:id` | Human `admin` + Entity | Updates `displayName`, `bankAccountId`, `status`, `config` (`200`, `404`, `400`). |
| `DELETE /api/v1/connectors/:id` | Human `admin` + Entity | Soft-deletes connection (`deleted_at = now()`, `status = 'paused'`) (`200`, `404`). |
| `POST /api/v1/connectors/:id/sync` | Human `accountant` + Entity | Runs synchronous pull-sync under `pg_advisory_xact_lock`, returns `{ fetched, inserted, statementLinesCreated, skippedLockedPeriod, warnings }` (`200`, `404`, `422`, `502`). |
| `POST /api/v1/webhooks/connectors/:connectorId/:connectionId` | Public webhook (HMAC verified) | Resolves active connection via `ops.resolve_connector_connection`, verifies signature, ingests idempotently (`200`, `401`, `404`). |

---

## Non-Functional Requirements

*   **Performance & Scalability:** OFX / `camt.053` imports enforce `<= 10 MB` payload and `<= 10,000` rows; connector HTTP calls enforce `10s` timeout and `5 MB` response cap; `GET /api/v1/modules` with `ui` metadata completes in `< 50 ms` p95.
*   **Security, Privacy & Accounting Integrity:** Zero `{@html}` / `eval` in Tier-1 UI; strict relative path + per-route `minRole` enforcement; `ZEROERP_CONN_*` env-var prefix allowlist; SSRF pinned hosts + `redirect: "error"`; XXE (`<!DOCTYPE`/`<!ENTITY`) rejection; `FORCE RLS` + `p_mcp_entity` on `ops.connector_connections`; all financial math covered by `scripts/check-financial-math.ts` (`Decimal.js`).
*   **Reliability & Developer Ergonomics:** Zero-credential mock mode for Stripe and Wise; full EN/TH i18n coverage for all new UI labels; Goal G7 dual-pack isolation verified with both `pack.th` and `pack.global`.

---

## Risks & Mitigations

| Risk / Failure Mode | Impact & Blast Radius | Mitigation |
| :--- | :--- | :--- |
| **OFX v1 SGML / `camt.053` XML XXE or billion-laughs DoS** | Process OOM / file disclosure | Reject `<!DOCTYPE` & `<!ENTITY` pre-parse (`422`), configure `fast-xml-parser` with `processEntities: false`, cap payloads at `10 MB` / `10,000` rows. |
| **Webhook cross-tenant injection or env-var secret oracle** | Tenant data pollution or `DATABASE_URL` leak | Route webhooks by `:connectionId` via `SECURITY DEFINER` `ops.resolve_connector_connection`, verify HMAC before writes, enforce `/^ZEROERP_CONN_[A-Z0-9_]+$/` allowlist. |
| **Webhook vs. pull-sync duplicate statement lines** | Broken `0.00` reconciliation variance | Use identical deterministic fingerprint `sha256("connector|...")` + `ops.external_events` unique constraint across both paths; serialize sync with `pg_advisory_xact_lock`. |
| **Tier-1 UI path traversal or RBAC bypass** | Unauthorized module mutation | Strict path regex + `encodeURIComponent` on `:id` + server-side `minRole` enforcement in `createModuleRouter`. |
| **RD Prep column misalignment or missing foreign country code** | Rejected Thai Revenue Department e-filing | Strip `|`/`\r`/`\n` from all fields, project `ops.contacts.ext->>'countryCode'`, and emit explicit validation warnings when required fields are absent. |

---

## Alternatives Considered

*   **Async `TaxRateResolverPort` inside `computeDocumentTaxes`:** Rejected because `computeDocumentTaxes` is pure and synchronous inside DB posting transactions; adding an async port now for deferred Stripe Tax / Avalara would be speculative abstraction. `explicitTaxRate` on `TaxContextLine` keeps posting pure and leaves a clean pre-TX draft-staging seam for future tax APIs.
*   **Separate `ops.connector_sync_runs` Table + `pg-boss` Scheduled Polling in Phase 2A:** Rejected to avoid granting `zeroerp_worker_ro_draft` write privileges on `ops.external_events` and `ops.bank_statement_*` and duplicating audit logs already stored in `ops.bank_statement_imports`. Manual sync + webhooks under `zeroerp_app` prove the connector contract first with zero weakening of worker role isolation.
*   **Hand-Rolled Custom XML Parser:** Rejected in favor of `fast-xml-parser` (`processEntities: false`) plus a tiny OFX v1 SGML closing-tag pre-pass to avoid subtle namespace, attribute, and entity-decoding bugs.
*   **Dedicated `GET /api/v1/modules/ui-manifest` Route:** Rejected in favor of returning role-filtered `ui` metadata on `GET /api/v1/modules`, eliminating route-shadowing risk and an extra startup round-trip.

---

## Detailed Implementation Plan

### Milestone 2A.1 — `@zeroerp/plugin-sdk` & Tier-1 Declarative UI
*   **Create:**
    *   `packages/contracts/src/ui-schema.ts`
    *   `packages/plugin-sdk/package.json`, `tsconfig.json`, `src/index.ts`, `src/builders.ts`, `src/router.ts`, `src/test-harness.ts`, `test/plugin-sdk.test.ts`
    *   `packages/core/src/modules/budgets-module.ts`
    *   `apps/app/src/lib/components/Tier1ScreenRenderer.svelte`
    *   `apps/app/src/routes/modules/[moduleId]/[screenId]/+page.svelte`
    *   `apps/app/test/tier1-renderer.test.ts`
*   **Modify:**
    *   `packages/contracts/src/index.ts`, `packages/contracts/src/module.ts`
    *   `.dependency-cruiser.cjs`, `package.json`, `packages/core/package.json`, `packages/core/src/index.ts`
    *   `packages/runtime/src/module-registry.ts` (role-filtered `ui` on `listOrgModules`)
    *   `apps/api/src/routes/modules.ts` (OpenAPI `createRoute` + `ui` metadata), `apps/api/src/app.ts` (scoped read-only `storage` for MCP tools), `apps/api/src/index.ts` (register `budgetsModule`)
    *   `apps/cli/src/index.ts` (parity for enabled module MCP tools in `zeroerp mcp` + `zeroerp m <moduleId> <command>` runner), `apps/cli/test/cli.test.ts`
    *   `apps/app/src/lib/state/workspace.svelte.ts`, `apps/app/src/lib/components/AppSidebar.svelte`, `apps/app/src/lib/i18n/en.ts`, `th.ts`

### Milestone 2A.2 — `@zeroerp/pack-global` & Migration `0006`
*   **Create:**
    *   `packages/db/migrations/0006_phase2a_global_and_connectors.sql`
    *   `packages/contracts/src/csv.ts` (shared formula-safe CSV helper)
    *   `packages/pack-global/package.json`, `tsconfig.json`, `src/index.ts`, `src/coa.ts`, `src/tax-calculator.ts`, `src/posting-rules.ts`, `src/formatters.ts`, `src/reports.ts`, `test/pack-global.test.ts`
*   **Modify:**
    *   `packages/contracts/src/primitives.ts` (`TaxRegime` + `'sales_tax'`), `packages/contracts/src/localization.ts` (`sales_tax_output`, `explicitTaxRate`), `packages/contracts/src/server.ts` (re-export `csv.ts`)
    *   `packages/db/src/generated/db.d.ts`, `packages/db/test/rls-and-immutability.test.ts`
    *   `packages/ledger/src/accounts.service.ts` (`seedCoa` keeps `VAT_OUTPUT` active in `sales_tax`)
    *   `packages/runtime/src/posting.orchestrator.ts` (pass `explicitTaxRate`, skip Thai Tax Invoice sequence on `sales_tax_output`)
    *   `apps/api/src/routes/entities.ts` (`initialTaxRegime`, `sales_tax` cutover), `apps/api/src/routes/reports.ts` (`GET /api/v1/reports/statutory`), `apps/api/src/index.ts`, `apps/api/src/worker.ts`, `apps/api/package.json`
    *   `apps/app/src/routes/reports/+page.svelte` (dynamic statutory report list)
    *   `.dependency-cruiser.cjs`, `package.json`, `scripts/check-financial-math.ts`, `tests/conformance/dual-pack-conformance.test.ts`

### Milestone 2A.3 — `@zeroerp/connectors`, Stripe/Wise & OFX / `camt.053` Parsers
*   **Create:**
    *   `packages/connectors/package.json`, `tsconfig.json`, `src/index.ts`, `src/stripe.connector.ts`, `src/wise.connector.ts`, `test/connectors.test.ts`
    *   `packages/core/src/statement-parser-xml.ts`, `packages/core/test/statement-parser-formats.test.ts`
    *   `packages/runtime/src/connector-sync.service.ts`, `packages/runtime/test/connector-sync.test.ts`
    *   `apps/api/src/routes/connectors.ts`
*   **Modify:**
    *   `packages/contracts/src/module.ts` (`ExternalConnector`, `NormalizedConnectorEvent`)
    *   `packages/core/package.json` (`fast-xml-parser`), `packages/core/src/statement-parser.ts` (optional `mapper`, format dispatch), `packages/core/src/bank-accounts.service.ts` (nullable `importedByUserId`, widened `sourceFormat`)
    *   `packages/runtime/src/bank-reconciliation.service.ts` (pass `format` through), `packages/runtime/src/index.ts` (wire `ConnectorSyncService`)
    *   `apps/api/src/app.ts`, `apps/api/src/routes/bank-accounts.ts` (`contentText` + `format`), `apps/api/src/routes/webhooks.ts` (`/connectors/:connectorId/:connectionId`), `apps/api/src/index.ts`, `apps/api/package.json`
    *   `apps/app/src/routes/reconciliation/+page.svelte` (accept `.ofx`/`.qfx`/`.xml` + connector sync panel)
    *   `.dependency-cruiser.cjs`, `package.json`, `scripts/check-financial-math.ts`

### Milestone 2A.4 — Thai `ภ.ง.ด. 54` & `ภ.พ. 36` RD Prep E-Filing Generators
*   **Modify:**
    *   `packages/contracts/src/localization.ts` (`StatutoryFilingMeta`, optional `formatText`), `packages/contracts/src/ports.ts` (`counterpartyCountry`)
    *   `packages/pack-th/src/reports.ts` (`formatText` for `pnd54` and `pp36`, reusing shared `csv.ts`), `packages/pack-th/test/pack-th-unit.test.ts`
    *   `packages/runtime/src/close-cockpit.service.ts` (`LEFT JOIN ops.contacts` for `counterpartyCountry`)
    *   `packages/runtime/src/cpa-pack.service.ts` (bundle `06-rd-prep/*.txt`, list in `00-README.txt`, select `sys.entities.tax_id`)
    *   `apps/api/src/routes/reports.ts` (`format=txt`, select `sys.entities.tax_id`)
    *   `apps/app/src/routes/reports/+page.svelte`, `apps/app/src/lib/i18n/en.ts`, `th.ts`

---

## Verification Plan

*   **Milestone 2A.1 Gate:** `bun test packages/contracts packages/plugin-sdk packages/core packages/runtime apps/api/test && bun run test:app && bun run lint && bun run lint:deps && bun run typecheck` — verifies Tier-1 path traversal rejection (`..`, `%2e`, `//`), server-side `minRole` `403`, `ext.budgets` CRUD + disable flow, and zero `{@html}` usage.
*   **Milestone 2A.2 Gate:** `bun run db:migrate && bun run db:codegen && bun run test:db && bun test packages/pack-global tests/conformance/dual-pack-conformance.test.ts && bun run lint && bun run lint:deps && bun run typecheck` — verifies `0006` applies cleanly, `FORCE RLS` + `p_mcp_entity` holds on `ops.connector_connections`, all 22 `SystemAccountRole`s exist in `pack.global`, `sales_tax` outbound/inbound posting is balanced, and both `pack.th` and `pack.global` pass conformance.
*   **Milestone 2A.3 Gate:** `bun test packages/connectors packages/core/test/statement-parser-formats.test.ts packages/runtime/test/connector-sync.test.ts apps/api/test && bun run test:app && bun run lint && bun run lint:deps && bun run typecheck` — verifies Stripe HMAC replay rejection, Wise mock pull-sync, webhook-vs-pull fingerprint dedupe, locked-period skip, `ZEROERP_CONN_*` allowlist rejection, OFX v1/v2 & `camt.053` parsing, and `<!DOCTYPE`/`<!ENTITY` XXE `422` rejection.
*   **Milestone 2A.4 Gate:** `bun run test && bun run openapi:generate && bun run test:app && bun run build && bun run lint && bun run lint:deps && bun run typecheck` — verifies `pnd54` & `pp36` golden RD Prep `.txt` fixtures (Buddhist Era dates, ISO-2 country code, pipe sanitization, Section 70 codes), `format=txt` download, and `06-rd-prep/*.txt` inside the CPA Review Pack ZIP.
