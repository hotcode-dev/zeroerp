# Stage 5 — Initial Zoom Out Review Report

* **Target:** [zeroerp_v1_architecture.md](file:///home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md#L1-L885) (Full file, `Lines 1–885`)
* **Standard:** [zoom-out-standard.md](file:///home/ntsd/.gemini/config/plugins/egm/resources/document_standards/zoom-out-standard.md)
* **Reviewer Status:** `egm-zoom-out` — `completed`
* **Verdict:** **FAIL — Revisions Required** (`3 🔴 Blockers`, `6 🟡 Majors`, `2 🟢 Nits`)

## Executive Assessment

* **Context Sufficiency (Section 0):** Pass overall — the problem statement, Thai statutory rules, goals, non-goals, and CUJs establish *what* is being built and *why* (minor cleanup needed for leaked brainstorm option codes).
* **Foundations Worth Keeping:** PostgreSQL-enforced append-only double-entry balance and GiST period locking, 1-hop synchronous Ops→Ledger posting inside one database transaction, effective-dated `ops.entity_tax_registrations` plus separate `entity_id` for incorporation cutover, 3-layer Read+Draft-Only AI/MCP staging, `LocalizationPack` country isolation, Typst Thai PDF shaping, and `$0` PromptPay Mini-QR deduplication.
* **Primary Architectural Failure Mode:** Despite splitting Phase 1A from Phase 1B so a solo pre-incorporation founder can reach 30-day live Non-VAT operations quickly, the design builds an enterprise plugin-platform kernel, 12 workspace packages, speculative Phase 2A–2C scaffolding, and multi-tenant SaaS observability/metering upfront—placing **52 of 56** file groups into Phase 1A.

---

## 🔴 Blockers

### S5-B1. Speculative `ZeroErpModule` Runtime Plugin Engine & Dynamic Dependency Resolver in Phase 1A
* **Affected Scope:** `Lines 64, 165, 183, 360–408, 659–661, 693, 701, 717, 737, 783–786, 829, 849, 876`
* **Standard Violated:** Simplicity & Extensibility (YAGNI, No Architectural Dead-Ends), Root Problem Focus
* **Finding:** Across all of v1 (Phase 1A and Phase 1B), there are zero third-party plugins, zero optional `feature` modules, zero `connector` modules (all deferred in Non-Goals, `Lines 70–72`), and only one real localization pack (`@zeroerp/pack-th`). Yet Phase 1A mandates building a full runtime module kernel: Kahn's-algorithm topological sorting, semver range resolution (`requires`/`optionalRequires`), transactional `enableWithDependencies` / `cascadeDisable` reverse-closure checks, a runtime Service Locator (`provideServices` + `ctx.modules.getService()` with `MODULE_UNDECLARED_DEPENDENCY`), dynamic `/api/v1/m/:moduleId/*` route mounting, a schemaless EAV table (`ops.module_records`), `sys.org_modules`, a Settings Module Manager UI (`Line 849`), chained `A → B → C` module integration tests (`Line 876`), and wrapping 5 non-uninstallable internal domains (`core.ledger`, `core.parties`, `core.invoicing`, `core.expenses`, `core.settlements`) into `ZeroErpModule` descriptors.
  * Alternative B (`Line 494`) warns against locking contracts before 30 days of operational validation, yet Section 5.1 freezes `moduleApiVersion: 1` (including speculative `recordSchemas`, `provideServices`, `tier1Schemas`, `tier2Pages`) with zero external consumers.
  * It introduces an **org-vs-entity scope mismatch**: `sys.org_modules` toggles modules per `org_id`, whereas `LocalizationPack` is selected per legal entity (`sys.entities.active_pack_id`, `Line 693`) so one org can run entities in different countries.
* **Recommendation:** Remove `ZeroErpModule`, `ModuleRegistry`, Kahn's/semver resolution, `provideServices`/`getService`, `sys.org_modules`, `ops.module_records`, `/api/v1/m/:moduleId/*`, and the Module Manager UI from v1; defer them to Phase 2A when `@zeroerp/plugin-sdk` and real optional feature/connector modules exist. In v1, retain only the entity-scoped `LocalizationPack` interface (exercised by `@zeroerp/pack-th` and `pack-minimal`) and enforce static core boundaries via TypeScript imports and `dependency-cruiser`.

### S5-B2. Phase 1A Scope Bloat Defeats the 30-Day Pre-Incorporation Validation Goal
* **Affected Scope:** `Lines 45–65, 557–561, 603–854`
* **Standard Violated:** Root Problem Focus, Simplicity & Extensibility (YAGNI)
* **Finding:** Alternative M (`Lines 557–561`) splits Phase 1A from Phase 1B so the pre-incorporation founder reaches 30 days of live Non-VAT operation quickly before building corporate VAT/WHT/LINE compliance. Yet **52 of 56** file groups in the Detailed Implementation Plan are tagged `[Phase 1A]`. Phase 1A currently bundles: the `ZeroErpModule` engine, a `sys.drafts` JSONB schema Upcaster Registry when only `v1` exists (`Lines 455, 787–789`), dual-pack conformance tests (listed under Phase 1B `G7` at `Line 60` but scheduled in Phase 1A at `Line 775`), all 10 `OpsEventType` payloads (`Line 653`), all Phase 1B `ops.*` tax tables (`Line 701`), a separate memory-capped `worker.ts` container, OpenTelemetry + OTLP metrics + Nightly Watchdog, 3 auth flows (including JWT rotating refresh tokens with zero Phase 1A clients), a 7-subcommand CLI (including custom `backup`/`backup verify`), dual MCP transports (`stdio` + Streamable HTTP), Telegram webhook + long-polling + a custom `"1-line reply fix"` parser (`Lines 96, 467, 813`), and a full multi-locale Founder/CPA bulk-triage SPA (`@tanstack/svelte-table` vim hotkeys + 5-signal outlier risk engine) before any external CPA exists.
* **Recommendation:** Re-cut Phase 1A around **G1 (solo pre-incorporation Non-VAT live operations)**:
  1. Defer the `ZeroErpModule` engine, Upcaster Registry (keep only the `schema_version = 1` column), JWT rotating refresh tokens, `sys.org_usage_ledger`, OTel/OTLP, and separate worker container.
  2. Defer full CPA View, per-user i18n locale switching, bulk vim-triage (`j`/`k`/`a`/`e`/`x`), statistical outlier risk scoring, and `pack-minimal` conformance (`G7`) to Phase 1B. Phase 1A needs a chronological Approval Inbox with collapsible journal preview and duplicate warnings.
  3. Drop Telegram's `"1-line reply fix"` parser — the mobile PWA Edit deep-link already handles edits without adding a third mutation surface.

### S5-B3. Broken Layer Boundaries & Architectural Contradictions Across `contracts`, `ledger`, and `pack-th`
* **Affected Scope:** `Lines 161–166, 175–178, 201–206, 301–304, 388, 657, 667–670, 727–729, 767–774`
* **Standard Violated:** Anti-Weeds (Right Placement), Simplicity & Extensibility (No Architectural Dead-Ends)
* **Finding:** Four concrete specifications contradict the document's own acyclic DAG invariants and multi-currency ledger rules:
  1. **Server HTTP framework & browser CSS leaked into Layer 0 (`@zeroerp/contracts`):** `packages/contracts` is declared zero-I/O and browser-safe (`Line 161`), yet `ZeroErpModule.registerRoutes` (`Line 388`, Item 12) returns `Hono`, while `packages/contracts/src/ui-tokens.ts` (`Lines 667–670`) places CSS custom properties (`--zero-*`) and Phase 2C Shadow DOM slot IDs into a shared domain/server package.
  2. **`LedgerIntegrityAuditor` violates `ledger` ↔ `ops` isolation:** `packages/ledger/src/auditor.service.ts` (`Lines 727–729`) sits inside `packages/ledger`—which cannot import `core` or own `ops.*` (`Lines 202, 255`)—yet checks *"subledger AR/AP control equality, zero sequence gaps, and `BlobStore` attachment existence"*.
  3. **`pack-th` reports & MCP tools lack a data-access port:** `packages/pack-th` may import `@zeroerp/contracts` only (`Line 204`), yet `reports.ts` (Item 38) and `mcp-tools.ts` (Item 37) must aggregate persisted `ops.document_tax_lines` / `ops.tax_documents`, while `LedgerQueryPort` (`Line 657`) only covers ledger queries.
  4. **`ledger.journal_lines` `CHECK` constraint blocks FX revaluation (`Lines 301–304`):** Requiring `(base_debit > 0 AND tx_debit > 0) OR (base_credit > 0 AND tx_credit > 0)` makes `PeriodFXRevaluationPosted` (and `ROUNDING_VARIANCE`) impossible on a foreign-currency account where functional currency (`THB`) adjusts while foreign currency (`USD`) changes by `0.00`.
* **Recommendation:**
  1. Keep `@zeroerp/contracts` strictly pure domain types/schemas (no `Hono`; move `--zero-*` CSS tokens into `apps/app`).
  2. Keep `ledger.*`-only checks in `packages/ledger` and move cross-schema reconciliation (`ops` AR/AP vs `ledger` controls, `ops.document_sequences` gaps, `BlobStore` checks) to the Layer 3/4 composition layer.
  3. Keep `pack-th` zero-I/O by passing persisted tax-snapshot DTOs into pure `pack-th` formatters or declaring a minimal read-only `TaxSnapshotQueryPort`.
  4. Update the `journal_lines` constraint so functional-currency-only adjustment lines (`tx_debit = 0, tx_credit = 0` on `fx_revaluation` / `ROUNDING_VARIANCE`) are valid without corrupting foreign-currency balances.

---

## 🟡 Majors

### S5-M1. Over-Fragmented 12-Workspace Monorepo for 1–3 File Internal Server Modules
* **Affected Scope:** `Lines 156–207, 491–495, 611–854`
* **Standard Violated:** Simplicity & Extensibility (Minimalist Data Flow, YAGNI)
* **Finding:** Splitting internal backend code across 9 `packages/*` workspaces (`contracts`, `db`, `core`, `ledger`, `pack-th`, `runtime`, `mcp`, `ai`, `channels`) plus 3 `apps/*` creates 12 workspace boundaries and port indirection layers for modules holding 1–3 files each in v1 (`channels` = 1 file in 1A, `mcp` = 2, `ai` = 3, `runtime` = 3) that are never published standalone. Separating `packages/contracts` and `packages/pack-th` from one internal `packages/engine` (with `dependency-cruiser`-enforced `db/`, `ledger/`, `core/`, `mcp/`, `ai/`, `channels/` directories) preserves identical browser-bundle isolation and domain DAG boundaries with half the workspace scaffolding.
* **Recommendation:** Collapse v1 workspaces to 5–6 (`packages/contracts`, `packages/pack-th`, `packages/engine`, `apps/api`, `apps/app`, `apps/cli`), extracting separate npm packages in Phase 2A only when external consumers exist.

### S5-M2. Redundant `ops.domain_events` Table & Five Overlapping Audit Trails
* **Affected Scope:** `Lines 234, 318–352, 653, 701, 793`
* **Standard Violated:** Simplicity & Extensibility (Minimalist Data Flow, YAGNI)
* **Finding:** Alternative F (`Line 519`) rejects an event bus in favor of a 1-hop synchronous transaction, yet the design still persists `ops.domain_events` with zero subscribers alongside four other audit trails: `ops.*` document snapshots, `ledger.journal_entries` (`source_module`, `source_type`, `source_event_id`, `trace_id`), `sys.draft_revisions`, and `sys.audit_log`.
* **Recommendation:** Drop `ops.domain_events` in v1; pass a typed in-memory `PostingInput` directly from the `ops.*` write step to `pack.buildPostingPlan()` and key `ledger.journal_entries` idempotency directly on `(entity_id, source_type, source_id)`. Consider folding pre-post draft edits into `sys.audit_log` in Phase 1A.

### S5-M3. Premature Operational Complexity: Separate Worker Process, Full OpenTelemetry Stack & Out-of-Scope SaaS Quota Ledger
* **Affected Scope:** `Lines 73, 172, 193–194, 213–216, 466, 575–580, 629, 693, 809, 821, 831–833`
* **Standard Violated:** Simplicity & Extensibility (Premature Optimization, YAGNI), Root Problem Focus (Non-Goals Violation)
* **Finding:**
  * Mandating a separate memory-capped `worker.ts` container in Phase 1A for *"200–500 receipt bursts before Thai VAT/WHT deadlines"* (`Line 575`) prematurely optimizes for Phase 1B/3 multi-SME traffic before Typst PDF rendering even ships.
  * Wiring `@hono/otel`, distributed tracing, 5 custom OTLP metrics (including Phase 2B `zeroerp_ota_rollbacks_total`), and an automated Nightly Watchdog in Phase 1A adds telemetry stack overhead with no collector in local self-hosted dev.
  * Putting `sys.org_usage_ledger` SaaS quota metering into the Apache 2.0 core contradicts **Non-Goals (`Line 73`)**, which keeps managed OCR/LLM quota routing out-of-tree in Phase 3 Cloud.
* **Recommendation:** Run `pg-boss` in-process inside `apps/api` with bounded concurrency (`concurrency: 2`) in Phase 1A (keeping `--worker` split optional); replace OTel/OTLP in Phase 1A with `correlation_id` + `pino` JSON logs + manual `zeroerp ledger verify`; remove `sys.org_usage_ledger` from Apache 2.0 v1.

### S5-M4. Reinventing Auth, SQL Migration Runner & Dual-Backend `BlobStore`
* **Affected Scope:** `Lines 474, 683–685, 693, 823–825, 853`
* **Standard Violated:** Leverage Existing (Platform Standards)
* **Finding:** Hand-rolling sessions, RBAC, API keys, and JWT rotating refresh tokens (with zero Phase 1A JWT clients), writing a custom `migrator.ts` runner instead of Kysely's `Migrator` or `dbmate`, maintaining dual `LocalFsBlobStore` + `S3BlobStore` with bespoke local signed-URL routes, and building custom `zeroerp backup` CLI orchestration in Phase 1A duplicates established tools.
* **Recommendation:** Adopt an established Hono/Kysely-compatible auth library (e.g., Better Auth) and drop JWT refresh tokens in Phase 1A; use Kysely's `Migrator` (or `dbmate`); use authenticated local-file streaming or S3/MinIO only in Phase 1A; rely on standard `pg_dump`/`pg_restore` in Phase 1A.

### S5-M5. PostgreSQL Cluster-Role Proliferation Hurts Cold-Start & Managed DB Portability
* **Affected Scope:** `Lines 235, 253, 309, 507, 629, 677, 681, 689`
* **Standard Violated:** Simplicity & Extensibility, Leverage Existing
* **Finding:** Executing `CREATE ROLE` inside SQL migration `0001_roles_and_schemas.sql` requires superuser/`CREATEROLE` privileges and fails on managed PostgreSQL hosts (Supabase, Neon, restricted RDS) while adding cold-start friction for local dev. Furthermore, `SET LOCAL ROLE ledger_writer` is not a real security boundary when `zeroerp_app` is a member of `ledger_writer`. Pool-wide `statement_timeout = '5s'` on the shared pool (`Line 677`) also risks aborting `pg-boss` and full-year GL reports.
* **Recommendation:** Drop `ledger_writer` and `SET LOCAL ROLE` (use `zeroerp_app` with `INSERT`-only on `ledger.journal_entries`/`journal_lines` + immutability triggers + `CHECK` constraints), move cluster-role creation out of migrations into an optional bootstrap script, and apply `statement_timeout = '5s'` via `SET LOCAL` inside posting transactions only.

### S5-M6. Severe Altitude Drops & Phase 2B/2C Implementation Weeds in the v1 Architecture
* **Affected Scope:** `Lines 262–306, 326–352, 376–403, 417–440, 456, 473–482, 572, 577, 584, 603–854`
* **Standard Violated:** Anti-Weeds (Altitude Control)
* **Finding:** Despite placing Phase 2A–2C in Non-Goals (`Lines 70–72`), the v1 architecture details `CapacitorUpdater.notifyAppReady()`, R2 CDN `.zip` egress, offline Ed25519 HSM keys, `/p/[pluginId]/[...subpath]`, `<zero-plugin-host>`, SRI ESM URLs, `adoptedStyleSheets`, and Tailwind v4 `@property` hoisting (`Lines 480–481, 572, 577, 584`), and pulls `/runtime-config.json`, `/api/v1/meta/compatibility`, `426` handling, `ui-tokens.ts`, and unimplemented Phase 2 interfaces into Phase 1A. High-level sections also drop into raw SQL DDL and Svelte reactivity getters, and Item 7 (`Lines 635–637`) duplicates the architecture into a separate `SPEC.md`.
* **Recommendation:** Replace Phase 2B/2C internal mechanics with a 3-bullet "Phase 2+ Seams Preserved" checklist; strip Phase 2B/2C placeholder routes/ports from Phase 1A; lift Sections 3–7 out of raw SQL/code details; drop duplicate `SPEC.md`.

---

## 🟢 Nits

### S5-N1. Opaque Brainstorm Option Codes & Missing `concepts_brief.md` Reference
* **Affected Scope:** `Lines 158, 481, 491–561, 590, 605`
* **Finding:** Internal option codes (`1A`–`10C`) and an unlinked `concepts_brief.md` leak into the document without definition.
* **Recommendation:** Remove all option code tags and the broken `concepts_brief.md` reference.

### S5-N2. Goal `G7` Phase Assignment Mismatch (`Phase 1B` vs. `[Phase 1A]`)
* **Affected Scope:** `Lines 53–60, 775–777`
* **Finding:** `G7` is listed under Phase 1B (`Line 60`), while Item 39 (`Line 775`) tags `pack-minimal.stub.ts` and `dual-pack-conformance.test.ts` as `[Phase 1A]`.
* **Recommendation:** Align `pack-minimal.stub.ts` and `dual-pack-conformance.test.ts` to `[Phase 1B]` to match `G7`.
