# Consolidated EGM Design Review Report — `zeroerp_v1_architecture.md`

* **Target Document:** [zeroerp_v1_architecture.md](file:///home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md) (`Lines 1–885`)
* **Semantic Split:** `FeatureRange: Lines 1–602` | `DetailedRange: Lines 603–885`
* **GoldfishContext:** None (`[]`; zero markdown links or URLs detected in target file)
* **Execution Preset:** Consolidated Report with All Review Rubrics (Uninterrupted Full Flow — Stages 5, 6, 7, 8, and 9)
* **Overall Verdict:** **FAIL — Revisions Required Before Implementation** (`15 🔴 Blockers`, `14 🟡 Majors`, `7 🟢 Nits` consolidated from 92 stage findings across 9 completed Goldfish reviews)

## Reviewer & Stage Status

| Stage | Review Phase | Reviewer Persona | Scope | Standard | Status | Stage Report |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Stage 5 | Initial Zoom Out | `egm-zoom-out` | `Lines 1–885` | `zoom-out-standard.md` | `completed` | [zoom_out_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/zoom_out_report.md) |
| Stage 6 | Comprehension Test | `egm-comprehension` | `Lines 1–602` & `603–885` | Self-containment (no standard) | `completed` | [comprehension_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/comprehension_report.md) |
| Stage 7 | Critic Review | `egm-design` | `Lines 1–602` | `feature-spec-standard.md` | `completed` | [critic_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/critic_report.md) |
| Stage 7 | Critic Review | `egm-structural` | `Lines 1–602` | `feature-spec-standard.md` | `completed` | [critic_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/critic_report.md) |
| Stage 7 | Critic Review | `egm-style` | `Lines 1–602` | Style & Copy-Edit Rubric | `completed` | [critic_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/critic_report.md) |
| Stage 8 | Intermediate Zoom Out | `egm-zoom-out` | `Lines 1–885` + Stages 5–7 | `zoom-out-standard.md` | `completed` | [intermediate_zoom_out_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/intermediate_zoom_out_report.md) |
| Stage 9 | Implementation Readiness | `egm-implementation-readiness` | `Lines 603–885` | `implementation-readiness-standard.md` | `completed` | [implementation_readiness_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/implementation_readiness_report.md) |
| Stage 9 | Implementation Readiness | `egm-codebase-details` | `Lines 603–885` | `implementation-readiness-standard.md` | `completed` | [implementation_readiness_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/implementation_readiness_report.md) |
| Stage 9 | Implementation Readiness | `egm-style` | `Lines 603–885` | Style & Copy-Edit Rubric | `completed` | [implementation_readiness_report.md](file:///home/ntsd/.gemini/antigravity/brain/45b9f80f-f382-4989-a929-9d24249dbeb2/implementation_readiness_report.md) |

---

## Executive Verdict & Strategic Architectural Fork

Every review stage failed independently, surfacing two distinct categories of defects:

1. **Hard Runtime, Legal, and Security Bugs (Must Fix Regardless of Scope):**
   * PostgreSQL statements that crash on first execution (`SET LOCAL app.current_org_id = $1` syntax error `42601`; missing `RESET ROLE`; `REVOKE UPDATE` on all `ledger.*` tables breaking `fiscal_periods` `FOR SHARE`/`UPDATE` and CoA seeding; fail-closed `FORCE ROW LEVEL SECURITY` deadlocking login/API-key/webhook lookups; `journal_lines` `CHECK` rejecting `fx_revaluation`; circular TX order minting statutory numbers *after* immutable ledger insert; bare `UPDATE` returning 0 rows on new sequence periods).
   * Thai statutory and accounting errors (CUJ 4 omitting 3% WHT on the second payment and converting Deferred VAT at stale invoice FX instead of payment-date BOT buy rate per §78/1 & §9; wrong `'payer_one_time'` WHT formula; direct contradiction between CUJ 5 parent-pinned pre-VAT Credit Note inheritance and `documents.service.ts` `Line 741`; locked-period `Edit & Correct` corrupting current-month `ภ.พ. 30`/`ภ.ง.ด. 53`).
   * Telegram inline `callback_data` exceeding Telegram's 64-byte cap (`>105 bytes`), `actor_type` `'human'` vs `'human_session'` mismatch, impossible `biome.json` float/filename rules, and missing DDL/API specs across 31 tables and 10 route files.

2. **Strategic Architecture Fork (Decide Before Editing):**
   * **Path A — Simplify v1 First (Stage 5 & Stage 8 Zoom Out Recommendation):** Defer `ZeroErpModule` / `ModuleRegistry` / `ops.module_records` / `/api/v1/m/*` to Phase 2A (keeping only entity-scoped `LocalizationPack` in v1); collapse 7 tiny internal backend packages into `packages/engine`; drop `ledger_writer` (3 DB roles total), `ops.domain_events`, separate `worker.ts`, full OTel/OTLP, `sys.org_usage_ledger`, Upcaster Registry, and Phase 2B/2C seams from Phase 1A; cut Phase 1A from 52 file groups to ~22–26 focused files. **Effect:** Eliminates ~35–40% of Stage 6/7/9 defects outright while preserving PostgreSQL double-entry immutability, Thai statutory accuracy, and Read+Draft-Only MCP/AI isolation.
   * **Path B — Keep `ZeroErpModule` Chained Modules & 12-Workspace Layout in v1 (Author's Prior Preference):** Retain built-in + chained `ZeroErpModule` and the 12-workspace DAG in v1, and apply every required Stage 7 & Stage 9 hardening fix (URL-safe slug IDs, entity-vs-org pack guard, per-org `getService()` proxy + `LISTEN/NOTIFY`, `ops.module_records` `schema_version`, server Split Trust, 6–8 internal ports in `packages/contracts/src/ports.ts`, `@zeroerp/contracts/server` split, and phased milestones `1A.1`–`1A.5`, `1B.1`–`1B.2`).

Make this Path A vs. Path B decision before resolving findings so remediation work is not spent hardening components you intend to defer.

---

## 🔴 Prioritized Actionable Remediation Backlog — Blockers

### C-B1. `[Strategic Decision]` Resolve `ZeroErpModule` Runtime Plugin Engine Scope & Defects
* **Affected Scope:** `Lines 64, 165, 183, 252, 360–408, 415–426, 453, 477, 481, 657–661, 693, 701, 717, 737, 783–786, 829, 849, 876`
* **Source Findings:** `S5-B1`, `S6-M5`, `S7-M3`, `S8-B1`, `S9-B8` (module routing part)
* **Problem:** v1 has zero optional feature/connector modules and only one real localization pack (`@zeroerp/pack-th`), yet Phase 1A builds a full topological/semver module kernel with unresolved defects: scoped IDs (`'@zeroerp/pack-th'`) contain `/` and break single-segment Hono `/api/v1/m/:moduleId/*`; org-scoped `sys.org_modules` conflicts with entity-scoped `sys.entities.active_pack_id`; startup `provideServices` lacks a per-org request proxy and multi-replica/worker invalidation; `cascadeDisable` orphans pending drafts/jobs; passing raw `zeroerp_app` `DbTx` breaks tenant/ledger isolation; closed `sys.drafts.kind` enum blocks plugin/credit-note/advance drafts; `ops.module_records` lacks `schema_version`/indexing; `ModuleStoragePort` has no implementing file; and `ext[moduleId]` schemas exist only on `LocalizationPack`.
* **Actionable Fix:**
  * *If Path A (Zoom Out):* Remove `ZeroErpModule`, `ModuleRegistry`, `sys.org_modules`, `ops.module_records`, `/api/v1/m/*`, `ExternalConnector`, and Module Manager UI from v1 (defer to Phase 2A). Keep pure entity-scoped `LocalizationPack` (`sys.entities.active_pack_id`) and expand `sys.drafts.kind` for `credit_note_draft`/`advance_draft` in Phase 1B.
  * *If Path B (Keep in v1):* Enforce URL-safe single-segment `id` slugs (`pack.th`) separate from `packageName` (`@zeroerp/pack-th`); block disabling packs bound to active entities; expose only `ModuleStoragePort` (never raw `DbTx`) to optional modules and restrict in-process modules on multi-tenant Cloud SaaS to first-party audited code; proxy `ctx.modules.getService()` per org with `LISTEN/NOTIFY` invalidation; add `schema_version` + indexed keys to `ops.module_records`; make `sys.drafts.kind` `<moduleId>.<kind>`; clarify built-in `/api/v1/*` vs `/api/v1/m/*` mounting; add `packages/core/src/module-records.service.ts`.

### C-B2. `[Strategic Decision]` Re-Cut Phase 1A Bloat Into Incremental Verifiable Milestones
* **Affected Scope:** `Lines 45–65, 102, 138, 147–152, 193–198, 455, 466, 474–476, 557–584, 603–854`
* **Source Findings:** `S5-B2`, `S5-M3`, `S6-M8`, `S8-B4`, `S9-B12` (phasing part)
* **Problem:** **52 of 56** file groups are tagged `[Phase 1A]` (with mixed `[Phase 1A]`/`[Phase 1B]` files inside single items), defeating the 30-day solo pre-incorporation Non-VAT validation goal (`G1`). Phase 1A currently bundles `sys.org_usage_ledger` (contradicting Phase 3 Cloud Non-Goal `Line 73`), separate `worker.ts` container, full OTel/OTLP + Nightly Watchdog, Upcaster Registry for v1-only drafts, unused JWT refresh tokens, CPA View/i18n (with zero i18n files specified)/bulk vim triage, and enqueues PDF render jobs while `typst-renderer.ts`/`invoice.typ`/`pdf.render` are `[Phase 1B]`.
* **Actionable Fix:**
  * Partition the plan into strict buildable/testable milestones (`1A.1`–`1A.5`, `1B.1`–`1B.2`) with zero mixed-phase file entries.
  * Unblock Phase 1A English client invoices (`CUJ 2`) with a browser HTML `@media print` invoice view (keeping Typst strictly in Phase 1B).
  * Defer out-of-scope or Phase 1B/2+ components: move `sys.org_usage_ledger` out of Apache 2.0 v1; run `pg-boss` in-process (`concurrency: 2`) in Phase 1A; replace OTel/OTLP with `pino` + `correlation_id` + CLI `ledger verify` in Phase 1A; defer Upcaster Registry (keep `schema_version = 1` column), JWT refresh tokens (`2B`), CPA View + EN/TH i18n + Bulk Approve + `pack-minimal` (`G7`) to Phase 1B. (If EN/TH i18n remains in Phase 1A, specify exact i18n library and `src/lib/i18n/{en,th}.ts` files.)

### C-B3. `[Must Fix]` Fix Invalid PostgreSQL `SET LOCAL` Syntax, Role Privilege Contradictions & `created_xid` Spoofing
* **Affected Scope:** `Lines 194, 218, 231, 235–242, 253, 309, 407, 466, 568, 629, 677–681, 687–698, 725, 761`
* **Source Findings:** `S5-M5`, `S6-M7` (part 4), `S7-B1`, `S7-B2` (part 1), `S8-B3` (part 1), `S9-B2`, `S9-B3`
* **Problem:**
  1. `SET LOCAL app.current_org_id = $1` (`Lines 231, 681`) is invalid PostgreSQL syntax (`42601`); `SET` rejects `$1` bind parameters.
  2. `REVOKE UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA ledger` runs in `0001` *before* `0003` creates tables (no-op) AND revoking `UPDATE` on all `ledger.*` tables breaks `ledger.fiscal_periods` (`FOR UPDATE`, `FOR SHARE`, `UPDATE status = 'locked'`), `ledger.accounts` (soft-archive / VAT activation), and `ledger.fx_rates`.
  3. `SET LOCAL ROLE ledger_writer` has no `GRANT ledger_writer TO zeroerp_app WITH INHERIT FALSE, SET TRUE` (`NOINHERIT`), no `RESET ROLE` in `try/finally` before Steps 7–8 (`ops.document_sequences` / `pg-boss`), and lacks `UPDATE` privilege on `ledger.fiscal_periods` needed by `FOR SHARE` in the `BEFORE INSERT` trigger.
  4. Running `CREATE ROLE` inside migration `0001` fails on managed PostgreSQL hosts lacking `CREATEROLE`.
  5. `created_xid` `DEFAULT pg_current_xact_id()` is spoofable on explicit `INSERT`, and `jobs.*` owner for `pg-boss` is undefined.
* **Actionable Fix:**
  * Replace `SET LOCAL app.current_org_id = $1` with `SELECT set_config('app.current_org_id', $1, true)` after UUID validation.
  * Move `CREATE ROLE` out of `0001` into an optional `docker/postgres/init-roles.sql` bootstrap script; keep `0001` to extensions and schemas; pre-install `pg-boss` `jobs.*` via `zeroerp_migrator`.
  * Move table grants/revokes into `0003`: restrict immutability (`REVOKE UPDATE, DELETE, TRUNCATE` + `BEFORE UPDATE OR DELETE` trigger) strictly to `ledger.journal_entries` and `ledger.journal_lines`; allow `SELECT, INSERT, UPDATE` on `ledger.{accounts,entity_system_accounts,fiscal_periods,fx_rates}` with state-transition guards; force `NEW.created_xid := pg_current_xact_id()` inside the `BEFORE INSERT` trigger.
  * **Role model choice:** *Path A (Zoom Out)*: simplify to 3 roles (`zeroerp_migrator`, `zeroerp_app [NOBYPASSRLS]`, `zeroerp_mcp_ro_draft [NOBYPASSRLS]`) and drop `ledger_writer` / `SET LOCAL ROLE`. *Path B*: add a complete 5-role grant matrix including `NOINHERIT`, `WITH INHERIT FALSE, SET TRUE`, `try/finally { RESET ROLE }`, `GRANT SELECT, UPDATE ON ledger.fiscal_periods TO ledger_writer` (or hardened `SECURITY DEFINER` trigger), and `zeroerp_worker_ro_draft` for `worker.ts`.

### C-B4. `[Must Fix]` Resolve Fail-Closed RLS Auth/Webhook Bootstrap Deadlock & Harden `zeroerp_mcp_ro_draft`
* **Affected Scope:** `Lines 253, 453–462, 569, 571, 691–694, 805, 823–830`
* **Source Findings:** `S6-M7` (part 2), `S7-M1`, `S8-B3` (part 2), `S9-B4`
* **Problem:**
  1. Enabling fail-closed `FORCE ROW LEVEL SECURITY` (`org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`) on `sys.sessions`, `sys.api_keys`, `sys.chat_bindings`, and `sys.org_memberships` deadlocks login, cookie/JWT verification, API/MCP key auth, and Telegram/LINE webhooks because `org_id` is unknown before querying those tables.
  2. `zeroerp_mcp_ro_draft` is granted `UPDATE` on append-only `sys.draft_revisions` (`Line 693`), blanket `UPDATE` on `sys.drafts` (allowing prompt-injected downgrade of `risk_tier = 'routine'`, clearing `warnings_jsonb`, or setting `status = 'posted'`), lacks `SELECT` grants on `sys.drafts`/`sys.entities`/`sys.org_modules`/`ops.*`/`ledger.*`, lacks `entity_id` RLS (failing `mcp-security.test.ts`), exposes raw Thai National IDs / bank accounts in `ops.*` reads, and omits `Origin` header validation + draft `PATCH` `expected_version` CAS.
* **Actionable Fix:**
  * Explicitly separate global auth/routing tables (`sys.orgs`, `sys.users`, `sys.sessions`, `sys.org_memberships`, `sys.api_keys`, `sys.chat_bindings` — queried by high-entropy token/binding hash without `org_id` RLS, per `S8-B3`) OR define hardened `SECURITY DEFINER` lookup functions (`sys.resolve_session`, `sys.resolve_api_key`, `sys.resolve_chat_binding` with `SET search_path = sys, pg_temp`) while keeping all tenant tables (`sys.entities`, `sys.drafts`, `sys.draft_revisions`, `sys.audit_log`, `ops.*`, `ledger.*`) under fail-closed `FORCE ROW LEVEL SECURITY`.
  * Restrict `zeroerp_mcp_ro_draft` to `SELECT, INSERT` only on `sys.draft_revisions`; recompute `risk_tier`/`warnings_jsonb` server-side or via DB trigger and enforce `WITH CHECK (status = 'pending' AND entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)` on `sys.drafts` plus `entity_id` RLS on `ops.*`/`ledger.*`; mask PII fields in MCP read projections; enforce `Origin` + `Host` allowlists and `expected_version` CAS on draft edits.

### C-B5. `[Must Fix]` Complete DDL for 31 Underspecified Tables & Fix Ledger FK, FX `CHECK`, Period & Tax-Overlap Bugs
* **Affected Scope:** `Lines 143, 254–255, 268–312, 351, 412, 445, 568, 691–702`
* **Source Findings:** `S5-B3` (part 4), `S6-M4` (part 3), `S6-M7` (parts 1, 3), `S7-B2` (parts 2–5), `S7-M4` (GiST part), `S8-N1`, `S9-B5`
* **Problem:**
  1. 31 of 33 tables across `0002`–`0004` lack column types, nullability, enums, FKs, and indexes (notably statutory columns on `ops.commercial_documents`, `ops.payments`, `ops.document_tax_lines`, `ops.tax_documents`, and missing `debit_note` / void / supersede links).
  2. Single-column `reverses_entry_id` (`Line 269`) and `ops.commercial_documents.journal_entry_id` (`Line 701`) bypass cross-entity isolation; `reverses_entry_id` lacks a partial unique index preventing concurrent double-reversal; `ledger.journal_entries` lacks `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`.
  3. `ledger.journal_lines` `CHECK` (`Lines 301–304`) blocks `PeriodFXRevaluationPosted` (which adjusts `base_*` with `tx_debit = 0, tx_credit = 0`), omits `tx_currency = functional_currency => fx_rate = 1 AND tx = base`, and lets `ROUNDING_VARIANCE` bypass single-currency `SUM(tx_debit) = SUM(tx_credit)`.
  4. `'closing'` is missing from `entry_type` (`Line 268`); `soft_closed` (`Line 312`) is dead/identical to `locked`; missing `IF NOT FOUND` period guard.
  5. `ops.entity_tax_registrations` (`Line 445, 701`) lacks `EXCLUDE USING gist` against overlapping active date ranges.
* **Actionable Fix:** Provide full column/type/constraint/index specifications for all tables in `0002`–`0004`; convert both FKs to composite `(entity_id, ...)` + partial `UNIQUE (entity_id, reverses_entry_id) WHERE reverses_entry_id IS NOT NULL` + `(org_id, entity_id)` FK; fix `journal_lines` `CHECK` and balance trigger for `fx_revaluation` / `ROUNDING_VARIANCE` + functional-currency identity; add `'closing'` `entry_type`, explicit `IF NOT FOUND` fail-closed guard, and constrain Phase 1A periods to `('open', 'locked')` (defining `soft_closed` CPA-adjusting rules if added in Phase 1B); add `EXCLUDE USING gist` on `ops.entity_tax_registrations`.

### C-B6. `[Must Fix]` Fix Circular Transaction Ordering on `ops.document_sequences`, Date-Regression Lockout & Cancelled Tax Invoices
* **Affected Scope:** `Lines 26, 112, 133, 230–243, 314, 324, 347, 435, 701, 749, 793`
* **Source Findings:** `S6-M7` (part 5), `S7-B3`, `S9-B5` (sequence part), `S9-M1` (FK ordering part)
* **Problem:**
  1. Step 7 allocates `ops.document_sequences` *after* Step 6 inserts immutable `ledger.*` (preventing statutory numbers from appearing in immutable snapshots), while Step 3 writes `ops.commercial_documents.journal_entry_id` *before* `ledger.journal_entries` exists (failing immediate FK).
  2. Bare `UPDATE ops.document_sequences ... RETURNING` returns 0 rows on the first document of a new `period_key` and omits `UNIQUE (entity_id, branch_code, doc_type, period_key)`.
  3. Applying `doc_date >= last_issued_doc_date` globally (`Line 749`) blocks backdated purchase bills, late Wise payouts, and unordered Bulk Approve batches (`Line 314`).
  4. Voided Thai Tax Invoices (`Line 355`) lack `ops.tax_documents.status = 'cancelled'` (`0.00` row in `ภ.พ. 30` per §86/4).
* **Actionable Fix:** Order in-TX writes cleanly: allocate `ops.document_sequences` via atomic `INSERT ... ON CONFLICT (entity_id, branch_code, doc_type, period_key) DO UPDATE ... WHERE (NOT $enforce_monotonic OR last_issued_doc_date IS NULL OR EXCLUDED.last_issued_doc_date >= last_issued_doc_date) RETURNING last_seq` immediately *before* inserting `ledger.*` and `ops.*` (or defer `journal_entry_id` FK); enforce monotonic date strictly on Thai output `tax_invoice` and `wht_certificate` series (with `YYYY-MM` vs `YYYY` `period_key` and chronological Bulk Approve sort); model `ops.tax_documents.status = 'cancelled'`.

### C-B7. `[Must Fix]` Fix Thai Statutory Tax & Accounting Errors (CUJ 4, Mid-Year Cutover, `payer_one_time` WHT, Locked-Period Corrections & Delayed Tax Invoices)
* **Affected Scope:** `Lines 25, 58, 116, 118–126, 133–134, 345–347, 355, 411–412, 435, 445, 741, 765, 879`
* **Source Findings:** `S6-B3`, `S6-M4` (parts 1–2), `S6-M9` (part 1), `S7-B4`, `S8-M3` (PP36 part), `S9-M6` (WHT part)
* **Problem:**
  1. **CUJ 4 Math & §78/1 / §9 FX Law (`Lines 118–126`):** Unspecified VAT-inclusive vs VAT-exclusive `$1,000`; omits 3% WHT on the second `$500` payment to the Thai corporate client (violating Tor.Por. 4/2528); reclassifies Deferred VAT at stale commercial invoice rate `35.00` instead of payment-date BOT buy rate (`34.00`); conflates partial AR settlement with pre-invoice `AdvanceReceived`.
  2. **Mid-Year VAT Cutover Contradiction (`Lines 134, 445` vs `Line 741`):** Item 30 (`documents.service.ts`) resolves tax regime strictly by `tax_date`, applying 7% VAT to Month 3 Credit Notes on Month 2 pre-VAT invoices and breaking CUJ 5 / Phase 1B Exit Gate (`Line 879`).
  3. **Wrong `'payer_one_time'` WHT Formula (`Lines 411, 649, 765`):** Omits `'payer_one_time'` (`ออกให้ครั้งเดียว`: `gross = net * (1 + r)`, `WHT = net * r * (1 + r)` vs `'payer_recurring'`: `gross = net / (1 - r)`).
  4. **Locked-Period `Edit & Correct` (`Lines 116, 355, 435`):** Re-dating reversals into the current open month corrupts current-month `ภ.พ. 30`/`ภ.ง.ด. 53` instead of generating prior-period amendments (`ยื่นเพิ่มเติม`).
  5. **Unpaid Service Credit Notes & Delayed Vendor Tax Invoices:** Credit Notes against unpaid service invoices must reduce Undue/Deferred VAT without issuing a §86/10 Tax Credit Note; no flow exists to attach a delayed vendor Tax Invoice to a previously posted bank slip (`VAT_INPUT_DEFERRED`); `ภ.พ. 36` reverse-charge VAT on foreign cloud/AI services (§83/6) is omitted from `G6`.
* **Actionable Fix:** Fix CUJ 4 with balanced VAT, 3% WHT on both payments, payment-date BOT buy-rate VAT conversion (posting VAT FX delta to FX Gain/Loss), and accurate settlement terminology; update `documents.service.ts` (`Line 741`) so Credit Notes and settlements inherit parent document's pinned tax regime; specify both `'payer_one_time'` and `'payer_recurring'` formulas; tag locked-period statutory corrections as `is_prior_period_amendment = true` (excluded from current-month returns); handle unpaid service Credit Notes; add `VAT_INPUT_DEFERRED` / `FX_*_UNREALIZED` and a Phase 1B `attachTaxInvoice` flow; add `is_reverse_charge` + foreign-vendor CSV filter for `ภ.พ. 36` CPA manual filing in Phase 1B (deferring full automated `ภ.พ. 36`/`ภ.ง.ด. 54` return engine to Phase 2A).

### C-B8. `[Must Fix]` Eliminate Package Dependency-DAG Violations, Layer 0 Leaks & Goal `G7` Violations
* **Affected Scope:** `Lines 60, 94, 156–207, 388, 407, 412–443, 461, 580, 625, 643–670, 723–729, 767–777, 795–813`
* **Source Findings:** `S5-B3` (parts 1–3), `S5-M1`, `S6-B1`, `S7-M5`, `S8-B2`, `S8-N2`, `S9-B6`
* **Problem:** Five concrete items break `.dependency-cruiser.cjs` and Goal `G7`: (1) `packages/ai` calls `@zeroerp/pack-th` Mini-QR, open-bill matching, and `sys.org_usage_ledger`; (2) `packages/ledger/src/auditor.service.ts` checks `ops.*` AR/AP & `ops.document_sequences`; (3) `packages/mcp` queries/stages via `zeroerp_mcp_ro_draft` without a port; (4) `packages/channels` reads `sys.chat_bindings` & RBAC without a port; (5) Layer 0 browser-safe `@zeroerp/contracts` imports server `Hono`, Layer 1 `DbTx`, `--zero-*` CSS tokens, and Thai `'bot_buy' | 'bot_sell'`, while `ledger/fx.service.ts` embeds a BOT hook, `runtime/typst-renderer.ts` hardcodes Thai fonts, Core leaks `formatBranchCode`/`slipVerifier`/PromptPay columns, and `pack-minimal` sits inside `packages/pack-th/test/`.
* **Actionable Fix:**
  * *If Path A (Zoom Out):* Collapse internal server packages into `packages/engine` (`db/`, `ledger/`, `core/`, `drafts/`, `mcp/`, `ai/`, `channels/`, `audit/`) governed by `dependency-cruiser` folder rules (retaining standalone `packages/contracts`, `packages/pack-th`, `apps/{api,app,cli}`), move `auditor.service.ts` to `engine/audit/`, pass tax-snapshot DTO arrays into pure `pack-th` report formatters, and add one optional pure `extractPaymentProof?` hook on `LocalizationPack`.
  * *If Path B (Keep 12 Workspaces):* Add `SlipQrDecoderPort`, `UsageQuotaPort`, `OpenDocumentMatchPort`, `AttachmentDedupePort`, `FxRateProviderPort`, `ChatBindingPort`, `TaxSnapshotQueryPort`, and `McpGatewayPort` to `packages/contracts/src/ports.ts`, split server hooks into `@zeroerp/contracts/server`, move cross-schema auditing to `packages/runtime/src/integrity-watchdog.service.ts`, and implement `packages/runtime/src/mcp-gateway.ts`.
  * *Both paths:* Move `--zero-*` CSS tokens into `apps/app/src/app.css`; rename `FxRateType` to `'identity' | 'central_bank_buy' | 'central_bank_sell' | 'mid' | 'execution'`; move BOT fetcher & fonts out of Core/Runtime; generalize `formatBranchCode`/`slipVerifier` and use country-agnostic `ops.payment_proof_fingerprints` / `ops.external_events`; relocate `pack-minimal` outside `packages/pack-th/`.

### C-B9. `[Must Fix]` Unify Human Posting `actor_type`, Human Auth Login, `SameSite=Lax` & RBAC Matrix
* **Affected Scope:** `Lines 93–97, 106, 138, 224–225, 239, 273, 335, 443, 459–461, 467, 474, 569–570, 649, 653, 693, 697, 823–825`
* **Source Findings:** `S6-B2` (parts 1, 3, 4), `S7-M2` (parts 2–4), `S7-M4` (RBAC part), `S9-B7`
* **Problem:** `auth.ts` rejects `actor_type !== 'human_session'` while `ledger.journal_entries` enforces `CHECK (posted_by_actor_type = 'human')` and `sys.api_keys` leaves `actor_type` undefined; `sys.users` defines no login/credential mechanism; RBAC roles have no permission matrix; `SameSite=Strict` breaks cross-site deep-links from Telegram/LINE/Claude; inline chat approvals bypass Web Inbox scrutiny on `needs_attention` / `unverified_qr_fallback` slips.
* **Actionable Fix:** Define canonical `ActorType = 'human' | 'agent_mcp' | 'system_worker'` and `AuthSurface = 'web_cookie' | 'jwt_bearer' | 'chat_paired' | 'mcp_token'` (`auth.ts` checks `actor.type !== 'human'`, persists `'human'`, optional `sessionId`/`chatBindingId`); specify human login/credentials (or Better Auth); add an explicit RBAC permission matrix (`owner`/`admin`, `accountant`, `member`); switch session cookies to `SameSite=Lax` + `Origin`/CSRF check; disable inline chat Approve for all `needs_attention` and `unverified_qr_fallback` drafts.

### C-B10. `[Must Fix]` Fix Telegram 64-Byte `callback_data` Overflow & Chat Approval Execution Path
* **Affected Scope:** `Lines 93–97, 213, 224–225, 456, 466–467, 811–814, 833`
* **Source Findings:** `S6-B2` (part 2), `S6-M9` (part 2), `S7-M2` (parts 1, 5), `S8-M2`, `S9-B9`
* **Problem:** Putting `(draft_id, expected_version, content_sha256)` (`>105 bytes`) into Telegram `InlineKeyboardButton.callback_data` triggers `400 BUTTON_DATA_INVALID` on every card (64-byte hard cap). Webhooks promise `<200ms` ack via `pg-boss` while `worker.ts` has no chat-approval job; `"1-line reply fix"` has no syntax/parser; Telegram polling host process and channel SDKs (`grammy`/`fetch`, `@line/bot-sdk`/WebCrypto) are unspecified; LINE `replyToken` (~60s TTL) conflicts with async batched Flex Messages.
* **Actionable Fix:** Use compact stateless `callback_data` `a:<base64url-16B-uuid>:<ver>:<sha256-12hex>` (`40 bytes ≤ 64 bytes`) verified via `content_sha256 LIKE $prefix || '%'` in CAS `UPDATE`; execute paired Telegram `routine` approvals synchronously in `apps/api` (~20ms local TX, zero network I/O) keeping `pg-boss` for media/OCR only; drop `"1-line reply fix"` (route edits to mobile PWA deep-link); select channel SDKs, pin Telegram polling strictly to one process (`worker.ts` or in-process), and define Phase 1B LINE `replyToken` (<60s fast-path) vs Push quota policy.

### C-B11. `[Must Fix]` Add Complete HTTP API Route Table & Active `entity_id` Scoping Convention
* **Affected Scope:** `Lines 819–830` (Items 48–50)
* **Source Findings:** `S9-B8` (API contract part)
* **Problem:** Item 50 summarizes 10 route modules in prose without HTTP methods, exact paths, active `entity_id` scoping (`X-ZeroERP-Entity-Id` vs path prefix vs session), Zod request/response schemas, status codes, Contacts/Items/Attachments/Auth/Pairing CRUD, Bulk Approve partial-failure format, or `426` client-version header.
* **Actionable Fix:** Add an explicit **HTTP API Route Table** specifying every Phase 1A and Phase 1B endpoint, active `entity_id` header/path convention, auth surface, request/response schemas, and error codes.

### C-B12. `[Must Fix]` Replace Impossible `biome.json` Static Rules With Executable Guardrail Scripts
* **Affected Scope:** `Lines 619–621, 864` (Item 3 & Verification Plan)
* **Source Findings:** `S9-B10`
* **Problem:** Biome has no built-in type-aware rule banning JS `number` arithmetic on money or filename rules banning `+server.ts`, `+page.server.ts`, `+layout.server.ts`, and `hooks.server.ts`.
* **Actionable Fix:** Add `scripts/check-spa-purity.ts` (rejecting `apps/app/src/**/{+*server,hooks.server}.{ts,js}`) and `scripts/check-financial-math.ts` (TypeScript Compiler API rejecting numeric arithmetic in `packages/ledger/src/**`, `packages/core/src/settlements.service.ts`, `packages/pack-th/src/tax-calculator.ts`), invoked by `bun run lint`.

### C-B13. `[Must Fix]` Expand Allowlist Globs/Braces, Add Missing Mandatory Files & Fix Orphaned Exports
* **Affected Scope:** `Lines 605, 615–617, 627–629, 657, 661, 717–729, 735–750, 771–778, 783–798, 827–850`
* **Source Findings:** `S9-B1`
* **Problem:** Wildcard globs (`templates/*.typ`, `cpa-golden/*`) and `{...}` brace lists violate the Explicit File Allowlist; mandatory files are missing (all workspace `tsconfig.json`, `bunfig.toml`, `.kysely-codegenrc.json`, `docker/postgres/init-roles.sql`, `seed.ts`, OpenAPI export script, bundled Thai `.ttf` fonts, SvelteKit `vite.config.ts`/`app.html`/`app.css`/`+layout.svelte`/`+page.svelte`/`login/+page.svelte`/i18n/PWA files, and tests for `runtime`/`contracts`/`ai`/`channels`/`cli`); `ModuleStoragePort` is duplicated across Items 11 & 12; and `TrialBalanceService`, `TaxRegistrationService`, `ExternalEventService`, `ItemService`, `AttachmentService`, `AuthService`, and `ModuleStoragePort` impl have no file listed.
* **Actionable Fix:** Expand every glob and brace expansion into explicit repository-relative paths (matched to Path A or Path B layout), add every missing build/config/entrypoint/font/script/test file, assign one canonical file for every exported service and port, and calibrate `Line 605`.

### C-B14. `[Must Fix]` Resolve Open Questions Blocking `ai` / `pack-th` & Fix Uncalibrated Verification Plan
* **Affected Scope:** `Lines 81–85, 613, 633, 705, 771–778, 807–810, 857–880`
* **Source Findings:** `S9-B11`, `S9-B12` (verification part)
* **Problem:** Open Question 2 leaves Vision LLM SDK, default/escalation model IDs, confidence cutoff, and Tier-2 PDF text extractor undecided; Open Question 1 leaves Excel/CSV export library and RD Prep/CPA column layouts undefined; Verification Plan (`Line 867`) omits `packages/runtime` (despite demanding `>=90%` coverage on `posting.orchestrator.ts`), `packages/channels`, `apps/app`, and `apps/cli`; `db:codegen` CI drift check (`Line 705`) and `bunfig.toml` coverage enforcement are missing; negative/edge-case and automated Typst PDF font/text assertions are absent.
* **Actionable Fix:** Lock SDKs, model IDs, confidence threshold (e.g., `<0.85`), PDF text extractor (`unpdf`/`pdfjs-dist`), Excel/CSV library (`exceljs`), and exact statutory column layouts; include every workspace in Verification Plan (`bun test` + `vitest` for `apps/app`), add `bun run db:codegen && git diff --exit-code packages/db/src/generated/db.d.ts`, wire coverage enforcement in `bunfig.toml`/`ci.yml`, and list negative + automated PDF assertions.

### C-B15. `[Must Fix]` Fix `feature-spec-standard.md` Non-Compliance & Normative Spec Contradictions
* **Affected Scope:** `Lines 64, 70, 74–77, 158, 394, 473, 480–481, 483–585, 590, 596, 605`
* **Source Findings:** `S5-N1`, `S6-N10`, `S6-N12` (compat), `S7-B5`, `S7-B6`, `S7-B7`, `S7-B8`, `S8-M5` (compliance part), `S9-M10` (`1B`), `S9-N5` (compat)
* **Problem:** Missing mandatory top-level `## Risks & Limits` H2 section; 8 prohibited unlinked `"Rejected by author"` / personal-fiat attributions in `## Alternatives Considered` (plus faulty Alternative K React size math and 4 missing alternatives: Typst, `pg-boss` vs Redis, RLS vs DB-per-tenant, in-process modules vs Phase 2A deferral); 16 undefined brainstorm option codes (`1A`–`10C`) colliding with `Phase 1A`/`1B`/`2A`; `## Non-Goals` Line 77 contradicting Line 70 on `::directive` deferral; `/api/v1/compat` typo (`Line 480`).
* **Actionable Fix:** Add `## Risks, Limits & Mitigations` (H2); remove all `"Rejected by author"` / personal-fiat wording, fix Alternative K, and add the 4 missing alternatives; strip all `1A`–`10C` option codes and broken `concepts_brief.md` reference; remove `Line 77` from `Permanently Excluded` into `Phase 2A Deferrals`; replace `/api/v1/compat` with `/api/v1/meta/compatibility`.

---

## 🟡 Prioritized Actionable Remediation Backlog — Majors

### C-M1. Simplify Posting Pipeline: Drop `ops.domain_events`, Unify `buildPostingPlan`, Consolidate Tax Snapshots & Clarify `Edit & Correct`
* **Affected Scope:** `Lines 164, 228, 234, 298, 318–355, 427–429, 445, 653, 701, 741–745, 793`
* **Source Findings:** `S5-M2`, `S6-M6`, `S7-M7`, `S8-M1`
* **Actionable Fix:** Drop zero-subscriber `ops.domain_events` and `DomainEventEnvelope` (keying `ledger.journal_entries` idempotency on `(entity_id, source_type, source_id)` and passing one typed in-memory `PostingInput` into one unified `pack.buildPostingPlan(input, accounts, fx)` signature); explicitly wire `computeDocumentTaxes`/`computeSettlementDeductions`; standardize on `ops.document_tax_lines` as the single persisted tax snapshot store (removing `tax_breakdown_jsonb` and `ledger.journal_lines.tax_rule_snapshot`); specify non-mutating supersession for `Edit & Correct` (`supersedes_document_id`, `reversal_journal_entry_id`) and how `@zeroerp/ledger` permits orchestrator-initiated subledger reversals while blocking ad-hoc manual reversals.

### C-M2. Fix Pre-TX `buildPostingPlan()` Over-Settlement Race, Transactional `pg-boss` Outbox & Bulk-Approve / `Idempotency-Key` Semantics
* **Affected Scope:** `Lines 112, 241, 693, 791–794, 829, 874`
* **Source Findings:** `S7-M4` (Bulk), `S9-M1`
* **Actionable Fix:** Move pure `buildPostingPlan()` *inside* `runInOrgTx` immediately after `FOR UPDATE` locking `sys.drafts` and referenced `ops.commercial_documents` (keeping only external FX lookup pre-TX); standardize on transactional `pg-boss` enqueue inside `runInOrgTx`; add `sys.idempotency_keys` (or `approval_idempotency_key` + partial unique index on `sys.drafts(entity_id, idempotency_key)`) distinguishing same-key `200` replay vs concurrent `409`; specify chronologically sorted per-draft Bulk Approve TXs returning `{ succeeded, failed }` with server-side `422` rejection of `needs_attention`; define `NO_OPEN_FISCAL_PERIOD`.

### C-M3. Align Docker Role Init vs `0001`, `pg-boss` v10 Setup & Transaction-Scoped `SET LOCAL` Timeouts
* **Affected Scope:** `Lines 507, 629, 677, 681, 685, 689, 793`
* **Source Findings:** `S5-M5` (timeout part), `S9-M2`
* **Actionable Fix:** Pin `postgres:17-alpine`; put role creation strictly in `docker/postgres/init-roles.sql` (not `0001`); pre-install `pg-boss` schema via `zeroerp_migrator`, run runtime `PgBoss` with `migrate: false` (`noSupervisor: true` on API if split), pre-create queues via `boss.createQueue()`, and expose `toPgBossDb(tx)` in `tx.ts`; move `lock_timeout = '2s'` and `statement_timeout = '5s'` from pool-wide config to `SET LOCAL` inside `runInOrgTx`.

### C-M4. Adopt Established Ecosystem Tools Instead of Hand-Rolling Auth, Migrations, Dual `BlobStore` & CLI Orchestrator
* **Affected Scope:** `Lines 51, 147–152, 197–198, 474, 629, 683–685, 693, 823–825, 851–854`
* **Source Findings:** `S5-M4`, `S8-M4`
* **Actionable Fix:** Adopt a Hono/Kysely-compatible auth library (e.g., Better Auth) instead of hand-rolling sessions/JWT rotation; use Kysely's built-in `Migrator` (or `dbmate`) instead of custom `migrator.ts`; simplify Phase 1A `BlobStore` to authenticated local-file streaming or S3/MinIO only; use `docker compose up` for `<2 min` local eval, `bun run dev` for local dev, and `pg_dump`/`pg_restore` instead of custom `zeroerp dev`/`backup` orchestration.

### C-M5. Fix `kysely-codegen` `DATE`/`xid8` Type Mismatch & Relocate Conformance Tests Out of `packages/pack-th/`
* **Affected Scope:** `Lines 178, 203, 677, 703–705, 775–777`
* **Source Findings:** `S7-M5` (pack-minimal), `S9-M3`
* **Actionable Fix:** Add `.kysely-codegenrc.json` (`dateParser: "string"`, `numericParser: "string"`, `xid8: "string"`) matching `pg.types.setTypeParser` OIDs `1082`/`1700`; relocate `pack-minimal.stub.ts`, `dual-pack-conformance.test.ts`, and `cpa-golden/*` to root `tests/conformance/` (or `packages/engine/test/`).

### C-M6. Add Missing `SystemAccountRole` Entries, Contract Payloads, `P0001` Trigger Protocol & Split `LedgerQueryPort` Writes
* **Affected Scope:** `Lines 125, 345, 412, 625, 647–669, 721, 725`
* **Source Findings:** `S9-M4`
* **Actionable Fix:** Add `BANK_FEES_EXPENSE`, `ADVANCE_DEPOSIT_LIABILITY` (`CUSTOMER_ADVANCES`), `VENDOR_ADVANCES`, `OPENING_BALANCE_EQUITY`, `VAT_INPUT_DEFERRED`, `FX_GAIN_UNREALIZED`, `FX_LOSS_UNREALIZED`, and `WHT_ABSORBED_EXPENSE` to `SystemAccountRole`; document concrete payload/error-code unions and standardized PostgreSQL `P0001` message prefixes + `abs(diff) <= 0.01` cap; extract CoA seeding/soft-archiving out of read-only `LedgerQueryPort` into `accounts.service.ts`; clarify `Line 625` governs internal `@zeroerp/*` workspace imports.

### C-M7. Align `@hono/zod-openapi` + Zod v4 (`z.ZodType`) & Mandate Per-Request Stateless `/mcp` Server
* **Affected Scope:** `Lines 385–386, 425–426, 473, 645, 801, 821`
* **Source Findings:** `S7-N1` (ZodTypeAny), `S9-M5`
* **Actionable Fix:** Replace Zod v3 `ZodTypeAny` with Zod v4 `z.ZodType`; pin `@hono/zod-openapi@^1.1.0` (or `hono-openapi`) with `.meta({ id })`; standardize on one HTTP MCP transport and mandate **per-request stateless `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })`** bound to each request's `(org_id, entity_id)` context.

### C-M8. Complete Thai Calculation/Template Specs, Manual/CSV FX Holiday Rule & Lightweight CSV Duplicate Matching
* **Affected Scope:** `Lines 47, 70, 95, 322, 443, 743–746, 759–773, 797`
* **Source Findings:** `S7-M4` (FX/Recon), `S7-M6` (Typst), `S8-M3` (FX/Recon/WORM), `S9-M6`
* **Actionable Fix:** Specify WHT `฿1,000` boundary + `isContinuousContract` flag, income-type rate table (`1/2/3/5%`), rounding rules, TFAC/NPAEs CoA seed rows, EMVCo Mini-QR TLV tags (`00.01`, `00.02`, `63` CRC), AR/AP FX gain/loss + Advance/WHT/BankFee precedence, and sequence format pattern; document manual/CSV FX rates + `rate_date <= $date ORDER BY rate_date DESC LIMIT 1` holiday rule (defer automated BOT cron to Phase 2A); add `(entity_id, amount, currency, date ± 2d)` CSV duplicate warning against Telegram slips (defer bank recon tables to Phase 2A); specify Phase 1B `LocalizationPack.resolveDocumentTemplate()` + `Bun.spawn(['typst', 'compile', '--root', ..., '--font-path', ..., '--ignore-system-fonts'])` using JSON temp file (`typst >= 0.13`) + `zeroerp doctor` check.

### C-M9. Namespace Multi-Tenant `BlobStore` Keys & Bound Worker Image/Memory/Quota Behavior
* **Affected Scope:** `Lines 51, 94, 465–466, 575–581`
* **Source Findings:** `S7-M6` (Blob/Worker/Watchdog)
* **Actionable Fix:** Namespace blob keys `<org_id>/<entity_id>/<sha256>` (preventing cross-tenant hash collisions/side-channels; defer S3 Object Lock WORM promotion to Phase 3); resize uploaded images to max 2048px prior to Vision LLM; add env-configured daily Vision cost cap with graceful manual fallback; bound `pg-boss` concurrency, timeouts, and DLQ error surfacing (deferring multi-tenant sampled Watchdog to Phase 2+/3).

### C-M10. Specify Draft Risk-Tier Thresholds, `unverified_qr_fallback`, Slip-Matching Rules, `MockExtractor` & `opening_balance` / `backup verify` Details
* **Affected Scope:** `Lines 443–444, 665, 693, 701, 723–729, 737, 749, 787–790, 809, 829, 853, 878`
* **Source Findings:** `S6-M9` (parts 3–4), `S9-M7`
* **Actionable Fix:** Add `unverified_qr_fallback` to `DraftWarningCode` and `ops.slip_verifications` (forcing `needs_attention`); define numeric thresholds for `LOW_CONFIDENCE`, `AMOUNT_OUTLIER` (including cold-start vendors), duplicate match, draft `expires_at` TTL, slip-to-bill tolerance/date window, and `MockExtractor` deterministic output; specify Entity B `opening_balance` entry source and `backup verify` deterministic Trial Balance digest (or drop custom `backup verify` in Phase 1A).

### C-M11. Pin Dependencies, Fix `"SvelteKit 5"`, Add `vitest` / SPA / Cookie / Webhook / `pg_restore` Specs & `ZEROERP_*` Env Matrix
* **Affected Scope:** `Lines 613, 629, 649, 685, 732, 769, 785, 813, 821–829, 833–853, 862`
* **Source Findings:** `S9-M8`
* **Actionable Fix:** Replace nonexistent `"SvelteKit 5"` with `SvelteKit (Svelte 5)`; add a Pinned Dependencies & `ZEROERP_*` Env Matrix (S3, `semver`, JWT/Argon2, `bahttext`, `fast-check`, i18n, CLI parser, Typst); add `export const prerender = false;` to `+layout.ts`; specify `vitest` + `@testing-library/svelte` + `happy-dom` for `apps/app`; skip `/api/*` and `/mcp` in SPA `index.html` fallback; parameterize `ZEROERP_COOKIE_SECURE` + `SameSite=Lax` + CSRF; deduplicate webhooks via `ops.external_events ON CONFLICT DO NOTHING` + raw-body `timingSafeEqual`; document full `pg_dump -Fc` / `pg_restore` into empty DB (avoiding active `created_xid` trigger failure on `--data-only`).

### C-M12. Restore Altitude Control: Strip Phase 2B/2C Weeds, Deduplicate 4× Roadmap & Drop Duplicate `SPEC.md`
* **Affected Scope:** `Lines 64, 70–73, 262–306, 437–438, 456, 473–482, 572, 577, 584, 594–599, 635–637, 661, 669, 821, 841`
* **Source Findings:** `S5-M6`, `S7-M10`, `S8-M5` (altitude/SPEC part)
* **Actionable Fix:** Keep detailed Phase 2A–3 roadmap once in `## Future Improvements` and condense `## Non-Goals` to concise exclusions with a cross-reference; replace Phase 2B/2C internal mechanics (OTA HSM keys, R2 `.zip`, `<zero-plugin-host>`, SRI ESM URLs, `adoptedStyleSheets`, Tailwind `@property`) with a 3-bullet "Phase 2+ Seams Preserved" checklist; strip speculative Phase 1A code (`/runtime-config.json`, `/api/v1/meta/compatibility`, `426`, `ui-tokens.ts`, unused `eInvoiceSerializer`/`documentSigner`); summarize `sys.drafts` as a compact table rather than raw SQL in high-level prose; remove redundant `SPEC.md` deliverable from Item 7.

### C-M13. Fix Heading Hierarchy & Split 79–119 Word Wall-of-Text Sentences
* **Affected Scope:** `Lines 64, 453, 480, 565, 586–599, 609–851, 701, 785, 829, 849, 876`
* **Source Findings:** `S7-M8`, `S7-M9`, `S9-M9`
* **Actionable Fix:** Promote `### Additional Resources` and `### Future Improvements` to H2 (`##`); demote numbered implementation items (`1.`–`56.`) to H5 (`#####`) beneath H4 layer headers; break up the 8 run-on sentences (`Lines 64, 453, 480, 701, 785, 829, 849, 876`) into concise multi-sentence clauses or sub-bullets.

### C-M14. Calibrate Unverified Claims (`CALIBRATE`), Fix Terminology/Identifier Drift, Expand Acronyms & Trim Slang
* **Affected Scope:** `Lines 11–41, 51, 59, 83–84, 106, 120–158, 166, 183, 218, 259, 309–324, 351, 365, 389, 407, 411, 432–444, 459–578, 588–593, 605, 621, 637, 669, 701, 729, 777, 785, 805, 809, 827–847, 862–876`
* **Source Findings:** `S6-N11`, `S7-M11`, `S7-M12`, `S7-M13`, `S7-M14`, `S9-M10`, `S9-M11`, `S9-M12`
* **Actionable Fix:** Calibrate all unverified performance/market/compliance claims (including renaming `PDPA / GDPR` to `Security, PII Hygiene & Multi-Tenant Isolation`, adding image-download caveat to `<2 min`, dropping `~10ms` / `~200–300` / `by weeks` / `proving zero Thai rules` / `100% Apache 2.0` / `cleanly` / `install polish`); fix factual/identifier drift (`HotCode Co., Ltd.` pre-inc, `open-source Cloud hosting`, inverted delegation, `PostingOrchestrator`, `ro_draft`, `capitalizes into expense`, allowlist vs redaction, `Phase 1A Screens` vs `reports.ts` Phase 1A/1B, `attachment_sha256` vs `ops.attachments.sha256`, `lines` → `ledger.journal_lines`, `schemaVersion = N - 1`, Layer 3 HTTP codes → Layer 4); expand all 17+ acronyms and Thai/domain terms (`ETDA`, `LINE OA`, `RD Prep`, `PP36` / `ภ.พ. 36`, `TFAC/NPAEs`, `PDPA`, `TAS 21`, `BOT`, `EasySlip/SlipOK`, `สำนักงานใหญ่`, `Level-0`, `Tier-1`, `::directive`) and link external citations; replace `"next year"` with `in 2027`, commit to `dependency-cruiser` (`Line 158`), and cut informal slang.

---

## 🟢 Prioritized Actionable Remediation Backlog — Nits

### C-N1. Align `G7` (`pack-minimal`) & `pack-th` `registerMcpTools()` Strictly to Phase 1B
* **Affected Scope:** `Lines 49, 53–60, 462, 633, 767–777, 801–805`
* **Source Findings:** `S5-N2`, `S6-N12` (G7 part), `S8-N3`
* **Fix:** Tag `pack-minimal.stub.ts`, `dual-pack-conformance.test.ts`, and Thai VAT/WHT MCP tools as `[Phase 1B]` to match Goal `G7`.

### C-N2. Pin `postgres:17-alpine`, `uuidv7`, `zxing-wasm` Disk Loader, Worker Caps & Shared Telemetry
* **Affected Scope:** `Lines 625, 629, 649, 769, 833`
* **Source Findings:** `S9-N1`, `S9-N2`
* **Fix:** Pin `postgres:17-alpine` and `uuidv7`; specify `prepareZXingModule({ wasmBinary })` from disk + `new Blob([bytes])` and `teamSize: 2` / 15 MB attachment cap; if OTel is retained, place shared meters in `telemetry.ts`; clarify `.dependency-cruiser.cjs` applies to `@zeroerp/*` workspace imports.

### C-N3. Minor Schema, Symbol & Diagram Wiring Polish
* **Affected Scope:** `Lines 165, 168–172, 182, 192, 197, 253, 259, 267, 277, 296–297, 310–314, 379–384, 390, 400–402, 412, 421–422, 445, 456, 506, 591, 683, 829`
* **Source Findings:** `S6-N12` (BlobStore/If-Match/startup), `S7-N1`, `S7-N2`
* **Fix:** Include `org_id` in inline signatures for `ops.document_sequences`, `ledger.entity_system_accounts`, and `ops.entity_tax_registrations`; qualify `sys.entities.timezone`; specify `CONSTRAINT TRIGGER` (`Line 311`); enforce functional-currency scale on `base_*`; add `is_continuous_contract` WHT flag; document `pg_restore` `created_xid` note; unify `McpToolDefinition`; remove duplicate `packId`/`packVersion`; add `BlobStore` to Layer 1 diagram and direct `db`/`contracts` edges to Layer 4; clarify bulk-approve payload vs single `If-Match` header.

### C-N4. Scope & Traceability Polish
* **Affected Scope:** `Lines 25, 47, 58–59, 81–85, 411, 477, 480–481, 572, 577, 584`
* **Source Findings:** `S7-N3`
* **Fix:** Explicitly assign `ภ.ง.ด. 54`/`ภ.พ. 36` to Phase 1B vs Phase 2+; cover CSV payout import and LINE capture in CUJs; add owner/gate/default to Open Questions; label Phase 2+ seams explicitly as informative.

### C-N5. Governance Hygiene & Local Dev / CLI Packaging Details
* **Affected Scope:** `Lines 627–637, 835–854`
* **Source Findings:** `S9-N3`, `S9-N4`
* **Fix:** Add `LICENSE`, `.gitignore`, and `.dockerignore` to allowlist; specify Vite dev proxy for `/api/v1/*`, `ReceiptViewer` PDF strategy, `zeroerp dev` Postgres startup behavior, and `apps/cli/package.json` `"name": "zeroerp"` + `"bin"`.

### C-N6. Standardize Horizontal Rules, Phase-Tag Syntax & Deduplicate CPA Fixture List
* **Affected Scope:** `Lines 7, 120–125, 208, 246, 316, 358, 448, 469, 563, 586, 601, 747, 777, 811, 847, 879, 881`
* **Source Findings:** `S7-N4`, `S9-N5` (CUJ 4 part), `S9-N6` (phase/CPA part)
* **Fix:** Normalize all horizontal rules to `---`; align phase-tag syntax (`extended` vs `expanded`, explicit per-file mapping on `Line 747`); reference Item 39's CPA fixture matrix from `Line 879` instead of duplicating it.

### C-N7. Prose Hygiene & Terminology Consistency
* **Affected Scope:** `Lines 18, 41, 94–97, 111, 116, 134, 142, 147, 161, 178, 185, 314, 355, 365, 374, 400, 405–407, 415, 443–444, 455–456, 571, 574–575, 580, 584, 605–881`
* **Source Findings:** `S7-N5`, `S9-N6` (casing/idioms/redundancies)
* **Fix:** Trim repetitive `strict`/`strictly` (24×) and filler adverbs; remove conditional VAT note from Non-VAT CUJ 1 (`Line 95`); fix actorless gerunds, Kahn's wording, `pack-minimal` indentation, `TX` → `transaction`, and Thai filing deadline clarity (`Line 575`); standardize `PostgreSQL`, `read+draft-only`, `non-disableable`, `"Edit & Correct"`, `DraftWarningCode` literals; expand shorthand (`pre-TX`, `dedupe`, `ack`, `dep`, `Pre-Inc`); remove synonym redundancies (`acyclic DAG`, `pure deterministic`).

---

## Traceability Matrix (All 92 Raw Stage Findings → 36 Consolidated Items)

| Raw Stage ID | Stage & Source | Consolidated ID | Disposition |
| :--- | :--- | :--- | :--- |
| `S5-B1` | Stage 5 (`egm-zoom-out`) | `C-B1` | Strategic Decision (Defer `ZeroErpModule` to 2A vs Harden in v1) |
| `S5-B2` | Stage 5 (`egm-zoom-out`) | `C-B2` | Strategic Decision (Re-cut Phase 1A scope) |
| `S5-B3` | Stage 5 (`egm-zoom-out`) | `C-B8`, `C-B5` | Must Fix (DAG/L0 leaks + FX `CHECK`) |
| `S5-M1` | Stage 5 (`egm-zoom-out`) | `C-B8` | Strategic Decision (Collapse 12→5 workspaces vs add ports) |
| `S5-M2` | Stage 5 (`egm-zoom-out`) | `C-M1` | Must Fix / Simplify (Drop `ops.domain_events`) |
| `S5-M3` | Stage 5 (`egm-zoom-out`) | `C-B2` | Strategic Decision (In-process `pg-boss`, defer OTel/quota ledger) |
| `S5-M4` | Stage 5 (`egm-zoom-out`) | `C-M4` | Recommended Simplification (Auth lib, Kysely Migrator, `pg_dump`) |
| `S5-M5` | Stage 5 (`egm-zoom-out`) | `C-B3`, `C-M3` | Must Fix (Move `CREATE ROLE` out of `0001`; `SET LOCAL` timeout; 3-role vs 5-role) |
| `S5-M6` | Stage 5 (`egm-zoom-out`) | `C-M12` | Must Fix (Strip Phase 2B/2C weeds & duplicate `SPEC.md`) |
| `S5-N1` | Stage 5 (`egm-zoom-out`) | `C-B15` | Must Fix (Remove `1A`–`10C` codes & broken `concepts_brief.md`) |
| `S5-N2` | Stage 5 (`egm-zoom-out`) | `C-N1` | Must Fix (Align `G7` to Phase 1B) |
| `S6-B1` | Stage 6 (`egm-comprehension`) | `C-B8`, `C-B1` | Must Fix (DAG violations & missing ports) |
| `S6-B2` | Stage 6 (`egm-comprehension`) | `C-B9`, `C-B10` | Must Fix (`actor_type`, chat approvals, login, RBAC) |
| `S6-B3` | Stage 6 (`egm-comprehension`) | `C-B7` | Must Fix (Mid-year VAT cutover Credit Note inheritance) |
| `S6-M4` | Stage 6 (`egm-comprehension`) | `C-B7`, `C-B5` | Must Fix (CUJ 4 math + `journal_lines` `CHECK`) |
| `S6-M5` | Stage 6 (`egm-comprehension`) | `C-B1` | Strategic Decision (`ZeroErpModule` slash, org-vs-entity, seams) |
| `S6-M6` | Stage 6 (`egm-comprehension`) | `C-M1` | Must Fix (`buildPostingPlan`, tax snapshot store, `Edit & Correct`) |
| `S6-M7` | Stage 6 (`egm-comprehension`) | `C-B3`, `C-B4`, `C-B5`, `C-B6` | Must Fix (Composite FKs, MCP grants, `soft_closed`, `RESET ROLE`, sequence date check) |
| `S6-M8` | Stage 6 (`egm-comprehension`) | `C-B2`, `C-M4` | Must Fix (Phase 1A PDFs, i18n, `zeroerp dev`) |
| `S6-M9` | Stage 6 (`egm-comprehension`) | `C-B7`, `C-B10`, `C-M10` | Must Fix (`payer_one_time`, Telegram fix/polling, `unverified_qr_fallback`, `opening_balance`/`backup verify`) |
| `S6-N10` | Stage 6 (`egm-comprehension`) | `C-B15` | Must Fix (`1A`–`10C`, `Level-0`, `EGM`, `concepts_brief.md`) |
| `S6-N11` | Stage 6 (`egm-comprehension`) | `C-M14` | Must Fix (Undefined Thai/domain acronyms & terms) |
| `S6-N12` | Stage 6 (`egm-comprehension`) | `C-B15`, `C-N1`, `C-N3` | Must Fix (`/api/v1/compat`, `G7`, `BlobStore` diagram, `If-Match`, startup vs per-org) |
| `S7-B1` | Stage 7 (`Design`, `Structural`) | `C-B3`, `C-B1` | Must Fix (Role security boundary, raw `DbTx`, `RESET ROLE`, worker role) |
| `S7-B2` | Stage 7 (`Design`, `Structural`) | `C-B3`, `C-B5` | Must Fix (Ledger `REVOKE`, FX `CHECK`, composite FKs, `soft_closed`, `'closing'`) |
| `S7-B3` | Stage 7 (`Design`) | `C-B6` | Must Fix (`ops.document_sequences` TX ordering, date deadlock, cancelled Tax Invoice) |
| `S7-B4` | Stage 7 (`Design`, `Structural`, `Style`) | `C-B7` | Must Fix (CUJ 4 §78/1 FX & WHT, `payer_one_time`, `ภ.พ. 36`, locked-period amendments, unpaid CNs) |
| `S7-B5` | Stage 7 (`Design`, `Structural`, `Style`) | `C-B15` | Must Fix (`## Risks & Limits`, remove `"Rejected by author"`, add 4 alternatives) |
| `S7-B6` | Stage 7 (`Style`, `Structural`, `Design`) | `C-B15` | Must Fix (Strip `1A`–`10C` option codes) |
| `S7-B7` | Stage 7 (`Style`, `Structural`) | `C-B15` | Must Fix (`Non-Goals` Line 77 vs Line 70 contradiction) |
| `S7-B8` | Stage 7 (`Style`, `Structural`, `Design`) | `C-B15` | Must Fix (`/api/v1/compat` typo) |
| `S7-M1` | Stage 7 (`Design`) | `C-B4` | Must Fix (MCP risk-tier downgrade, `entity_id` RLS, PII masking, `Origin`, CAS) |
| `S7-M2` | Stage 7 (`Design`, `Structural`) | `C-B9`, `C-B10` | Must Fix (Telegram 64B cap, high-risk chat block, `SameSite=Lax`, `actor_type`, LINE TTL) |
| `S7-M3` | Stage 7 (`Design`, `Structural`) | `C-B1` | Strategic Decision (Module org/entity, proxy, staleness, slash, `sys.drafts.kind`) |
| `S7-M4` | Stage 7 (`Design`) | `C-B5`, `C-B9`, `C-M2`, `C-M8` | Must Fix / Simplify (BOT FX, CSV dedupe, Bulk Approve, RBAC, GiST overlap) |
| `S7-M5` | Stage 7 (`Design`, `Structural`) | `C-B8`, `C-M5` | Must Fix (L0 `Hono`, `LocalizationPack` ports, Thai leaks, `ExternalConnector`, `pack-minimal`) |
| `S7-M6` | Stage 7 (`Design`) | `C-M8`, `C-M9` | Must Fix / Defer (Blob namespacing, Typst `sys.inputs`, 2048px resize, caps; defer WORM/Watchdog) |
| `S7-M7` | Stage 7 (`Structural`) | `C-M1` | Must Fix (`buildPostingPlan` signature & `OpsDomainEvent`) |
| `S7-M8` | Stage 7 (`Structural`, `Style`) | `C-M13` | Must Fix (Promote H3 `Additional Resources` / `Future Improvements` to H2) |
| `S7-M9` | Stage 7 (`Style`) | `C-M13` | Must Fix (Break 79–118 word run-on sentences) |
| `S7-M10` | Stage 7 (`Style`, `Structural`) | `C-M12` | Must Fix (Deduplicate 4× repeated Phase 2+ roadmap) |
| `S7-M11` | Stage 7 (`Style`) | `C-M14` | Must Fix (Calibrate 10 unverified claims) |
| `S7-M12` | Stage 7 (`Style`) | `C-M14` | Must Fix (Fix 9 internal terminology/factual contradictions) |
| `S7-M13` | Stage 7 (`Style`, `Structural`) | `C-M14` | Must Fix (Define jargon, link resources, expand 17 acronyms) |
| `S7-M14` | Stage 7 (`Style`) | `C-M14` | Must Fix (Cut fluff/slang, replace `"next year"`, commit CI tool) |
| `S7-N1` | Stage 7 (`Design`, `Structural`) | `C-N3`, `C-M7` | Must Fix (Zod v4, scale check, `pg_restore`, continuous WHT, `org_id`, `CONSTRAINT TRIGGER`) |
| `S7-N2` | Stage 7 (`Structural`) | `C-N3` | Must Fix (`McpToolDefinition`, `packId`, `createZeroErpRuntime`, L4 DAG) |
| `S7-N3` | Stage 7 (`Structural`) | `C-N4` | Must Fix (`PP36`/PND 54 scope, CUJs, Open Question owners, Phase 2+ label) |
| `S7-N4` | Stage 7 (`Structural`, `Style`) | `C-N6` | Must Fix (Normalize horizontal rules to `---`) |
| `S7-N5` | Stage 7 (`Style`) | `C-N7` | Must Fix (`strict`/`strictly`, filler, CUJ 1 VAT leak, prose mechanics) |
| `S8-B1` | Stage 8 (`egm-zoom-out`) | `C-B1` | Strategic Decision (Avoid `ZeroErpModule` mitigation bloat by cutting to 2A) |
| `S8-B2` | Stage 8 (`egm-zoom-out`) | `C-B8` | Strategic Decision (Avoid 8-port tax via `packages/engine`) |
| `S8-B3` | Stage 8 (`egm-zoom-out`) | `C-B3`, `C-B4` | Must Fix (3-role model + global auth tables avoiding pre-auth RLS deadlock) |
| `S8-B4` | Stage 8 (`egm-zoom-out`) | `C-B2` | Strategic Decision (Re-cut Phase 1A to ~22–26 focused files) |
| `S8-M1` | Stage 8 (`egm-zoom-out`) | `C-M1` | Recommended Simplification (Drop `ops.domain_events` + 1 tax snapshot store) |
| `S8-M2` | Stage 8 (`egm-zoom-out`) | `C-B10` | Must Fix (Stateless `<40B` Telegram callback + sync API `routine` approve) |
| `S8-M3` | Stage 8 (`egm-zoom-out`) | `C-B7`, `C-M8` | Recommended Deferral (Keep `is_reverse_charge` / manual FX / CSV dupes; defer full engines) |
| `S8-M4` | Stage 8 (`egm-zoom-out`) | `C-M4`, `C-B2` | Recommended Simplification (Better Auth, Kysely Migrator, `docker compose`, HTML print in 1A) |
| `S8-M5` | Stage 8 (`egm-zoom-out`) | `C-B15`, `C-M12` | Must Fix (Altitude control in `Risks & Limits`/Alternatives/`sys.drafts` + cut `SPEC.md`) |
| `S8-N1` | Stage 8 (`egm-zoom-out`) | `C-B5` | Recommended Simplification (Drop `soft_closed` in Phase 1A) |
| `S8-N2` | Stage 8 (`egm-zoom-out`) | `C-B8` | Must Fix (Move `--zero-*` CSS tokens to `apps/app/src/app.css`) |
| `S8-N3` | Stage 8 (`egm-zoom-out`) | `C-N1` | Must Fix (Move `pack-th` MCP tools & `pack-minimal` to Phase 1B) |
| `S9-B1` | Stage 9 (`IR`, `Codebase`, `Style`) | `C-B13` | Must Fix (Expand globs/braces, add missing files, fix orphaned exports & `ModuleStoragePort`) |
| `S9-B2` | Stage 9 (`IR`, `Codebase`) | `C-B3` | Must Fix (`set_config` syntax + `RESET ROLE`) |
| `S9-B3` | Stage 9 (`IR`, `Codebase`) | `C-B3` | Must Fix (Role grants, `0003` timing, `FOR SHARE`, `created_xid`, `jobs.*` owner) |
| `S9-B4` | Stage 9 (`IR`, `Codebase`) | `C-B4` | Must Fix (Pre-auth RLS deadlock + MCP `draft_revisions`/`entity_id` RLS) |
| `S9-B5` | Stage 9 (`IR`, `Codebase`) | `C-B5`, `C-B6` | Must Fix (31-table DDL, composite FKs, FX `CHECK`, atomic sequences, GiST overlap) |
| `S9-B6` | Stage 9 (`IR`, `Codebase`) | `C-B8` | Must Fix (4 DAG & Goal `G7` violations across `ai`/`ledger`/`mcp`/`contracts`/`runtime`) |
| `S9-B7` | Stage 9 (`Codebase`, `Style`) | `C-B9` | Must Fix (`actor_type` `'human'` vs `'human_session'` & chat auth surface) |
| `S9-B8` | Stage 9 (`IR`, `Codebase`) | `C-B11`, `C-B1` | Must Fix (API Route Table, `entity_id` scoping, module slug routing) |
| `S9-B9` | Stage 9 (`Codebase`, `IR`) | `C-B10` | Must Fix (Telegram 64B `callback_data` & channel protocol specs) |
| `S9-B10` | Stage 9 (`IR`, `Codebase`) | `C-B12` | Must Fix (Executable CI scripts replacing impossible `biome.json` rules) |
| `S9-B11` | Stage 9 (`IR`) | `C-B14` | Must Fix (Resolve Open Questions 1 & 2 for `ai` and `pack-th`) |
| `S9-B12` | Stage 9 (`IR`, `Style`, `Codebase`) | `C-B2`, `C-B14` | Must Fix (Incremental milestones + complete Verification Plan & `db:codegen` CI check) |
| `S9-M1` | Stage 9 (`IR`, `Codebase`) | `C-M2`, `C-B6` | Must Fix (In-TX `buildPostingPlan()`, FK order, transactional `pg-boss`, Bulk Approve, idempotency) |
| `S9-M2` | Stage 9 (`Codebase`, `Style`) | `C-M3` | Must Fix (Docker role init vs `0001`, `pg-boss` v10 config, `SET LOCAL` timeouts) |
| `S9-M3` | Stage 9 (`IR`, `Codebase`) | `C-M5` | Must Fix (`.kysely-codegenrc.json` `DATE`/`xid8` + move conformance tests) |
| `S9-M4` | Stage 9 (`IR`, `Codebase`, `Style`) | `C-M6` | Must Fix (Missing `SystemAccountRole`s, payloads, `P0001` tags, split `LedgerQueryPort`) |
| `S9-M5` | Stage 9 (`Codebase`) | `C-M7` | Must Fix (Zod v4 + `@hono/zod-openapi` + stateless per-request `/mcp` server) |
| `S9-M6` | Stage 9 (`IR`, `Codebase`) | `C-M8`, `C-B7` | Must Fix (Thai WHT/CoA/Mini-QR/settlement precedence + safe Typst `Bun.spawn`) |
| `S9-M7` | Stage 9 (`IR`) | `C-M10` | Must Fix (Draft risk thresholds, slip matching, `MockExtractor`, built-in seeding) |
| `S9-M8` | Stage 9 (`IR`, `Codebase`, `Style`) | `C-M11` | Must Fix (Pinned deps, `SvelteKit (Svelte 5)`, `vitest`, SPA/cookie/webhook/`pg_restore`, env matrix) |
| `S9-M9` | Stage 9 (`Style`) | `C-M13` | Must Fix (Demote items to H5 + break 102–119 word run-on sentences) |
| `S9-M10` | Stage 9 (`Style`) | `C-B15`, `C-M14` | Must Fix (`1B` collision, `Level-0`/`Tier-1`, `reports.ts` Phase 1A/1B, `schemaVersion = N - 1`) |
| `S9-M11` | Stage 9 (`Style`) | `C-M14` | Must Fix (`attachment_sha256`, `lines`, unnamed `422` code, Layer 3 HTTP codes) |
| `S9-M12` | Stage 9 (`Style`) | `C-M14` | Must Fix (Calibrate `proving zero Thai rules`/`100% Apache 2.0`/`cleanly`/globs) |
| `S9-N1` | Stage 9 (`Codebase`) | `C-N2` | Must Fix (`postgres:17-alpine`, `uuidv7`, `zxing-wasm` disk loader, worker caps) |
| `S9-N2` | Stage 9 (`Codebase`) | `C-N2` | Must Fix (Shared OTel telemetry module + `.dependency-cruiser.cjs` scope) |
| `S9-N3` | Stage 9 (`IR`) | `C-N5` | Must Fix (`LICENSE`, `.gitignore`, `.dockerignore`, `SPEC.md` outline if kept) |
| `S9-N4` | Stage 9 (`IR`, `Codebase`) | `C-N5` | Must Fix (Vite dev proxy, `ReceiptViewer` PDF, `zeroerp dev`, `apps/cli` bin) |
| `S9-N5` | Stage 9 (`Codebase`) | `C-B15`, `C-N6` | Must Fix (`/api/v1/compat` typo + CUJ 4 golden fixture math) |
| `S9-N6` | Stage 9 (`Style`) | `C-N6`, `C-N7` | Must Fix (Casing, idioms, redundancies, phase-tag syntax, CPA fixture dedup) |
