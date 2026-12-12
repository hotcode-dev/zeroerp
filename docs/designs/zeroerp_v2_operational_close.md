# ZeroERP Phase 2: Thailand Operational Close, Bank Reconciliation & Automated BOT FX

*   **Author:** ntsd
*   **Status:** Ready for Implementation (EGM Reviewed & Re-Audited)
*   **Date:** 2026-12-12

> **Module restoration (supersedes the architecture prune below):** Migration
> `0005_modules.sql` restores organization module state, soft-deletable scoped
> records, and `module_disabled` drafts without rewriting migrations 0001–0004.
> `ModuleRegistry` resolves dependencies and reads enablement from PostgreSQL
> without a pooled `LISTEN` connection. `LocalizationPackRegistry` still validates
> packs for accounting. Settings → Modules, `GET /api/v1/modules`,
> `PATCH /api/v1/modules/:moduleId`, and the read-only MCP `list_modules` tool
> are available again. Enabled module routers receive paths relative to
> `/api/v1/m/:moduleId/`. The original removal plan below is historical.

---

## Overview

**ZeroERP Phase 2** adds the daily bookkeeping workflows required for HotCode's internal Thailand operations (starting Non-VAT and transitioning to **HotCode Co., Ltd.** in 2027), building on the Phase 1 double-entry accounting kernel ([zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md)).

Phase 2 remains Thailand-only, Apache 2.0, single-database (`< 2 minutes` local cold start after initial Docker image and dependency downloads, with zero paid external API keys required), and bound to ZeroERP's core architectural invariants:

*   **Three-Check Human-Only Ledger Posting:** (1) Web/chat human authentication and RBAC guards, (2) runtime `posted_by_actor_type = 'human'` enforcement, and (3) PostgreSQL 5-role privilege isolation and triggers blocking AI and worker roles from mutating `ledger.journal_entries`, `ledger.journal_lines`, `ledger.fiscal_periods`, or `ledger.fx_rates`.
*   **Four-Layer Package Architecture:** `Layer 1` (`@zeroerp/contracts`, `@zeroerp/db`), `Layer 2` (`@zeroerp/core` owning `ops.*` and `@zeroerp/ledger` owning `ledger.*`, both `DbTx`-only and country-agnostic), `Layer 3` (`@zeroerp/runtime` cross-schema orchestration and `@zeroerp/pack-th` pure network-free localization rules), and `Layer 4` (`apps/api`, `apps/app`, `apps/cli`).
*   **Goal G7 (Dual-Pack Isolation):** Zero `@zeroerp/pack-*` imports or country conditionals in `Layer 2`, pure network-free country packs (`LocalizationPack`, `packApiVersion: 1`, supplying Chart of Accounts, tax calculators, posting rules, formatters, central-bank FX parsers, statement presets, statutory reports, and filing reminders), and complete EN/TH UI translations.

Because HotCode currently has `0` live corporate transactions, Phase 2 performs a one-time greenfield database reset before live operations begin across four ordered milestones:

1.  **Phase 2.0 (Greenfield Baseline & Defect Closure):** Squash the schema into `0001`–`0004`, replace unused plugin tables and runtime components with a static `LocalizationPackRegistry`, consolidate settlement posting into `PostingOrchestrator.postSettlement()`, fix `IntegrityWatchdogService` and WHT-matching defects, and harden API/worker logging and readiness checks.
2.  **Phase 2.1 (Bank Accounts, CSV Statement Reconciliation & `core.payment` Approval):** Add 1:1 bank-to-GL leaf accounts (`11101`+) plus `1119 PAYOUT_CLEARING`, a four-table RFC 4180 CSV statement reconciliation workflow (`ops.bank_*`) plus `ops.clearing_lot_links`, deterministic match proposals verifying `0.00` native-currency variance, `BankTransactionPosted`, bounded payment/bank-transaction reversals, `core.payment` OCR staging and approval, and `/drafts/[id]` field editing.
3.  **Phase 2.2 (Lazy Pull-Through Bank of Thailand [BOT] FX Cache):** Resolve foreign-currency exchange rates lazily via BOT v2 (`DAILY_AVG_EXG_RATE/`) under `zeroerp_app`, enforce Thai Revenue Code §9 buy/sell directionality via `LocalizationPack`, normalize 100-unit currencies, protect `manual_override` rates, wire CSV import, and preserve zero-credential offline mock startup.
4.  **Phase 2.3 (Stateless Close Cockpit & Guided Monthly Close):** Replace the `/inbox` redirect on `/` with a live Close Cockpit (`/api/v1/dashboard/summary`) supporting Day-0 setup, Nil-Month close, per-bank balances and variances, AR/AP aging, Thai filing reminders (`ภ.พ. 36`, `ภ.ง.ด. 3/53/54`, `ภ.พ. 30`), concurrency-safe `open → soft_closed → locked` period locking, synchronous streaming CPA Review Pack ZIP export, and hardened `zeroerp backup verify`.

### UI vs. Internal Terminology Boundary

To keep database identifiers out of user-facing screens, the web application maps internal terms to plain-English and Thai labels:

| Internal System Identifier | User-Facing UI Term (EN / TH) |
| :--- | :--- |
| `core.payment` draft | Payment Draft / ร่างรายการรับ-จ่ายเงิน |
| `ops.bank_statement_lines` | Bank Statement Lines / รายการเดินบัญชีธนาคาร |
| `ledger.journal_lines` | Accounting Entries / รายการบัญชี |
| `ledger.fx_rates` | Exchange Rates / อัตราแลกเปลี่ยน |
| `IntegrityWatchdogService` | Close Readiness Checks / การตรวจสอบความพร้อมปิดงวด |
| `fiscal_periods.status = 'soft_closed'` | Ready for CPA Review / พร้อมให้ผู้สอบบัญชีตรวจสอบ |
| `fiscal_periods.status = 'locked'` | Finalized & Locked / ปิดงวดถาวรแล้ว |

---

## The Problem

Phase 1 built the double-entry PostgreSQL ledger, Thai VAT/WHT calculators, Typst statutory PDFs, Model Context Protocol (MCP) server, and Telegram/LINE intake. Auditing Phase 1 against monthly HotCode bookkeeping exposes five operational blockers:

1.  **Imported bank statements cannot be approved or reconciled:** `POST /api/v1/imports/csv` (backed by `ops.external_events` and `packages/core/src/external-events.service.ts`) splits CSV rows on unquoted commas, corrupting quoted numbers (`"1,250.00"`) and Thai bank exports with UTF-8 BOM, Windows-874, Buddhist Era dates, or split Debit/Credit columns. It runs 3 non-atomic transactions per row in `apps/api/src/routes/imports.ts` and stages every row as `kind: "core.payment"` in `sys.drafts`, where `PostingOrchestrator.approveAndPostDraft()` treats every non-`core.invoice` draft as a vendor bill and crashes on missing `contactId`.
2.  **Per-bank `0.00` variance verification is impossible on the current Chart of Accounts:** All cash movements pool into one `1110 Cash & Bank` account. Settlements cannot book standalone bank fees, interest, or cross-month Wise USD → KBank THB transfers without an open invoice/bill, and the Settlements UI asset dropdown mixes AR (`1120`), Input VAT (`1151`), and WHT Receivable (`1155`) with bank accounts.
3.  **Monthly close gates contain latent accounting and false-failure defects:** `IntegrityWatchdogService` compares a single period's sequence counter against all-time `ops.tax_documents` counts (failing permanently starting Month 2), omits `arVariance` and `apVariance` from `ok`, and has no HTTP endpoint. `ops.commercial_documents.due_date` is never populated (breaking AR/AP aging), `/` only redirects to `/inbox`, and there is no live-database monthly CPA Review Pack HTTP export (the existing `scripts/generate-cpa-review-pack.ts` is an offline Goal G6 golden-fixture generator).
4.  **Foreign-currency bookkeeping requires manual FX lookups and misapplies Thai Revenue Code §9:** `PostingOrchestrator` queries `central_bank_buy` for both sales invoices and purchase bills (Thai Revenue Code §9 requires `central_bank_sell` for foreign payables). `botFxRateProvider.parseRatesCsv` has no HTTP route, `packages/pack-th/src/posting-rules.ts` hardcodes `fxRateSource` as `"document"`/`"settlement"`, and there is no automated BOT v2 fetch or 100-unit currency normalization (`JPY`, `IDR`, `KRW`, `VND`).
5.  **Unused Phase 1 plugin tables and operational gaps increase failure risk:** `ModuleRegistry.startInvalidationListener` (`LISTEN/NOTIFY`) permanently pins 1 pooled PostgreSQL connection per process (20% of `apps/api/src/worker.ts`'s 5-connection pool) without reconnect handling. `ops.module_records`, `sys.org_modules`, `/api/v1/m/:moduleId/*`, `ModuleRegistry`, and Phase-2C placeholders (unimplemented e-invoicing and external-connector stubs from Phase 1) have zero production callers. `apps/api/src/worker.ts` logs without PII redaction, and `GET /api/v1/health` never probes PostgreSQL or `pg-boss` failed jobs.

**Proposed Direction:** Remove unused Phase 1 plugin components and close Phase 1 accounting defects in Milestone 2.0, then add multi-account CSV bank statement reconciliation (`ops.bank_*` + `ops.clearing_lot_links`), lazy BOT v2 FX caching under `zeroerp_app`, and a stateless Close Cockpit on `/` with synchronous streaming CPA Review Pack downloads.

---

## Goals

### Phase 2.0 — Greenfield Simplification & Phase 1 Defect Closure

*   **G2.0.1 (Architecture Prune):** Replace Phase 1 plugin tables, dynamic module routes, and `ModuleRegistry` (`LISTEN/NOTIFY`) with a static `LocalizationPackRegistry` while keeping Goal G7 Dual-Pack Conformance (`@zeroerp/pack-th` and `pack-minimal`) passing.
*   **G2.0.2 (Unified Settlement & Defect Closure):** Move settlement orchestration into `PostingOrchestrator.postSettlement()` with explicit per-allocation WHT attribution, cash conservation, and `ops.domain_events` emission. Fix `IntegrityWatchdogService` (`YYYYMM`/`YYYY` `period_key` + `branch_code` outbound sequence check, exact `open_balance_base` AR/AP parity, out-of-TX blob check, and `GET /api/v1/reports/integrity`). Fix pre-VAT WHT matching, share PII-redacting Pino logging across API and worker, and add `/api/v1/health/ready`.

### Phase 2.1 — Bank Accounts, CSV Statement Reconciliation & `core.payment` Approval

*   **G2.1.1 (Multi-Account Statement Reconciliation to `0.00` Variance):** Support 1:1 `ops.bank_accounts` mapped to leaf GL sub-accounts (`11101`+, with `ledger.accounts.locked_currency`) plus `1119 PAYOUT_CLEARING`. Support RFC 4180 CSV statement ingestion (Wise and Stripe presets plus a saved Generic Custom Column Mapper, preset-bound encodings, Buddhist Era dates, atomic rollback on unlinked batches) with deterministic SQL/Decimal match proposals (`0` LLM tokens) verifying `0.00` native-currency bank-to-book variance as of period end.
*   **G2.1.2 (Complete Payment & Bank Entry Lifecycle):** Stage and approve `core.payment` drafts (from Telegram/LINE slips and MCP) via `PostingOrchestrator.postSettlement()`. Support standalone bank entries (`BankTransactionPosted` with fee splits and `ops.clearing_lot_links` multi-currency transit clearing), bounded `reversePayment()` / `reverseBankTransaction()` flows, and field editing on `/drafts/[id]`.

### Phase 2.2 — Role-Isolated BOT FX Cache & Thai Revenue Code §9 Parity

*   **G2.2.1 (Lazy BOT v2 FX Resolution):** Fetch BOT v2 daily average buying/selling rates lazily on cache miss under `zeroerp_app` via `DAILY_AVG_EXG_RATE/` (`<= 31`-day calendar-month windows, `2,500 ms` timeout, zero DB locks during HTTP, zero `ledger.fx_rates` writes from `zeroerp_worker_ro_draft` or `zeroerp_mcp_ro_draft`).
*   **G2.2.2 (Thai §9 Parity, Immutability & Staleness Guardrails):** Select `central_bank_buy` (`AR`) vs. `central_bank_sell` (`AP`) via `LocalizationPack`, normalize 100-unit currencies (`JPY`, `IDR`, `KRW`, `VND`), protect `manual_override` rows via conditional upsert + DB trigger + UI alignment, persist FX snapshot metadata immutably, wire `GET /quote` and `POST /import-csv`, preserve `< 2 minutes` mock cold start, and enforce Mon–Fri weekday staleness thresholds (>3 weekdays warn; >7 weekdays require override).

### Phase 2.3 — Close Cockpit & Guided Monthly Close (`/`)

*   **G2.3.1 (Stateless Close Cockpit):** Replace the `/inbox` redirect on `/` with `GET /api/v1/dashboard/summary` (`< 300 ms` p95 via composite indexes). Provide Day-0 onboarding, `< 2 minutes` Nil-Month close, native-currency bank balances and period-bounded variances, AR/AP aging (`due_date`), and `LocalizationPack` filing reminders (Non-VAT `ภ.พ. 36` + WHT; VAT-registered `ภ.พ. 30` + deferred Input VAT).
*   **G2.3.2 (Concurrency-Safe Period Lock & Live CPA Review Pack):** Enforce `open → soft_closed` → `locked` under `FOR UPDATE` with an O(1) period-scoped `periodSnapshotToken`. Serve live-database monthly CPA Review Pack ZIPs via synchronous 3-phase streaming (`GET /api/v1/reports/cpa-pack`, process RSS `<= 512 MB`) using dynamic `pack.statutoryReports` + UTF-8 BOM CSVs while keeping `scripts/generate-cpa-review-pack.ts` DB-less for Goal G6. Extend `zeroerp backup verify` against `FORCE RLS` empty dumps and surface `lastBackupVerifiedAt` as a non-blocking advisory indicator on `/`.

---

## Non-Goals

The following are explicitly out of scope for Phase 2:

*   **Statement Formats Excluded:** `.xlsx` spreadsheet statement ingestion (deferred until Open Question 1 confirms a required Thai bank portal lacking CSV export), plus OFX (v1 SGML / v2 XML) and ISO 20022 `camt.053` XML parsers.
*   **Deferred Global & Connector Capabilities:** `@zeroerp/pack-global`, live Stripe/Wise OAuth or automated bank API connectors, and paid Thai slip-verification APIs (SlipOK / EasySlip).
*   **Deferred Observability & Sync Surfaces:** OpenTelemetry `NodeSDK`/OTLP exporter infrastructure (no collector exists in `docker-compose.yml`), unverified Thai bank CSV presets before real portal samples are inspected, standalone `POST /api/v1/ledger/fx-rates/sync` or `zeroerp fx sync` CLI commands, and hard-blocking web period locks on an out-of-band superuser CLI backup check.
*   **Deferred Plugin, Mobile & E-Invoicing Capabilities:** Public `@zeroerp/plugin-sdk`, Tier-1 declarative JSON-to-Svelte UI schema renderer, Tier-2 HTML/CSS/JS plugin pages, in-app AI chat UI, Capacitor mobile apps + `@zeroerp/ota`, ETDA PDF/A-3 + CII XML signing, UBL 2.1 / PEPPOL BIS 3.0 transport, and multi-entity consolidation.
*   **Deferred Accounting Wizards:** Automated month-end unrealized FX revaluation UI wizard (`PeriodFXRevaluationPosted` remains available via manual journal/API) and a payment "Edit & Correct" supersession wizard UI (payments use reverse-and-resettle).
*   **Reopening `locked` Fiscal Periods:** `locked` remains permanent at the PostgreSQL trigger level; post-lock document corrections use "Edit & Correct" prior-period amendments (`ยื่นเพิ่มเติม`) in the next open period.

---

## Open Questions

*   **Question 1 (Real Thai Bank Export Samples — Owner: Founder, Gate: Phase 2.1):** Confirm exact column headers, date formats, character encodings, and whether CSV export is available once HotCode opens its Thai corporate bank portal (KBank K-BIZ, SCB Business Net, etc.). *Phase 2 implementation default:* Ship Wise and Stripe CSV presets plus a saved Generic Custom Column Mapper per bank account so tabular CSV exports can be mapped without a code deploy; keep `statement-parser.ts` format-extensible if `.xlsx` is needed later.
*   **Question 2 (BOT Portal Free API Key — Owner: Founder, Gate: Phase 2.2):** Register a free API key at [portal.api.bot.or.th](https://portal.api.bot.or.th) for live BOT v2 daily average exchange rate lookups (`ZEROERP_BOT_API_KEY`). *Phase 2 implementation default:* When unset, ZeroERP defaults to `ZEROERP_BOT_FX_MODE=mock` (deterministic offline fixture rates) with manual entry and `POST /api/v1/ledger/fx-rates/import-csv` always available.

---

## Critical User Journeys (CUJs)

### CUJ 1: Day-0 Onboarding & Zero-Activity ("Nil Month") Close (Solo Founder)

*   **Given:** HotCode has initialized the Phase 2 database with `0` posted transactions, Non-VAT status, and one open fiscal period (`2026-12`).
*   **When:** The founder signs in (landing directly on `/`), adds `11101 KBank THB` in the Day-0 setup card, confirms FX mode, and closes an inactive month with `0` transactions.
*   **Then:**
    1.  While `totalPostedEntries === 0`, `/` displays `mode: "day0"` combining the guided setup steps with a **Close Nil Month** action (`isNilMonth: true`) instead of redirecting to an empty `/inbox`.
    2.  Selecting **Close Nil Month** verifies `0` pending drafts, `0` unmatched statement lines, and passing Close Readiness Checks (`IntegrityWatchdogService`), transitions `2026-12` to `soft_closed` ("Ready for CPA Review"), and allows locking to `locked` in under 2 minutes.

### CUJ 2: Multi-Account Statement Import, 1-to-N Payouts & Cross-Month Wise → KBank Transit

*   **Given:** HotCode holds `11101 KBank THB` (THB), `11102 Wise USD` (USD), `11103 Stripe USD` (USD), and `1119 Cash in Transit` (`PAYOUT_CLEARING`). One THB receipt was already posted via Telegram. Two USD client invoices (`$1,000` and `$500`) are open. On Jan 31, `$1,500` arrives in Wise (`11102`) and a `$1,480` payout (net of `$20` Wise fee) is initiated toward KBank, arriving in KBank (`11101`) on Feb 2 as `฿50,320`.
*   **When:** The founder uploads the January Wise CSV and February KBank CSV (containing UTF-8 BOM / Windows-874 Thai text and Buddhist Era `02/02/2570` dates) in `/reconciliation`.
*   **Then:**
    1.  Upload runs in a single atomic import batch (`ops.bank_statement_imports`), normalizes preset-bound encodings and Buddhist Era dates, deduplicates overlapping ranges via deterministic `line_fingerprint`, and previews row-level validation errors before commit (with atomic batch rollback available until any line is linked).
    2.  The reconciliation view proposes deterministic matches (`0` LLM tokens):
        *   Links the already-posted Telegram slip to its existing `ledger.journal_lines` cash row on `11101` (**0 new journal entries**).
        *   Settles both open USD invoices into `11102 Wise USD` via 1-to-N `PostingOrchestrator.postSettlement()`.
        *   Posts the Jan 31 Wise payout withdrawal (`DR 1119 PAYOUT_CLEARING $1,480` / `DR BANK_FEES_EXPENSE $20` / `CR 11102 Wise USD $1,500`) via `BankTransactionPosted` (`bankFeeTx = "20"`), creating a trackable open USD transit lot on `1119`.
        *   On Feb 2, clears that `1119` lot via `ops.clearing_lot_links` into `11101 KBank THB` (`฿50,320`), crediting `1119` in `USD` (`$1,480`) against its original THB cost basis, booking realized FX gain/loss, and closing the lot to `0.00`.
    3.  As of Jan 31 and Feb 28, both Wise USD and KBank THB verify `0.00` native-currency bank-to-book variance.

### CUJ 3: Lazy BOT FX Sync, Thai Revenue Code §9 Buy/Sell & 100-Unit Normalization

*   **Given:** `ZEROERP_BOT_API_KEY` is configured, `ledger.fx_rates` has no rate cached yet for `2026-12-15`, and a human override exists for `USD` on `2026-12-10` (`source = 'manual_override'`).
*   **When:** The founder posts a `$1,000` USD sales invoice and a `¥10,000` JPY foreign cloud bill dated `2026-12-15`, and later posts a bill dated Sunday `2026-12-20`.
*   **Then:**
    1.  During `PostingOrchestrator`'s pre-TX resolution under `zeroerp_app` (zero DB locks held during HTTP), `FxResolverService` fetches the `2026-12` calendar month from BOT v2 `DAILY_AVG_EXG_RATE/` (`<= 31` days, `2,500 ms` timeout), selects `central_bank_buy` for the USD invoice and `central_bank_sell` for the JPY bill via `LocalizationPack`, divides BOT's per-100-JPY quote by `100`, and skips the `2026-12-10` `manual_override` row without aborting the batch upsert.
    2.  Both posted entries persist `fx_rate`, `fx_rate_type`, `fx_rate_date`, and `fx_rate_source` immutably onto `ops.commercial_documents` and `ledger.journal_lines`.
    3.  Sunday's bill carries forward Friday's `2026-12-18` rate (`fx_rate_source = 'bot_carry_forward'`). Carrying forward >3 Mon–Fri weekdays displays an amber warning badge; >7 Mon–Fri weekdays requires an explicit manual override or CSV import.

### CUJ 4: Guided Monthly Close, Non-VAT `ภ.พ. 36` Reminder & Streaming CPA Review Pack

*   **Given:** A month ends with 50 posted transactions across 3 bank/payout accounts, including foreign SaaS bills (Claude/Cursor/cloud) under Non-VAT status, 1 unmatched bank fee line, and 1 pending draft.
*   **When:** The founder opens `/` Close Cockpit to close the month.
*   **Then:**
    1.  The Close Cockpit shows per-bank native-currency balances and period-bounded variances, AR/AP aging buckets (`due_date`), Non-VAT `ภ.พ. 36` reverse-charge VAT and WHT filing reminders (hiding `ภ.พ. 30`), Close Readiness Checks with **"Fix now"** links to the 1 pending draft and 1 unmatched bank line, and an advisory `lastBackupVerifiedAt` timestamp.
    2.  Once all period close gates pass (`pending drafts = 0`, `unmatched lines = 0`, `bank variance = 0.00` as of `period.end_date`, `IntegrityWatchdogService.ok = true`), the founder transitions the period to `soft_closed` ("Ready for CPA Review") and downloads the live-database CPA Review Pack ZIP via synchronous 3-phase streaming `GET /api/v1/reports/cpa-pack?periodId=...` (process RSS `<= 512 MB`).
    3.  After CPA review, clicking **Finalize & Lock** verifies attachment blobs outside the transaction, acquires `FOR UPDATE` on `ledger.fiscal_periods`, verifies `periodSnapshotToken` and period close gates, and permanently transitions the period to `locked`.

### CUJ 5: Telegram Slip `core.payment` Approval & Reconciled Payment Reversal

*   **Given:** A PromptPay transfer slip forwarded to Telegram uniquely matches an open vendor bill (`openDocumentMatcher` using pre-VAT `subtotal_tx` WHT tolerance) and `handleOcrExtractJob()` stages a `core.payment` draft in `sys.drafts`.
*   **When:** The founder reviews/edits the bank account or allocation on `/drafts/[id]`, approves the `core.payment` draft, reconciles it against the bank statement, and later discovers an error while the period is still `open`.
*   **Then:**
    1.  Approving the `core.payment` draft runs `PostingOrchestrator.postSettlement()` in one atomic transaction (writing `ops.payments`, `ops.payment_allocations`, `ops.domain_events`, statutory `50 ทวิ` [Thai WHT certificate, `wht_certificate`] or `tax_invoice` when applicable, and balanced `ledger.journal_entries`).
    2.  Reversing the payment via `POST /api/v1/settlements/:id/reverse` (`PostingOrchestrator.reversePayment()`) posts the offsetting `EntryReversed` journal entry, restores the bill's `open_balance_tx` and `open_balance_base` from `ops.payment_allocations.booked_functional_ccy`, cancels open-period payment-time tax documents (and excludes reversed payments from WHT reports), and atomically transitions the linked `ops.bank_reconciliation_links` row to `unreconciled` (resetting the statement line to `unmatched` for re-settlement).

---

## Technical Plan (Architecture)

### System Architecture & Role-Isolated Data Flow

Phase 2 preserves ZeroERP's single-database, 5-role **PostgreSQL 19** architecture (`zeroerp_migrator`, `zeroerp_app`, `zeroerp_ledger_writer`, `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`) and fail-closed `FORCE ROW LEVEL SECURITY`. Key Phase 1 primitives retained unchanged:

*   `runInOrgTx(db, orgId, fn)`: Transaction wrapper setting transaction-local `app.current_org_id` for `FORCE RLS`; `LedgerPostingService.postEntry()` uses `SET LOCAL ROLE zeroerp_ledger_writer` inside that transaction to insert immutable journal rows.
*   `p_mcp_entity`: Restrictive PostgreSQL RLS policy (`entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid`) bound to `zeroerp_mcp_ro_draft` (`AS RESTRICTIVE FOR ALL ... USING (...) WITH CHECK (...)`) across all entity-scoped `ledger.*` and `ops.*` tables so an entity-scoped MCP PAT can never read or write another entity's rows.
*   `BlobStore`: Tenant-namespaced content-addressed file storage (`<orgId>/<entityId>/<sha256>`) backed by local disk or S3-compatible object storage.
*   RBAC guards: `requireHuman("accountant")` requires a human principal with `owner`, `admin`, or `accountant` role; `requireApprover()` additionally requires `owner`, `admin`, or `accountant` with `allow_accountant_approve = true` for actions that post directly to `ledger.journal_entries`.
*   `ops.domain_events` → `LocalizationPack.buildPostingPlan()`: Every posted operational mutation writes an immutable domain event translated by the active pack's pure `posting-rules.ts` into a balanced `JournalEntryPlan`.
*   Accounting terms carried from Phase 1: `taxBorneBy` (`'payee'` = vendor bears WHT deducted from cash; `'payer_one_time'` / `'payer_recurring'` = payer grosses up and absorbs WHT into `WHT_ABSORBED_EXPENSE`); `bookedFunctionalCcy` = the THB amount originally booked on the invoice/bill for the allocated portion (`ROUND(allocatedDocCcy * bookingFxRate, scale)`, clamped to remaining `open_balance_base` on the final tranche); `is_functional_adjustment` = `true` only on zero-transaction-currency base adjustments (`fx_revaluation` or `ROUNDING_VARIANCE` lines).

```text
+---------------------------------------------------------------------------------+
|  Web App (apps/app, SvelteKit)  |  Telegram / LINE  |  MCP Client (AI Agents)   |
|  - / Close Cockpit              |  - Slip Photos    |  - Read + Draft Staging   |
|  - /reconciliation              |  - Approve Cards  |  - Never Posts to Ledger  |
|  - /drafts/[id] Editor          |                   |                           |
+----------------+----------------+---------+---------+------------+--------------+
                 | Cookie + CSRF            | Webhook              | Bearer PAT
                 v                          v                      v
+--------------------------------------------------------+  +---------------------+
|            apps/api (Hono HTTP Server)                 |  |   POST /mcp         |
|  Role: zeroerp_app  --->  SET LOCAL ROLE               |  |   Role:             |
|                           zeroerp_ledger_writer        |  |   zeroerp_mcp_ro    |
|                                                        |  |   _draft (SELECT    |
|  1. Pre-TX & Out-of-TX I/O (zero DB locks during I/O): |  |   only on ledger.*  |
|     - FxResolverService -> injected BotFxClient        |  |   incl. fx_rates)   |
|       (HTTPS GET DAILY_AVG_EXG_RATE/, <= 31d month)    |  +---------+-----------+
|     - IntegrityWatchdogService blob existence checks   |            |
|                                                        |            |
|  2. Read-Only Queries & 3-Phase Streaming:             |            |
|     - CloseCockpitService (/api/v1/dashboard/summary)  |            |
|     - BankReconciliationService (proposals & preview)  |            |
|     - CpaPackService (REPEATABLE READ -> release DB -> |            |
|       pre-flight PDFs -> stream yazl ZIP + BlobStore)  |            |
|                                                        |            |
|  3. Single Atomic Write TX (runInOrgTx):               |            |
|     - PostingOrchestrator (Layer 3):                   |            |
|       * approveAndPostDraft (invoice/bill/payment)     |            |
|       * postSettlement / reversePayment                |            |
|       * postBankTransaction / reverseBankTransaction   |            |
|       * editAndCorrectDocument / voidDocument          |            |
|     - BankReconciliationService (Layer 3):             |            |
|       * CSV import commit / rollback & N:M linking     |            |
|     - FiscalPeriodService (FOR UPDATE soft_close/lock) |            |
+--------------------------+-----------------------------+            |
                           |                                          |
                           v                                          v
+---------------------------------------------------------------------------------+
|                      PostgreSQL 19 (Single Database, FORCE RLS)                 |
|  sys.* (auth, entities, drafts) | ops.* (+4 bank recon + clearing_lot_links)    |
|  ledger.* (immutable journals, accounts, fiscal_periods, fx_rates) | jobs.*     |
+-----------------------------------------+---------------------------------------+
                                          ^
                                          | Role: zeroerp_worker_ro_draft
                                          | (SELECT only on ledger.*)
+-----------------------------------------+---------------------------------------+
|              apps/api/src/worker.ts (pg-boss Worker, <= 512 MB)                 |
|  - ocr.extract (localConcurrency: 2; stages core.payment on matched open bill)  |
|  - channel.notify (batchSize: 10)       - pdf.render (Typst, 15s timeout)       |
|  - integrity.watchdog (continuous structural invariants only)                   |
+---------------------------------------------------------------------------------+
```

### Phase 2.0 — Greenfield Baseline & Defect Closure

#### Greenfield Schema Baseline (`0001`–`0004`) & Static Pack Registry

Phase 2 squashes the database migrations into four files (`packages/db/migrations/0001_extensions_and_schemas.sql` through `0004_ops_schema.sql`) and deletes `packages/db/migrations/0005_soft_delete_and_mcp_master_data.sql` after folding its MCP soft-reject draft trigger (`pending`/`rejected` transitions only) and entity-scoped master-data grants into `0002`–`0004`. Existing local dev databases are wiped and migrated once before Phase 2 implementation.

Removed from schema, contracts, and runtime:

*   **Tables & Columns:** `sys.org_modules`, `ops.module_records` (including `GRANT DELETE ON ops.module_records` and its indexes), `sys.drafts.status = 'module_disabled'` (and `"module_disabled"` from `DraftStatusSchema`). Note: `sys.drafts.module_id` is retained as a static namespace column (e.g., `"core.expenses"`, `"core.settlements"`).
*   **Runtime & Routes:** `ModuleRegistry`, `ModuleRegistry.startInvalidationListener` (`LISTEN/NOTIFY`), `ModuleRecordsService`, `CORE_BUILTIN_MODULES`, `coreLedgerModule`, `GET/PATCH /api/v1/modules`, and `ALL /api/v1/m/:moduleId/*`.
*   **Removed Contracts:** `ZeroErpModule`, `ModuleServiceContext`, `ModuleRouteContext`, `ModuleDraftContext`, `ModuleRecordSchema`, `Tier1UiSchema`, `Tier2HtmlJsPage` (from `packages/contracts/src/module.ts`, retaining only `McpToolDefinition` and `McpToolRegistrationContext`), `ExternalConnector`, `ConnectorSyncContext`, `ExternalEventBatch`, `EInvoiceSerializerPort`, `DocumentSignerPort` (from `localization.ts`), and `ModuleStoragePort`, `ModuleRecord`, `McpGatewayPort.listModules`, `McpGatewayPort.recordFxRate` (from `ports.ts`).

Replaced by a static **`LocalizationPackRegistry`** (`packages/runtime/src/pack-registry.ts`):

*   Stores `LocalizationPack` (`packApiVersion: 1`) instances in an immutable `Map<string, LocalizationPack>` with zero DB queries or `LISTEN/NOTIFY`.
*   Decoupling `LocalizationPack` from `ZeroErpModule` promotes these inherited fields directly onto `LocalizationPack`: `id: ModuleSlug`, `version: string`, `packageName?: string`, `partyExtensionSchema?: z.ZodTypeAny`, `documentExtensionSchema?: z.ZodTypeAny`, and `registerMcpTools?: (ctx: McpToolRegistrationContext) => readonly McpToolDefinition[]`.
*   `POST /mcp` (`apps/api/src/app.ts`) and `zeroerp mcp` stdio (`apps/cli/src/index.ts`) load pack read-only MCP tools directly from `packRegistry.get(entity.active_pack_id)`.
*   To enforce Goal G7 and `.dependency-cruiser.cjs` (`core-no-ledger-or-layer3`, `runtime-no-packs-or-adapters`, `db-only-contracts`), `LocalizationPack` (`packages/contracts/src/localization.ts`) adds optional country-agnostic hooks implemented in `@zeroerp/pack-th`:
    *   `statementPresets?: readonly StatementImportPreset[]` — `{ id, label, institutionCode, headerRowIndex, dateColumn, dateFormat: "ISO" | "DMY" | "MDY" | "D_MMM_Y", yearOffset?: number, fallbackEncoding: "utf-8" | "windows-874" | "windows-1252", descriptionColumn, referenceColumn?, amountMode: "signed" | "split_debit_credit", amountColumn?, debitColumn?, creditColumn?, balanceColumn? }`.
    *   `whtMatchRates?: readonly DecimalString[]` — e.g., `["0.01", "0.02", "0.03", "0.05"]` for shared pre-VAT net-cash matching.
    *   `resolveDefaultFxRateType?(side: "ar" | "ap"): Exclude<FxRateType, "identity">` — `@zeroerp/pack-th` returns `"central_bank_buy"` for `"ar"` and `"central_bank_sell"` for `"ap"` per Thai Revenue Code §9.
    *   `fxRateProvider?: FxRateProviderPort` — extended with `parseCentralBankRatesJson?(payload: unknown): Array<{ baseCurrency, quoteCurrency, rateDate, rateType, rate, source }>` (emitting `source: "bot_v2_api"`) and `per100Currencies?: readonly CurrencyCode[]`.
    *   `computeTaxReminders?(ctx: TaxReminderContext): readonly TaxReminderItem[]` — where `TaxReminderContext` supplies `{ taxRegime, taxMonth, snapshots: readonly PersistedTaxLineSnapshot[], deferredInputVatDocCount, deferredInputVatBase }` and `TaxReminderItem` returns `{ id, code, titleEn, titleLocal, dueDate, amountBase, itemCount, severity: "info" | "action_required" }`.

#### Unified `PostingOrchestrator.postSettlement()` & Defect Closures

1.  **Settlement Orchestration Consolidation:** Move inline settlement orchestration out of `apps/api/src/routes/settlements.ts` into `PostingOrchestrator.postSettlement(input)`. `POST /api/v1/settlements`, `core.payment` draft approval, and `/reconciliation` "Settle Open Document" call this single atomic method, enforcing:
    *   Direction parity (`inbound` settles `invoice` only; `outbound` settles `bill` only) and currency match across payment and all allocated documents.
    *   `allocations.length >= 1` and `SUM(allocations[].allocatedDocCcy) === grossAmountTx` (using `Decimal`).
    *   Cash conservation: `inbound`: `netCashTx + bankFeeTx + whtDeductedTx === grossAmountTx`; `outbound` (`payee`): `netCashTx + whtDeductedTx === grossAmountTx + bankFeeTx`; `outbound` (`payer_one_time` / `payer_recurring`): `netCashTx === grossAmountTx + bankFeeTx`.
    *   Explicit per-allocation `whtDeductedTx` (defaulted from each document's WHT-eligible lines—never prorated across mixed 0%-goods and 3%-services bills), issuing one `wht_certificate` (`50 ทวิ`) per WHT-bearing allocation (`ops.tax_documents.commercial_document_id` linked to that bill).
    *   Final-tranche base rounding clamp: when an allocation reduces a document's `open_balance_tx` to `0`, clamp `bookedFunctionalCcy` to the document's remaining `open_balance_base` (absorbing any `±0.01` rounding residual into `realizedFxGainLoss`) and persist `booked_functional_ccy` on `ops.payment_allocations`.
    *   Mandatory `ops.domain_events` (`SettlementPosted`) insert and propagation of resolved `(settlementFxRate, settlementFxType, settlementFxDate, settlementFxSource)` into `ops.payments` and `ledger.journal_lines`.
2.  **`IntegrityWatchdogService` Repairs (Continuous Structural Invariants Only):**
    *   **Outbound period-key & branch-scoped sequence check:** `packages/core/src/sequences.service.ts` formats `period_key` as `YYYYMM` (monthly `tax_invoice`/`tax_credit_note`) and `YYYY` (annual `wht_certificate`). Join `ops.commercial_documents cd ON cd.entity_id = td.entity_id AND cd.id = td.commercial_document_id` and compare `ops.document_sequences.last_seq` against `ops.tax_documents td` filtered by `to_char(td.issue_date, 'YYYYMM' | 'YYYY') = s.period_key`, `(td.issuer_snapshot_jsonb->>'branchCode') = s.branch_code`, and `cd.doc_type <> 'bill'` (excluding inbound vendor tax invoices inserted by `DocumentService.attachVendorTaxInvoice()`).
    *   **Exact `open_balance_base` AR/AP parity:** Add `open_balance_base NUMERIC(20, 6) NOT NULL` to `ops.commercial_documents` (initialized to `grand_total_base`, decremented by `booked_functional_ccy` on settlement, decremented on Credit Note and Advance Applied, and zeroed in `DocumentService.markSupersededOrVoided()`). Reject voiding/superseding documents that have active unreversed payments (`open_balance_tx <> grand_total_tx`).
    *   **Out-of-TX `BlobStore` checks & continuous scope:** `verifyEntity(orgId, entityId, { checkBlobs = true, periodDateRange? })` executes all SQL checks inside `runInOrgTx`, releases the DB transaction, and—only when `checkBlobs` is `true`—checks `BlobStore.exists()` outside the DB transaction with bounded concurrency (8–16, scoped to `periodDateRange` during period close or latest 50 attachments for continuous sweeps). `ok` evaluates `ledger.ok && arVariance === "0.00" && apVariance === "0.00" && sequenceGaps.length === 0 && (!checkBlobs || missingBlobs.length === 0)`. Bank statement variance is evaluated as a period-bounded close gate inside `CloseCockpitService`, keeping continuous Watchdog checks green during mid-month activity.
3.  **Shared Pre-VAT WHT Matcher & `OpenDocumentMatchPort` Extension:** Extract a pure helper using `pack.whtMatchRates` against pre-VAT `subtotal_tx` (`open_balance_tx - ROUND(subtotal_tx * r, 2)`) shared by `openDocumentMatcher` and `BankReconciliationService`. Extend `OpenDocumentMatchPort.findCandidateMatches()` to return `{ documentId, docNumber, docType, contactId, openBalanceTx, subtotalTx, impliedWhtTx, issueDate }[]`.
4.  **Logging & Readiness Hardening:**
    *   Extract PII-redacting `apiLogger` from `apps/api/src/app.ts` into `apps/api/src/logger.ts` and share it with `apps/api/src/index.ts` and `apps/api/src/worker.ts`. Add a serializer regex scrubber redacting 13-digit Thai ID patterns in error and message strings alongside Pino key-path redaction (`taxId`, `tax_id`, `password`, `passwordHash`, `authorization`, `cookie`, `bankAccountNo`, `token`).
    *   Keep `GET /api/v1/health` as liveness and add `GET /api/v1/health/ready` probing `SELECT 1` on PostgreSQL and 15-minute failed `pg-boss` jobs: return `503` **only** when PostgreSQL is unreachable, and `200` with `{ ok: true, status: "degraded", dbOk: true, failedJobs15m }` when failed jobs exceed `0`.

### Phase 2.1 — Bank Accounts, CSV Statement Reconciliation & `core.payment`

#### Chart of Accounts, `locked_currency` & `PAYOUT_CLEARING`

*   Add `PAYOUT_CLEARING` to `SystemAccountRoleSchema` (`packages/contracts/src/primitives.ts`).
*   Seed `1119 Cash in Transit / เงินระหว่างโอน` (`asset`, `debit`, `isControlAccount: true`, `systemRole: "PAYOUT_CLEARING"`) in `packages/pack-th/src/coa.ts` (and stub in `tests/conformance/pack-minimal.stub.ts`). Keep `1110 Cash & Bank` (`is_control_account = true`, `CASH_DEFAULT`) as the parent cash control account.
*   Creating a bank account via `POST /api/v1/bank-accounts` (orchestrated in `Layer 3` `packages/runtime/src/bank-reconciliation.service.ts`) allocates the next non-colliding 5-digit leaf cash GL code (`11101`, `11102`, ..., `is_control_account = false`, `locked_currency = bankAccount.currency`) via `AccountService.createAccount()` and binds `ops.bank_accounts.gl_account_id` 1:1.
*   If `openingBalanceTx !== "0"`, creation requires `requireApprover()`, accepts optional `openingFxRate` (falling back to `FxResolverService` on `openingBalanceDate` for foreign-currency accounts), rejects negative balances unless explicitly flagged as an overdraft liability credit, and posts a balanced `opening_balance` journal entry (`DR bank GL / CR OPENING_BALANCE_EQUITY`) in the same transaction.
*   Settlements UI and Draft Editor populate Cash/Bank dropdowns from `GET /api/v1/bank-accounts`, excluding non-bank asset accounts.

#### Schema Additions (`0003_ledger_schema.sql` & `0004_ops_schema.sql`)

In `packages/db/migrations/0003_ledger_schema.sql`:

*   Add `locked_currency CHAR(3)` (nullable; `NULL` = multi-currency account) to `ledger.accounts`, and add a 3-line check inside existing `ledger.before_insert_journal_line()` rejecting any insert where `NOT NEW.is_functional_adjustment AND v_locked_ccy IS NOT NULL AND NEW.tx_currency <> v_locked_ccy` (`BANK_GL_CURRENCY_MISMATCH`). This keeps `ledger.*` free of `ops.*` dependencies and runs under `zeroerp_ledger_writer`'s existing `SELECT` grant on `ledger.accounts`.
*   Add `UNIQUE (entity_id, id)` on `ledger.journal_lines` and `ledger.fiscal_periods`, plus `idx_ledger_lines_entity_acct_ccy ON ledger.journal_lines (entity_id, account_id, tx_currency)`.
*   Add `BEFORE UPDATE` trigger `ledger.guard_fx_manual_override()` raising `FX_MANUAL_OVERRIDE_PROTECTED` when `OLD.source = 'manual_override' AND NEW.source <> 'manual_override'` (defense-in-depth alongside conditional `WHERE` upsert SQL).
*   Revoke `INSERT, UPDATE` on `ledger.fx_rates` from `zeroerp_mcp_ro_draft` (`SELECT` only for both non-human roles) and loop `p_mcp_entity` (`AS RESTRICTIVE FOR ALL ... USING (...) WITH CHECK (...)`) across all `ledger.*` tables.

In `packages/db/migrations/0004_ops_schema.sql`:

*   Add `open_balance_base NUMERIC(20, 6) NOT NULL`, `fx_rate_date DATE NOT NULL`, and `fx_rate_source TEXT NOT NULL DEFAULT 'system'` to `ops.commercial_documents`, plus `idx_ops_docs_entity_status_due ON ops.commercial_documents (entity_id, doc_type, status, due_date)`.
*   Add `status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed'))`, `reversal_journal_entry_id UUID` (composite deferred FK → `ledger.journal_entries`), `settlement_fx_date DATE NOT NULL`, and `settlement_fx_source TEXT NOT NULL DEFAULT 'system'` to `ops.payments`.
*   Add `booked_functional_ccy NUMERIC(20, 6) NOT NULL` to `ops.payment_allocations` (so `reversePayment()` restores exact `open_balance_base`).
*   Loop `p_mcp_entity` (`AS RESTRICTIVE FOR ALL ... USING (...) WITH CHECK (...)`) across **every** entity-scoped `ops.*` table.
*   Add five reconciliation/clearing tables (all with `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`, and fail-closed `FORCE RLS`):

| Table | Exact Columns, Types & Nullability | Constraints & Indexes |
| :--- | :--- | :--- |
| `ops.bank_accounts` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `name TEXT NOT NULL`, `institution_code TEXT NOT NULL`, `account_number_last4 TEXT`, `currency CHAR(3) NOT NULL`, `gl_account_id UUID NOT NULL`, `preset_id TEXT`, `custom_mapper_jsonb JSONB`, `opening_balance_tx NUMERIC(20,6) NOT NULL DEFAULT 0`, `opening_balance_date DATE NOT NULL`, `is_active BOOLEAN NOT NULL DEFAULT true`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` | `UNIQUE (entity_id, id)`; `UNIQUE (entity_id, gl_account_id)`; FK `(entity_id, gl_account_id) -> ledger.accounts (entity_id, id)` |
| `ops.bank_statement_imports` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `bank_account_id UUID NOT NULL`, `source_format TEXT NOT NULL CHECK (source_format IN ('csv'))`, `preset_used TEXT NOT NULL`, `original_filename TEXT NOT NULL`, `file_sha256 CHAR(64) NOT NULL`, `period_start DATE`, `period_end DATE`, `statement_opening_tx NUMERIC(20,6)`, `statement_closing_tx NUMERIC(20,6)`, `row_count INTEGER NOT NULL CHECK (row_count >= 0)`, `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','rolled_back'))`, `imported_by_user_id UUID NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `rolled_back_at TIMESTAMPTZ` | `UNIQUE (entity_id, id)`; FK `(entity_id, bank_account_id) -> ops.bank_accounts`; Partial `UNIQUE (entity_id, bank_account_id, file_sha256) WHERE status = 'active'` |
| `ops.bank_statement_lines` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `bank_account_id UUID NOT NULL`, `import_id UUID NOT NULL`, `row_no INTEGER NOT NULL CHECK (row_no >= 1)`, `txn_date DATE NOT NULL`, `value_date DATE`, `description TEXT NOT NULL`, `reference TEXT`, `signed_amount_tx NUMERIC(20,6) NOT NULL CHECK (signed_amount_tx <> 0)`, `running_balance_tx NUMERIC(20,6)`, `currency CHAR(3) NOT NULL`, `line_fingerprint CHAR(64) NOT NULL`, `status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched','partially_matched','matched','ignored','rolled_back'))`, `ignore_reason TEXT`, `raw_row_jsonb JSONB NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` | `UNIQUE (entity_id, id)`; FKs to `bank_accounts` and `bank_statement_imports`; Partial `UNIQUE (entity_id, bank_account_id, line_fingerprint) WHERE status <> 'rolled_back'`; Index `idx_ops_stmt_lines_acct_status (entity_id, bank_account_id, status, txn_date)` |
| `ops.bank_reconciliation_links` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `statement_line_id UUID NOT NULL`, `journal_line_id UUID NOT NULL`, `allocated_amount_tx NUMERIC(20,6) NOT NULL CHECK (allocated_amount_tx <> 0)`, `link_status TEXT NOT NULL DEFAULT 'active' CHECK (link_status IN ('active','unreconciled'))`, `reconciled_by_user_id UUID NOT NULL`, `reconciled_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `unreconciled_by_user_id UUID`, `unreconciled_at TIMESTAMPTZ`, `unreconcile_reason TEXT` | FKs `(entity_id, statement_line_id) -> ops.bank_statement_lines`, `(entity_id, journal_line_id) -> ledger.journal_lines`; Partial indexes on active `statement_line_id` and `journal_line_id` |
| `ops.clearing_lot_links` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `originating_journal_line_id UUID NOT NULL`, `clearing_journal_entry_id UUID NOT NULL`, `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','reversed'))`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `reversed_at TIMESTAMPTZ` | FKs `(entity_id, originating_journal_line_id) -> ledger.journal_lines`, `(entity_id, clearing_journal_entry_id) -> ledger.journal_entries`; Partial `UNIQUE (entity_id, originating_journal_line_id) WHERE status = 'active'` |

#### Concurrency-Safe Reconciliation Trigger & Bounded Reversals

A `BEFORE INSERT OR UPDATE` and `AFTER INSERT OR UPDATE` trigger `ops.guard_bank_reconciliation_link()` enforces reconciliation invariants under `READ COMMITTED`:

1.  **Deterministic Serialization:** Locks the parent `ops.bank_statement_lines` row `FOR UPDATE` and acquires an entity-and-journal-line transaction advisory lock in fixed order (multi-link transactions in `BankReconciliationService` pre-lock target `statement_line_id`s in ascending UUID order to avoid deadlocks).
2.  **Account, Currency & Sign Parity:** `journal_lines.account_id` must equal `bank_accounts.gl_account_id`, `journal_lines.tx_currency` must equal `bank_accounts.currency`, and `allocated_amount_tx` must match the sign of `statement_line.signed_amount_tx` and `(journal_line.tx_debit - journal_line.tx_credit)` (`RECONCILIATION_ACCOUNT_MISMATCH`).
3.  **Non-Over-Allocation & Trigger-Maintained Status:** Active sums satisfy `ABS(SUM(allocated_amount_tx)) <= ABS(statement_line.signed_amount_tx)` and `<= ABS(journal_line.tx_debit - journal_line.tx_credit)` (`RECONCILIATION_OVERALLOCATED`). After insert or unreconcile, the trigger updates `ops.bank_statement_lines.status` (`0` allocated → `'unmatched'`, partial → `'partially_matched'`, full → `'matched'`).
4.  **Immutability & Period-Close Guard:** `statement_line_id`, `journal_line_id`, and `allocated_amount_tx` cannot be mutated (`RECONCILIATION_IMMUTABLE`); `DELETE` is revoked from `zeroerp_app`. **Unreconciling** is rejected with `RECONCILIATION_LOCKED` if *either* `statement_line.txn_date` or `journal_entry.entry_date` falls in a `soft_closed` or `locked` period. **Creating** a link is rejected if `statement_line.txn_date` falls in a `soft_closed` or `locked` period, while permitting an `open`-period statement line to link to an unlinked prior-period outstanding GL cash line (cross-month clearing).
5.  **Bounded Reversals & Period-Aware Auto-Unreconcile:**
    *   Add `PostingOrchestrator.reversePayment(paymentId, reason, actor)` (posts `EntryReversed`, sets `ops.payments.status = 'reversed'` and `reversal_journal_entry_id`, restores each allocated document's `open_balance_tx` and `open_balance_base` from `ops.payment_allocations.booked_functional_ccy`, cancels open-period payment-time `ops.tax_documents`, and rejects reversal if linked tax documents are in a `locked` period) and `PostingOrchestrator.reverseBankTransaction(journalEntryId, reason, actor)` (rejecting reversal with `422` if any line is referenced by an active `ops.clearing_lot_links` row, and setting `ops.clearing_lot_links.status = 'reversed'` when reversing a clearing entry).
    *   Reversals targeting a `soft_closed` period are rejected with `LEDGER_PERIOD_SOFT_CLOSED` (requiring reopening `soft_closed → open`). For `open` periods, `reversePayment` and `reverseBankTransaction` atomically transition active `ops.bank_reconciliation_links` pointing to the reversed entry's cash lines to `'unreconciled'` (trigger resets statement lines to `'unmatched'`). For `locked` periods, historical links stay immutable and the reversing entry posts into the earliest `open` period. *(Note: `editAndCorrectDocument()` and `voidDocument()` reverse `ops.commercial_documents` [AR/AP] entries, which touch control accounts rather than bank GL accounts.)*

#### RFC 4180 CSV Statement Parser

`packages/core/src/statement-parser.ts` (country-agnostic, zero external parser dependencies, format-extensible `parseStatementRows(bytes, format, config)`) replaces `parsePayoutCsv`, and `apps/api/src/routes/imports.ts` (plus dead `ExternalEventService.hasPossibleDuplicatePayment()` and the "Import CSV" dialog in `apps/app/src/routes/inbox/+page.svelte`) is deleted:

*   **Format & Caps:** RFC 4180 stateful CSV parser handling quoted commas, escaped quotes `""`, and CRLF/LF. Hard caps: `<= 10 MB` upload size, `<= 10,000` rows per batch.
*   **Explicit Encoding & Date Binding:** Every preset and saved custom mapper binds `dateFormat`, optional `yearOffset` (`-543` for Buddhist Era years `>= 2400`), and `fallbackEncoding` (`utf-8` | `windows-874` | `windows-1252`). UTF-8 BOM is stripped and validated with `TextDecoder("utf-8", { fatal: true })`, falling back only to the mapper's configured encoding.
*   **Built-In Presets + Saved Custom Mapper:** Ships Wise (`wise_csv`: columns `Date`, `Amount`, `Currency`, `Description`, `Payment Reference`, `Running Balance`) and Stripe (`stripe_balance_csv`: columns `Created (UTC)`, `Net`, `Currency`, `Description`, `id`) presets plus per-bank-account `custom_mapper_jsonb` supporting signed or split Debit/Credit columns.
*   **Fingerprint, Locked-Period Guard & Atomic Rollback:** Canonical chronological sort + `SHA-256(bankAccountId | txnDate | signedAmountTx | normalizedRefOrDesc | runningBalanceOrEmpty | dayOccurrenceIndex)` prevents duplicates across overlapping exports. `/imports/preview` warns if `detectedPeriodEnd >= today` (mid-day partial export risk). `/imports` acquires `FOR SHARE` on covered `ledger.fiscal_periods`, aborts with `422` if any row fails parsing or if any non-duplicate row's `txn_date` falls in a `locked` period, skips duplicate `line_fingerprint`s idempotently (`ON CONFLICT DO NOTHING`), and returns `{ importId, importedCount, skippedDuplicates }`. `/rollback` marks the batch and lines `'rolled_back'` atomically only when zero lines have active links.

#### Period-Bounded Reconciliation Assertion, `BankTransactionPosted` & `core.payment`

*   **Deterministic Match Proposals (`GET /api/v1/bank-accounts/:id/reconciliation`):** Returns `{ summary, unmatchedLines, proposals }` where each proposal carries `{ tier: 1 | 2 | 3 | 4, kind, confidence, targetId, label, suggestedAmountTx, impliedWhtTx? }`:
    *   **Tier 1 — Link Existing GL Entry (0 new entries):** Unlinked `ledger.journal_lines` on `bank_account.gl_account_id` matching `tx_currency`, remaining `signed_amount_tx`, and `entry_date` within `±3 days`.
    *   **Tier 2 — Settle Open Invoice/Bill:** Reuses the shared pre-VAT WHT matcher (`pack.whtMatchRates`) against open `ops.commercial_documents`.
    *   **Tier 3 — Clear Payout Transit (`1119 PAYOUT_CLEARING`):** Queries `ledger.journal_lines` on `1119` having no active row in `ops.clearing_lot_links` (within `±14 days`), carrying originating foreign currency, foreign amount, and booked THB cost basis.
    *   **Tier 4 — Book Direct Bank Entry (`BankTransactionPosted`):** Fees (`BANK_FEES_EXPENSE`), interest, owner capital/draw, or inter-bank / `PAYOUT_CLEARING` transfer.
*   **Period-Bounded Bank-to-Book Reconciliation Identity (`asOfDate = period.end_date`):**
    *   `statement_closing_tx(asOfDate)` = `bank_accounts.opening_balance_tx + SUM(signed_amount_tx)` of non-rolled-back, non-ignored statement lines with `txn_date <= asOfDate` (cross-checked against reported import closing/running balances when present).
    *   `unreconciled_statement_lines_tx(asOfDate)` = `SUM(signed_amount_tx - active_allocated_tx)` over non-rolled-back, non-ignored lines with `txn_date <= asOfDate` (`'ignored'` is restricted to zero-impact memo/duplicate lines excluded from statement closing totals).
    *   `book_cleared_later_tx` = `SUM(allocated_amount_tx)` for active links where `entry_date <= asOfDate < txn_date`, plus `unlinked_in_transit_book_tx` = `SUM(tx_debit - tx_credit)` for unlinked GL cash lines dated `<= asOfDate` (explicitly listed in the UI as outstanding checks/deposits in transit).
    *   `bank_booked_later_tx` = `SUM(allocated_amount_tx)` for active links where `txn_date <= asOfDate < entry_date`.
    *   **Close-Gate Check:** Zero `'unmatched'` or `'partially_matched'` lines with `txn_date <= asOfDate`, and `(statement_closing_tx(asOfDate) - unreconciled_statement_lines_tx(asOfDate) + book_cleared_later_tx - bank_booked_later_tx) == ledger_cash_closing_tx(entry_date <= asOfDate)` (`varianceTx === "0.00"`). For a Nil Month (`0` statements and `0` bank movements), variance is `"0.00"`.
*   **`BankTransactionPosted` & Cash Line Return:**
    *   `BankTransactionPostedPayloadSchema` (`packages/contracts/src/events.ts`): `{ bankAccountId, glAccountId, txnDate, direction: "inbound" | "outbound", amountTx, bankFeeTx (default "0"), currency, counterAccountId, fxRate, fxRateType, fxRateDate, fxRateSource, clearsJournalLineId?, clearedOriginalCurrency?, clearedOriginalTxAmount?, clearedOriginalBaseAmount?, memo }`. When `bankFeeTx > 0`, `buildPostingPlan` emits the 3-line split (`DR/CR counterAccount` for `amountTx -/+ bankFeeTx`, `DR BANK_FEES_EXPENSE` for `bankFeeTx`, and `CR/DR bankGlAccount` for `amountTx`). When clearing a foreign-currency `1119` lot into `THB`, `buildPostingPlan` credits `1119` in `clearedOriginalCurrency` (`clearedOriginalTxAmount` / `clearedOriginalBaseAmount`) and posts exact `FX_GAIN_REALIZED` / `FX_LOSS_REALIZED`.
    *   `PostingOrchestrator.postBankTransaction()` resolves missing FX via `FxResolverService` (`inbound` → `ar`/buy, `outbound` → `ap`/sell), inserts into `ops.clearing_lot_links` when `clearsJournalLineId` is set, and links the returned cash `journal_line_id` from `LedgerPostingService.postEntry()` in the same transaction.
*   **`core.payment` OCR Staging, Approval & Draft Editor:**
    *   `handleOcrExtractJob()` (`apps/api/src/services/worker-handlers.ts`) stages `moduleId: "core.settlements"`, `kind: "core.payment"` (`direction: "outbound"`, `contactId`, `grossAmountTx`, `whtDeductedTx: impliedWhtTx`, `netCashTx`, `cashAccountId` defaulted only when a single active matching-currency bank account exists else omitted with `risk_tier: "needs_attention"`, `allocations: [{ documentId, allocatedDocCcy }]`) when `openDocumentMatcher` returns a unique `docType === "bill"` candidate and `extracted.confidence >= 0.85`.
    *   `ApproveDraftResult` & `ApproveResponseSchema` return `{ journalEntryId, documentId?, docNumber?, paymentId? }` (`sys.drafts.committed_ref = paymentId` for `core.payment`).
    *   `PATCH /api/v1/drafts/:id` validates edited fields with per-`kind` partial Zod schemas (allowing incomplete OCR drafts to be saved incrementally before approval); `/drafts/[id]` edits `contactId`, `accountId`/`cashAccountId`, `docDate`, `dueDate`, `amount`, `currency`, `fxRate`, `description`, and `allocations`.

### Phase 2.2 — Lazy Pull-Through BOT FX Cache & Thai Revenue Code §9 Parity

#### Resolution Flow & Isolation

Both `zeroerp_worker_ro_draft` and `zeroerp_mcp_ro_draft` hold `SELECT` only on `ledger.fx_rates`. `packages/ledger/src/fx.service.ts` stays `DbTx`-only. Pre-TX FX orchestration runs in `Layer 3` (`packages/runtime/src/fx-resolver.service.ts`) under `zeroerp_app` using short separate `runInOrgTx` transactions bracketing the outbound HTTP call so no DB lock is held during network I/O:

```text
PostingOrchestrator / GET /fx-rates/quote (role: zeroerp_app; zero DB locks during HTTP)
  |
  +--> Explicit execution fxRate provided?
  |      YES -> { fxRate, fxRateType: 'execution', fxRateDate: docDate, fxRateSource: 'manual_override' }
  |      NO  -> rateType = pack.resolveDefaultFxRateType(side)  (AR -> buy; AP -> sell)
  |             FxResolverService.resolveOrFetch(orgId, entityId, ccy, funcCcy, docDate, rateType)
  |               v
  |             1. Short TX A: SELECT exact rate_date = docDate from ledger.fx_rates
  |                  Hit -> return { rate, rateDate, source, lagWeekdays: 0 }
  |               v
  |             2. Miss -> Calendar-month key = YYYY-MM (<= 31 inclusive days):
  |                  - Check in-process parsed-payload cache (closed month < currentMonth Bangkok:
  |                    process lifetime; current month: 30-min TTL) & 60s outage cooldown
  |                  - If payload missing & circuit closed:
  |                      HTTPS GET gateway.api.bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/
  |                        ?start_period=YYYY-MM-01&end_period=min(endOfMonth, today)
  |                        headers: Authorization: <ZEROERP_BOT_API_KEY>, accept: application/json
  |                        timeout: 2,500 ms | max body: 1 MB | single-flight per YYYY-MM
  |                        mode 'mock' -> deterministic fixture (USD/EUR/GBP/SGD/JPY)
  |                      Parse via pure pack.fxRateProvider.parseCentralBankRatesJson()
  |                        (normalize 100-unit JPY, IDR, KRW, VND -> rate / 100)
  |                  - If (entityId, YYYY-MM) not hydrated for current payload version:
  |                      Short TX B: UPSERT ledger.fx_rates ... WHERE source <> 'manual_override'
  |                  - (On HTTP timeout/429/5xx: open 60s cooldown, tag botFetchDegraded = true)
  |               v
  |             3. Short TX C: SELECT latest rate_date <= docDate
  |                  - If no row found AND dayOfMonth(docDate) <= 7: repeat Step 2 for YYYY-(MM-1)
  |                  - lagWeekdays = Mon-Fri weekday count (excludes weekends only, not Thai holidays)
  |                  - 0..3 -> OK ('bot_v2_api' | 'bot_carry_forward' | 'bot_fetch_degraded')
  |                  - 4..7 -> OK + staleWarning = true (UI amber banner)
  |                  - > 7 or none -> throw STALE_FX_RATE / MISSING_FX_RATE (fixTarget: 'fx_rate_input')
```

#### BOT v2 Wire Contract, Manual Override Protection & Endpoints

*   **BOT v2 Wire Contract (`apps/api/src/services/bot-fx-client.ts`, injected in `apps/api/src/index.ts`):**
    *   Endpoint: `GET https://gateway.api.bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/` (host allowlist enforced; cross-host redirects rejected).
    *   Headers: `Authorization: <ZEROERP_BOT_API_KEY>` and `accept: application/json`; query params: `start_period=YYYY-MM-DD&end_period=YYYY-MM-DD` (always `<= 31` days).
    *   Pure parser in `packages/pack-th/src/bot-fx.ts` reads `result.data.data_detail[]` (`period`, `currency_id`, `buying_transfer`, `selling`) and divides `JPY`, `IDR`, `KRW`, `VND` by `100` using `Decimal` to 10 decimal places.
    *   `ZEROERP_BOT_FX_MODE`: `live` (default when `ZEROERP_BOT_API_KEY` is set), `mock` (default when unset; seeded rates for `USD`, `EUR`, `GBP`, `SGD`, `JPY`), or `disabled` (DB/CSV/manual only).
*   **Manual Override Protection:** `FxRateService.upsertRate()` appends `WHERE ledger.fx_rates.source <> 'manual_override'` on automated/CSV `ON CONFLICT DO UPDATE` so batch upserts skip overrides without rolling back, while `ledger.guard_fx_manual_override()` protects against raw `UPDATE`s. `apps/app/src/lib/components/LedgerAdminDialogs.svelte` writes `source: "manual_override"`.
*   **Endpoints:**
    *   `GET /api/v1/ledger/fx-rates/quote?currency=USD&date=2026-12-15&side=ar|ap` — validates ISO currency allowlist and date within `[today - 2y, today]`, applies per-org rate limiting, warms the cache, and returns `{ rate, rateType, rateDate, source, lagWeekdays, staleWarning, botFetchDegraded }`.
    *   `POST /api/v1/ledger/fx-rates/import-csv` (`requireHuman("accountant")`) — parses uploaded BOT CSV via `pack.fxRateProvider.parseRatesCsv` and upserts rates, returning `{ imported, skippedManualOverrides }`.

### Phase 2.3 — Stateless Close Cockpit (`/`), Concurrency-Safe Lock & 3-Phase Streaming CPA Pack

#### Stateless Dashboard Summary (`GET /api/v1/dashboard/summary`)

Executes in one read-only `runInOrgTx` transaction (passing `{ checkBlobs: false }` to `IntegrityWatchdogService`) and derives all close state live with zero checklist tables:

*   **Mode & Regime:** `mode: "day0"` when `bankAccounts.length === 0 || totalPostedEntries === 0`, `"active"` otherwise (`isNilMonth: true` when active period has `0` entries and `0` statement lines); `taxRegime` resolved from `ops.entity_tax_registrations` as of `activePeriod.endDate`.
*   **Bank Accounts:** Per `ops.bank_accounts` row, native-currency GL balance (`entry_date <= period.end_date`), `statement_closing_tx(period.end_date)`, unmatched/partially-matched count, outstanding in-transit book items, and `varianceTx`.
*   **AR/AP Aging:** Buckets (`current`, `1_30`, `31_60`, `61_90`, `90_plus`) computed from open `ops.commercial_documents` using `COALESCE(due_date, issue_date + 30)` (`PostingOrchestrator`, direct document creation, and `NewDocumentDialog.svelte` populate `due_date`, defaulting to `issueDate + 30 days`).
*   **Statutory Filing Reminders (via `pack.computeTaxReminders()`):** Non-VAT hides `ภ.พ. 30` and surfaces `ภ.พ. 36` foreign-service reverse-charge VAT and `ภ.ง.ด. 3/53/54` WHT payable; VAT-Registered adds `ภ.พ. 30` net VAT and deferred Input VAT awaiting vendor Tax Invoices.
*   **Close Readiness Checks:** `{ pendingDraftsCount, unmatchedStatementLinesCount, maxBankVarianceTx, watchdogOk, periodSnapshotToken, isNilMonth, canSoftClose, canLock, lastBackupVerifiedAt }`.

#### Period Close State Machine & Concurrency-Safe Lock

```text
   +--------+   Out-of-TX period blob check + FOR UPDATE close gates       +-------------+
   |  open  | -----------------------------------------------------------> | soft_closed |
   |        | <----------------------------------------------------------- | (Ready for  |
   +--------+          Reversible if CPA requests adjustments              | CPA Review) |
                                                                           +------+------+
                                                                                  |
                                   Out-of-TX period blob check                    |
                                   + FOR UPDATE on ledger.fiscal_periods          |
                                   + Verify O(1) periodSnapshotToken              |
                                   + Re-verify period close gates                 |
                                                                                  v
                                                                           +-------------+
                                                                           |   locked    |
                                                                           | (Permanent  |
                                                                           | DB trigger) |
                                                                           +-------------+
```

*   `periodSnapshotToken`: O(1) string `"${count}:${maxId}"` computed by `FiscalPeriodService.computePeriodSnapshotToken(tx, entityId, startDate, endDate)` from `SELECT COUNT(*), COALESCE(MAX(id)::text, '') FROM ledger.journal_entries WHERE entity_id = $1 AND entry_date BETWEEN $2 AND $3` (exposed on both `/api/v1/dashboard/summary` and `GET /api/v1/ledger/periods`). Because `ledger.journal_entries` is append-only, any concurrent insert strictly changes `COUNT(*)` and `MAX(id)`.
*   `POST /api/v1/ledger/periods/:id/status`:
    *   `open → soft_closed`: runs out-of-TX period-scoped `BlobStore` check first, then inside `runInOrgTx` acquires `FOR UPDATE` on `ledger.fiscal_periods`, runs SQL Watchdog + period close gates (`pendingDrafts = 0`, `unmatchedLines = 0`, `maxBankVarianceTx = "0.00"`), and returns `422 CLOSE_GATE_FAILED` if any check fails.
    *   `soft_closed → locked`: runs out-of-TX period-scoped `BlobStore` check first, then inside `runInOrgTx` acquires `FOR UPDATE` on `ledger.fiscal_periods`, verifies `expectedPeriodSnapshotToken` (`409 PERIOD_CONCURRENT_POSTING` on mismatch), re-checks period close gates, and commits `status = 'locked'`.
    *   `locked → *`: permanently blocked by `trg_fiscal_periods_transition`.

#### Synchronous 3-Phase Streaming CPA Review Pack Export

`GET /api/v1/reports/cpa-pack?periodId=<uuid>` (`requireHuman("accountant")`) keeps `packages/runtime` country-agnostic and avoids adding `exceljs` to `packages/runtime`:

1.  **Phase 1 (Fast DB Snapshot → Release Connection):** Execute all period report queries (Trial Balance, GL, P&L, Balance Sheet, Bank Reconciliation summary, persisted tax snapshots, Watchdog SQL checks, and period `ops.tax_documents` list) inside one `REPEATABLE READ` read-only transaction (`30,000 ms` `statement_timeout`), then release the DB connection before any blob or HTTP streaming begins.
2.  **Phase 2 (Pre-Flight PDF Readiness):** Verify `BlobStore.exists()` for cached `pdf_attachment_sha256` entries (bounded concurrency 8–16). Any tax document with `pdf_attachment_sha256 IS NULL` or missing blob is skipped and explicitly listed in `00-README.txt` so HTTP streaming never fails mid-response.
3.  **Phase 3 (Streamed ZIP Response):** Emit `200 application/zip` and stream into `yazl`: `00-README.txt`, Excel-native UTF-8 BOM CSV summaries (`01-trial-balance.csv`, `02-general-ledger.csv`, `03-pnl-balance-sheet.csv`, `04-bank-reconciliation.csv`), dynamic pack statutory workbooks (`05-statutory/<report.id>.xlsx` iterated from `pack.statutoryReports`—including `pp30`, `pp36`, `pnd3`, `pnd53`, `pnd54`, `amendments` from `@zeroerp/pack-th`), `07-watchdog-integrity.json`, and cached PDFs (`08-tax-documents/<docNumber>.pdf`) pulled lazily one stream at a time via `Readable.fromWeb(await blobStore.getStream(...))`.

CSV formula-injection neutralization applies in both `packages/pack-th/src/reports.ts` (`csvCell`) and `cpa-pack.service.ts`: prefix non-numeric text cells starting with `=`, `+`, `-`, or `@` with a leading `'`, explicitly exempting signed numeric strings (e.g., `"-100.00"`). `scripts/generate-cpa-review-pack.ts` remains DB-less for Goal G6 offline golden-fixture sign-off.

#### Extended `zeroerp backup verify` & Advisory Verification Indicator

Extend existing `apps/cli/src/index.ts` `zeroerp backup verify [--file <path>]` (making `--file` optional so omitting it auto-runs `runBackupCreate` to a temp file while preserving `--file` compatibility with `apps/cli/test/cli.test.ts` and `scripts/g1-live-check.ts`):

1.  Query `pg_roles` on `DATABASE_MIGRATOR_URL` and abort immediately unless `(rolbypassrls OR rolsuper)` is `true` (preventing silent 0-row dumps under `FORCE RLS`).
2.  Restore into an isolated scratch database (dropped in `finally`), assert row-count parity for `ledger.journal_entries`, `ops.commercial_documents`, and `ops.bank_statement_lines` alongside per-entity Trial Balance SHA-256 digests, run `IntegrityWatchdogService` against the restored DB + local `.blobs` archive (when present), and insert `sys.audit_log` (`org_id`, `entity_id`, `actor_type = 'system_cli'`, `actor_id = 'zeroerp-backup-verify'`, `action = 'backup.verified'`, `target_type = 'entity'`, `target_id = entityId`).
3.  `GET /api/v1/dashboard/summary` surfaces the latest `backup.verified` timestamp (`lastBackupVerifiedAt`) as a non-blocking advisory indicator on `/` and the Finalize & Lock dialog (so managed PostgreSQL deployments without `CREATEDB` are never locked out of browser period close).

### Five-Role PostgreSQL Privilege Matrix (Phase 2 Delta)

| Table | `zeroerp_migrator` | `zeroerp_app` | `zeroerp_ledger_writer` | `zeroerp_mcp_ro_draft` | `zeroerp_worker_ro_draft` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ops.bank_accounts` | Owner / DDL (`BYPASSRLS`) | `SELECT, INSERT, UPDATE` | None | `SELECT` (entity RLS) | `SELECT` |
| `ops.bank_statement_imports` | Owner / DDL (`BYPASSRLS`) | `SELECT, INSERT, UPDATE` | None | `SELECT` (entity RLS) | `SELECT` |
| `ops.bank_statement_lines` | Owner / DDL (`BYPASSRLS`) | `SELECT, INSERT, UPDATE` | None | `SELECT` (entity RLS) | `SELECT` |
| `ops.bank_reconciliation_links` | Owner / DDL (`BYPASSRLS`) | `SELECT, INSERT, UPDATE` (no `DELETE`) | None | `SELECT` (entity RLS) | `SELECT` |
| `ops.clearing_lot_links` | Owner / DDL (`BYPASSRLS`) | `SELECT, INSERT, UPDATE` (no `DELETE`) | None | `SELECT` (entity RLS) | `SELECT` |
| `ledger.fx_rates` | Owner / DDL (`BYPASSRLS`) | `SELECT, INSERT, UPDATE` (trigger protects `manual_override`) | None | `SELECT` only (entity RLS) | `SELECT` only |
| `ledger.journal_entries` / `journal_lines` | Owner / DDL (`BYPASSRLS`) | `SELECT` | `SELECT, INSERT` | `SELECT` only (entity RLS) | `SELECT` only |

*(Tables `sys.org_modules` and `ops.module_records` are deleted in the greenfield baseline. `zeroerp_worker_ro_draft` retains its Phase 1 `INSERT` grant on `ops.attachments`.)*

### HTTP Endpoint Contracts & OpenAPI Registration

`apps/api/src/app.ts` applies `requireAuth` and `csrfOriginGuard` by default to `/api/v1/*` minus an explicit public allowlist (`/api/v1/health`, `/api/v1/health/ready`, `/api/v1/meta/compatibility`, `/api/v1/auth/*`, `/api/v1/webhooks/*`). All new and modified Phase 2 routes (including updated Phase 1 routes `PATCH /api/v1/drafts/:id`, `POST /api/v1/drafts/:id/approve`, and `POST /api/v1/settlements`) register via `app.openapi(createRoute(...))` outside any `if (!runtime)` early return so `bun run openapi:generate` emits complete schemas:

| Method & Path | RBAC | Request / Query | Response & Status Codes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/health/ready` | Public | — | `200 { ok, status: "ok" \| "degraded", dbOk, failedJobs15m }`; `503` if DB unreachable |
| `GET /api/v1/reports/integrity` | `accountant` | `?checkBlobs=true\|false` | `200 FullIntegrityReport` |
| `GET /api/v1/bank-accounts` | `member` | — | `200 { items: BankAccount[] }` |
| `POST /api/v1/bank-accounts` | `accountant` (`requireApprover` if `openingBalanceTx != 0`) | `{ name, institutionCode, currency, accountNumberLast4?, presetId?, customMapper?, openingBalanceTx, openingBalanceDate, openingFxRate? }` | `201 BankAccount`; `422` validation/period error |
| `PATCH /api/v1/bank-accounts/:id` | `accountant` | `{ name?, accountNumberLast4?, presetId?, customMapper?, isActive? }` | `200 BankAccount`; `404` |
| `POST /api/v1/bank-accounts/:id/imports/preview` | `accountant` | `multipart/form-data` (`file`, `presetId?`, `customMapper?`) | `200 { rows, skippedDuplicates, errors, warnings, detectedPeriodStart, detectedPeriodEnd }` |
| `POST /api/v1/bank-accounts/:id/imports` | `accountant` | `multipart/form-data` (`file`, `presetId?`, `customMapper?`, `statementOpeningTx?`, `statementClosingTx?`) | `201 { importId, importedCount, skippedDuplicates }`; `409` duplicate file SHA-256; `422` row parse or locked-period error |
| `POST /api/v1/bank-imports/:importId/rollback` | `accountant` | `{}` | `200 { rolledBack: true, linesCount }`; `409` if any line has active links |
| `GET /api/v1/bank-accounts/:id/reconciliation` | `member` | `?asOfDate=YYYY-MM-DD` | `200 { summary, unmatchedLines, proposals }` |
| `POST /api/v1/bank-accounts/:id/reconciliation/link` | `requireApprover` | `{ links: Array<{ statementLineId, journalLineId, allocatedAmountTx }> }` | `201 { linkIds }`; `422 RECONCILIATION_*` |
| `POST /api/v1/bank-accounts/:id/reconciliation/settle` | `requireApprover` | `{ statementLineId, direction, contactId, paymentDate, grossAmountTx, bankFeeTx?, whtDeductedTx?, netCashTx, settlementFxRate?, allocations }` | `201 { linkId, paymentId, journalEntryId }`; `422` |
| `POST /api/v1/bank-accounts/:id/reconciliation/bank-transaction` | `requireApprover` | `{ statementLineId, txnDate, direction, amountTx, bankFeeTx?, counterAccountId, fxRate?, clearsJournalLineId?, memo }` | `201 { linkId, journalEntryId }`; `422` |
| `POST /api/v1/bank-accounts/:id/reconciliation/ignore` | `accountant` | `{ statementLineId, reason }` | `200 { ok: true }`; `422` if line has active links |
| `POST /api/v1/bank-reconciliation-links/:linkId/unreconcile` | `accountant` | `{ reason }` | `200 { ok: true }`; `422 RECONCILIATION_LOCKED` |
| `POST /api/v1/settlements/:id/reverse` & `POST /api/v1/bank-transactions/:entryId/reverse` | `requireApprover` | `{ reason }` | `200 { reversalJournalEntryId, unreconciledLinksCount }`; `422` locked/soft-closed/cleared-lot error |
| `GET /api/v1/ledger/fx-rates/quote` | `member` | `?currency=USD&date=YYYY-MM-DD&side=ar\|ap` | `200 { rate, rateType, rateDate, source, lagWeekdays, staleWarning, botFetchDegraded }`; `422 STALE_FX_RATE \| MISSING_FX_RATE` |
| `POST /api/v1/ledger/fx-rates/import-csv` | `accountant` | `multipart/form-data` (`file`) or `{ csvText }` | `201 { imported, skippedManualOverrides }` |
| `GET /api/v1/dashboard/summary` | `member` | `?periodId=<uuid>` | `200 DashboardSummary` |
| `POST /api/v1/ledger/periods/:id/status` | `accountant` | `{ status, expectedPeriodSnapshotToken?, nilMonthConfirmed? }` | `200 { ok, status }`; `409 PERIOD_CONCURRENT_POSTING`; `422 CLOSE_GATE_FAILED \| LEDGER_PERIOD_LOCKED` |
| `GET /api/v1/reports/cpa-pack` | `accountant` | `?periodId=<uuid>` | `200 application/zip` (3-phase streamed response) |

---

## Non-Functional Requirements

### Performance & Scalability

*   **Close Cockpit Read Latency:** `GET /api/v1/dashboard/summary` MUST complete in `< 300 ms` p95 (inside the `5,000 ms` PostgreSQL `statement_timeout`) on an entity with `10,000` journal lines, `2,000` commercial documents, and `5,000` bank statement lines, backed by composite indexes and `{ checkBlobs: false }`.
*   **Statement Import Throughput:** Parsing and atomically inserting a `2,000`-row CSV bank statement MUST complete in `< 2,000 ms` with deterministic match proposals in `< 500 ms` and `0` LLM API calls.
*   **BOT FX Network Budget:** Lazy pull-through HTTP calls to BOT v2 `DAILY_AVG_EXG_RATE/` MUST enforce `<= 31` days per request, `2,500 ms` abort timeout, `<= 1 MB` response cap, single-flight deduplication per `YYYY-MM`, and a 60s outage cooldown.
*   **Memory Ceiling:** Synchronous 3-phase streaming CPA ZIP export (`yazl` + lazy one-at-a-time `BlobStore.getStream()`) and `apps/api/src/worker.ts` (`ocr.extract` `localConcurrency: 2`) MUST keep process RSS `<= 512 MB`.

### Security, Privacy & Accounting Integrity

*   **Three-Check Human-Only Posting Invariant:** `zeroerp_worker_ro_draft` and `zeroerp_mcp_ro_draft` retain zero `INSERT`/`UPDATE`/`DELETE` privileges on `ledger.journal_entries`, `ledger.journal_lines`, `ledger.fiscal_periods`, and `ledger.fx_rates`.
*   **Fail-Closed Multi-Tenant Isolation:** Every Phase 2 table (`ops.bank_accounts`, `ops.bank_statement_imports`, `ops.bank_statement_lines`, `ops.bank_reconciliation_links`, `ops.clearing_lot_links`) enables `FORCE ROW LEVEL SECURITY` scoped to `app.current_org_id`, and `p_mcp_entity` (`FOR ALL`) restricts every entity-scoped table in `ledger.*` and `ops.*`.
*   **External Network & Export Hardening:** `BotFxClient` enforces a host allowlist (`gateway.api.bot.or.th`) and rejects cross-host redirects. CSV exports neutralize spreadsheet formula injection on non-numeric text cells while leaving signed numeric strings unprefixed.
*   **PII Redaction:** `apps/api/src/app.ts`, `apps/api/src/index.ts`, and `apps/api/src/worker.ts` share `apps/api/src/logger.ts`, redacting configured sensitive key paths (`taxId`, `tax_id`, `password`, `passwordHash`, `authorization`, `cookie`, `bankAccountNo`, `token`) and 13-digit Thai ID patterns in serialized error/message strings.

### Reliability, Observability & Developer Ergonomics

*   **Zero-Credential Local Cold Start:** Running `docker compose up` + `bun run db:migrate` + `bun run dev` MUST succeed in `< 2 minutes` (after initial Docker image and dependency downloads) with zero external API keys (`ZEROERP_BOT_FX_MODE=mock`, `ZEROERP_AI_MODE=mock` — local deterministic OCR stub).
*   **Connection Pool Stability:** Removing `LISTEN/NOTIFY` eliminates the permanently pinned invalidation-listener connection in `apps/api/src/index.ts` and `apps/api/src/worker.ts`.
*   **Bilingual & Dual-Pack Compliance (Goal G7):** Every new Phase 2 screen and error code ships with EN and TH translations (`apps/app/src/lib/i18n/en.ts`, `apps/app/src/lib/i18n/th.ts`), `bun run lint:deps` enforces zero `@zeroerp/pack-*` imports from `packages/core` or `packages/ledger`, and `dual-pack-conformance.test.ts` verifies country-agnostic execution.

---

## Risks & Mitigations

| Risk / Failure Mode | Impact & Blast Radius | Mitigation |
| :--- | :--- | :--- |
| **BOT v2 API downtime, 31-day cap, or JSON schema change** | Foreign-currency postings fail or stall on approval. | Exact `YYYY-MM` requests (`<= 31` days) to `DAILY_AVG_EXG_RATE/`, `2,500 ms` timeout, 60s failure cooldown falling back to cached carry-forward (`bot_fetch_degraded`), `POST /api/v1/ledger/fx-rates/import-csv`, and `manual_override` entry. |
| **Silent 0-row `pg_dump` under `FORCE RLS`** | Running backup as `NOBYPASSRLS` role (`zeroerp_app`) exports empty tables and falsely passes verification. | `zeroerp backup verify` checks `(rolbypassrls OR rolsuper)` before `pg_dump` and asserts row-count parity (`journal_entries`, `commercial_documents`, `bank_statement_lines`) plus Trial Balance SHA-256 digests. |
| **Bank portal lacks CSV export (Open Question 1)** | Founder must manually convert `.xlsx` to CSV until an `.xlsx` reader is added. | Keep `statement-parser.ts` format-extensible; add streaming `.xlsx` + inflated-byte zip-bomb validation only if a real corporate bank portal lacks CSV export. |
| **Cross-month `1119 PAYOUT_CLEARING` multi-lot FX drift** | Concurrent Wise/Stripe payouts at different FX rates could clear the wrong THB cost basis or double-clear after statement unreconcile. | Dedicated `ops.clearing_lot_links` with partial `UNIQUE (entity_id, originating_journal_line_id) WHERE status = 'active'`, independent of statement links, and reversal guard blocking reversal of cleared originating legs. |
| **Synchronous CPA Review Pack timeout at higher volume** | Beyond ~2,000 tx/month, a synchronous HTTP download could approach proxy timeouts (if p95 export exceeds 20 s or triggers HTTP `504`). | 3-phase execution releases the PostgreSQL connection before streaming `yazl` + lazy `BlobStore.getStream()` (skipping uncached PDFs into `00-README.txt`); migrate to async export only if p95 export exceeds 20 s. |
| **Late statement import into already-locked period** | Inserting unmatched lines with `txn_date` inside a `locked` period would permanently block future closes. | Statement import acquires `FOR SHARE` on covered `ledger.fiscal_periods` and rejects non-duplicate rows inside `locked` periods (`422`). |

---

## Alternatives Considered

### Alternative 1: Keep Phase 1 Plugin Tables and Runtime Components (`ops.module_records`, `/api/v1/m/:moduleId/*`, `ModuleRegistry`)

*   **Pros:** Retains unused extension hooks (`ExternalConnector`, `Tier1UiSchema`, `Tier2HtmlJsPage`, per-org module toggle graph) without rewriting callers if third-party plugins are added later.
*   **Cons:** Zero external plugin authors exist; `ops.module_records` has zero production callers; `/api/v1/m/:moduleId/*` forwards unstripped paths; `ModuleRegistry.startInvalidationListener` (`LISTEN/NOTIFY`) pins 1 pooled PostgreSQL connection per process with no reconnect handler; adds ~1,200 lines of unused plugin code.
*   **Why Not Chosen:** With `0` live corporate transactions and greenfield reset permitted, replacing `ModuleRegistry` with a static `LocalizationPackRegistry` preserves Goal G7 (`@zeroerp/pack-th` isolation and future `@zeroerp/pack-global` pluggability) while removing the `LISTEN/NOTIFY` connection leak and unused plugin tables.

### Alternative 2: Forward-Only Migration (`0006`) Instead of Greenfield Baseline Squash (`0001`–`0004`)

*   **Pros:** Preserves existing SHA-256 checksums on `0001`–`0005` in `public._migrations`, allowing existing local Docker dev databases to migrate in place without wiping volumes.
*   **Cons:** Retains superseded table DDL (`sys.org_modules`, `ops.module_records`) and replaced MCP policies (`0005`) permanently inside the initial migration history before production data exists.
*   **Why Not Chosen:** With zero live transactions, squashing into `0001`–`0004` starts live operations on a minimal schema baseline with zero superseded table history.

### Alternative 3: Ship `.xlsx`, OFX (v1 SGML / v2 XML), and ISO 20022 `camt.053` Statement Parsers in Phase 2.1

*   **Pros:** Supports spreadsheet workbooks and XML/SGML bank feeds out of the box if a bank portal does not offer CSV.
*   **Cons:** Both built-in presets (`wise_csv`, `stripe_balance_csv`) are CSV and Open Question 1 confirms no corporate Thai bank `.xlsx` sample exists yet. Pulling `exceljs` into `packages/core` plus building a custom inflated-byte ZIP pre-validator (and XML/SGML parsers with XXE surface) adds heavy dependencies and security risk before any non-CSV portal requirement is confirmed.
*   **Why Not Chosen:** Shipping an RFC 4180 CSV parser with Wise and Stripe presets plus a saved Generic Custom Column Mapper keeps `packages/core` free of parser dependencies while keeping `parseStatementRows` extensible if `.xlsx` is needed later.

### Alternative 4: Route All Bank Statement Rows Through `sys.drafts` (`core.payment`)

*   **Pros:** Reuses the existing `/inbox` draft review queue without introducing dedicated statement tables.
*   **Cons:** Produces duplicate drafts alongside Telegram-captured slips; cannot reconcile an already-posted `ledger.journal_lines` cash row without posting a duplicate journal entry; cannot represent 1-to-N payouts or verify statement closing balances.
*   **Why Not Chosen:** Dedicated immutable `ops.bank_statement_lines` and N:M `ops.bank_reconciliation_links` separate imported bank statements from draft staging, reserving `core.payment` drafts for chat payment slips and MCP.

### Alternative 5: Piggyback `1119 PAYOUT_CLEARING` Lot Ownership onto `ops.bank_reconciliation_links` (or Pool Cash in `1110`)

*   **Pros:** Storing `clears_journal_line_id` on `ops.bank_reconciliation_links` avoids one narrow table; pooling cash in `1110` avoids `ops.bank_accounts`.
*   **Cons:** Pooling cash in `1110` cannot verify per-account native-currency `0.00` variance. Piggybacking `clears_journal_line_id` onto mutable `ops.bank_reconciliation_links` couples immutable accounting lot clearance to mutable CSV matching: unreconciling a mis-linked statement row drops the unique guard and reopens an already-cleared `1119` lot for double clearance, while pre-statement clearances remain unguarded.
*   **Why Not Chosen:** Dedicated `ops.bank_*` tables plus a narrow `ops.clearing_lot_links` table (managed solely by `postBankTransaction()` and `reverseBankTransaction()`) cleanly separate statement matching from accounting lot lifecycle.

### Alternative 6: Grant `zeroerp_worker_ro_draft` (or Retain `zeroerp_mcp_ro_draft`) Write Access to `ledger.fx_rates`

*   **Pros:** Lets `worker.ts` write daily BOT rates via `pg-boss` cron or lets MCP agents write shared rates directly.
*   **Cons:** Breaks ZeroERP's 5-role privilege isolation (`zeroerp_worker_ro_draft` parses untrusted external PDFs/images and `zeroerp_mcp_ro_draft` executes prompt-driven agent calls; write access on `ledger.fx_rates` enables FX poisoning of subsequent human approvals).
*   **Why Not Chosen:** Running lazy BOT FX caching under `zeroerp_app` inside `FxResolverService` keeps both `zeroerp_worker_ro_draft` and `zeroerp_mcp_ro_draft` read-only (`SELECT` only) on `ledger.fx_rates`.

### Alternative 7: Always-On Daily BOT FX Cron + Global Non-RLS `sys.market_fx_rates` Table

*   **Pros:** Decouples market rates from per-entity `ledger.fx_rates` and pre-warms rates before any user posts a foreign-currency entry.
*   **Cons:** Introduces an extra non-RLS table, background polling across unused currencies during 0-transaction weeks, and extra operational monitoring.
*   **Why Not Chosen:** Lazy calendar-month pull-through caching inside `FxResolverService` under `zeroerp_app` (sharing parsed BOT JSON in memory across entities and warmed on `GET /fx-rates/quote`) requires zero new tables or DB roles and pairs with `POST /api/v1/ledger/fx-rates/import-csv` for offline uploads.

### Alternative 8: Scrape `bot.or.th` HTML Pages Instead of Official BOT v2 REST API / CSV

*   **Pros:** Avoids registering a free API key at [portal.api.bot.or.th](https://portal.api.bot.or.th).
*   **Cons:** Public web pages rely on dynamic rendering and suffer parsing failures when HTML markup changes.
*   **Why Not Chosen:** BOT provides an official free-tier v2 REST API (`DAILY_AVG_EXG_RATE/`) alongside CSV import (`POST /api/v1/ledger/fx-rates/import-csv`) and `ZEROERP_BOT_FX_MODE=mock` for zero-credential local startup.

### Alternative 9: Persisted Close-Checklist Workflow Tables (`close_checklists` / `close_steps`)

*   **Pros:** Allows custom manual checklist items and per-step sign-off timestamps stored in dedicated tables.
*   **Cons:** Manual checkboxes drift out of sync with live ledger state (for example, staying checked after a reversal or new statement upload).
*   **Why Not Chosen:** Deriving Close Readiness Checks dynamically from live database queries ensures every summary read reflects current database state, while `periodSnapshotToken` verification under `FOR UPDATE` prevents locking against a stale snapshot.

### Alternative 10: Auto-Lock Periods at Month-End (Skipping `soft_closed`) or Allow Reopening `locked` Periods

*   **Pros:** Simpler 2-state period model (`open` / `locked`) or looser post-lock edits.
*   **Cons:** Thai statutory filings (`ภ.พ. 30` / `ภ.ง.ด. 3/53`) and delayed vendor Tax Invoices occur 7–23 days after month-end, so auto-locking on the 1st breaks CPA review workflows. Reopening `locked` periods breaks DB-enforced historical immutability.
*   **Why Not Chosen:** Keeping `soft_closed` ("Ready for CPA Review") reversible while enforcing permanent `locked` periods via PostgreSQL triggers (using "Edit & Correct" prior-period amendments `ยื่นเพิ่มเติม` for post-lock fixes) satisfies both Thai filing timelines and audit integrity.

### Alternative 11: Async `ops.cpa_pack_exports` Queue & `BlobStore.putFile()` Redesign for Monthly CPA Pack

*   **Pros:** Offloads ZIP generation to `worker.ts` and persists an export history table.
*   **Cons:** Requires redesigning `BlobStore.put(Uint8Array)`, bypassing `ops.attachments`'s `15 MB` cap, and adding an RLS table, `pg-boss` queue, 3 endpoints, polling UI, and worker column grant for HotCode's 50–500 tx/month (~1–5 MB, estimated `< 2 s`) ZIP exports.
*   **Why Not Chosen:** Synchronous 3-phase streaming `GET /api/v1/reports/cpa-pack?periodId=<uuid>` via `yazl` and existing `BlobStore.getStream()` stays within the `512 MB` memory ceiling with zero new tables, queues, or worker privilege expansion.

---

## Detailed Implementation Plan

Work executes in milestone order (`2.0 → 2.1 → 2.2 → 2.3`). Every touched production, configuration, and test file is enumerated below; no production file outside this allowlist may be altered without updating this plan.

### Milestone 2.0 — Greenfield Baseline, Plugin Prune & Phase 1 Defect Closure

#### Files to Delete
*   `packages/db/migrations/0005_soft_delete_and_mcp_master_data.sql` — Fold MCP soft-reject trigger and entity-scoped grants into `0002`–`0004`.
*   `packages/core/src/module-records.service.ts` — Remove `ops.module_records` storage service.
*   `packages/core/src/modules/builtin-modules.ts` — Remove `ZeroErpModule` / `CORE_BUILTIN_MODULES` definitions.
*   `packages/runtime/src/module-registry.ts` — Replace dependency-graph engine and `LISTEN/NOTIFY` listener with `packages/runtime/src/pack-registry.ts`.
*   `packages/runtime/test/module-registry.test.ts` — Remove tests replaced by `packages/runtime/test/pack-registry.test.ts`.
*   `apps/api/src/routes/modules.ts` — Remove `/api/v1/modules` org-toggle routes.

#### Files to Create
*   `packages/runtime/src/pack-registry.ts` — Static `LocalizationPackRegistry` (`Map<string, LocalizationPack>`, `packApiVersion: 1`, `get(id)`, `list()`).
*   `packages/runtime/test/pack-registry.test.ts` — Unit tests for `LocalizationPackRegistry`.
*   `apps/api/src/logger.ts` — Shared PII-redacting Pino logger (extracted from `apps/api/src/app.ts`) plus 13-digit Thai ID regex scrubber, used by `app.ts`, `index.ts`, and `worker.ts`.

#### Files to Modify
*   `packages/contracts/src/module.ts`, `packages/contracts/src/localization.ts`, `packages/contracts/src/ports.ts`, `packages/contracts/src/drafts.ts`, `packages/contracts/src/server.ts`, `packages/contracts/src/primitives.ts`, `packages/contracts/src/events.ts`:
    *   Prune `ZeroErpModule`, `ModuleServiceContext`, `ModuleRouteContext`, `ModuleDraftContext`, `ModuleRecordSchema`, `Tier1UiSchema`, and `Tier2HtmlJsPage` from `module.ts` (retaining `McpToolDefinition` and `McpToolRegistrationContext`); remove `ExternalConnector`, `ConnectorSyncContext`, `ExternalEventBatch`, `EInvoiceSerializerPort`, and `DocumentSignerPort` from `localization.ts`; remove `ModuleStoragePort`, `ModuleRecord`, `McpGatewayPort.listModules`, and `McpGatewayPort.recordFxRate` from `ports.ts`; remove `"module_disabled"` from `DraftStatusSchema` (`drafts.ts`).
    *   Promote `id`, `version`, `packageName?`, `partyExtensionSchema?`, `documentExtensionSchema?`, and `registerMcpTools?` onto `LocalizationPack`, and add optional hooks `statementPresets`, `whtMatchRates`, `resolveDefaultFxRateType`, and `computeTaxReminders` (`localization.ts`); extend `FxRateProviderPort` (`ports.ts`) with `parseCentralBankRatesJson?` and `per100Currencies?`, and extend `OpenDocumentMatchPort` (`ports.ts`) with `docType`, `contactId`, `subtotalTx`, and `impliedWhtTx`.
    *   Add `PAYOUT_CLEARING` to `SystemAccountRoleSchema` (`primitives.ts`).
    *   Add `BankTransactionPosted` (`BankTransactionPostedPayloadSchema` with `bankFeeTx`, `clearedOriginalCurrency`, `clearedOriginalTxAmount`, `clearedOriginalBaseAmount`) to `events.ts`; add `fxRateDate`/`fxRateSource` to `CommercialDocumentEventPayloadSchema` and `settlementFxDate`/`settlementFxSource` to `SettlementPostedPayloadSchema`.
    *   Add `STALE_FX_RATE`, `CLOSE_GATE_FAILED`, `PERIOD_CONCURRENT_POSTING`, `RECONCILIATION_LOCKED`, `RECONCILIATION_ACCOUNT_MISMATCH`, `RECONCILIATION_OVERALLOCATED`, `RECONCILIATION_IMMUTABLE`, `BANK_GL_CURRENCY_MISMATCH`, and `FX_MANUAL_OVERRIDE_PROTECTED` to `LedgerErrorCodeSchema`.
*   `packages/db/migrations/0002_sys_schema.sql` — Remove `sys.org_modules` and `sys.drafts.status = 'module_disabled'`; fold `0005` MCP draft guard and restrictive entity policies into `0002`.
*   `packages/db/migrations/0003_ledger_schema.sql` — Add nullable `locked_currency CHAR(3)` on `ledger.accounts` and currency guard inside `ledger.before_insert_journal_line()`; add `UNIQUE (entity_id, id)` on `ledger.journal_lines` and `ledger.fiscal_periods`; add `idx_ledger_lines_entity_acct_ccy`; add `ledger.guard_fx_manual_override()` trigger; keep `ledger.fx_rates` `SELECT` only for `zeroerp_mcp_ro_draft`; loop `p_mcp_entity` (`AS RESTRICTIVE FOR ALL ... USING (...) WITH CHECK (...)`) over all `ledger.*` tables.
*   `packages/db/migrations/0004_ops_schema.sql` — Remove `ops.module_records` and its `GRANT DELETE`; add `open_balance_base`, `fx_rate_date`, `fx_rate_source`, and `idx_ops_docs_entity_status_due` on `ops.commercial_documents`; add `status`, `reversal_journal_entry_id`, `settlement_fx_date`, `settlement_fx_source` on `ops.payments`; add `booked_functional_ccy` on `ops.payment_allocations`; add `ops.bank_accounts`, `ops.bank_statement_imports`, `ops.bank_statement_lines`, `ops.bank_reconciliation_links` (+ `ops.guard_bank_reconciliation_link()` trigger), and `ops.clearing_lot_links`; loop `p_mcp_entity` (`AS RESTRICTIVE FOR ALL ... USING (...) WITH CHECK (...)`) over all entity-scoped `ops.*` tables; apply 5-role grants.
*   `packages/db/src/generated/db.d.ts` — Regenerate via `bun run db:codegen` after wiping and migrating.
*   `packages/db/src/seed.ts` — Remove `sys.org_modules` inserts only (preserving `db-only-contracts`).
*   `packages/pack-th/src/coa.ts`, `packages/pack-th/src/index.ts`, `packages/pack-th/src/posting-rules.ts`:
    *   Add `1119 Cash in Transit` (`PAYOUT_CLEARING`) to `coa.ts`.
    *   Remove `ZeroErpModule` fields from `pack-th/src/index.ts`; wire `whtMatchRates` and `resolveDefaultFxRateType`.
    *   Propagate `fxRateDate`/`fxRateSource` and `settlementFxDate`/`settlementFxSource` in `posting-rules.ts`.
*   `packages/core/src/index.ts`, `packages/core/src/documents.service.ts`, `packages/core/src/settlements.service.ts`:
    *   Remove `ModuleRecordsService` and `CORE_BUILTIN_MODULES` exports from `core/src/index.ts`.
    *   Persist `due_date`, `open_balance_base`, `fx_rate_date`, and `fx_rate_source` in `documents.service.ts`; reset `open_balance_base: "0"` in `markSupersededOrVoided()` and reject void/supersede when `open_balance_tx <> grand_total_tx`.
    *   Clamp final-tranche `bookedFunctionalCcy` to remaining `open_balance_base`, persist `booked_functional_ccy` on `ops.payment_allocations`, and persist `settlement_fx_date`/`settlement_fx_source` in `settlements.service.ts`.
*   `packages/ledger/src/index.ts`, `packages/ledger/src/accounts.service.ts`, `packages/ledger/src/posting.service.ts` — Remove `coreLedgerModule` export; accept optional `lockedCurrency` in `AccountService.createAccount()`; add new PostgreSQL trigger exception tags to `PG_TAG_MAP` (mapping `P0001` tags to `LedgerErrorCode`) and return created line IDs per account from `LedgerPostingService.postEntry()`.
*   `packages/runtime/package.json` and `bun.lock` — Remove `semver` and `@types/semver`.
*   `packages/runtime/src/index.ts`, `packages/runtime/src/posting.orchestrator.ts`, `packages/runtime/src/integrity-watchdog.service.ts`, `packages/runtime/src/mcp-gateway.ts`, `packages/mcp/src/tools.ts`:
    *   Replace `ModuleRegistry` with `LocalizationPackRegistry`; update `createZeroErpRuntime()` to accept `packs: readonly LocalizationPack[]`; extract shared pre-VAT WHT matcher and return extended candidate fields in `openDocumentMatcher`.
    *   Extract `postSettlement()` into `PostingOrchestrator`; populate `due_date`, `fxRateDate`, and `fxRateSource` (including in `editAndCorrectDocument()` replacement event and document creation); use `pack.resolveDefaultFxRateType()`.
    *   Fix `IntegrityWatchdogService` (`YYYYMM`/`YYYY` `period_key` + `branch_code` + `cd.doc_type <> 'bill'`, `open_balance_base` AR/AP parity, out-of-TX bounded-concurrency `BlobStore` check with `{ checkBlobs?, periodDateRange? }`, continuous structural invariants only).
    *   Remove `listModules` and `recordFxRate` from `mcp-gateway.ts` and `packages/mcp/src/tools.ts`.
*   `apps/api/src/index.ts`, `apps/api/src/app.ts`, `apps/api/src/worker.ts`, `apps/api/src/services/worker-handlers.ts`, `apps/api/src/services/statutory-pdf.service.ts`:
    *   Remove `startInvalidationListener`, `/api/v1/modules`, and `/api/v1/m/:moduleId/*`; migrate `createZeroErpRuntime({ modules })` to `packs:` and `runtime.moduleRegistry` callers to `runtime.packRegistry` across all five files; import shared logger from `apps/api/src/logger.ts`.
    *   Refactor `apps/api/src/app.ts` to default-protect `/api/v1/*` with `requireAuth` and `csrfOriginGuard` minus the explicit public allowlist, and register `GET /api/v1/health/ready` via `app.openapi(createRoute(...))`.
*   `apps/api/src/routes/entities.ts`, `apps/api/src/routes/documents.ts`, `apps/api/src/routes/settlements.ts`, `apps/api/src/routes/reports.ts`, `apps/cli/src/index.ts`, `scripts/generate-cpa-review-pack.ts`:
    *   Migrate `runtime.moduleRegistry` callers in `entities.ts`, `documents.ts`, and `reports.ts` to `runtime.packRegistry`; expose `activePackVersion` on `GET /api/v1/entities`.
    *   Update `CreditNotePosted` event construction, parent `open_balance_tx`/`open_balance_base` decrement, and `createPostedDocument` FX metadata in `apps/api/src/routes/documents.ts`.
    *   Replace inline settlement logic in `apps/api/src/routes/settlements.ts` with OpenAPI route registration delegating to `orchestrator.postSettlement()`; refactor `if (!runtime) return app;` in `settlements.ts` and `reports.ts` and register `GET /api/v1/reports/integrity` via `app.openapi(createRoute(...))`.
    *   Update `runLedgerVerify` and `zeroerp mcp` stdio (`packs:` + pack MCP tools) in `apps/cli/src/index.ts`; update event literals in `scripts/generate-cpa-review-pack.ts` for new FX fields while keeping it DB-less.
*   `apps/app/src/routes/settings/+page.svelte` and `apps/app/src/lib/i18n/{en,th}.ts` — Remove `/api/v1/modules` calls and the module-toggle tab, change default `<Tabs.Root value="modules">` to `"entities"`, render read-only active Localization Pack metadata from `/api/v1/entities`, and remove `settings.modules*` i18n keys.
*   **Existing tests updated for Milestone 2.0:** `packages/contracts/test/contracts.test.ts` (22 roles, 12 events), `packages/db/test/rls-and-immutability.test.ts`, `packages/core/test/settlements-and-sequences.test.ts` (remove `ModuleRecordsService` / `ops.module_records` tests, add FX metadata fields), `packages/pack-th/test/pack-th-unit.test.ts` (`26` CoA accounts + `SettlementPosted` FX fields), `tests/conformance/pack-minimal.stub.ts` (remove `ZeroErpModule` fields, add `PAYOUT_CLEARING`), `tests/conformance/dual-pack-conformance.test.ts`, `packages/mcp/test/mcp-security.test.ts`, `packages/runtime/test/posting-orchestrator.test.ts`, `apps/api/test/api-e2e.test.ts`, `apps/api/test/worker-handlers.test.ts`.

---

### Milestone 2.1 — Bank Accounts, CSV Statement Reconciliation & `core.payment` Approval

#### Files to Delete
*   `apps/api/src/routes/imports.ts` — Remove Phase 1 3-TX CSV-to-drafts endpoint.

#### Files to Create
*   `packages/core/src/statement-parser.ts` — Country-agnostic RFC 4180 CSV parser (zero external parser deps) with Wise/Stripe presets, saved custom mapper support, encoding/date-era normalization, caps, and canonical `line_fingerprint`.
*   `packages/core/src/bank-accounts.service.ts` — `Layer 2` `ops.*`-only persistence helpers for `ops.bank_accounts`, `ops.bank_statement_imports`, `ops.bank_statement_lines`, `ops.bank_reconciliation_links`, and `ops.clearing_lot_links`.
*   `packages/runtime/src/bank-reconciliation.service.ts` — `Layer 3` cross-schema orchestration (`11101`+ leaf GL creation with `locked_currency`, `opening_balance` JE, atomic import preview/commit/rollback with `FOR SHARE` locked-period guard, Tier 1–4 match proposals, N:M linking with ascending UUID pre-lock, unreconciling, and period-bounded bank-to-book variance).
*   `packages/core/test/statement-parser.test.ts` — Unit tests for CSV statement parsing, encoding, Buddhist Era dates, and fingerprinting.
*   `packages/runtime/test/bank-reconciliation.test.ts` — Integration tests for import rollback, trigger guards, 1-to-N settlement matching, `ops.clearing_lot_links` transit clearing, and reversals.
*   `apps/api/src/routes/bank-accounts.ts` — OpenAPI-registered router factories (`createBankAccountRoutes`, `createBankImportRoutes`, `createBankReconciliationLinkRoutes`, `createBankTransactionRoutes`).
*   `apps/app/src/routes/reconciliation/+page.svelte` — Bank Accounts and Statement Reconciliation UI (account setup, CSV preview with preset/custom mapper, match proposals, Link/Settle/Book Bank Entry/Ignore actions, batch rollback, and `0.00` variance status bar).
*   `apps/app/test/reconciliation.test.ts` — Frontend Vitest tests for CSV preview, column mapping, and variance status display.

#### Files to Modify
*   `packages/core/src/index.ts` and `packages/core/src/external-events.service.ts` — Export `statement-parser.ts` and `bank-accounts.service.ts`; remove `parsePayoutCsv` and dead `hasPossibleDuplicatePayment()` from `external-events.service.ts`.
*   `packages/contracts/src/ports.ts`, `packages/runtime/src/mcp-gateway.ts`, `packages/mcp/src/tools.ts`, `packages/mcp/test/mcp-security.test.ts` — Add read-only `listBankAccounts` and `getReconciliationStatus` to `McpGatewayPort` and MCP tools.
*   `packages/pack-th/src/posting-rules.ts` and `packages/pack-th/src/index.ts` — Add `BankTransactionPosted` posting rule (fee split + multi-currency `1119` realized FX clearance) and register `wise_csv` / `stripe_balance_csv` presets on `thaiLocalizationPack`.
*   `packages/runtime/src/index.ts` and `packages/runtime/src/posting.orchestrator.ts` — Wire `BankReconciliationService`; add `postBankTransaction()`, `reversePayment()`, and `reverseBankTransaction()` (blocking reversal of cleared `ops.clearing_lot_links` lots and `soft_closed` periods); route `kind === "core.payment"` in `approveAndPostDraft()` to `postSettlement()` returning `{ journalEntryId, paymentId }`.
*   `apps/api/src/services/worker-handlers.ts` — Stage `moduleId: "core.settlements"`, `kind: "core.payment"` on unique high-confidence open-bill OCR matches.
*   `apps/api/src/app.ts`, `apps/api/src/routes/drafts.ts`, `apps/api/src/routes/settlements.ts` — Remove `/api/v1/imports`; mount the four routers from `bank-accounts.ts`; add OpenAPI `POST /api/v1/settlements/:id/reverse`; add per-`kind` partial Zod validation on `PATCH /api/v1/drafts/:id` and update `ApproveResponseSchema`.
*   `apps/app/src/routes/inbox/+page.svelte` — Remove Phase 1 "Import CSV" dialog calling `/api/v1/imports/csv`; handle `paymentId` on `core.payment` approval toast.
*   `apps/app/src/routes/settlements/+page.svelte` — Populate Cash/Bank dropdown from `GET /api/v1/bank-accounts` and add Reverse Payment action.
*   `apps/app/src/routes/drafts/[id]/+page.svelte` — Add editing controls for contact, account/bank account, due date, currency, FX rate, description, and allocations.
*   `apps/app/src/lib/components/NewDocumentDialog.svelte` and `apps/app/src/lib/api/documents.ts` — Add `dueDate` field to `NewDocumentDialog.svelte` and `NewDocumentSubmitInput`.
*   `apps/app/src/lib/components/AppSidebar.svelte`, `apps/app/src/routes/+layout.svelte`, `apps/app/src/lib/api/client.ts`, `apps/app/src/lib/i18n/{en,th}.ts` — Add `/` and `/reconciliation` navigation and breadcrumbs; update brand logo link to `/`; accept `status = 422` on `StructuredLedgerApiError` constructor and parse HTTP `409` after `DRAFT_VERSION_CONFLICT`; add EN/TH strings.
*   `scripts/check-financial-math.ts` — Add `packages/core/src/statement-parser.ts` (annotating non-monetary date/counter arithmetic with `// financial-math-ok`), `packages/runtime/src/bank-reconciliation.service.ts`, and `packages/pack-th/src/bot-fx.ts`.
*   `docs/runbooks/phase1_g1_g6_launch.md` and `apps/api/test/api-e2e.test.ts` — Replace Phase 1 `/api/v1/imports/csv` references with `/api/v1/bank-accounts/:id/imports`.

---

### Milestone 2.2 — Lazy Pull-Through BOT FX Cache & Thai Revenue Code §9 Parity

#### Files to Create
*   `packages/runtime/src/fx-resolver.service.ts` — `Layer 3` pre-TX FX resolution service (short separate RLS transactions bracketing injected HTTP fetch, `<= 31`-day calendar-month `YYYY-MM` window + prior-month fallback on days 1–7, shared parsed-payload cache with closed-month lifetime / 30-min current-month TTL, per-`(entityId, YYYY-MM)` hydration tracking, 60s outage cooldown, Mon–Fri `lagWeekdays` thresholds).
*   `apps/api/src/services/bot-fx-client.ts` — HTTPS client for BOT v2 `DAILY_AVG_EXG_RATE/` (`gateway.api.bot.or.th` allowlist, `Authorization` + `accept: application/json`, `2,500 ms` timeout, `<= 1 MB` cap, single-flight deduplication, `live|mock|disabled` modes).
*   `packages/runtime/test/bot-fx-cache.test.ts` — Unit and integration tests for BOT v2 lazy caching, Thai Revenue Code §9 rate selection, 100-unit normalization, manual override protection, and staleness thresholds.

#### Files to Modify
*   `packages/pack-th/src/bot-fx.ts` — Implement pure `parseCentralBankRatesJson(payload)` and 100-unit normalization (`JPY`, `IDR`, `KRW`, `VND` divided by `100` via `Decimal`) in both CSV and JSON parsers with no network imports.
*   `packages/ledger/src/fx.service.ts` — Keep `DbTx`-only; enforce `WHERE ledger.fx_rates.source <> 'manual_override'` on automated/CSV `ON CONFLICT DO UPDATE` (unless `allowOverrideManual = true`) and return `{ imported, skippedManualOverrides }` from `importFromProviderCsv()`.
*   `packages/runtime/src/index.ts`, `packages/runtime/src/posting.orchestrator.ts`, `packages/runtime/src/bank-reconciliation.service.ts` — Wire `FxResolverService` (accepting injected FX transport) into `PostingOrchestrator.approveAndPostDraft()`, `postSettlement()`, `postBankTransaction()`, and non-zero foreign-currency bank account opening balances.
*   `apps/api/src/index.ts` and `apps/api/src/routes/ledger.ts` — Inject `BotFxClient` in `apps/api/src/index.ts`; refactor `if (!runtime) return app;` in `routes/ledger.ts` and register OpenAPI routes `GET /api/v1/ledger/fx-rates/quote` (bounded date/currency + per-org rate limit) and `POST /api/v1/ledger/fx-rates/import-csv`.
*   `apps/app/src/routes/ledger/+page.svelte`, `apps/app/src/lib/components/LedgerAdminDialogs.svelte`, `apps/app/src/lib/components/NewDocumentDialog.svelte`, `apps/app/src/lib/i18n/{en,th}.ts`, `apps/app/test/manual-entry.test.ts`:
    *   Update `LedgerAdminDialogs.svelte` default `fxSource` from `"manual"` to `"manual_override"` (covered by Vitest in `apps/app/test/manual-entry.test.ts`).
    *   Relax `NewDocumentDialog.svelte` FX regex from 6 to 10 fractional digits (supporting normalized `JPY`/`IDR`/`KRW`/`VND` rates) and display auto-quoted FX + staleness badges.
    *   Add BOT CSV import control on `/ledger` and add EN/TH FX badges/error messages.
*   `.env.example` and `docker-compose.yml` — Document `ZEROERP_BOT_FX_MODE` and `ZEROERP_BOT_API_KEY`.

---

### Milestone 2.3 — Stateless Close Cockpit (`/`), Concurrency-Safe Lock & 3-Phase Streaming CPA Pack

#### Files to Create
*   `packages/runtime/src/close-cockpit.service.ts` — Stateless dashboard summary aggregator (`getDashboardSummary(orgId, entityId, periodId?)`).
*   `packages/runtime/src/cpa-pack.service.ts` — 3-phase streaming CPA Review Pack ZIP builder (`REPEATABLE READ` query → release DB → pre-flight PDF check → stream UTF-8 BOM CSVs + dynamic `pack.statutoryReports` `.xlsx` + Watchdog JSON + lazy `Readable.fromWeb(await blobStore.getStream(...))` PDFs into `yazl`, process RSS `<= 512 MB`).
*   `apps/api/src/routes/dashboard.ts` — OpenAPI-registered `GET /api/v1/dashboard/summary`.
*   `apps/app/test/close-cockpit.test.ts` — Vitest UI tests for Day-0 setup, Nil-Month close, Non-VAT `ภ.พ. 36` reminders, and `soft_closed → locked` gates.
*   `tests/conformance/phase2-close-benchmark.test.ts` — Automated 50-transaction / 3-account monthly close integration benchmark.

#### Files to Modify
*   `packages/runtime/package.json` and `bun.lock` — Add `yazl` and `@types/yazl` (no `exceljs` in `packages/runtime`).
*   `packages/pack-th/src/index.ts`, `packages/pack-th/src/reports.ts`, `packages/runtime/src/index.ts`, `tests/conformance/pack-minimal.stub.ts`:
    *   Implement `computeTaxReminders()` on `thaiLocalizationPack` (and stub on `pack-minimal.stub.ts`).
    *   In `packages/pack-th/src/reports.ts`, add `pnd54`, fix `tax_borne_by_code` and `pp36` FX fields, and add CSV formula-injection neutralization to `csvCell` (exempting signed numeric strings).
    *   Exclude `ops.payments.status = 'reversed'` in `createTaxSnapshotPort` (`packages/runtime/src/index.ts`), and wire `CloseCockpitService` and `CpaPackService`.
*   `packages/ledger/src/periods.service.ts` — Add `computePeriodSnapshotToken(tx, entityId, startDate, endDate)` returning O(1) `"${count}:${maxId}"`; enforce `FOR UPDATE` on both `open → soft_closed` and `soft_closed → locked` inside `transitionStatus()`, verifying `expectedPeriodSnapshotToken` on lock (`PERIOD_CONCURRENT_POSTING`).
*   `apps/api/src/app.ts`, `apps/api/src/routes/ledger.ts`, `apps/api/src/routes/reports.ts`:
    *   Mount `/api/v1/dashboard`.
    *   Return `periodSnapshotToken` on `GET /api/v1/ledger/periods`; register OpenAPI `POST /api/v1/ledger/periods/:id/status` running out-of-TX period blob checks before `FOR UPDATE` close gates (`422 CLOSE_GATE_FAILED`, `409 PERIOD_CONCURRENT_POSTING`).
    *   Register OpenAPI synchronous streaming `GET /api/v1/reports/cpa-pack?periodId=<uuid>` in `routes/reports.ts`.
*   `apps/app/src/routes/+page.svelte`, `apps/app/src/routes/login/+page.svelte`, `apps/app/src/routes/ledger/+page.svelte`, `apps/app/src/routes/reports/+page.svelte`, `apps/app/src/lib/i18n/{en,th}.ts`:
    *   Replace `/inbox` redirect on `/` with the Close Cockpit UI (including advisory `lastBackupVerifiedAt` banner); change post-login `goto("/inbox")` in `login/+page.svelte` to `goto("/")`.
    *   Update `ledger/+page.svelte` period controls to require `soft_closed` + `periodSnapshotToken` before `locked`.
    *   Add streaming CPA Review Pack download and Watchdog status card on `/reports`, with EN/TH translations.
*   `apps/cli/src/index.ts`, `apps/cli/test/cli.test.ts`, `scripts/g1-live-check.ts` — Update `zeroerp backup verify [--file <path>]` (`(rolbypassrls OR rolsuper)` check, row-count parity for `journal_entries`, `commercial_documents`, and `bank_statement_lines`, Watchdog + `.blobs` check, per-org `sys.audit_log` `backup.verified` insert); update `cli.test.ts` and `g1-live-check.ts` assertions.
*   `apps/api/openapi.json` and `apps/app/src/lib/api/schema.d.ts` — Regenerate via `bun run openapi:generate`.

---

## Verification Plan

Each milestone must pass its own gate (plus all prior gates) before advancing, and the full suite runs at Phase 2 completion:

### Milestone 2.0 Gate (`bun run db:migrate && bun run db:codegen && bun run test:db && bun run test && bun run lint && bun run lint:deps && bun run typecheck && bun run build && bun run test:app`)
*   **Greenfield Schema & RLS (`rls-and-immutability.test.ts`):** Migrations `0001`–`0004` apply to an empty PostgreSQL 19 database without creating `sys.org_modules` or `ops.module_records` tables. Fail-closed `FORCE RLS` returns 0 rows when `app.current_org_id` is unset, `p_mcp_entity` (`FOR ALL`) isolates reads and writes per entity, and both `zeroerp_worker_ro_draft` and `zeroerp_mcp_ro_draft` receive permission denied on `INSERT`/`UPDATE` to `ledger.fx_rates`, `ledger.journal_entries`, and `ledger.journal_lines`.
*   **Pack Registry & Dual-Pack Conformance (`pack-registry.test.ts`, `dual-pack-conformance.test.ts`):** `bun run lint:deps` enforces zero `@zeroerp/pack-*` imports in `packages/core` or `packages/ledger`, and `dual-pack-conformance.test.ts` confirms country-agnostic execution with `pack-minimal` alongside `@zeroerp/pack-th`.
*   **Defect Closures (`posting-orchestrator.test.ts`, `api-e2e.test.ts`):** `postSettlement()` enforces per-allocation WHT, cash conservation, final-tranche `open_balance_base` clamping, and `ops.domain_events` emission. `IntegrityWatchdogService` passes Month-1 and Month-2 checks using `'YYYYMM'`/`'YYYY'` `period_key` + `branch_code` while excluding inbound vendor tax invoices (`attachVendorTaxInvoice()`). `openDocumentMatcher` matches pre-VAT 3% WHT, and `GET /api/v1/health/ready` returns `200` `degraded` on failed jobs and `503` when DB is unreachable.

### Milestone 2.1 Gate (adds `statement-parser.test.ts`, `bank-reconciliation.test.ts`, `reconciliation.test.ts`)
*   **Statement Parser (`statement-parser.test.ts`):** Quoted commas, Windows-874 Thai bytes, UTF-8 BOM, Buddhist Era dates (`DD/MM/2569`), split Debit/Credit, parentheses negatives, Wise/Stripe presets, saved custom mapper, 10 MB / 10,000-row caps, and canonical duplicate fingerprinting.
*   **Reconciliation, Clearing Lots & Reversals (`bank-reconciliation.test.ts`, `rls-and-immutability.test.ts`):** Atomic import rollback and blocked rollback once linked; `422` rejection on locked-period imports and row parse errors; `ops.guard_bank_reconciliation_link()` rejects cross-account and cross-currency links, concurrent over-allocation, active-link mutation, and `soft_closed`/`locked` unreconcile while permitting cross-month clearing; `ledger.accounts.locked_currency` blocks wrong-currency manual journals under `zeroerp_ledger_writer`; 1-to-N settlement matching; cross-month `11102 Wise USD → 1119 PAYOUT_CLEARING → 11101 KBank THB` lot clearance via `ops.clearing_lot_links` verifying `0.00` variance; `reversePayment()` and `reverseBankTransaction()` auto-unreconcile in `open` periods, preserve links in `locked` periods, reject `soft_closed` reversals, and block reversing cleared originating lots.
*   **`core.payment` & UI (`worker-handlers.test.ts`, `api-e2e.test.ts`, `reconciliation.test.ts`):** `handleOcrExtractJob()` stages `kind: "core.payment"` on unique high-confidence bill matches; human approval executes `postSettlement()`; `/drafts/[id]` edits all seven draft fields (`contactId`, `accountId`/`cashAccountId`, `docDate`, `dueDate`, `amount`, `currency`, `fxRate`, plus `description` and `allocations`).

### Milestone 2.2 Gate (adds `bot-fx-cache.test.ts` and `apps/app/test/manual-entry.test.ts` UI check)
*   **Lazy BOT FX Cache (`bot-fx-cache.test.ts`):** Calendar-month `YYYY-MM` fetch (`<= 31` days) to `DAILY_AVG_EXG_RATE/` with prior-month fallback on days 1–7, single-flight deduplication, closed-month lifetime vs. current-month 30-min TTL, multi-entity DB hydration, 60s outage cooldown (`bot_fetch_degraded`), Thai Revenue Code §9 `central_bank_buy` (AR) vs `central_bank_sell` (AP), 100-unit normalization (`JPY`, `IDR`, `KRW`, `VND`), conditional upsert + DB-trigger `manual_override` protection, immutable `fx_rate_date`/`fx_rate_source` persistence in `ops.*` and `ledger.journal_lines`, 3-weekday warn / 7-weekday `STALE_FX_RATE` block, CSV import, and zero-credential `mock` cold start.
*   **UI Manual Override (`apps/app/test/manual-entry.test.ts`):** Verifies `LedgerAdminDialogs.svelte` submits `source: "manual_override"` and `NewDocumentDialog.svelte` accepts 10-decimal normalized FX rates.

### Milestone 2.3 Gate (adds `close-cockpit.test.ts`, `phase2-close-benchmark.test.ts`, `openapi:generate`)
*   **Close Cockpit & Lock (`close-cockpit.test.ts`, `api-e2e.test.ts`):** Day-0 setup, Nil-Month close, Non-VAT `ภ.พ. 36` + WHT reminders, `422 CLOSE_GATE_FAILED`, `409 PERIOD_CONCURRENT_POSTING` on stale O(1) `periodSnapshotToken`, and advisory `lastBackupVerifiedAt` display.
*   **50-Transaction / 3-Account Benchmark (`phase2-close-benchmark.test.ts`):**
    *   Executes 50 transactions across KBank THB, Wise USD, and Stripe USD (including foreign SaaS Non-VAT `ภ.พ. 36` bills, WHT settlements, cross-month `1119` transit, and a Nil-Month close).
    *   Asserts `GET /api/v1/dashboard/summary` `< 300 ms` and `0.00` bank-to-book variance across all accounts.
    *   Verifies an extractable streaming CPA Review Pack ZIP containing `00-README.txt`, `01-trial-balance.csv`, `02-general-ledger.csv`, `03-pnl-balance-sheet.csv`, `04-bank-reconciliation.csv`, `05-statutory/{pp30,pp36,pnd3,pnd53,pnd54,amendments}.xlsx`, `07-watchdog-integrity.json`, and `08-tax-documents/*.pdf`, with CSV formula neutralization (exempting signed numeric strings) and `process.memoryUsage().rss <= 512 MB`.
    *   Verifies `zeroerp backup verify` (`(rolbypassrls OR rolsuper)` + row-count parity for `journal_entries`, `commercial_documents`, and `bank_statement_lines` + Trial Balance digests) and offline DB-less `bun run cpa:pack` Goal G6 compatibility.
*   **Contract & Purity Checks:** `bun run openapi:generate` emits all Phase 2 routes with zero git diff; `bun run lint` (Biome, `check-spa-purity.ts` — checking for forbidden SvelteKit server filenames, `check-financial-math.ts` — enforcing Decimal-only math), `bun run lint:deps` (blocking server imports from `apps/app` and enforcing layer DAG), `bun run typecheck`, `bun run build`, and `bun run test:app` all exit `0`.
*   **Manual Operator Acceptance Check:** Solo-founder UI walkthrough of the 50-transaction / 3-account fixture completing monthly CSV reconciliation, close readiness review, CPA pack download, and period lock in `< 15 minutes`.
