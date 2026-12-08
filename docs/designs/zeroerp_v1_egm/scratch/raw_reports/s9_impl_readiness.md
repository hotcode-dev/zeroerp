# Stage 9 Implementation Readiness Review — `zeroerp_v1_architecture.md` (Lines 603–885)

**Verdict:** **FAIL** — The Detailed Implementation Plan (Lines 603–885) violates the **Zero-Decision Rule**, **Explicit File Allowlist**, and **Phasing & Checkpoints** requirements of the Implementation Readiness Standard. An engineer executing this plan without inventing design decisions will hit immediate PostgreSQL syntax/privilege failures, dependency-cruiser DAG violations, unbuildable SvelteKit/TypeScript scaffolds, missing DDL/API specs, and unresolved open questions.

---

## 🔴 Blocker Findings

### B1. Wildcard Globs, Brace-Bundled Paths, and Missing Mandatory Files Violate the Explicit File Allowlist
* **Affected Scope:** `Lines 615–617`, `627–629`, `717–729`, `735–750`, `771–778`, `783–798`, `827–830`, `835–850`
* **Finding:**
  1. **Disallowed globs and shell brace expansions** break a strict Phase 5 write allowlist:
     * `Line 771`: `packages/pack-th/templates/*.typ` (hand-authored templates, not unknown generated output).
     * `Line 775`: `packages/pack-th/test/fixtures/cpa-golden/*` (hand-authored fixtures).
     * `Line 827`: `apps/api/src/routes/{auth,entities,modules,drafts,documents,settlements,ledger,reports,imports,webhooks}.ts`.
     * `Line 843`: `apps/app/src/lib/components/{DraftCard,BulkApprovalTable,ReceiptViewer,StructuredErrorRecovery,EditCorrectDialog}.svelte`.
     * `Line 847`: `apps/app/src/routes/{inbox,drafts/[id],documents,ledger,reports,settings}/+page.svelte`.
  2. **Mandatory build/runtime files are missing from the 56-item list:**
     * **All 13 workspace `tsconfig.json` files** (`packages/*/tsconfig.json`, `apps/*/tsconfig.json`) required by `bun run typecheck` (`Line 860`) and `bunfig.toml` (for coverage thresholds, `Lines 869–870`).
     * **Docker PostgreSQL bootstrap script** (e.g., `docker/postgres/init-roles.sql`) needed to create `zeroerp_migrator` before `0001_roles_and_schemas.sql` runs (`Lines 629`, `685`).
     * **Required SvelteKit 5 files** in `apps/app`: `vite.config.ts`, `src/app.html`, `src/app.css`, `src/routes/+layout.svelte`, `src/routes/+page.svelte` (root `/` route), `src/routes/login/+page.svelte`, `components.json` + `src/lib/components/ui/*` (`shadcn-svelte`), locale dictionaries (`en`/`th`), and Phase 1B `static/manifest.webmanifest` + `src/service-worker.ts` (referenced on `Line 837`).
     * **Services exported/referenced in the plan with no file listed:** `TaxRegistrationService`, `ExternalEventService`, `ItemService`, `AttachmentService` (`Line 737`), `TrialBalanceService` (`Line 717`), `ModuleStoragePort` implementation (`Line 657`/`701`), `AuthService` / user-org-entity-quota-audit services (`Lines 693`, `825`), `apps/api` OpenAPI export script (`Line 613`/`861`), demo seed module (`Line 853`), bundled Thai font assets (`Sarabun`/`Noto Sans Thai` `.ttf`, `Line 773`), and unit/integration test files for `packages/runtime`, `packages/contracts`, `packages/ai`, `packages/channels`, `packages/pack-th` unit modules, and `apps/cli`.
* **Concrete Fix:** Expand every glob and `{...}` brace path into explicit repository-relative paths (one entry or explicit bullet list per file), separate `[Phase 1A]` and `[Phase 1B]` file lists cleanly, and add every missing config, SvelteKit entrypoint, service, font asset, script, and test file to the allowlist.

---

### B2. Invalid PostgreSQL Syntax in `tx.ts` (`SET LOCAL app.current_org_id = $1`) & Missing `RESET ROLE`
* **Affected Scope:** `Lines 679–681` (Item 16, `packages/db/src/tx.ts`; cross-ref `Line 231`)
* **Finding:**
  1. `SET LOCAL app.current_org_id = $1` fails in PostgreSQL with a syntax error because `SET` statements do **not** accept bind parameters (`$1`).
  2. `withLedgerWriterRole(tx, fn)` executes `SET LOCAL ROLE ledger_writer`, but does not specify restoring the role via `RESET ROLE` inside a `try { ... } finally { await tx.execute('RESET ROLE'); }` block. Because `PostingOrchestrator` (`Line 793`) allocates `ops.document_sequences` **after** `ledger.postEntry(tx, plan)` in the same transaction, leaving the session in `ledger_writer` will fail the subsequent `UPDATE ops.document_sequences`.
* **Concrete Fix:** Mandate `SELECT set_config('app.current_org_id', $1, true)` inside `runInOrgTx`, validate `orgId` as UUID before execution, and specify `SET LOCAL ROLE ledger_writer` wrapped in `try / finally { RESET ROLE }`.

---

### B3. Contradictory PostgreSQL Role Privileges Break Period Locking, CoA Seeding/Archiving, and `pg-boss`
* **Affected Scope:** `Lines 677`, `687–698`, `725`, `761` (Items 15, 18–20, 26, 35; cross-ref `Lines 253`, `309`, `461`)
* **Finding:**
  1. `Line 689` (and `Line 309`) revokes `UPDATE, DELETE, TRUNCATE` on **all tables in schema `ledger`** from `zeroerp_app`. Yet `Line 725` requires `UPDATE` on `ledger.fiscal_periods` (locking periods), `UPDATE` on `ledger.accounts` (soft-archiving and activating inactive VAT accounts per `Line 761`), and `INSERT` into `ledger.accounts`, `ledger.entity_system_accounts`, `ledger.fiscal_periods`, and `ledger.fx_rates` outside `postEntry`.
  2. `0001_roles_and_schemas.sql` does not grant `ledger_writer` role membership to `zeroerp_app` (`GRANT ledger_writer TO zeroerp_app`), without which `SET LOCAL ROLE ledger_writer` fails with `permission denied`. Nor does it specify `ledger_writer`'s `SELECT` privileges on `ledger.accounts`, `ledger.fiscal_periods`, and `ledger.journal_entries` (needed under `FORCE ROW LEVEL SECURITY` for FK checks, `FOR SHARE` period locks, and the deferred balance trigger).
  3. `Line 693` grants `zeroerp_mcp_ro_draft` `INSERT, UPDATE` on `sys.draft_revisions`, contradicting `Line 453`/`461`/`789` (where `sys.draft_revisions` is append-only) and omits `SELECT` grants on `sys.entities`, `sys.org_modules`, `sys.drafts`, `sys.draft_revisions`, `ops.*`, and `ledger.*`.
  4. `Line 677` initializes `pg-boss` on schema `jobs`, but `0001_roles_and_schemas.sql` does not specify whether `zeroerp_app` has `CREATE` privilege on schema `jobs` or if `zeroerp_migrator` pre-installs `pg-boss` schema.
* **Concrete Fix:** Include an explicit SQL Role & Grant Matrix in Item 18 (`0001_roles_and_schemas.sql`): restrict append-only `REVOKE UPDATE, DELETE, TRUNCATE` + immutability triggers strictly to `ledger.journal_entries` and `ledger.journal_lines`; grant `zeroerp_app` `SELECT, INSERT, UPDATE` on `ledger.accounts`, `ledger.entity_system_accounts`, `ledger.fiscal_periods`, `ledger.fx_rates` protected by state-transition triggers (no hard delete; `locked` period cannot transition back); add `GRANT ledger_writer TO zeroerp_app`; restrict `zeroerp_mcp_ro_draft` on `sys.draft_revisions` to `SELECT, INSERT` only; and define who creates `jobs.*` tables.

---

### B4. Fail-Closed `FORCE ROW LEVEL SECURITY` Creates an Unspecified Auth / Webhook Bootstrap Deadlock
* **Affected Scope:** `Lines 691–694`, `823–825`, `827–830` (Items 19, 49, 50; cross-ref `Line 253`)
* **Finding:** `Line 693` enables fail-closed `FORCE ROW LEVEL SECURITY` (`org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`) on every `org_id`-scoped table in `sys.*`. However, during **login** (`sys.users`/`sys.org_memberships`), **session cookie / JWT refresh verification** (`sys.sessions`), **MCP/API key authentication** (`sys.api_keys`), and **Telegram/LINE webhook resolution** (`sys.chat_bindings`), `org_id` is **not yet known**—meaning queries as `zeroerp_app` return 0 rows and authentication/webhooks cannot function.
* **Concrete Fix:** Explicitly specify which `sys.*` tables are global (no `org_id` RLS, e.g., `sys.users`) vs. `org_id`-scoped, and define the exact pre-auth resolution mechanism (e.g., narrowly scoped `SECURITY DEFINER` SQL functions `sys.resolve_session(token_hash)`, `sys.resolve_api_key(key_hash)`, `sys.resolve_chat_binding(channel, external_user_id)` returning `(org_id, user_id, entity_id, role, actor_type)` with `SET search_path = sys, pg_temp`, owned by `zeroerp_migrator` and `GRANT EXECUTE` to `zeroerp_app`).

---

### B5. Incomplete Database Schema Definitions Across Migrations `0002`–`0004`
* **Affected Scope:** `Lines 691–702` (Items 19–21; cross-ref `Lines 263–305`, `453`)
* **Finding:** Only `ledger.journal_entries` and `ledger.journal_lines` have SQL DDL (in `Lines 263–305`). The remaining **31 tables** across `0002_sys_schema.sql` (12 tables), `0003_ledger_schema.sql` (4 tables: `accounts`, `entity_system_accounts`, `fiscal_periods`, `fx_rates`), and `0004_ops_schema.sql` (15 tables) list only sparse parenthetical column names, forcing the implementer to invent column names, SQL types, nullability, status enums, foreign keys, and indexes. Specific hazards:
  * `ledger.journal_entries.reverses_entry_id` (`Line 269`) lacks a composite `(entity_id, reverses_entry_id)` FK (violating cross-entity isolation) and a partial `UNIQUE (entity_id, reverses_entry_id) WHERE reverses_entry_id IS NOT NULL` constraint to prevent double-reversals.
  * `ops.entity_tax_registrations` (`Line 701`) lacks an `EXCLUDE USING gist (entity_id WITH =, daterange(effective_from, COALESCE(effective_to, 'infinity'), '[]') WITH &&)` constraint to prevent overlapping regimes for the same `tax_date`.
  * `ops.commercial_documents` (`Line 741`) omits `debit_note` despite `DebitNotePosted` on `Line 653`, and lacks columns linking void/edit-and-correct chains (`original_document_id`, `superseded_by_document_id`), `tax_breakdown_jsonb`, and payment status.
  * `ops.document_tax_lines` and `ops.tax_documents` lack exact columns required to aggregate `ภ.พ. 30`, `ภ.ง.ด. 3/53`, and `50 ทวิ` deterministically.
  * `sys.org_memberships` omits the exact RBAC role enum and permission matrix (which roles can approve drafts, lock periods, manage modules, run cutovers).
* **Concrete Fix:** Provide complete column/type/constraint/index tables (or exact `CREATE TABLE` DDL blocks) for every table in migrations `0002`, `0003`, and `0004`, plus the RBAC role-to-permission matrix.

---

### B6. Four Architectural & Dependency-DAG Contradictions Will Fail `dependency-cruiser` or Goal G7
* **Affected Scope:** `Lines 643–649`, `659–661`, `723–725`, `795–802`, `807–810` (cross-ref `Lines 60`, `181–188`, `201–206`, `388`)
* **Finding:**
  1. **`packages/ai` importing `@zeroerp/pack-th` (`Line 809`):** `Line 809` calls `@zeroerp/pack-th` Mini-QR inside `packages/ai/src/extractor.ts`, violating the DAG on `Line 186` & `Line 625` (`packages/ai ──▶ contracts` only).
  2. **`packages/mcp` querying DB without a port (`Line 801`):** `packages/mcp` is restricted to `@zeroerp/contracts` (`Line 184`), yet `Line 801` requires it to query PostgreSQL via `zeroerp_mcp_ro_draft`. No `McpDataPort` exists in `packages/contracts/src/ports.ts` (`Line 657`) or implementation in `packages/runtime`.
  3. **`packages/contracts` leaking `Hono` into browser Layer 0 (`Line 661`, cross-ref `Line 388`):** `ZeroErpModule.registerRoutes` returns `Hono`, forcing a server framework dependency into browser-safe `@zeroerp/contracts` (imported by `apps/app`).
  4. **Thailand-specific leaks in Country-Agnostic Layers (`Lines 649`, `725`, `797`):** `FxRateType` in `@zeroerp/contracts` hardcodes `'bot_buy' | 'bot_sell'` (Bank of Thailand); `packages/ledger/src/fx.service.ts` (`Line 725`) embeds a *"BOT daily rate import hook"* violating Goal G7 (`Line 60`, zero Thai logic in Ledger); and `packages/runtime/src/typst-renderer.ts` (`Line 797`) hardcodes *"bundled Thai fonts"* even though `packages/runtime` cannot import `packages/pack-th` (`Line 181`).
* **Concrete Fix:**
  1. Define `QrDecoderPort`, `FxRateProviderPort`, and `McpDataPort` in `packages/contracts/src/ports.ts` and inject implementations from `pack-th` / `runtime` at the Layer 4 composition root.
  2. Replace `Hono` in `ZeroErpModule.registerRoutes` with an opaque generic/typed route registrar interface (or keep `@zeroerp/contracts` strictly `import type` free of runtime deps and explicitly allowlist it, or use a framework-agnostic `ModuleRouteRegistrar` port).
  3. Rename `FxRateType` values to country-agnostic `'identity' | 'central_bank_buy' | 'central_bank_sell' | 'mid' | 'execution'`, move the BOT rate importer into `packages/pack-th`, and pass template/font asset directories as arguments to `PdfRendererPort.render()`.

---

### B7. Unspecified HTTP API Contract (Routes, Schemas, Active Entity Scoping & Module Routing Trap)
* **Affected Scope:** `Lines 819–830` (Items 48–50)
* **Finding:** Item 50 summarizes 10 route modules in prose without specifying exact HTTP methods, URL paths, query parameters, request/response Zod schemas, or HTTP status codes. Critical unresolved design decisions:
  1. **Active `entity_id` scoping:** None of the mentioned paths (`GET /api/v1/drafts`, `POST /api/v1/imports/csv`, `GET /api/v1/modules`) include `:entityId`, leaving the implementer to guess whether web/CLI requests scope `entity_id` via an `X-ZeroERP-Entity-Id` header, path prefix `/api/v1/entities/:entityId/...`, or session state.
  2. **Slash-in-moduleId routing collision:** Module IDs like `@zeroerp/pack-th` (`Line 379`) contain `/`, which breaks naive Hono parameter matching on `/api/v1/m/:moduleId/*` and `PATCH /api/v1/modules/:moduleId` (`Line 829`).
  3. **Missing CRUD route specifications:** Contacts (`ops.contacts`), Items (`ops.items`), Attachments upload/download (`ops.attachments`), Auth/Login/Refresh/API-Keys/Chat-Pairing, Bulk Approve partial-failure semantics (atomic vs. per-item result array), `If-Match` vs. body `expectedVersion`/`content_sha256` format, `GET /api/v1/meta/compatibility` & `GET /runtime-config.json` schemas, and the client-version request header that triggers `426 Upgrade Required`.
* **Concrete Fix:** Add an explicit **API Route Table** specifying every Phase 1A and Phase 1B endpoint (`METHOD /path`, auth surface, entity-scoping convention, request/header/response schemas, error codes), and standardize URL-safe module route slugs (e.g., `routeSlug: 'pack-th'` separate from package `id` `'@zeroerp/pack-th'`).

---

### B8. Impossible Biome Static Guardrails (`biome.json`)
* **Affected Scope:** `Lines 619–621`, `864` (Item 3 & Verification Plan)
* **Finding:** `Line 621` instructs the implementer to configure `biome.json` to ban *"JS `number` arithmetic in financial modules and forbidding SvelteKit server routes (`+server.ts`, `+page.server.ts`) inside `apps/app`"*. Biome has no type-aware lint rule to distinguish `number + number` from `string + string` concatenation, nor a built-in rule forbidding filenames like `+server.ts`.
* **Concrete Fix:** Replace this claim with a concrete, executable guardrail script (e.g., `scripts/check-guardrails.ts` invoked by `bun run lint`) that: (a) fails if any `apps/app/src/**/+*server*.ts` file exists, and (b) runs a TypeScript Compiler API (`ts.createProgram`) AST+type check rejecting binary/compound arithmetic operators (`+`, `-`, `*`, `/`, `%`, `**`) on `number` operands inside `packages/ledger/src/**`, `packages/core/src/settlements.service.ts`, and `packages/pack-th/src/tax-calculator.ts`.

---

### B9. Unresolved Open Questions Block `packages/ai` and `packages/pack-th` Implementation
* **Affected Scope:** `Lines 771–778`, `807–810` (Items 38–39, 46; cross-ref `Lines 81–84`)
* **Finding:** Both Open Questions from `Lines 81–84` remain unresolved inside the Implementation Plan:
  1. **Open Question 2 (`packages/ai`, `Line 809`):** No Vision LLM provider, SDK (`@google/genai` vs. Vercel `ai` SDK vs. raw `fetch`), default model ID, escalation model ID, confidence threshold, or Tier-2 PDF text extractor library (`unpdf` vs. `pdfjs-dist`) is chosen.
  2. **Open Question 1 (`packages/pack-th`, `Line 773`):** No exact CSV/Excel export library (`exceljs`, etc.) or reference column layout for `ภ.พ. 30`, `ภ.ง.ด. 3/53`, Trial Balance, and GL exports is specified.
* **Concrete Fix:** Resolve both decisions directly in the plan (pin exact SDKs, model defaults, confidence threshold e.g. `< 0.85`, PDF text extraction library, Excel/CSV library, and exact export column schemas matching Thai RD Prep / standard CPA spreadsheet layouts).

---

### B10. No Incremental Buildable/Testable Checkpoints Within Phase 1A or Phase 1B
* **Affected Scope:** `Lines 605`, `631`, `739–778`, `811`, `827`, `831`, `847`
* **Finding:** The plan lumps 50+ items across all 5 layers into a single monolithic `[Phase 1A]` tag and bundles `[Phase 1A]` and `[Phase 1B]` files inside single numbered items (e.g., Items 6, 30–34, 36–37, 39, 47, 50–51, 55). This fails the **Phasing & Checkpoints** requirement ("Each phase must leave the codebase in a stable, buildable, and testable state").
* **Concrete Fix:** Partition execution into ordered, verifiable milestones with explicit exit checks (e.g., **1A.1** Workspace/Contracts/DB + `test:db` RLS/immutability; **1A.2** Ledger/Core/Pack-TH Non-VAT + Dual-Pack CI gate; **1A.3** Runtime/Drafts/PostingOrchestrator/MCP + MCP security suite; **1A.4** AI Extractor/Telegram/API/Worker + API E2E; **1A.5** SvelteKit SPA/CLI + `<2 min` `zeroerp dev` gate; **1B.1** VAT/WHT/Cutover + CPA golden suite; **1B.2** Typst PDF/Reports/LINE/PWA), with zero mixed-phase file entries.

---

## 🟡 Major Findings

### M1. `PostingOrchestrator` Transaction Order & `pg-boss` Outbox Contradictions
* **Affected Scope:** `Lines 701`, `791–794` (Items 21, 42; cross-ref `Lines 230–244`, `324`)
* **Finding:**
  1. `Line 793` writes `ops.*` **before** calling `ledger.postEntry(tx, plan)`, yet `Line 701` puts `journal_entry_id REFERENCES ledger.journal_entries(id)` on `ops.commercial_documents` (which fails an immediate FK if the journal entry isn't inserted yet!) and allocates `ops.document_sequences` **after** writing `ops.commercial_documents`.
  2. `Line 241` enqueues `pg-boss` jobs **inside** the posting transaction (transactional outbox), whereas `Line 793` says *"enqueue post-commit `pg-boss` PDF/channel jobs"*.
  3. On *"Edit & Correct"* when the original period is locked (`Line 793`), the behavior when **no** subsequent open fiscal period exists is unspecified.
* **Concrete Fix:** Specify the exact in-TX statement order (either insert `ledger.journal_entries` before `ops.commercial_documents`, or declare `journal_entry_id` FK `DEFERRABLE INITIALLY DEFERRED` with a pre-generated UUIDv7, then `UPDATE ops.commercial_documents SET doc_number = ...` after final-step sequence allocation); pick transactional outbox (`pg-boss` using the active `tx` connection) vs. post-commit consistently; and define `StructuredLedgerError` `NO_OPEN_FISCAL_PERIOD` when no open period exists.

---

### M2. `kysely-codegen` Defaults `DATE` to JS `Date`, Violating the `YYYY-MM-DD` String Invariant
* **Affected Scope:** `Lines 677`, `703–705` (Items 15, 22)
* **Finding:** `Line 677` requires `DATE` to stay a `YYYY-MM-DD` string (never JS `Date`, requiring `pg.types.setTypeParser(1082, (v) => v)`), yet `Line 705` runs `kysely-codegen` without specifying `--date-parser string` / type overrides—causing `kysely-codegen` to emit `Date` types and break compilation.
* **Concrete Fix:** Document the exact `kysely-codegen` command/flags (e.g., `--date-parser string --numeric-parser string`) and explicit `pg.types.setTypeParser` OID setup (`1082` DATE, `1700` NUMERIC) in Items 15 and 22.

---

### M3. Missing `SystemAccountRole` Entries, Contract Payloads, and Error-Code Protocol
* **Affected Scope:** `Lines 647–669`, `721` (Items 9–14, 25; cross-ref `Lines 125`, `345`, `412`)
* **Finding:**
  1. `SystemAccountRole` (`Line 412`) omits roles required by CUJ 4 & `events.ts`: `BANK_FEES`, `CUSTOMER_ADVANCES` (for `AdvanceReceived`/`AdvanceApplied`), `VENDOR_ADVANCES`, and `OPENING_BALANCE_EQUITY`.
  2. Items 10, 11, 13, 14 omit exact schemas/signatures for the 10 `OpsEventType` payloads, `JournalEntryPlan`, the 7 port interfaces, the 4 `DraftKind` payloads, `DraftWarningCode`, `DraftConflictDiff`, `StructuredLedgerError.code` + `fixTarget` discriminated union, and canonical `--zero-*` token names.
  3. `Line 721` translates PostgreSQL `P0001` trigger errors into `StructuredLedgerError` without defining a standardized trigger error tag format (e.g., `ERRCODE = 'P0001', CONSTRAINT = ...` or `MESSAGE = 'LEDGER_PERIOD_LOCKED: ...'`) or the exact rounding-dust cap (`abs(diff) <= 0.01`).
* **Concrete Fix:** Add concrete TypeScript interface/Zod schema definitions (or field tables) for `SystemAccountRole`, ports, event/draft envelopes, `StructuredLedgerError` codes + `fixTarget` variants, and PG trigger `P0001` message prefixes.

---

### M4. Telegram 64-Byte `callback_data` Trap & Unspecified Channel Protocols
* **Affected Scope:** `Lines 811–814` (Item 47; cross-ref `Line 456`)
* **Finding:** `Line 456` requires Telegram approve callbacks to transmit `(draft_id, expected_version, content_sha256)`. A UUIDv7 (36 B) + version + SHA-256 (64 B) exceeds **Telegram's hard 64-byte `callback_data` limit** (`BAD_REQUEST: BUTTON_DATA_INVALID`). Additionally, the plan omits: Telegram/LINE SDK choices (`grammy` vs. raw `fetch`; `@line/bot-sdk` vs. raw WebCrypto HMAC), the 5-min signed pairing token format/storage, the *"1-line reply fix"* parsing specification, and the LINE Flex Message batching window/quota strategy.
* **Concrete Fix:** Specify a compact callback encoding fitting `<64 bytes` (e.g., `a:<base64url-16B-uuid>:<ver>:<sha256-prefix-12hex>` or an opaque short action token stored in DB), select exact channel libraries, and define pairing token signing, 1-line fix rules, and LINE batching rules.

---

### M5. Unspecified Thai Tax, WHT, CoA Seed, Mini-QR & Multi-Currency Settlement Edge Cases
* **Affected Scope:** `Lines 743–746`, `759–770` (Items 31, 35–37; cross-ref `Lines 411`, `649`)
* **Finding:**
  1. `tax-calculator.ts` (`Line 765`) specifies `'payer_recurring'` gross-up (`gross = net / (1 - r)`), but omits the formula for `'payer_one_time'` (`Line 649`), the exact `฿1,000` threshold boundary (`>= 1000` vs. `> 1000`, per-invoice vs. recurring contract), the WHT income-type-to-rate table (`1/2/3/5%`), `foreign_corporate` (`ภ.ง.ด. 54`) handling in Phase 1B, and per-line vs. per-document rounding rules.
  2. `coa.ts` (`Line 761`) omits the actual TFAC/NPAEs CoA seed rows and which accounts start inactive in Non-VAT mode.
  3. `mini-qr.ts` (`Line 769`) omits the exact EMVCo TLV tags (`00.01` sendingBank, `00.02` transRef, `63` CRC-16/CCITT-FALSE leading-zero padding rule).
  4. `settlements.service.ts` (`Line 745`) omits the signed FX gain/loss formula for AR vs. AP and the precedence/base when a single payment combines Advance Deposit application, WHT deduction, and foreign-currency bank fees.
  5. `sequences.service.ts` (`Line 749`) omits first-of-period row creation (`INSERT ... ON CONFLICT DO NOTHING` before `UPDATE ... RETURNING`) and document number formatting pattern (`prefix-period-zeroPad`).
* **Concrete Fix:** Document each formula, lookup table, CoA seed list, TLV tag mapping, and sequence format explicitly before implementation.

---

### M6. Unspecified Draft Risk-Tier Thresholds, Slip-Matching Heuristics, and Built-In Module Semantics
* **Affected Scope:** `Lines 693`, `737`, `787–790`, `809`, `829` (Items 19, 29, 41, 46, 50)
* **Finding:**
  1. `drafts.service.ts` (`Line 789`) does not define numerical thresholds for `needs_attention` classification (`LOW_CONFIDENCE` cutoff, `AMOUNT_OUTLIER` formula and cold-start vendor behavior, duplicate-match criteria beyond `attachment_sha256`, and draft `expires_at` TTL).
  2. `extractor.ts` (`Line 809`) omits the bank-slip-to-bill matching criteria (exact vs. WHT-adjusted amount tolerance, date window, tie-breaking on multiple matches) and `MockExtractor` deterministic output fixture.
  3. `sys.org_modules` (`Line 693`) has `CHECK (NOT builtin OR enabled = true)`, but does not state whether org creation seeds built-in rows or `ModuleRegistry` treats them as implicitly enabled; nor whether `core.*` built-in modules expose routes under `/api/v1/m/core.*` or only top-level `/api/v1/*`.
* **Concrete Fix:** Define explicit deterministic rules/constants for risk classification, slip matching, `MockExtractor` behavior, built-in module seeding on org creation, and built-in route mounting.

---

### M7. Missing Dependency, Tooling & Environment Specifications
* **Affected Scope:** `Lines 613`, `629`, `649`, `685`, `732`, `769`, `785`, `821–825`, `833`, `845–853`
* **Finding:** Multiple required choices are left to the implementer:
  * **PostgreSQL image version:** `Line 629` says `17/18` — pin one exact tag (e.g., `postgres:17-alpine`) and specify app-side browser-safe UUIDv7 package (`uuidv7` or `uuid` v11).
  * **Libraries:** S3 client (`@aws-sdk/client-s3` vs. `aws4fetch`), semver (`semver`), JWT (`jose` vs. `hono/jwt`), password hashing (`Bun.password` vs. `@node-rs/argon2`), Thai `bahttext` (library vs. custom), property testing (`fast-check`), frontend i18n library, Svelte 5 component test runner (**`vitest` + `@testing-library/svelte`**, since `bun test` does not natively compile Svelte 5 runes `.svelte` files!), OTel exporter packages, CLI arg parser, and `typst` binary pinned version/download in `Dockerfile`.
  * **Environment & Ops contracts:** Complete `ZEROERP_*` env var list (`.env.example`, `Line 629`), worker container memory limit & `pg-boss` queue retry/cron specs (`Line 833`), auth cookie name/TTL/JWT expiry/CSRF check (`Line 825`), `/mcp` `Host` allowlist env var (`Line 821`), `zeroerp backup` archive format (`Line 853`), and `openapi:generate` DB-less execution path (`Line 613`/`861`).
* **Concrete Fix:** Add a concise **Pinned Dependencies & Environment Matrix** locking every library, image tag, Typst version, `ZEROERP_*` env var, worker queue config, and the `vitest` test setup for `apps/app`.

---

### M8. Verification Plan Omits Workspaces, Coverage Enforcement, and Concrete Edge-Case Assertions
* **Affected Scope:** `Lines 857–880` (Verification Plan; cross-ref `Lines 613`, `633`, `833`)
* **Finding:**
  1. `Line 867` runs `bun test packages/contracts packages/core packages/ledger packages/pack-th packages/ai packages/mcp`—**omitting** `packages/runtime` (despite `Line 869` requiring `>= 90%` branch coverage on `packages/runtime/src/posting.orchestrator.ts`!), `packages/channels`, `apps/app`, and `apps/cli`.
  2. Coverage gates (`>= 90%` / `>= 80%` branch coverage on `Lines 869–870`) have no `--coverage` / `bunfig.toml` enforcement command in `package.json` (`Line 613`) or `ci.yml` (`Line 633`).
  3. Several test suites lack concrete edge-case assertions: `api-e2e.test.ts` (`Line 833`, no negative auth/webhook/quota/CSV-idempotency assertions); `ledger.test.ts` / `rls-and-immutability.test.ts` (no `COUNT(*) < 2`, `WITH CHECK` cross-org write rejection, double-reversal, or `soft_closed` period assertions); `pack-th` (no automated Typst PDF font/Buddhist-Era/`บาทถ้วน` assertion—`Line 879` says vague *"PDF inspection"*, plus no WHT threshold/Mod-11/CRC negative tests).
* **Concrete Fix:** Include all workspaces in the test commands (plus `vitest` for `apps/app`), wire explicit coverage threshold enforcement in `bunfig.toml` and `ci.yml`, and enumerate concrete happy-path and negative/edge-case assertions for every test file (including automated PDF compilation + text/font verification for `50 ทวิ`).

---

## 🟢 Nit Findings

### N1. Missing Standard Governance / Hygiene Files & `SPEC.md` Outline
* **Affected Scope:** `Lines 627–637` (Items 5, 7)
* **Finding:** `LICENSE` (Apache 2.0 text), `.gitignore`, and `.dockerignore` are omitted from the root file list, and `Line 637` asks the implementer to author *"the 10-section Spec-Driven Development specification (`SPEC.md`)"* without listing the 10 section headings.
* **Concrete Fix:** Add `LICENSE`, `.gitignore`, and `.dockerignore` to the root allowlist and list the exact 10 section titles for `SPEC.md`.

### N2. Unspecified Local Dev Mechanics (`apps/app` Vite Proxy, `ReceiptViewer` PDF Display, `zeroerp dev` Postgres Startup)
* **Affected Scope:** `Lines 835–854` (Items 52–56)
* **Finding:**
  * `apps/app` (`Line 841`) relies on same-origin `/api/v1/*` and `/runtime-config.json`, without specifying the Vite dev-server proxy target for local development.
  * `ReceiptViewer.svelte` (`Line 845`) doesn't specify how uploaded PDF receipts are previewed (native `<object>`/`embed` vs. `pdfjs-dist` canvas rendering).
  * `apps/cli` (`Line 853`) doesn't specify whether `zeroerp dev` auto-starts Docker Compose Postgres when `DATABASE_URL` is unreachable, nor the exact package name (`"zeroerp"` vs. `"@zeroerp/cli"`) enabling `bunx zeroerp dev` (`Line 637`/`878`).
* **Concrete Fix:** Add one-line specifications for Vite dev proxy config, `ReceiptViewer` PDF rendering method, `zeroerp dev` Postgres detection/startup behavior, and `apps/cli/package.json` `"name": "zeroerp"` + `"bin"` entry.
