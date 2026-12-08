# Stage 9 — Implementation Readiness Report (`DetailedRange: Lines 603–885`)

* **Target:** [zeroerp_v1_architecture.md](file:///home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md#L603-L885) (`DetailedRange: Lines 603–885`)
* **Standard:** [implementation-readiness-standard.md](file:///home/ntsd/.gemini/config/plugins/egm/resources/document_standards/implementation-readiness-standard.md)
* **Verdict:** **FAIL — Revisions Required** (`12 🔴 Blockers`, `12 🟡 Majors`, `6 🟢 Nits` deduplicated across 3 reviewers)

## Reviewer Status

| Reviewer | Scope | Standard | Status | Raw Counts |
| :--- | :--- | :--- | :--- | :--- |
| `egm-implementation-readiness` | `Lines 603–885` | `implementation-readiness-standard.md` | `completed` | 10 🔴, 8 🟡, 2 🟢 |
| `egm-codebase-details` | `Lines 603–885` | `implementation-readiness-standard.md` | `completed` | 7 🔴, 7 🟡, 7 🟢 |
| `egm-style` | `Lines 603–885` | Style & Copy-Edit Rubric | `completed` | 3 🔴, 9 🟡, 4 🟢 |

---

## 🔴 Blockers

### S9-B1. Wildcard Globs, Brace Expansions, Missing Mandatory Files, Orphaned Exports & Duplicate `ModuleStoragePort` Ownership
* **Sources:** `egm-implementation-readiness` B1, `egm-codebase-details` M6 (part 3) & N3, `egm-style` B3
* **Affected Scope:** `Lines 605, 615–617, 627–629, 657, 661, 717–729, 735–750, 771–778, 783–798, 827–850`
* **Finding:**
  1. **Disallowed globs and brace expansions** violate the explicit file allowlist: `packages/pack-th/templates/*.typ` (`Line 771`), `packages/pack-th/test/fixtures/cpa-golden/*` (`Line 775`), and brace-bundled routes/components/pages (`Lines 827, 843, 847`).
  2. **Missing mandatory files:** all 13 workspace `tsconfig.json` files, `bunfig.toml`, `.kysely-codegenrc.json`, `docker/postgres/init-roles.sql`, `packages/db/src/seed.ts`, `apps/api/src/scripts/export-openapi.ts`, bundled Thai fonts (`packages/pack-th/fonts/*.ttf` + `OFL.txt`), SvelteKit entrypoints (`vite.config.ts`, `src/app.html`, `src/app.css`, `src/routes/+layout.svelte`, `src/routes/+page.svelte`, `src/routes/login/+page.svelte`, `components.json`, `src/lib/components/ui/*`, `src/lib/i18n/{en,th}.ts`, Phase 1B `static/manifest.webmanifest` + `src/service-worker.ts`), and test suites for `packages/runtime`, `packages/contracts`, `packages/ai`, `packages/channels`, and `apps/cli`.
  3. **Orphaned exports & duplicate port ownership:** `Line 605` claims *"every file created or modified"* (zero modified files exist), `ModuleStoragePort` is assigned to both `ports.ts` (`Line 657`) and `module.ts`/`localization.ts` (`Line 661`), `TrialBalanceService` (`Line 717`), `TaxRegistrationService`, `ExternalEventService`, `ItemService`, `AttachmentService` (`Line 737`), `AuthService`, and the `ModuleStoragePort` implementation (`packages/core/src/module-records.service.ts`) have no owning file in the list.
* **Fix:** Expand every glob and `{...}` brace path into explicit repository-relative paths, add every missing config/entrypoint/service/font/script/test file, assign one canonical file for `ModuleStoragePort` (`ports.ts`) and every exported service, and calibrate `Line 605`.

### S9-B2. Invalid PostgreSQL Syntax (`SET LOCAL app.current_org_id = $1`) & Missing `RESET ROLE`
* **Sources:** `egm-implementation-readiness` B2, `egm-codebase-details` B1 & B2 (part 2)
* **Affected Scope:** `Lines 679–681` (Item 16 `packages/db/src/tx.ts`; cross-ref `Lines 231, 235–242`)
* **Finding:** PostgreSQL `SET LOCAL` does not accept bind parameters (`$1`), throwing `ERROR: syntax error at or near "$1"` (`42601`). In addition, `withLedgerWriterRole(tx, fn)` executes `SET LOCAL ROLE ledger_writer` without restoring the role via `RESET ROLE`, causing subsequent steps in the same transaction (`UPDATE ops.document_sequences`, `pg-boss` writes) to fail with `permission denied`.
* **Fix:** Use `SELECT set_config('app.current_org_id', $1, true)` after UUID validation inside `runInOrgTx`, and wrap `SET LOCAL ROLE ledger_writer` in `try { ... } finally { await tx.execute('RESET ROLE'); }`.

### S9-B3. Broken PostgreSQL Role Privileges (`NOINHERIT`, Migration Timing, Mutable `ledger` Tables, `FOR SHARE`, Spoofable `created_xid`, `jobs.*` Owner)
* **Sources:** `egm-implementation-readiness` B3, `egm-codebase-details` B2 (parts 1, 3, 4)
* **Affected Scope:** `Lines 677, 687–698, 725, 761` (Items 15, 18–20, 26, 35)
* **Finding:**
  1. Missing `NOINHERIT` (`WITH INHERIT FALSE, SET TRUE`) plus missing `GRANT ledger_writer TO zeroerp_app` either breaks `SET LOCAL ROLE` or lets `zeroerp_app` inherit direct `INSERT` on `ledger.*`.
  2. `REVOKE UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA ledger` runs in `0001_roles_and_schemas.sql` *before* `0003_ledger_schema.sql` creates any tables (making it a no-op), and revoking `UPDATE` on *all* `ledger.*` tables breaks `FiscalPeriodService` locking, CoA soft-archiving/VAT account activation, and `ledger.fx_rates`.
  3. `SELECT ... FROM ledger.fiscal_periods ... FOR SHARE` inside the `BEFORE INSERT` trigger requires `UPDATE` privilege on `ledger.fiscal_periods` for `ledger_writer` (otherwise every journal insert fails with `permission denied`).
  4. `created_xid` default (`DEFAULT pg_current_xact_id()`) can be spoofed by passing an explicit value on `INSERT`.
  5. `0001` does not specify whether `zeroerp_app` or `zeroerp_migrator` owns/creates `jobs.*` for `pg-boss`.
* **Fix:** Add an explicit Role & Grant Matrix: configure `zeroerp_app LOGIN NOINHERIT NOBYPASSRLS`, `ledger_writer NOLOGIN NOBYPASSRLS`, and `GRANT ledger_writer TO zeroerp_app WITH INHERIT FALSE, SET TRUE`; place table revokes/triggers in `0003` scoped strictly to `ledger.journal_entries` and `ledger.journal_lines`; grant `zeroerp_app` `SELECT, INSERT, UPDATE` on `ledger.{accounts,entity_system_accounts,fiscal_periods,fx_rates}` (with state-transition triggers); grant `ledger_writer` `SELECT, UPDATE` on `ledger.fiscal_periods` (or use hardened `SECURITY DEFINER` trigger with `SET search_path = pg_catalog, ledger`); force `NEW.created_xid := pg_current_xact_id()` in `BEFORE INSERT`; pre-install `pg-boss` schema via `zeroerp_migrator`.

### S9-B4. Fail-Closed `FORCE ROW LEVEL SECURITY` Auth/Webhook Bootstrap Deadlock & MCP DB Isolation Gaps
* **Sources:** `egm-implementation-readiness` B4 & B3 (part 3), `egm-codebase-details` B3
* **Affected Scope:** `Lines 691–694, 805, 823–830` (Items 19, 45, 49, 50)
* **Finding:**
  1. Fail-closed `FORCE ROW LEVEL SECURITY` on `sys.*` deadlocks login (`sys.org_memberships`), session verification (`sys.sessions`), API/MCP key auth (`sys.api_keys`), and Telegram/LINE webhooks (`sys.chat_bindings`) because `app.current_org_id` is unset before lookup.
  2. `Line 693` grants `zeroerp_mcp_ro_draft` `UPDATE` on append-only `sys.draft_revisions`, omits required `SELECT` grants (`sys.drafts`, `sys.entities`, `sys.org_modules`, `ops.*`, `ledger.*`), omits a `WITH CHECK (status = 'pending')` guard on `sys.drafts`, and omits `entity_id` RLS required to satisfy `mcp-security.test.ts` (`Line 805`).
* **Fix:** Classify global (`sys.users`, `sys.orgs`) vs `org_id`-RLS tables; add narrow `SECURITY DEFINER` lookup functions (`sys.resolve_session`, `sys.resolve_api_key`, `sys.resolve_chat_binding` with `SET search_path = sys, pg_temp`); restrict `zeroerp_mcp_ro_draft` on `sys.draft_revisions` to `SELECT, INSERT` only; enforce `WITH CHECK (status = 'pending' AND entity_id = ...)` on `sys.drafts` and `app.current_entity_id` RLS for `zeroerp_mcp_ro_draft`.

### S9-B5. Incomplete Schema DDL Across 31 Tables (`0002`–`0004`) & Concrete PostgreSQL FK / `CHECK` / Concurrency / Overlap Bugs
* **Sources:** `egm-implementation-readiness` B5, `egm-codebase-details` B6 & M6 (part 4)
* **Affected Scope:** `Lines 691–702, 749` (Items 19–21, 32; cross-ref `Lines 254, 269, 301–304, 311, 314, 351`)
* **Finding:**
  1. 31 of 33 tables across `0002`–`0004` lack full column/type/nullability/constraint/index definitions—including mandatory statutory columns on `ops.commercial_documents` (missing `debit_note`, void/supersede columns, `tax_breakdown_jsonb`, payment status), `ops.payments`, `ops.document_tax_lines`, `ops.tax_documents`, and the `sys.org_memberships` RBAC role/permission matrix.
  2. `reverses_entry_id` and `ops.commercial_documents.journal_entry_id` are single-column FKs (allowing cross-entity references), and `reverses_entry_id` lacks a partial unique index against double-reversal.
  3. `ledger.journal_lines` `CHECK` blocks `fx_revaluation` (`tx_debit = 0, tx_credit = 0`) and causes functional-currency `ROUNDING_VARIANCE` lines to disable single-currency `SUM(tx_debit) = SUM(tx_credit)` checking.
  4. `ops.document_sequences` bare `UPDATE ... RETURNING` returns 0 rows on the first document of a new period, omits `UNIQUE (entity_id, branch_code, doc_type, period_key)`, and globally applies monotonic `doc_date >= last_issued_doc_date` to non-tax bills.
  5. `ops.entity_tax_registrations` lacks `EXCLUDE USING gist` against overlapping date ranges.
* **Fix:** Provide full column/type/constraint/index DDL for all 33 tables plus the RBAC matrix; fix both composite `(entity_id, ...)` FKs + partial unique reversal index; fix `journal_lines` `CHECK` and single-currency balance trigger for FX revaluation / rounding lines; use atomic `INSERT ... ON CONFLICT DO UPDATE ... WHERE (NOT $enforce_monotonic OR ...)` on `ops.document_sequences` (monotonic strictly on `tax_invoice` and `wht_certificate`); add `EXCLUDE USING gist` on `ops.entity_tax_registrations`.

### S9-B6. Four Package Dependency-DAG & Goal G7 Violations (`ai`, `ledger`, `mcp`, `contracts`, `runtime`)
* **Sources:** `egm-implementation-readiness` B6, `egm-codebase-details` B4 & M4 (part 2)
* **Affected Scope:** `Lines 625, 643–649, 655–661, 723–729, 795–810`
* **Finding:**
  1. `packages/ai/src/extractor.ts` (`Line 809`) calls `@zeroerp/pack-th` Mini-QR, open-bill matching, and `sys.org_usage_ledger` despite `packages/ai` depending on `@zeroerp/contracts` only (`Line 186`).
  2. `packages/ledger/src/auditor.service.ts` (`Line 729`) verifies `ops.*` AR/AP control equality and `ops.document_sequences` gaps despite `packages/ledger` owning `ledger.*` only (`Line 202`).
  3. `packages/mcp` (`Line 801`) queries/stages via `zeroerp_mcp_ro_draft` without a `McpGatewayPort` in `contracts` or runtime gateway in `packages/runtime`.
  4. `packages/contracts` (`Line 661`, `Line 388`) pulls `Hono` into browser-safe Layer 0; `FxRateType` (`Line 649`) hardcodes `'bot_buy' | 'bot_sell'`; `packages/ledger/src/fx.service.ts` (`Line 725`) embeds a Thai BOT importer; and `packages/runtime/src/typst-renderer.ts` (`Line 797`) hardcodes bundled Thai fonts.
* **Fix:** Add `SlipQrDecoderPort`, `UsageQuotaPort`, `OpenDocumentMatchPort`, `AttachmentDedupePort`, `FxRateProviderPort`, and `McpGatewayPort` to `packages/contracts/src/ports.ts` (implemented in `pack-th`/`runtime`); move cross-schema integrity auditing to `packages/runtime/src/integrity-watchdog.service.ts`; split server route types out of browser-safe `@zeroerp/contracts`; rename `FxRateType` to `'identity' | 'central_bank_buy' | 'central_bank_sell' | 'mid' | 'execution'`; move BOT fetcher to `pack-th`; pass template/font paths into `PdfRendererPort`.

### S9-B7. `actor_type` Contradiction (`'human'` vs. `'human_session'`) & Missing Chat Approval Auth Surface
* **Sources:** `egm-codebase-details` B5, `egm-style` B1
* **Affected Scope:** `Lines 649, 653, 693, 697, 825` (cross-ref `Lines 273, 335, 460`)
* **Finding:** `apps/api/src/middleware/auth.ts` (`Line 825`) rejects `actor_type !== 'human_session'`, whereas `0003_ledger_schema.sql` (`Line 697`) enforces `CHECK (posted_by_actor_type = 'human')`, `sys.api_keys` (`Line 693`) leaves `actor_type` values undefined, and paired chat approvals have no HTTP `sessionId`.
* **Fix:** Canonicalize `ActorType = 'human' | 'agent_mcp' | 'system_worker'` and `AuthSurface = 'web_cookie' | 'jwt_bearer' | 'chat_paired' | 'mcp_token'` in `primitives.ts`, enforce `actor.type !== 'human'` in `auth.ts`, persist `'human'` to `posted_by_actor_type`, and type `DomainEventEnvelope.actor` with optional `sessionId` / `chatBindingId`.

### S9-B8. Unspecified HTTP API Contract, Active `entity_id` Scoping & Scoped `ZeroErpModule.id` Slash Routing Trap
* **Sources:** `egm-implementation-readiness` B7, `egm-codebase-details` M3
* **Affected Scope:** `Lines 661, 819–830` (Items 12, 48–50; cross-ref `Lines 379, 388, 421`)
* **Finding:** Item 50 summarizes 10 route files in prose without an HTTP route table, request/response Zod schemas, status codes, or active `entity_id` scoping convention (`X-ZeroERP-Entity-Id` vs path prefix vs session). CRUD contracts for Contacts, Items, Attachments, Auth/Login/Refresh/API-Keys/Chat-Pairing, Bulk Approve, `/api/v1/meta/compatibility`, `/runtime-config.json`, and the `426` client-version header are missing. Furthermore, scoped module IDs (`'@zeroerp/pack-th'`) contain `/`, breaking Hono single-segment `/api/v1/m/:moduleId/*` and `PATCH /api/v1/modules/:moduleId`.
* **Fix:** Add an explicit API Route Table covering every Phase 1A and Phase 1B endpoint, entity-scoping header/path rule, and error/status contract; require URL-safe single-segment `ZeroErpModule.id` slugs (`^[a-z][a-z0-9._-]{1,63}$`, e.g., `'pack.th'`) with a separate `packageName: '@zeroerp/pack-th'` field.

### S9-B9. Telegram Inline Keyboard `callback_data` Exceeds Hard 64-Byte Limit & Unspecified Channel Protocols
* **Sources:** `egm-codebase-details` B7, `egm-implementation-readiness` M4
* **Affected Scope:** `Lines 811–814` (Item 47; cross-ref `Lines 96–97, 456`)
* **Finding:** Transmitting `(draft_id, expected_version, content_sha256)` (`Line 456`) exceeds 105 bytes, failing Telegram's hard 64-byte `callback_data` cap (`400 BUTTON_DATA_INVALID`). Channel SDKs (`grammy` vs `fetch`, `@line/bot-sdk` vs WebCrypto HMAC), 5-min pairing token storage/signing, `"1-line reply fix"` syntax, and LINE Flex batching window are also unspecified.
* **Fix:** Use compact `a:<base64url-16B-uuid>:<ver>:<sha256-12hex>` (40 bytes ≤ 64 bytes) or opaque DB action tokens, select exact channel SDKs, and define pairing tokens, `"1-line reply fix"` (or remove it), and LINE batching rules.

### S9-B10. Impossible `biome.json` Static Guardrails for Float Arithmetic and SvelteKit Server Routes
* **Sources:** `egm-implementation-readiness` B8, `egm-codebase-details` M2
* **Affected Scope:** `Lines 619–621, 864` (Item 3 & Verification Plan)
* **Finding:** Biome has no built-in type-aware rule banning JS `number` arithmetic in financial modules or filename rules banning `+server.ts`, `+page.server.ts`, `+layout.server.ts`, and `hooks.server.ts`.
* **Fix:** Add concrete CI guardrail scripts (`scripts/check-spa-purity.ts` and `scripts/check-financial-math.ts` using the TypeScript Compiler API) invoked by `bun run lint` and list exact target path globs.

### S9-B11. Unresolved Open Questions Block `packages/ai` and `packages/pack-th` Implementation
* **Sources:** `egm-implementation-readiness` B9
* **Affected Scope:** `Lines 771–778, 807–810` (Items 38–39, 46; cross-ref `Lines 81–84`)
* **Finding:** Open Question 2 leaves Vision LLM provider/SDK, default/escalation model IDs, confidence cutoff, and Tier-2 PDF text extractor (`unpdf` vs `pdfjs-dist`) undecided; Open Question 1 leaves the Excel/CSV export library and exact RD Prep/CPA column layouts for `ภ.พ. 30`, `ภ.ง.ด. 3/53`, Trial Balance, and GL undefined.
* **Fix:** Lock both choices explicitly in the Implementation Plan (SDKs, model defaults, confidence threshold e.g. `< 0.85`, PDF text library, Excel/CSV library, and exact export column schemas).

### S9-B12. Monolithic Phase 1A Scope, Mixed-Phase File Entries & Uncalibrated Verification Plan
* **Sources:** `egm-implementation-readiness` B10 & M8, `egm-style` B2, `egm-codebase-details` M6 (part 1 — CI drift check)
* **Affected Scope:** `Lines 605, 613, 631–633, 705, 739–778, 811, 827–847, 857–880`
* **Finding:**
  1. 50+ items are grouped under one `[Phase 1A]` tag with mixed `[Phase 1A]`/`[Phase 1B]` files inside single numbered entries, violating incremental buildable/testable checkpoints.
  2. `Line 867` omits `packages/runtime` (despite `Line 869` demanding `>= 90%` coverage on `posting.orchestrator.ts` and testing `upcasters.ts`), `packages/channels`, `apps/app`, and `apps/cli`; `db:codegen` drift check (`Line 705`) is missing from `ci.yml` (`Line 633`) and `Verification Plan` (`Lines 859–862`); `--coverage` / `bunfig.toml` enforcement is missing; and negative/edge-case assertions (including automated Typst PDF font/text verification) are absent.
* **Fix:** Split Phase 1A and 1B into ordered verifiable milestones (`1A.1`–`1A.5`, `1B.1`–`1B.2`) with zero mixed-phase entries; include every workspace (`bun test` + `vitest` for `apps/app`) and `bun run db:codegen && git diff --exit-code` in `ci.yml` and the Verification Plan; wire `bunfig.toml` coverage thresholds and enumerate negative/PDF test assertions.

---

## 🟡 Majors

### S9-M1. `PostingOrchestrator` FK Ordering, Pre-TX `buildPostingPlan()` Over-Settlement Race, `pg-boss` Outbox Conflict & Bulk-Approve / Idempotency Semantics
* **Sources:** `egm-implementation-readiness` M1, `egm-codebase-details` M5
* **Affected Scope:** `Lines 693, 701, 791–794, 829, 874` (Items 19, 21, 42, 50; cross-ref `Lines 228–244, 323–324, 429`)
* **Finding:**
  1. Running `buildPostingPlan()` *before* `runInOrgTx` (`Line 793`) reads open invoice balances without `FOR UPDATE` row locks, allowing concurrent partial settlements to over-settle an invoice.
  2. Writing `ops.commercial_documents` (which holds `journal_entry_id REFERENCES ledger.journal_entries`) before `ledger.postEntry(tx, plan)` violates immediate FK checks unless `journal_entry_id` is inserted after or declared `DEFERRABLE INITIALLY DEFERRED`.
  3. `Line 241` enqueues `pg-boss` jobs *inside* the TX while `Line 793` says *post-commit*.
  4. `Idempotency-Key` on draft approve (`Line 829`) has no `sys.idempotency_keys` table or `approval_idempotency_key` column in `0002`, nor a partial unique index on `sys.drafts(entity_id, idempotency_key)`.
  5. Bulk-approve (`POST /api/v1/drafts/bulk-approve`) omits per-draft TX atomicity and server-side `422` rejection of `needs_attention` drafts; locked-period `Edit & Correct` omits `NO_OPEN_FISCAL_PERIOD`.
* **Fix:** Run pure `buildPostingPlan()` *inside* `runInOrgTx` after `FOR UPDATE` locking `sys.drafts` and referenced `ops.commercial_documents`; specify exact statement/FK ordering; standardize on transactional `pg-boss` outbox; add `sys.idempotency_keys` distinguishing same-key `200` replay vs concurrent `409`; specify independent per-draft Bulk Approve TXs + server-side `422` guard + `NO_OPEN_FISCAL_PERIOD`.

### S9-M2. Docker Role Init vs. `0001` Conflict, `pg-boss` v10 Least-Privilege/Supervisor Setup & Pool-Wide `5s` Timeout
* **Sources:** `egm-codebase-details` M1, `egm-style` M4
* **Affected Scope:** `Lines 629, 677, 681, 685, 689, 793`
* **Finding:** Both `docker-compose.yml` (`Line 629`, also unpinned `PostgreSQL 17/18`) and `0001_roles_and_schemas.sql` (`Line 689`) create the same DB roles; `pg-boss` v10 `boss.start()` attempts DDL unless `migrate: false` and requires `createQueue()` + `noSupervisor: true` on `apps/api` + `{ db: { executeSql } }` wrapper for transactional enqueue; pool-wide `statement_timeout = '5s'` (`Line 677`) aborts `pg-boss` maintenance, Watchdog scans, and GL exports.
* **Fix:** Pin `postgres:17-alpine`; create roles/passwords in `docker/postgres/init-roles.sql` and keep `0001` to extensions/schemas; install `pg-boss` schema via `zeroerp_migrator`, set `migrate: false` (and `noSupervisor: true` on API), add `toPgBossDb(tx)` in `tx.ts`, and apply `SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '5s'` inside `runInOrgTx` only.

### S9-M3. `kysely-codegen` `DATE`/`xid8` Type Mismatch & `pack-th` Conformance Test DAG Violation
* **Sources:** `egm-implementation-readiness` M2, `egm-codebase-details` M6 (parts 1–2)
* **Affected Scope:** `Lines 677, 703–705, 775–777` (Items 15, 22, 39)
* **Finding:** `kysely-codegen` emits JS `Date` for `DATE` and lacks `xid8`, conflicting with `pg.types.setTypeParser(1082, v => v)`. Placing `dual-pack-conformance.test.ts` and `cpa-golden/*` inside `packages/pack-th/test/` (`Line 775`) forces `pack-th` to import `@zeroerp/{core,ledger,db,runtime}`, violating `.dependency-cruiser.cjs`.
* **Fix:** Add `.kysely-codegenrc.json` (`dateParser: "string"`, `numericParser: "string"`, `xid8: "string"`) and document `pg` OID parsers `1082`/`1700`; relocate `pack-minimal.stub.ts`, `dual-pack-conformance.test.ts`, and `cpa-golden/*` to root `tests/conformance/`.

### S9-M4. Missing `SystemAccountRole` Entries, Contract Payloads, `P0001` Error Protocol & `LedgerQueryPort` Write Leak
* **Sources:** `egm-implementation-readiness` M3, `egm-codebase-details` M7 (parts 1 & 4), `egm-style` M5
* **Affected Scope:** `Lines 625, 647–669, 721, 725` (Items 4, 9–14, 25–26)
* **Finding:** `SystemAccountRole` omits `BANK_FEES_EXPENSE`, `ADVANCE_DEPOSIT_LIABILITY` (`CUSTOMER_ADVANCES`), `VENDOR_ADVANCES`, `OPENING_BALANCE_EQUITY`, `FX_GAIN_UNREALIZED`, `FX_LOSS_UNREALIZED`, and `WHT_ABSORBED_EXPENSE`; Items 10–14 omit concrete payload/error-code unions and `P0001` trigger message tag format; `query.service.ts` (`Line 725`) mixes mutating CoA seeding/soft-archiving into read-only `LedgerQueryPort` (`Line 657`); `Line 625` over-broadly states *"restrict `pack-th` to `@zeroerp/contracts`"* without distinguishing internal workspace imports from npm deps.
* **Fix:** Add missing `SystemAccountRole` entries, concrete contract schemas, and standardized PG `P0001` tags; extract CoA mutations into `packages/ledger/src/accounts.service.ts`; clarify `Line 625` applies to internal `@zeroerp/*` imports.

### S9-M5. `@hono/zod-openapi` + Zod v4 Alignment & Mandatory Per-Request Stateless `/mcp` Server
* **Sources:** `egm-codebase-details` M4 (parts 1 & 3)
* **Affected Scope:** `Lines 645, 801, 821` (Items 8, 44, 48; cross-ref `Lines 385–386, 425–426, 473`)
* **Finding:** Uses Zod v3 `ZodTypeAny` instead of Zod v4 `z.ZodType`; `@hono/zod-openapi` `<1.0` breaks on Zod v4 and needs `.meta({ id })` for named OpenAPI schemas; `Lines 801, 821` mix `@hono/mcp` and `WebStandardStreamableHTTPServerTransport`, and sharing one `McpServer` instance across concurrent HTTP requests corrupts transports and tenant bindings.
* **Fix:** Switch to `z.ZodType`, pin `@hono/zod-openapi@^1.1.0` (or `hono-openapi`), pick one HTTP MCP transport, and mandate **per-request stateless `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })`** bound to the request's `(org_id, entity_id)` `McpGatewayPort`.

### S9-M6. Unspecified Thai Tax Rules, CoA Seed Rows, Mini-QR TLV Tags, Settlement Precedence & Typst Safe Invocation
* **Sources:** `egm-implementation-readiness` M5, `egm-codebase-details` M7 (parts 2–3)
* **Affected Scope:** `Lines 743–746, 759–773, 797` (Items 31, 35–38, 43)
* **Finding:** Omits `'payer_one_time'` WHT formula (`gross = base * (1 + r)` / `net * (1 + r)`), `฿1,000` boundary & `isContinuousContract` flag, WHT income-type rate table, `foreign_corporate` handling, per-line vs per-document rounding, TFAC/NPAEs CoA seed rows, EMVCo TLV tags (`00.01`, `00.02`, `63` CRC), AR/AP signed FX gain/loss & Advance+WHT+BankFee precedence, `sequences.service.ts` format pattern, and `LocalizationPack.resolveDocumentTemplate()` + `Bun.spawn(['typst', 'compile', '--root', ..., '--font-path', ..., '--ignore-system-fonts'])` JSON-file invocation (pinning `typst >= 0.13`).
* **Fix:** Specify every formula, lookup table, CoA seed list, TLV tag map, sequence format, and safe Typst `Bun.spawn` contract explicitly.

### S9-M7. Unspecified Draft Risk-Tier Thresholds, Slip-Matching Heuristics, `MockExtractor` & Built-In Module Seeding
* **Sources:** `egm-implementation-readiness` M6
* **Affected Scope:** `Lines 693, 737, 787–790, 809, 829` (Items 19, 29, 41, 46, 50)
* **Finding:** Numerical cutoffs for `LOW_CONFIDENCE`, `AMOUNT_OUTLIER` (including cold-start vendors), duplicate matching, and draft `expires_at` TTL are undefined; slip-to-bill tolerance/date window/tie-breaking and `MockExtractor` fixture output are omitted; built-in module seeding on org creation vs implicit enablement and route mounting (`/api/v1/*` vs `/api/v1/m/core.*`) are unspecified.
* **Fix:** Define explicit constants and deterministic rules for risk scoring, slip matching, `MockExtractor`, and built-in module seeding/routing.

### S9-M8. Missing Pinned Dependencies, `"SvelteKit 5"` Error, `vitest` / SPA / Cookie / Webhook / `backup verify` Edge Cases & Env Matrix
* **Sources:** `egm-implementation-readiness` M7, `egm-codebase-details` M7 (parts 5–6), `egm-style` M1
* **Affected Scope:** `Lines 613, 629, 649, 685, 732, 769, 785, 813, 821–829, 833–853, 862`
* **Finding:**
  1. Uses nonexistent `"SvelteKit 5"` (`Lines 836, 848, 862` — SvelteKit is v2, Svelte is v5).
  2. Omits pinned libraries (S3, `semver`, JWT, Argon2/`Bun.password`, `bahttext`, `fast-check`, i18n, OTel, CLI parser, Typst version) and full `ZEROERP_*` env var matrix.
  3. SvelteKit SPA gaps: `+layout.ts` needs `export const prerender = false;`; `apps/app/test/inbox.test.ts` requires **`vitest` + `@testing-library/svelte` + `happy-dom`** (`bun test` cannot compile `.svelte` runes); API SPA fallback must skip `/api/*` and `/mcp`; cookies need `ZEROERP_COOKIE_SECURE` + `SameSite=Lax` + CSRF check.
  4. Ops/channel gaps: Telegram polling must run strictly in `worker.ts` (avoiding `409` conflict); webhook `<200ms` dedupe must use `ops.external_events ON CONFLICT DO NOTHING` + raw-body `timingSafeEqual`; `backup verify` must use full `pg_dump -Fc` / `pg_restore` into an empty DB (avoiding active `created_xid` trigger failure on `--data-only`).
* **Fix:** Correct to `SvelteKit (Svelte 5)`, add a Pinned Dependencies & `ZEROERP_*` Environment Matrix, and specify every SPA, `vitest`, cookie, webhook, polling, and `pg_restore` requirement explicitly.

### S9-M9. Flat `####` Heading Hierarchy & 102–119 Word Run-On Sentences
* **Sources:** `egm-style` M2, `egm-style` M8
* **Affected Scope:** `Lines 609–851, 701, 785, 829, 849, 876`
* **Finding:** Both the 6 layer group headers and all 56 file entries use `####`, flattening the outline; 5 items (`Lines 701, 785, 829, 849, 876`) cram 102–119 words into single sentences.
* **Fix:** Demote numbered file items (`1.`–`56.`) to H5 (`#####`) and split the 5 wall-of-text items into concise multi-sentence clauses or sub-bullets.

### S9-M10. Shorthand Collision (`1B`), Undefined Tier Labels & Phase 1A/1B `reports.ts` / `N-1` Ambiguities
* **Sources:** `egm-style` M3, `egm-style` M7
* **Affected Scope:** `Lines 605, 669, 809, 827–829, 847, 876`
* **Finding:** Bare `(`1B`)` collides with `Phase 1B` (`Line 605`); `"Level-0"` (`Line 809`) and `"Tier-1"` (`Line 669`) are undefined; `reports.ts` is tagged `[Phase 1B]` (`Lines 827–829`) while `reports/+page.svelte` is `[Phase 1A]` (`Line 847`); `` `N-1` seeded unapproved drafts `` (`Line 876`) reads as a count rather than `schemaVersion = N - 1`.
* **Fix:** Remove bare `(`1B`)`, define/replace `"Level-0"` and `"Tier-1"`, align Phase 1A report serving (`ledger.ts` vs `reports.ts`), and rewrite `Line 876` to `seeded at schemaVersion = N - 1`.

### S9-M11. Identifier & Error-Contract Drift (`attachment_sha256`, `lines`, Unnamed `422` Code, Layer 3 HTTP Coupling)
* **Sources:** `egm-style` M6
* **Affected Scope:** `Lines 701, 729, 785, 809, 829, 872, 876`
* **Finding:** `Lines 729, 809` cite `attachment_sha256` instead of `ops.attachments.sha256` (`Line 701`); `Line 872` shortens `ledger.journal_lines` to `lines`; `ModuleRegistry` leaves the `422` semver error code unnamed and embeds HTTP status codes (`400`, `409`, `422`) inside Layer 3 (`packages/runtime`, `Line 785`) instead of Layer 4 (`apps/api`, `Line 829`).
* **Fix:** Align column/table identifiers, name `MODULE_DEPENDENCY_INVALID`, and move HTTP status mapping to Layer 4 (`Line 829`).

### S9-M12. Uncalibrated Claims, Vague `cleanly`, and Unmeasurable Scope Phrasing
* **Sources:** `egm-style` M9
* **Affected Scope:** `Lines 621, 637, 777, 805, 837, 841, 844–845, 862, 864, 876`
* **Finding:** Overstated `"proving zero Thai rules in Core"` (`Line 777`), premature `"matching this finalized design"` & `"100% Apache 2.0"` (`Line 637`), vague `"cleanly"` (`Lines 805, 841, 862, 876`), subjective `"install polish"` (`Line 837`), `"Plain Svelte"`, `"human-friendly reversals"`, and unspecified `"financial modules"` globs (`Lines 621, 864`).
* **Fix:** Replace with verifiable pass criteria, explicit path globs, and neutral technical phrasing.

---

## 🟢 Nits

### S9-N1. Pin `postgres:17-alpine`, `uuidv7`, `zxing-wasm` WASM Loading & Worker Limits
* **Sources:** `egm-codebase-details` N1, N6
* **Affected Scope:** `Lines 629, 649, 769, 833`
* **Fix:** Pin `postgres:17-alpine` and `uuidv7`; specify `prepareZXingModule({ wasmBinary })` from disk + `new Blob([bytes])`; cap `ocr.extract` concurrency (`teamSize: 2`) and max attachment size (15 MB).

### S9-N2. Shared OTel Metric Instruments & Clarify `.dependency-cruiser.cjs` Third-Party Scope
* **Sources:** `egm-codebase-details` N2, N7
* **Affected Scope:** `Lines 625, 833`
* **Fix:** Define shared OTel meters in `packages/runtime/src/telemetry.ts` for both API and worker; clarify `.dependency-cruiser.cjs` restricts internal `@zeroerp/*` workspace imports while allowing pinned npm dependencies.

### S9-N3. Missing Governance Files & `SPEC.md` 10-Section Outline
* **Sources:** `egm-implementation-readiness` N1
* **Affected Scope:** `Lines 627–637`
* **Fix:** Add `LICENSE`, `.gitignore`, and `.dockerignore` to the allowlist and list exact section headings if `SPEC.md` is retained.

### S9-N4. Local Dev & CLI Packaging Mechanics
* **Sources:** `egm-implementation-readiness` N2, `egm-codebase-details` N4
* **Affected Scope:** `Lines 835–854`
* **Fix:** Specify Vite dev proxy target for `/api/v1/*`, `ReceiptViewer` PDF rendering method, `zeroerp dev` Postgres detection/Compose startup, and `apps/cli/package.json` `"name": "zeroerp"` + `"bin"`.

### S9-N5. Cross-Referenced `/api/v1/compat` Typo & CUJ 4 Fixture Arithmetic
* **Sources:** `egm-codebase-details` N5
* **Affected Scope:** `Lines 120–125, 480, 777`
* **Fix:** Align `/api/v1/meta/compatibility` (`Line 480`) and balance CUJ 4 / `cpa-golden` with explicit VAT + 3% WHT on the second installment.

### S9-N6. Naming/Casing Consistency, Idioms, Redundancies, Phase-Tag Syntax & Duplicated CPA Fixture List
* **Sources:** `egm-style` N1–N4
* **Affected Scope:** `Lines 605, 617, 625, 633, 657, 661, 665, 669, 677, 717, 721, 737, 747, 749, 753, 757, 761, 765, 769, 777, 789, 792–793, 800, 805, 809, 811, 813, 829, 845, 847, 853, 876, 878–881`
* **Fix:** Standardize `PostgreSQL`, `read+draft-only`, `non-disableable`, `"Edit & Correct"`, `DraftWarningCode` enum identifiers; expand shorthand (`pre-TX`, `dedupe`, `ack`, `dep`, `Pre-Inc`); replace slang (`dogfooding`, `from Day 1`, `rounding dust`, `Flash-class`); trim redundancies (`acyclic DAG`, `pure deterministic`, `passes 100%`); normalize `---` and phase-tag mapping; reference Item 39's CPA fixture matrix from `Line 879` instead of duplicating it.
