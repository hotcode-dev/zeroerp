# Technical Copy-Edit & Style Audit — Detailed Implementation Plan & Verification Plan

**Target**: `/home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md` (`Lines 603-885`)

---

## 🔴 Blocker

### 1. Contradictory `actor_type` Enum Values (`'human'` vs. `'human_session'`)
* **Affected Scope**: `Lines 693, 697, 825` (`0002_sys_schema.sql`, `0003_ledger_schema.sql`, `apps/api/src/middleware/auth.ts`)
* **Style Rationale**: Two different literal values denote a human actor without defining a mapping between them: `0003_ledger_schema.sql` enforces `CHECK (posted_by_actor_type = 'human')` (`Line 697`), whereas `apps/api/src/middleware/auth.ts` enforces `actor_type !== 'human_session'` (`Line 825`). In addition, `sys.api_keys` (`Line 693`) lists `actor_type` without specifying its permitted values, and `Line 825` leaves unclear whether CLI JWT Bearer tokens bind `'human_session'` or `'human'`. Literal implementation will cause `CHECK` constraint violations or unintended `403` rejections.
* **Concrete Rewrite**:
  * `Line 693`: `` `sys.api_keys` (`actor_type`: `'agent_mcp' | 'service'`, `scopes`, `entity_id`) ``
  * `Line 697`: `` `CHECK (posted_by_actor_type = 'human')` `` (keep DB value, or align both to `'human'`)
  * `Line 825`: `bind (org_id, entity_id, user_id, role, actor_type) per request (mapping authenticated web/CLI sessions to actor_type = 'human' and MCP keys to 'agent_mcp') and return 403 whenever actor_type !== 'human' hits approve, post, period-lock, export, or admin routes.`

### 2. Uncalibrated Verification Plan Claims: Missing `packages/runtime` / `apps/app` Test Targets and Missing `db:codegen` CI Drift Check (`CALIBRATE`)
* **Affected Scope**: `Lines 633, 705, 859-867` (`.github/workflows/ci.yml`, `packages/db/src/generated/db.d.ts`, `Verification Plan`)
* **Style Rationale**: Two claims about automated verification outrun the listed commands (`CALIBRATE`):
  1. `Line 867` states `bun test packages/contracts packages/core packages/ledger packages/pack-th packages/ai packages/mcp` covers `draft upcasters`, but `upcasters.ts` is in `packages/runtime` (`Line 787`). Neither `packages/runtime` (also subject to the `>= 90%` coverage gate on `Line 869`) nor `apps/app` (`apps/app/test/inbox.test.ts`, `Line 847`) is included in any Verification Plan command.
  2. `Line 705` claims `packages/db/src/generated/db.d.ts` is `(checked in CI for zero drift)`, yet neither `.github/workflows/ci.yml` (`Line 633`) nor `Compilation / Build` (`Lines 859-862`) invokes `bun run db:codegen` or checks `db.d.ts` for git diff drift.
* **Concrete Rewrite**:
  * `Line 633`: add `Kysely schema drift check (`db:codegen`),` alongside `OpenAPI client drift check`.
  * `Lines 860-862`: add bullet: `` * `bun run db:codegen && git diff --exit-code packages/db/src/generated/db.d.ts` (zero generated DB schema drift). ``
  * `Line 867`: `` `bun test packages/contracts packages/core packages/ledger packages/pack-th packages/runtime packages/ai packages/mcp apps/app` covering `decimal.js` rounding, multi-currency FX math, Thai WHT gross-up, `bahttext`, Buddhist Era formatting, PromptPay Mini-QR TLV/CRC parsing, draft upcasters, pure `buildPostingPlan()` templates, and `apps/app/test/inbox.test.ts` UI contract checks. ``

### 3. Uncalibrated "Every File" Claim, Orphaned Service Exports, and Duplicate `ModuleStoragePort` Ownership (`CALIBRATE`)
* **Affected Scope**: `Lines 605, 657, 661, 717, 725, 737, 739-750` (Intro, Items 11, 12, 24, 26, 29, 30–32)
* **Style Rationale**: `Line 605` claims `"This plan covers every file created or modified"` (`CALIBRATE`), yet:
  1. All 56 entries are `(Create — ...)` with zero modified files.
  2. `ModuleStoragePort` is assigned to *both* `packages/contracts/src/ports.ts` (`Line 657`) and `packages/contracts/src/module.ts` / `localization.ts` (`Line 661`).
  3. `packages/ledger/src/index.ts` (`Line 717`) exports `TrialBalanceService`, which has no file in Items 25–27 (while `Line 725` places Trial Balance queries in `query.service.ts`).
  4. `packages/core/src/index.ts` (`Line 737`) exports `TaxRegistrationService` and `ExternalEventService`, neither of which has a target file in Items 30–32.
* **Concrete Rewrite**:
  * `Line 605`: `This plan enumerates the target packages, migrations, services, routes, templates, tests, and configuration files to create for **v1 (`Phase 1A` and `Phase 1B`)** across the Layer 0–4 Bun workspace layout.`
  * `Line 661`: remove duplicate `ModuleStoragePort` (keep canonical definition in `packages/contracts/src/ports.ts`, `Line 657`, and re-export if needed).
  * `Line 717`: either remove `TrialBalanceService` (keeping Trial Balance in `LedgerQueryService` per `Line 725`) or add `packages/ledger/src/trial-balance.service.ts` to Item 26.
  * `Lines 739-750`: assign `TaxRegistrationService` and `ExternalEventService` explicitly to their owning files (e.g., `packages/core/src/tax-registrations.service.ts` and `packages/core/src/external-events.service.ts`, or state explicitly inside Items 30/32 which existing file defines them).

---

## 🟡 Major

### 1. Nonexistent Framework Version `"SvelteKit 5"`
* **Affected Scope**: `Lines 836, 848, 862` (Items 52, 55, `Verification Plan`)
* **Style Rationale**: Svelte is at v5 (`Svelte 5`, correctly written on `Lines 844-845`); SvelteKit is at v2 (correctly written without a version on `Lines 621, 629, 633`). Writing `"SvelteKit 5"` introduces a factual error into package and build specifications.
* **Concrete Rewrite**:
  * `Line 836`: `SvelteKit (Svelte 5) Strict SPA Configuration`
  * `Line 848`: `SvelteKit (Svelte 5) SPA Pages & Component Contract Tests`
  * `Line 862`: `` `bun run build` (SvelteKit `adapter-static` outputs `apps/app/build/index.html` with zero errors, server routes, or server-package imports). ``

### 2. Flat Heading Hierarchy Breaks Layer-to-File Outline
* **Affected Scope**: `Lines 609-851` (All 6 group headers and all 56 numbered file items)
* **Style Rationale**: Both the layer group headings (`Lines 609, 641, 673, 713, 781, 817`) and all 56 file entries (`#### 1.` through `#### 56.`) use H4 (`####`). Markdown parsers and TOC generators flatten all 56 files into siblings of the layer headers.
* **Concrete Rewrite**: Keep the six layer/group headers at H4 (`####`) and demote every numbered file heading (`1.` through `56.`) to H5 (`##### 1. ...` through `##### 56. ...`).

### 3. Ambiguous Shorthand Collision `(`1B`)` and Undefined Tier Labels (`"Level-0"`, `"Tier-1"`)
* **Affected Scope**: `Lines 605, 669, 809` (Intro, Items 14, 46)
* **Style Rationale**:
  * `Line 605` writes `**v1 (`Phase 1A` + `Phase 1B`)** across the trimmed acyclic Bun workspace layout (`1B`)`. Placing bare `(`1B`)` in the same sentence as `Phase 1B` collides with the phase label, and `"trimmed"` is uncontextualized relative wording.
  * `Line 809` refers to `"Level-0 `<2 min` local evaluation"`, but `"Level-0"` is undefined in this section (`Lines 629, 853` simply call it zero-key local evaluation).
  * `Line 669` refers to `"Phase 2A Tier-1 declarative schemas"` without explaining `"Tier-1"`.
* **Concrete Rewrite**:
  * `Line 605`: drop `"trimmed"` and bare `(`1B`)` (or write `Option 1B` explicitly if citing a named layout option): `across the Layer 0–4 Bun workspace layout`.
  * `Line 809`: `for zero-key `<2 min` local evaluation`.
  * `Line 669`: `for Phase 2A declarative UI schemas (Tier-1 extension seam)`.

### 4. Unpinned PostgreSQL Version (`17/18`) and Overlapping Role Creation Responsibilities
* **Affected Scope**: `Lines 629, 689` (Item 5 `docker-compose.yml`, Item 18 `0001_roles_and_schemas.sql`)
* **Style Rationale**:
  * `Line 629` specifies `PostgreSQL 17/18`, leaving the Docker image pin ambiguous.
  * `Line 629` states `docker-compose.yml` initializes `zeroerp_migrator`, `zeroerp_app`, `ledger_writer`, and `zeroerp_mcp_ro_draft`, whereas `Line 689` states `0001_roles_and_schemas.sql` creates `zeroerp_app`, `ledger_writer`, and `zeroerp_mcp_ro_draft`. Duplicating role creation across container init and migration `0001` creates ambiguity over password provisioning and idempotency.
* **Concrete Rewrite**:
  * `Line 629`: pin a single major version (e.g., `PostgreSQL 17`) and clarify bootstrap scope: `launching PostgreSQL 17 (bootstrapping the `zeroerp_migrator` login role; runtime roles are created idempotently by migration `0001`)`.
  * `Line 689`: `create runtime roles idempotently (`zeroerp_app` with `NOBYPASSRLS`, `ledger_writer`, and `zeroerp_mcp_ro_draft`) with least-privilege schema grants and explicit `REVOKE UPDATE, DELETE, TRUNCATE` on `ledger`.`

### 5. Contradictory `LedgerQueryPort` Read-Only Scope and Over-Broad `pack-th` Import Rule
* **Affected Scope**: `Lines 625, 657, 725` (Items 4, 11, 26)
* **Style Rationale**:
  * `Line 657` defines `LedgerQueryPort` as `read-only`, but `Line 725` groups write operations (`CoA seeding, soft-archive-only account guard`) inside `Implement LedgerQueryPort (...)`.
  * `Line 625` states `restrict pack-th to @zeroerp/contracts`, which literally bans third-party libraries required by Item 37 (`promptparse`, `zxing-wasm`, `decimal.js`).
* **Concrete Rewrite**:
  * `Line 625`: `restrict `pack-th` internal workspace imports to `@zeroerp/contracts``
  * `Line 725`: `Implement read-only `LedgerQueryPort` (Trial Balance, General Ledger, P&L, Balance Sheet, account/period/FX lookups), CoA seeding and soft-archive-only account guards, fiscal period creation and `FOR UPDATE` locking, and `ledger.fx_rates` lookup/pinning (including BOT daily rate import hook and manual/execution override).`

### 6. Identifier & Error-Contract Inconsistencies (`attachment_sha256`, `lines`, Unnamed `422` Code, Layer 3 HTTP Codes)
* **Affected Scope**: `Lines 701, 729, 785, 809, 829, 872, 876` (Items 21, 27, 40, 46, 50, `Verification Plan`)
* **Style Rationale**:
  * `0004_ops_schema.sql` (`Line 701`) names the column `ops.attachments.sha256`, but `Lines 729` and `809` reference an undeclared `attachment_sha256`.
  * `Line 872` shortens `ledger.journal_lines` to `` `lines` `` (`` `ledger.journal_entries`/`lines` ``).
  * `Lines 785` and `876` give every `ModuleRegistry` failure an explicit error code (`MODULE_DEPENDENCY_CYCLE`, `MODULE_BUILTIN_LOCKED`, `MODULE_DEPENDENCIES_DISABLED`, `MODULE_DEPENDENCY_CONFLICT`, `MODULE_UNDECLARED_DEPENDENCY`) except `422` (missing/incompatible semver dependency). In addition, `Line 785` couples Layer 3 (`packages/runtime`) to HTTP status codes (`400`, `422`, `409`), while Layer 4 (`apps/api`, `Line 829`) omits the status-code mapping.
* **Concrete Rewrite**:
  * `Lines 729, 809`: reference `ops.attachments.sha256` (or add explicit `attachment_sha256` column to the owning table in `Line 701`).
  * `Line 872`: `` `ledger.journal_entries` / `ledger.journal_lines` ``.
  * `Line 785`: describe `ModuleRegistry` domain error codes (adding e.g. `MODULE_DEPENDENCY_INVALID` for missing/incompatible semver), and state the HTTP status mapping (`400`, `409`, `422`) in `Line 829` (`apps/api/src/routes/modules.ts`).

### 7. Phase 1A/1B Boundary Ambiguity on Reports and Ambiguous `` `N-1` `` Draft Phrasing
* **Affected Scope**: `Lines 827-829, 847, 876` (Items 50, 55, `Verification Plan`)
* **Style Rationale**:
  * `Lines 827-829` mark `apps/api/src/routes/reports.ts` (including `Trial Balance/GL`) as `[Phase 1B]`, whereas `Line 847` creates `apps/app/src/routes/reports/+page.svelte` in `[Phase 1A]` (`expanded [Phase 1B]`). Clarify which endpoint serves Phase 1A Trial Balance/P&L/Balance Sheet reports.
  * `Line 876` states `` `N-1` seeded unapproved drafts upgrade cleanly ``, which reads like a quantity of drafts ($N - 1$) rather than drafts seeded at prior schema version `schemaVersion = N - 1`.
* **Concrete Rewrite**:
  * `Line 827`: `` (Create — `[Phase 1A]`; statutory endpoints in `reports.ts` & LINE webhook `[Phase 1B]`) `` (or clarify in `Line 829` that Phase 1A Trial Balance/GL queries are served via `ledger.ts` and `reports.ts` adds `[Phase 1B]` statutory exports).
  * `Line 876`: `unapproved drafts seeded at `schemaVersion = N - 1` migrate to current `schemaVersion` via the Upcaster Registry without validation errors or data loss.`

### 8. Wall-of-Text Run-On Sentences (102–119 Words Each)
* **Affected Scope**: `Lines 701, 785, 829, 849, 876` (Items 21, 40, 50, 55, `Verification Plan`)
* **Style Rationale**: Five specifications cram 102–119 words, nested parentheticals, and multiple subsystems into single sentences, burying requirements such as `ops.module_records` (`Line 701`), `If-Match`/`Idempotency-Key` (`Line 829`), and route-hiding checks (`Line 876`).
* **Concrete Rewrite**:
  * `Line 701`: split into 3 sentences by domain group (master data & registrations; commercial/tax documents & payments; sequences, events & `ops.module_records` + composite FKs/RLS).
  * `Line 785`: split into 2 sentences—one for `ModuleRegistry` graph/lock/scoping rules, one for composition-root wiring across `apps/api`, `worker.ts`, and `apps/cli`.
  * `Line 829`: split into 3 concise sentences (Core Auth/Entities/Modules routes; Drafts/Documents/Settlements/Ledger routes; Imports/Reports/Webhooks routes).
  * `Line 849`: split SPA pages by route into concise clauses and place `inbox.test.ts` in its own sentence.
  * `Line 876`: split into 3 separate bullets under `Database, Concurrency & Security Integration Tests`: **Dual-Pack Conformance**, **Chained Module Registry**, and **Draft Schema Upcasting**.

### 9. Uncalibrated Claims, Filler Adverb (`cleanly`), and Unmeasurable Scope Phrasing
* **Affected Scope**: `Lines 621, 637, 777, 805, 837, 841, 844-845, 862, 864, 876`
* **Style Rationale**:
  * **Uncalibrated claim (`CALIBRATE`)** — `Line 777`: `"proving zero Thai rules in Core"` overstates what testing against one stub pack establishes.
  * **Uncalibrated/premature wording (`CALIBRATE`)** — `Line 637`: `"matching this finalized design"` and `"100% Apache 2.0 license"` contain premature status framing and numeric filler.
  * **Vague filler adverb (`cleanly`)** — `Lines 805, 841, 862, 876` use `"cleanly"` instead of verifiable pass criteria.
  * **Subjective / cryptic scope phrases**: `"install polish"` (`Line 837`), `"Plain Svelte — External Chat Only"` (`Line 844`), `"human-friendly reversals"` (`Line 845`), and unspecified `"financial modules"` for Biome static rules (`Lines 621, 864`).
* **Concrete Rewrite**:
  * `Lines 621, 864`: name the concrete financial-module path globs (e.g., `packages/ledger/**`, `packages/core/src/settlements.service.ts`, `packages/pack-th/src/tax-calculator.ts`).
  * `Line 637`: `matching this architecture specification` ... `under the Apache 2.0 license across all packages`.
  * `Line 777`: `verifying Core and Ledger execute without Thai-specific rules`.
  * `Line 805`: `returns a structured `DRAFT_VERSION_CONFLICT` payload without mutating the draft`.
  * `Line 837`: `` `[Phase 1B]` PWA installability manifest and offline shell caching `` (or drop if no concrete criteria exist).
  * `Line 841`: `mapping `426 Upgrade Required` and `409 Conflict` field-diff responses to typed client errors`.
  * `Line 844`: `Svelte 5 Runes Core UI Components (No Embedded Chat UI)`.
  * `Line 845`: `` `EditCorrectDialog` for guided reversal-and-replacement workflows ``.
  * `Line 862`: `outputs `apps/app/build/index.html` with zero errors`.

---

## 🟢 Nit

### 1. Inconsistent Naming, Casing, and Informal Shorthand
* **Affected Scope**: `Lines 605, 633, 661, 665, 677, 717, 737, 749, 753, 757, 769, 789, 792-793, 805, 813, 829, 845, 853, 876, 878`
* **Style Rationale**: Repeated terms drift in casing, abbreviation, and phrasing across sections.
* **Concrete Rewrite**:
  * Standardize `PostgreSQL` everywhere (replace `PG` on `Line 805` and `Postgres` on `Line 853`).
  * Standardize `read+draft-only` casing across `Lines 661, 677, 757, 769, 805`.
  * Replace `non-uninstallable` (`Lines 717, 737`) with `non-disableable` or `locked built-in` to match `CHECK (NOT builtin OR enabled = true)` and `MODULE_BUILTIN_LOCKED`.
  * Standardize `"Edit & Correct"` formatting (currently `"Edit & Correct"` on `Line 792`, `**"Edit & Correct"**` on `Line 793`, `*"Edit & Correct"*` on `Line 829`).
  * Format `DraftWarningCode` on `Line 665` with literal enum identifiers (matching sibling enums in Layer 0), list `DraftStatus` values on `Line 665`, and reuse consistent warning names across `Lines 665, 789, 845` (currently `changed bank account` / `bank-change` / `new-bank-account`).
  * Expand informal shorthand: `pre-TX` → `pre-transaction` (`Line 793`), `dedupe` → `deduplication` (`Line 809`), `ack` → `HTTP 200 acknowledgment` (`Line 813`), `dep` → `dependency` (`Line 876`), `pre-incorporation ops` → `pre-incorporation operations` (`Line 878`, avoiding collision with the `ops` schema), `Pre-Inc → Co., Ltd.` → `Pre-Incorporation → Thai Co., Ltd.` (`Lines 749, 753, 777`), and `pack-th` → `@zeroerp/pack-th` (`Line 633`).

### 2. Informal Idioms & Vendor-Specific Buzzwords
* **Affected Scope**: `Lines 605, 669, 721, 737, 761, 769, 809`
* **Style Rationale**: Colloquialisms and vendor marketing terms reduce technical precision.
* **Concrete Rewrite**:
  * `Lines 605, 737`: replace `dogfooding` / `dogfood` with `internal-use validation` / `exercise`.
  * `Lines 669, 737, 761`: replace `from Day 1` with `from Phase 1A` (or `at initial entity setup` on `Line 761`).
  * `Line 721`: replace `±0.01 rounding dust` with `a ±0.01 rounding residual`.
  * `Line 769`: replace `leading-zero CRC quirks` with `leading-zero 4-hex-digit CRC-16 edge cases`.
  * `Line 809`: replace `BYOK Flash-class Vision LLM` with `user-supplied (BYOK) low-cost Vision LLM`.

### 3. Synonym Redundancies & Minor Grammar/Formatting Fixes
* **Affected Scope**: `Lines 617, 625, 657, 765, 800, 879, 881`
* **Style Rationale**: Several phrases duplicate meaning already carried by an adjacent word, plus one minor number-agreement error and one inconsistent horizontal rule.
* **Concrete Rewrite**:
  * `Line 617`: `with zero intermediate build step` → `without an intermediate build step`.
  * `Line 625`: `acyclic Layer 0–4 DAG` → `Layer 0–4 DAG` (DAG already includes "Acyclic").
  * `Line 657`: `pure interfaces` → `TypeScript interfaces` (or `port interfaces`).
  * `Line 765`: `pure deterministic` → `pure` (pure functions are deterministic by definition).
  * `Line 800`: `Pure Zero-LLM MCP Server` → `Zero-LLM MCP Server`.
  * `Line 879`: `passes 100%` → `passes with zero failures`.
  * `Line 881`: replace 80-hyphen rule with `---` to match `Lines 639, 671, 711, 779, 815, 855`.

### 4. Inconsistent Phase-Tag Syntax & Duplicated CPA Fixture List
* **Affected Scope**: `Lines 747, 777, 811, 847, 879`
* **Style Rationale**:
  * `Line 747` uses `(Create — `[Phase 1A]` / `[Phase 1B]`)` without mapping which file belongs to which phase (unlike `Line 811`), and `Line 847` uses `expanded` instead of `extended` used in seven other entries (`Lines 631, 739, 743, 751, 755, 767, 831`).
  * `Line 879` duplicates the 50-word CPA golden fixture scenario list from `Line 777` while silently omitting `USD→THB FX`.
* **Concrete Rewrite**:
  * `Line 747`: `` (Create — `sequences.service.ts` `[Phase 1A]`, `cutover.service.ts` `[Phase 1B]`) ``.
  * `Line 847`: `` (Create — `[Phase 1A]`, `reports` extended `[Phase 1B]`) ``.
  * `Line 879`: reference the fixture matrix in Item 39 (`packages/pack-th/test/fixtures/cpa-golden/*`) rather than repeating it, and state only the pass criteria (`passes with zero failures, Typst 50 ทวิ Thai-font PDF visual inspection passes, and ภ.พ. 30 / ภ.ง.ด. 3/53 / Trial Balance / GL outputs match the CPA reference oracle to 0.00`).