# Zoom Out Review — `zeroerp_v1_architecture.md` (Stage 5)

**Target:** `/home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md` (Lines 1–885)  
**Standard:** `/home/ntsd/.gemini/config/plugins/egm/resources/document_standards/zoom-out-standard.md`  
**Verdict:** **FAIL — Revisions Required** (3 Blockers, 6 Majors, 2 Nits)

### Executive Assessment
*   **Context Sufficiency (Section 0):** Pass overall — the problem statement, Thai statutory nuances, goals, non-goals, and CUJs clearly establish *what* is being built and *why* (minor cleanup needed for leaked internal brainstorm option codes).
*   **Strong Foundations to Keep:** The core accounting spine is well-motivated and sound — PostgreSQL-enforced append-only double-entry balance + GiST period locking, 1-hop synchronous Ops→Ledger transaction (no async split-brain), effective-dated `entity_tax_registrations` + separate `entity_id` for incorporation cutover, 3-layer Read+Draft-Only AI/MCP staging, `LocalizationPack` country isolation, Typst Thai PDF shaping, and `$0` PromptPay Mini-QR dedupe.
*   **Core Architectural Failure Mode:** Despite explicitly splitting Phase 1A to get a single pre-incorporation solo founder onto 30-day live Non-VAT dogfooding quickly, the design builds an enterprise plugin-platform kernel, 12 workspace packages, speculative Phase 2A–2C scaffolding, and multi-tenant SaaS SRE/metering infrastructure upfront — landing **52 of 56** planned file groups in Phase 1A.

---

## 🔴 Blockers

### B1. Speculative `ZeroErpModule` Runtime Plugin Engine & Dynamic Dependency Resolver in Phase 1A (Severe YAGNI & Premature ABI Freeze)
*   **Affected Scope:** `Lines 64, 165, 183, 360-408, 659-661, 693, 701, 717, 737, 783-786, 829, 849, 876`
*   **Standard Violated:** Simplicity & Extensibility (YAGNI, No Architectural Dead-Ends), Root Problem Focus
*   **Simplicity Rationale:** Across all of v1 (Phase 1A and 1B), there are **zero** third-party plugins, **zero** optional `feature` modules, **zero** `connector` modules (all explicitly deferred in Non-Goals, `Lines 70-72`), and only **one** real localization pack (`@zeroerp/pack-th`). Yet Phase 1A mandates building a full OSGi-style runtime module manager: Kahn's-algorithm topological dependency sorting, semver range resolution (`requires`/`optionalRequires`), transactional `enableWithDependencies` / `cascadeDisable` reverse-closure checks, a runtime Service Locator (`provideServices` + `ctx.modules.getService()` with `MODULE_UNDECLARED_DEPENDENCY`), dynamic `/api/v1/m/:moduleId/*` route mounting, a schemaless EAV table (`ops.module_records`), `sys.org_modules`, a Settings Module Manager UI (`Line 849`), chained `A → B → C` module integration tests (`Line 876`), and wrapping 5 non-uninstallable internal domains (`core.ledger`, `core.parties`, `core.invoicing`, `core.expenses`, `core.settlements`) into `ZeroErpModule` descriptors.
    *   Alternative B (`Line 494`) explicitly warns against *"freezing premature ABIs before 30 days of real dogfooding"*, yet Section 5.1 freezes `moduleApiVersion: 1` (including speculative `recordSchemas`, `provideServices`, `tier1Schemas`, `tier2Pages`) with zero external consumers.
    *   It also introduces a **tenant-vs-entity scope mismatch**: `sys.org_modules` enables/configures modules per **org** (`org_id`), whereas `LocalizationPack` is configured per **legal entity** (`sys.entities.active_pack_id`, `Line 693`) so one org can operate entities in different jurisdictions.
*   **Recommendation:** Remove `ZeroErpModule`, `ModuleRegistry`, Kahn's/semver resolver, `provideServices`/`getService`, `sys.org_modules`, `ops.module_records`, `/api/v1/m/:moduleId/*`, and the Module Manager UI from v1 entirely; defer them to Phase 2A when `@zeroerp/plugin-sdk` and the first real optional feature/connector modules exist. In v1, keep only the lean, entity-scoped `LocalizationPack` interface (actually exercised by `@zeroerp/pack-th` and `pack-minimal`) and let TypeScript imports + `dependency-cruiser` enforce the static core DAG.

### B2. Phase 1A Scope Bloat Defeats the 30-Day Pre-Incorporation Dogfooding Goal
*   **Affected Scope:** `Lines 45-65, 557-561, 603-854`
*   **Standard Violated:** Root Problem Focus, Simplicity & Extensibility (YAGNI)
*   **Simplicity Rationale:** Alternative M (`Lines 557-561`) explicitly splits Phase 1A from Phase 1B so HotCode's pre-incorporation founder reaches 30 days of live Non-VAT dogfooding quickly before building corporate VAT/WHT/LINE compliance. Yet **52 of 56 file groups** in the implementation plan are tagged `[Phase 1A]`. Phase 1A currently bundles: the entire `ZeroErpModule` engine, a `sys.drafts` JSONB schema Upcaster Registry when only `v1` exists (`Lines 455, 787-789`), dual-pack conformance tests (listed under Phase 1B `G7` on `Line 60` but pulled into Phase 1A on `Line 775`), all 10 `OpsEventType` payloads (`Line 653`), all Phase 1B `ops.*` tax tables (`Line 701`), a separate memory-capped `worker.ts` OS process, OpenTelemetry + OTLP metrics + Nightly Watchdog, 3 distinct auth flows (including JWT rotating refresh tokens with zero Phase 1A clients), a 7-subcommand CLI (including custom `backup`/`backup verify`), dual MCP transports (`stdio` + Streamable HTTP), Telegram webhook + long-polling + a custom "1-line reply fix" parser (`Lines 96, 467, 813`), and a full multi-locale Founder/CPA bulk-triage SPA (`@tanstack/svelte-table` vim hotkeys + 5-signal risk/outlier engine) when Phase 1A has 1 founder and zero external CPAs (CPA workflows are CUJ 6 / Phase 1B).
*   **Recommendation:** Re-cut Phase 1A ruthlessly around **G1 (solo pre-incorporation Non-VAT live ops)**:
    1. Drop the `ZeroErpModule` engine, Upcaster Registry (keep just the `schema_version = 1` column), unused JWT refresh-token auth, `sys.org_usage_ledger`, OTel/OTLP, and separate worker container.
    2. Defer full CPA View, per-user i18n locale switching, bulk vim-triage (`j`/`k`/`a`/`e`/`x`), statistical outlier risk scoring, and `pack-minimal` conformance (`G7`) to Phase 1B (Phase 1A needs a clean chronological Approval Inbox with a collapsible journal preview and duplicate warnings).
    3. Drop Telegram's "1-line reply fix" parser — the mobile PWA Edit deep-link already handles edits without maintaining a third mutation surface.

### B3. Broken Layer Boundaries & Architectural Contradictions Across `contracts`, `ledger`, and `pack-th`
*   **Affected Scope:** `Lines 161-166, 175-178, 201-206, 301-304, 388, 657, 667-670, 727-729, 767-774`
*   **Standard Violated:** Anti-Weeds (Right Placement / Architectural Fit), Simplicity & Extensibility (No Architectural Dead-Ends)
*   **Simplicity Rationale:** Four concrete design details directly violate the document's own acyclic DAG invariants and multi-currency ledger requirements:
    1. **Server HTTP framework & browser CSS leaked into Layer 0 (`@zeroerp/contracts`):** `packages/contracts` is declared *"Zero I/O, 100% Browser + Bun safe"* (`Line 161`) and imported by `apps/app`, `packages/ledger`, and `apps/cli`. Yet `ZeroErpModule.registerRoutes` (`Line 388`, `File 12`) returns `Hono` (coupling Layer 0 to the server HTTP framework), while `packages/contracts/src/ui-tokens.ts` (`File 14`, `Lines 667-670`) places CSS custom properties (`--zero-*`) and Phase 2C Shadow DOM slot IDs into a shared domain/server package.
    2. **`LedgerIntegrityAuditor` violates `ledger` ↔ `ops` isolation:** `packages/ledger/src/auditor.service.ts` (`File 27`, `Lines 727-729`) lives in `packages/ledger` — which is CI-forbidden from importing `core` or knowing about `ops.*` (`Lines 202, 255`) — yet claims to verify *"subledger AR/AP control equality, zero sequence gaps, and `BlobStore` attachment existence"*. AR/AP subledgers and `ops.document_sequences` belong to `ops.*`, not `ledger.*`.
    3. **`pack-th` reports & MCP tools have no data-access port:** `packages/pack-th` is restricted to importing `@zeroerp/contracts` only (`Line 204`), yet `reports.ts` (`File 38`) and `mcp-tools.ts` (`File 37`, e.g., `th_preview_pp30`) must aggregate persisted `ops.document_tax_lines` / `ops.tax_documents`, while `LedgerQueryPort` (`Line 657`) only exposes ledger-layer queries.
    4. **Multi-currency `ledger.journal_lines` `CHECK` constraint blocks FX revaluation (`Lines 301-304`):** Requiring `(base_debit > 0 AND tx_debit > 0) OR (base_credit > 0 AND tx_credit > 0)` makes it impossible to post `PeriodFXRevaluationPosted` (or `ROUNDING_VARIANCE`) against a foreign-currency account where functional currency (`THB`) adjusts by `±฿500` while the foreign-currency balance (`USD`) changes by `0.00`, without either failing the constraint or corrupting the USD balance.
*   **Recommendation:**
    1. Keep `@zeroerp/contracts` strictly pure domain types/schemas (no `Hono` dependency; move `--zero-*` CSS tokens into `apps/app`).
    2. Split integrity auditing: keep `ledger.*`-internal invariant checks inside `ledger`, and place cross-schema reconciliation (`ops` AR/AP == `ledger` controls, `ops.document_sequences` gaps, `BlobStore` SHA-256 verification) in the composition root (`runtime`/`apps/api`).
    3. Keep `pack-th` 100% pure/zero-I/O by having `core`/composition fetch posted tax snapshots and pass typed snapshot DTOs into pure `pack-th` report formatters and tax estimators (or explicitly declare a minimal read-only `TaxSnapshotQueryPort`).
    4. Fix the `journal_lines` invariant so functional-currency-only adjustment lines (`tx_debit = 0, tx_credit = 0` when `entry_type IN ('fx_revaluation', ...)` or `ROUNDING_VARIANCE`) are representable cleanly.

---

## 🟡 Majors

### M1. Over-Fragmented 12-Workspace Monorepo for 1–3 File Internal Server Modules
*   **Affected Scope:** `Lines 156-207, 491-495, 611-854`
*   **Standard Violated:** Simplicity & Extensibility (Minimalist Data Flow, YAGNI)
*   **Simplicity Rationale:** Partitioning internal backend code into 9 `packages/*` workspaces (`contracts`, `db`, `core`, `ledger`, `pack-th`, `runtime`, `mcp`, `ai`, `channels`) plus 3 `apps/*` creates 12 `package.json`/tsconfig boundaries and port indirection layers for modules that contain 1–3 files each in v1 (`channels` = 1 file in 1A, `mcp` = 2 files, `ai` = 3 files, `runtime` = 3 files) and are never published standalone on npm. Alternative B (`Line 494`) rejects a modular monolith claiming it *"weakens browser-bundle isolation"*, which is a false dichotomy: separating `packages/contracts` (browser-safe) and `packages/pack-th` (country-pack isolation) from one modular backend package (`packages/server` or `apps/api/src/{db,ledger,core,mcp,ai,channels}`) enforced by the exact same `dependency-cruiser` rules (`File 4`) guarantees identical browser purity and acyclic domain boundaries while cutting half the workspace scaffolding and eliminating `packages/runtime` as a separate glue package.
*   **Recommendation:** Collapse the internal backend packages into 4–5 workspaces for v1 (`packages/contracts`, `packages/pack-th`, `packages/engine` [with `dependency-cruiser`-enforced internal `db/`, `ledger/`, `core/`, `mcp/`, `ai/`, `channels/` folders], `apps/api`, `apps/app`, `apps/cli`). Extract individual npm packages in Phase 2A only when external packages genuinely depend on them.

### M2. Redundant `ops.domain_events` Table & Five Overlapping Audit Trails
*   **Affected Scope:** `Lines 234, 318-352, 653, 701, 793`
*   **Standard Violated:** Simplicity & Extensibility (Minimalist Data Flow, YAGNI)
*   **Simplicity Rationale:** Alternative F (`Line 519`) wisely rejects an event bus in favor of a 1-hop synchronous call inside one PostgreSQL transaction. Yet the design still creates and writes an event-sourcing table (`ops.domain_events` with `DomainEventEnvelope`, `schemaVersion`, `correlationId`, `idempotencyKey`) with **zero subscribers**, alongside: (1) `ops.*` document tables (with `issuer_snapshot_jsonb` + `document_tax_lines`), (2) `ledger.journal_entries` (already storing `source_module`, `source_type`, `source_event_id`, `trace_id`, `posted_by_user_id`), (3) `sys.draft_revisions`, and (4) `sys.audit_log`. Writing five overlapping historical records per transaction inflates schema, migration, and storage complexity without a consumer.
*   **Recommendation:** Drop `ops.domain_events` in v1. Pass a typed in-memory `PostingInput` directly from the `ops.*` write step to `pack.buildPostingPlan()`, and key `ledger.journal_entries` idempotency directly on `(entity_id, source_type, source_id)` referencing the operational document/payment/reversal UUID. Consider also folding pre-post draft edits into `sys.audit_log` (or keeping raw OCR snapshot on `sys.drafts`) rather than maintaining a separate `sys.draft_revisions` table in Phase 1A.

### M3. Premature Operational Complexity: Separate Worker Process, Full OpenTelemetry Stack & Out-of-Scope SaaS Quota Ledger
*   **Affected Scope:** `Lines 73, 172, 193-194, 213-216, 466, 575-580, 629, 693, 809, 821, 831-833`
*   **Standard Violated:** Simplicity & Extensibility (Premature Optimization, YAGNI), Root Problem Focus (Non-Goals Violation)
*   **Simplicity Rationale:**
    *   Mandating a separate memory-capped `worker.ts` OS process in `docker-compose.yml` and `zeroerp dev` in Phase 1A to survive *"200–500 receipt bursts before Thai VAT/WHT deadlines"* (`Line 575`) prematurely optimizes for a multi-SME Phase 1B/3 burst profile before a single pre-incorporation receipt is processed (Typst PDF rendering isn't even introduced until Phase 1B).
    *   Wiring `@hono/otel`, distributed tracing, 5 custom OTLP metrics (including `zeroerp_ota_rollbacks_total` for a Phase 2B feature!), and an automated Nightly Integrity Watchdog in Phase 1A adds heavy telemetry dependencies with no collector in a self-hosted dev setup.
    *   Adding `sys.org_usage_ledger` per-org OCR/token quota metering into the Apache 2.0 core contradicts **Non-Goals (`Line 73`)**, which explicitly keeps managed OCR/LLM quota routing out-of-tree in Phase 3 Cloud.
*   **Recommendation:** Run `pg-boss` in-process inside `apps/api` with bounded concurrency (`concurrency: 2`) in Phase 1A (supporting an optional `--worker` split when actual memory bursts occur); replace OTel/OTLP in Phase 1A with a simple `correlation_id` UUID + `pino` JSON logs + manual `zeroerp ledger verify`; remove `sys.org_usage_ledger` from Apache 2.0 v1 (use a simple env-configured daily cap if BYOK runaway protection is desired).

### M4. Reinventing Auth, SQL Migration Runner & Dual-Backend `BlobStore` Instead of Leveraging Ecosystem Standards
*   **Affected Scope:** `Lines 474, 683-685, 693, 823-825, 853`
*   **Standard Violated:** Leverage Existing (Platform Standards, Identify Anti-Patterns)
*   **Simplicity Rationale:**
    *   The plan hand-rolls authentication, sessions, RBAC memberships, scoped API keys, **and** JWT Bearer + rotating refresh tokens (`sys.users`, `sys.sessions`, `sys.api_keys`, `apps/api/src/middleware/auth.ts`) — even though Phase 1A has zero JWT clients (`apps/cli` calls `@zeroerp/runtime` locally; Capacitor is Phase 2B). Bespoke auth + refresh-token rotation in a financial app is an avoidable security risk and maintenance sink.
    *   `packages/db/src/migrator.ts` (`File 17`) builds a custom `public._migrations` runner when Kysely already includes `Migrator` (and battle-tested SQL runners like `dbmate` / `node-pg-migrate` exist).
    *   `packages/db/src/blob-store.ts` (`File 17`) maintains two custom backends (`LocalFsBlobStore` + `S3BlobStore`, including `presign` on local disk, which requires a bespoke signed-URL HTTP route) instead of standardizing on one S3 interface (e.g., Bun's native S3 client / `@aws-sdk/client-s3` + MinIO in Docker) or serving local files behind existing session auth without `presign`.
    *   `zeroerp backup` / `backup verify` (`File 56`) builds custom backup/restore orchestration in Phase 1A when standard `pg_dump`/`pg_restore` suffices.
*   **Recommendation:** Adopt an established Hono/Kysely-compatible auth library (e.g., Better Auth with sessions + API keys) and remove JWT rotating refresh tokens from Phase 1A; use Kysely's built-in `Migrator` (or `dbmate`) instead of a custom SQL runner; simplify `BlobStore` to local-file authenticated streaming in Phase 1A (or S3-only with MinIO); defer custom `zeroerp backup` CLI orchestration past Phase 1A.

### M5. PostgreSQL Cluster-Role Proliferation (`ledger_writer` + 4 Roles) Hurts Cold-Start & Managed DB Portability
*   **Affected Scope:** `Lines 235, 253, 309, 507, 629, 677, 681, 689`
*   **Standard Violated:** Simplicity & Extensibility, Leverage Existing (Platform Standards)
*   **Simplicity Rationale:** Running `CREATE ROLE` (`zeroerp_app`, `ledger_writer`, `zeroerp_mcp_ro_draft`) inside SQL migration `0001_roles_and_schemas.sql` requires cluster-global superuser/`CREATEROLE` privileges and 3–4 separate credentials. This fails on common managed PostgreSQL providers (Supabase, Neon, restricted RDS/Render) and adds friction to `bunx zeroerp dev` against a developer's local Postgres (`CUJ 7` / `G5`). Moreover, `SET LOCAL ROLE ledger_writer` (`Lines 235, 309`) is **not** a true security boundary if `zeroerp_app` is a member of `ledger_writer` (any code running on `zeroerp_app` can invoke `SET LOCAL ROLE ledger_writer`); it only adds operational fragility on hosts restricting `SET ROLE`. Separately, configuring `statement_timeout = '5s'` globally on the `zeroerp_app` pool (`Line 677`) while sharing that pool with `pg-boss` (`Line 507`) and full-year GL/Trial Balance reports risks spurious query timeouts.
*   **Recommendation:** Eliminate the `ledger_writer` role and `SET LOCAL ROLE` ceremony: `zeroerp_app` with `INSERT`-only on `ledger.*` (`REVOKE UPDATE, DELETE, TRUNCATE`) + `BEFORE UPDATE OR DELETE` trigger + `CHECK (posted_by_actor_type = 'human')` + `xid8` trigger + `DEFERRED` balance trigger enforces identical ledger invariants with less friction. Move cluster-role provisioning out of SQL migrations into an optional Docker/bootstrap script so managed DBs without `CREATEROLE` can run migrations cleanly, and apply `statement_timeout = '5s'` via `SET LOCAL` inside transactional posting helpers rather than globally on a shared pool.

### M6. Severe Altitude Drops & Phase 2B/2C Implementation Weeds in the v1 Architecture
*   **Affected Scope:** `Lines 262-306, 326-352, 376-403, 417-440, 456, 473-482, 572, 577, 584, 603-854`
*   **Standard Violated:** Anti-Weeds (Altitude Control — Premature Detail)
*   **Simplicity Rationale:**
    *   Despite placing Phase 2A–2C in **Non-Goals** (`Lines 70-72`), the v1 architecture specifies their internal implementation mechanics in detail: `CapacitorUpdater.notifyAppReady()` 3-crash revert loops, R2 CDN `.zip` egress, offline Ed25519 HSM key pinning, `/p/[pluginId]/[...subpath]/+page.svelte`, `<zero-plugin-host>`, SHA-256 SRI ESM URLs, `document.adoptedStyleSheets`, and Tailwind v4 `@property` hoisting (`Lines 480-481, 572, 577, 584`). It also leaks speculative Phase 2B/2C scaffolding into Phase 1A code: `GET /api/v1/meta/compatibility`, `426 Upgrade Required` client handlers, `GET /runtime-config.json` (unnecessary when `apps/api` serves the SPA same-origin via relative `/api/v1/*` URLs!), `ui-tokens.ts` placeholder types, and unimplemented `eInvoiceSerializer` / `documentSigner` / `ExternalConnector` interfaces (`Lines 437-438, 661, 669, 821, 841`).
    *   High-level architecture sections drop prematurely into raw SQL DDL (`Lines 262-306`), literal SQL `UPDATE` strings (`Line 456`), exact HTTP error-code enums, and framework-level reactivity workarounds (`@tanstack/svelte-table` `get data()` getter on `Line 475`).
    *   `File 7` (`Lines 635-637`) proposes authoring a duplicate 10-section `SPEC.md` mirroring this 885-line architecture doc, guaranteeing two-spec documentation drift.
*   **Recommendation:** Delete all Phase 2B/2C internal specifications from this v1 doc, replacing them with a concise 3-bullet "Phase 2+ Seams Preserved" checklist (static SPA, versioned `/api/v1/*`, `org_id` RLS). Remove `/runtime-config.json`, `/api/v1/meta/compatibility`, `426` handling, `ExternalConnector`, `eInvoiceSerializer`, `documentSigner`, and `ui-tokens.ts` placeholders from Phase 1A. Lift Sections 3–7 out of raw SQL/code weeds (leave concrete DDL and file-level specifics for the Zoom-In stage) and drop the redundant `SPEC.md` deliverable.

---

## 🟢 Nits

### N1. Opaque Brainstorm Option Codes & Missing External Reference Leaked Into Document
*   **Affected Scope:** `Lines 158, 481, 491, 493, 495, 501, 507, 513, 519, 531, 537, 539, 543, 551, 555, 561, 590, 605`
*   **Standard Violated:** Context Sufficiency
*   **Simplicity Rationale:** The document repeatedly cites internal shorthand codes (`1A`, `1B`, `1C`, `2A + Plugin MCP`, `3A/3B/3C`, `4A`, `5A`, `6A`, `7A`, `8A`, `9A`, `10A/10B/10C`) and references `concepts_brief.md` (`Line 590`), which does not exist in the repository. A fresh reader cannot decode these tags.
*   **Recommendation:** Strip all option code tags (`1B`, `5A`, `4A`, etc.) and remove the broken `concepts_brief.md` reference; the surrounding prose already stands cleanly on its own.

### N2. Goal `G7` Phase Assignment Mismatch (`Phase 1B` vs. `[Phase 1A]`)
*   **Affected Scope:** `Lines 53-60, 775-777`
*   **Standard Violated:** Context Sufficiency / Root Problem Focus
*   **Simplicity Rationale:** `G7 (Zero Country Conditionals in Core)` is assigned to **Phase 1B** (`Line 60`), yet `File 39` (`Line 775`) tags `pack-minimal.stub.ts` and `dual-pack-conformance.test.ts` as `[Phase 1A]`.
*   **Recommendation:** Tag `pack-minimal.stub.ts` and `dual-pack-conformance.test.ts` as `[Phase 1B]` to match `G7`.
