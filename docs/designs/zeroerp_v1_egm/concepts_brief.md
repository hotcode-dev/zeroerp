# ZeroERP Architecture, Module Boundaries & `SPEC.md` Outline

* **Author:** ntsd
* **Date:** 2026-12-04
* **Goldfish Review Status:** 6/6 completed (`egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`; dispatched directly in parallel because `egm-synthesizer` lacked nested subagent tools in this runtime).

---

## Overview

**ZeroERP** (`github.com/hotcode-dev/zeroerp`, npm scope `@zeroerp/*`, CLI `zeroerp`) is a 100% Apache 2.0 open-source, TypeScript/Bun ERP and immutable double-entry accounting backbone built by **HotCode Co., Ltd.** It targets two groups:

1. **Global solo founders, indie dev agencies, and lean startups** who use Stripe/Wise and want AI agents (via MCP and chat) to draft invoices, categorize receipts, and run back-office bookkeeping with minimal manual work.
2. **Thailand SMEs and CPAs** who need strict Thai statutory tax handling (non-VAT pre-incorporation mode, toggleable VAT 7% with service vs. goods tax-point rules, Withholding Tax certificates and monthly returns, bank-slip ingestion via Telegram/LINE, and CPA-ready exports).

The founder is currently pre-incorporation and non-VAT (planning to register HotCode Co., Ltd. in Thailand next year), starting from scratch with no legacy accounting data. Monetization stays strictly outside the Apache 2.0 codebase via **managed Cloud SaaS hosting** and **B2B AI-ERP implementation consulting** focused on cutting back-office human overhead. Non-financial company workflows (marketing, CRM, inventory) stay outside Core—handled either through external MCP servers or future plugins.

### Domain Glossary (Plain English)

| Term | Meaning & Mechanical Effect in ZeroERP |
| :--- | :--- |
| **`ภ.พ. 30` (P.P. 30)** | Thai monthly VAT return summarizing Output VAT collected minus recoverable Input VAT paid. |
| **`ภ.ง.ด. 3 / 53 / 54` (P.N.D. 3 / 53 / 54)** | Thai monthly Withholding Tax (WHT) returns: `3` for individual payees, `53` for Thai juristic companies, `54` for cross-border payments to foreign companies. |
| **`50 ทวิ` (50 Tawi)** | Official WHT certificate issued to a payee whenever WHT is deducted on payment, carrying an annual sequential book/number and Buddhist Era (`CE + 543`) date. |
| **Service Tax-Point & Undue VAT** | Under Thai Revenue Code §78/1, VAT on services becomes legally due upon **cash payment** (or earlier tax invoice issuance), not commercial invoice date. Issuing a service invoice posts to **Deferred/Undue Output VAT** (`ภาษีขายยังไม่ถึงกำหนด`), which moves to **Output VAT Payable** only when cash settles. |
| **Non-Deductible Input VAT (`ภาษีซื้อต้องห้าม`)** | Input VAT on disallowed expenses (such as client entertainment) or invoices missing mandatory seller/buyer Tax ID + 5-digit branch code (`00000`). It cannot reduce `ภ.พ. 30` and must capitalize into the expense/asset account. |
| **Reversing Entry** | Because posted ledger entries cannot be edited or deleted, fixing an error posts a new offsetting journal entry (swapping debits and credits) plus the replacement entry, preserving the audit trail. |
| **PromptPay Mini-QR** | Standardized EMVCo QR code on Thai bank transfer slips encoding `(sendingBank, transRef)` only—not the transfer amount or recipient account. Useful for instant $0 replay/duplicate blocking, not standalone amount verification. |

---

## Analysis

The six Goldfish reviewers converged on several high-severity design flaws and exposed sharp strategic tensions across all six brainstorming focus areas.

### 1. Module Topology, Package DAG & Solo-Founder Scope Tension

Two structural blockers emerged:

1. **Circular Dependencies in the Original 10-Workspace Layout (`egm-structural`, `egm-codebase-details`):** Putting shared types (`Money`, `OpsDomainEvent`, `LocalizationPack`, `DraftEnvelope`) inside `packages/core` forces `ledger`, `pack-th`, and `plugin-sdk` to import `core`, creating immediate circular imports and risking server/DB code leaking into the browser-only SvelteKit SPA. Furthermore, bundling **Stripe/Wise** into `@zeroerp/pack-global` breaks Thailand users (HotCode Co., Ltd. uses `@zeroerp/pack-th` *and* Stripe/Wise). Payment/bank integrations (`ExternalConnector`) are orthogonal to tax regimes (`LocalizationPack`). Likewise, `@zeroerp/mcp` should stay a pure, zero-LLM-SDK protocol server separate from OCR/LLM extraction (`ai`) and messaging webhooks (`channels`).
2. **Solo-Founder Monorepo Overhead vs. Clean Boundaries (`egm-zoom-out`, `egm-design`):** Scaffolding 10+ publishable npm workspaces on Day 1—when half (`ota`, `plugin-sdk`, `pack-global`, `cli`) have zero Phase 1 users—imposes heavy TypeScript project-reference, versioning, and refactor friction on a solo founder who has not yet incorporated.

**Recommended Resolution:** Lock a **strictly acyclic layer DAG** enforced by CI lint rules, while **omitting Phase 2+ packages from the Phase 1 repo**:

```text
Layer 0 — Pure Isomorphic Contracts (Browser + Bun safe, zero I/O)
  └── packages/contracts          (@zeroerp/contracts)
      • DecimalString, Money, FxRate, FiscalDate, UUIDv7, SystemAccountRole
      • OpsDomainEvent catalog, Ports (LedgerQueryPort, PackStoragePort, DocumentExtractorPort)
      • LocalizationPack & ExternalConnector interfaces, DraftEnvelope, Tier 1 UI schemas, --zero-* tokens

Layer 1 — Persistence & Public Authoring Facade
  ├── packages/db                 (@zeroerp/db)         ──▶ contracts
  │   • pg/postgres + Kysely client, TransactionManager (Unit of Work), raw SQL migration runner
  │   • Owns `sys.*` schema (orgs, entities, users, sessions, api_keys, drafts, audit_log, jobs)
  └── [Phase 2A] packages/plugin-sdk (@zeroerp/plugin-sdk) ──▶ contracts

Layer 2 — Independent Domain Engines & Packs (ZERO cross-imports between siblings)
  ├── packages/core               (@zeroerp/core)       ──▶ contracts, db    (owns `ops.*`)
  ├── packages/ledger             (@zeroerp/ledger)     ──▶ contracts, db    (owns `ledger.*`)
  ├── packages/pack-th            (@zeroerp/pack-th)    ──▶ contracts        (Thai COA, VAT/WHT, reports)
  ├── [Phase 1 CI only] pack-minimal (in-repo flat-tax test stub proving zero Thai leakage into Core)
  ├── [Phase 2A] packages/pack-global                   ──▶ plugin-sdk       (IFRS/GAAP, Sales Tax, PEPPOL)
  └── [Phase 2A] packages/connectors                    ──▶ plugin-sdk       (Stripe, Wise, CSV/OFX, Bank feeds)

Layer 3 — Composition Root & Protocol Adapters
  ├── packages/runtime            (@zeroerp/runtime)    ──▶ contracts, db, core, ledger
  ├── packages/mcp                (@zeroerp/mcp)        ──▶ contracts        (pure MCP server, zero LLM SDKs)
  ├── packages/ai                 (@zeroerp/ai)         ──▶ contracts        (OCR/Vision + extraction -> drafts)
  ├── packages/channels           (@zeroerp/channels)   ──▶ contracts        (Phase 1A: Telegram; Phase 1B: LINE)
  └── [Phase 2B] packages/ota     (@zeroerp/ota)        ──▶ contracts        (split /server & /client subpaths)

Layer 4 — Applications
  ├── apps/api                    ──▶ runtime, pack-th, mcp, ai, channels   (Hono on Bun + Streamable HTTP MCP + static SPA host)
  ├── apps/app                    ──▶ contracts                              (SvelteKit 5 strict SPA, browser-only)
  └── apps/cli                    ──▶ runtime, pack-th, mcp                  (Phase 1 minimal: dev, migrate, seed, mcp, doctor, backup)
```

**Locked Decision (`1B`):** Use the **trimmed acyclic Bun workspaces** above from Day 1 (omitting `ota`, `pack-global`, `connectors`, and `plugin-sdk` until Phase 2), enforced by CI import-boundary lint rules so `core`, `ledger`, `pack-th`, and browser-only `apps/app` never develop circular or cross-runtime dependencies.

---

### 2. Ops ↔ Ledger Contract, Financial Math & DB-Enforced Integrity

Five critical database and accounting traps surfaced across `egm-codebase-details`, `egm-design`, and `egm-implementation-readiness`:

1. **Money Precision & Multi-Currency Balance:** Integer minor units (`BIGINT` satang/cents) break on currencies with 0 or 3 decimal places (`JPY`, `KWD`), sub-minor unit pricing (`10,000 × ฿0.0025`), and 6–10 decimal FX rates. Furthermore, asserting `SUM(tx_debit) = SUM(tx_credit)` breaks every multi-currency entry (e.g., settling a USD receivable into a THB bank account).
   - **Fix:** Use PostgreSQL `NUMERIC(20,6)` for amounts and `NUMERIC(20,10)` for FX rates; serialize over HTTP/MCP/JSONB strictly as decimal strings (`DecimalString`), compute with `decimal.js`, and store **both** transaction currency (`tx_currency`, `tx_debit`, `tx_credit`) and entity functional currency (`base_debit`, `base_credit`, pinned `fx_rate`) on every `ledger.journal_lines` row. Enforce `SUM(base_debit) = SUM(base_credit)` in functional currency and define a `ROUNDING_VARIANCE` system account for ±0.01 dust.
2. **PostgreSQL Immutability & Post-Commit Line-Append Loophole:** Application-level immutability fails under bugs or scripts. Even a deferred balance trigger on `ledger.journal_entries` has a silent hole: Transaction 2 can `INSERT INTO ledger.journal_lines` pointing at an already-committed `entry_id`, bypassing the `journal_entries` trigger.
   - **Fix:** Enforce immutability in PostgreSQL: `REVOKE UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA ledger FROM app_role` + unconditional `BEFORE UPDATE OR DELETE` exception triggers. Add `created_xid xid8 DEFAULT pg_current_xact_id()` to `ledger.journal_entries` and check `created_xid = pg_current_xact_id()` in a `BEFORE INSERT` trigger on `ledger.journal_lines` to block post-commit appends. Run a single `AFTER INSERT` `DEFERRABLE INITIALLY DEFERRED` balance check on `ledger.journal_entries` at `COMMIT`. Restrict `INSERT` on `ledger.*` to a `ledger_writer` role assumed via `SET LOCAL ROLE ledger_writer` strictly inside `@zeroerp/ledger`.
3. **Period-Lock Races, UTC+7 Midnight Shift & Gapless Numbering:**
   - Default `READ COMMITTED` allows a posting to slip into a period being closed concurrently. **Fix:** Use `EXCLUDE USING gist` for non-overlapping `ledger.fiscal_periods`, acquire `FOR SHARE` on the open period row in `journal_entries`'s `BEFORE INSERT` trigger (period close acquires `FOR UPDATE`).
   - Storing accounting dates as `TIMESTAMPTZ` shifts transactions recorded between `00:00` and `06:59 ICT` (`UTC+7`) on the 1st of the month into the previous month's VAT/WHT return. **Fix:** Store all accounting/tax dates as PostgreSQL `DATE` evaluated in `entities.timezone` (`Asia/Bangkok`); reserve `TIMESTAMPTZ` strictly for system audit timestamps.
   - PostgreSQL `SEQUENCE` does not roll back on transaction abort, leaving permanent statutory Tax Invoice gaps. **Fix:** Allocate numbers strictly at posting time as the **final step before `COMMIT`** via `UPDATE ops.document_sequences SET last_seq = last_seq + 1 RETURNING last_seq` scoped by `(entity_id, branch_code, doc_type, period_key)` with a monotonic date check (`doc_date >= last_issued_doc_date`) and zero network I/O inside DB transactions (`lock_timeout = 2s`, `statement_timeout = 5s`).
4. **Multi-Tenant Isolation (`org_id` vs. `entity_id`):** Conflating tenant (`org_id`) with legal entity (`entity_id`) breaks multi-company workspaces and invites cross-tenant leaks from one missing `WHERE` clause.
   - **Fix:** Put both `org_id` and `entity_id` on every scoped table. Run `apps/api` as a non-owner `NOBYPASSRLS` role with `FORCE ROW LEVEL SECURITY` on every table and `SET LOCAL app.current_org_id = $1` (fail closed to 0 rows when unset). Add composite FKs `FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id)` so Entity A can never link to Entity B's accounts or contacts.
5. **1-Hop Pure Posting Planner & Complete Domain Event Set:**
   - Replace an arbitrary synchronous event listener bus (which risks re-entrant loops and implicit ordering) with a deterministic **1-hop unidirectional pipeline** inside one PostgreSQL transaction: compute posting plan purely in memory (`plan = pack.buildPostingPlan(opsSnapshot, lockedFxRates)`) → write `ops.*` + persist `ops.domain_events` → call `ledger.postEntry(tx, plan)` with `UNIQUE (entity_id, source_event_id)` (and one-way FK only: `ops.*` references `ledger.journal_entries(id)`, never the reverse). All async I/O (OCR, emails, PDFs, webhooks) runs strictly via `ops.outbox_events` / Postgres job queue (`pg-boss`) after commit.
   - Replace naive `InvoicePaid` with the real accounting event set: `SalesInvoicePosted`, `PurchaseBillPosted`, `SettlementPosted` (N:M `SettlementAllocation[]` carrying `invoiceBookingFxRate`, `settlementFxRate`, `allocatedTxAmount`, `bankFees[]`, and `deductions[]` for exact tranche-level realized FX gain/loss on partial payments), `AdvanceReceived`, `AdvanceApplied` (Thai deposit tax-point), `CreditNotePosted` (posts VAT adjustment in the credit note's month, never mutating past returns), `DebitNotePosted`, `ManualJournalPosted`, `EntryReversed`, and `PeriodFXRevaluationPosted`.
   - Forbid ad-hoc ledger reversals on subledger-controlled accounts (AR/AP/Cash/Tax): reversals must execute through a unified `Edit & Correct` / `Void` / `CreditNote` command that updates `ops.*` and posts the offsetting ledger entry (in the earliest open period if the original period is locked) atomically.

---

### 3. Tax & Localization Plugin Interface (`LocalizationPack`) & Lifecycle Migrations

1. **Generic Core Primitives Needed to Keep Zero Country Conditionals:**
   - **Commercial vs. Tax Document Separation:** Model `Invoice`, `Receipt`, `CreditNote`, and `AdvanceDeposit` separately from `TaxInvoice` and `WhtCertificate` (one commercial service invoice can produce 0..N tax invoices across partial payments and deposits).
   - **Per-Line Tax Primitives:** Put `tax_point: 'accrual' | 'cash'` on **invoice lines** (not just headers—a single invoice can mix Goods/accrual and Services/cash), plus `tax_deductibility: 'deductible' | 'non_deductible' | 'exempt'`, `is_reverse_charge: boolean` (prepares Thai `PP36`/`PND 54` without later schema rewrite), `tax_borne_by: 'payee' | 'payer_one_time' | 'payer_recurring'` (Thai WHT gross-up `gross = net / (1 - r)`), and counterparty `legal_type: 'individual' | 'corporate' | 'foreign_corporate'` (`ภ.ง.ด. 3` vs `53` vs `54`).
   - **Semantic System Accounts:** Map Core/Ledger logic to `SystemAccountRole` enums (`AR_CONTROL`, `AP_CONTROL`, `CASH_DEFAULT`, `FX_GAIN_REALIZED`, `FX_LOSS_REALIZED`, `ROUNDING_VARIANCE`, `VAT_OUTPUT`, `VAT_OUTPUT_DEFERRED`, `VAT_INPUT`, `WHT_PAYABLE`, `WHT_RECEIVABLE`, `RETAINED_EARNINGS`) in `ledger.entity_system_accounts`, never hardcoded numeric account codes.
   - **`LocalizationPack` Interface (`packApiVersion: 1`):** Exposes 5 capabilities—`coaTemplate` (idempotent seeder with `name_en` + `name_local`), `partyExtensionSchema` & `documentExtensionSchema` (validated into `ext JSONB`, never pack DDL on `ops.*`/`ledger.*`), effective-dated `computeDocumentTaxes(ctx, asOfDate)` & `computeSettlementDeductions()`, `resolvePostingRules()`, and `statutoryReports[]` + deterministic formatters (`formatLegalDate` Buddhist Era, `formatAmountInWords` / `bahttext`, `formatBranchCode`)—plus optional `slipVerifier`, `eInvoiceSerializer` (ETDA UN/CEFACT CII XML / UBL 2.1 PEPPOL), `eInvoiceTransport`, and `documentSigner` (`.p12`/KMS/HSM).
   - **Dual-Pack Conformance Gate:** Run Phase 1 CI against both `@zeroerp/pack-th` and a minimal in-repo flat-tax stub (`pack-minimal`) to catch any Thai rules leaking into Core.
2. **Thai Compliance Technical Realities (`egm-codebase-details`, `egm-implementation-readiness`):**
   - **PromptPay Mini-QR Verification:** BOT's Mini-QR (`promptparse` + `zxing-wasm`) only carries `(sendingBank, transRef)`—not amount or accounts—and there is no free public BOT Slip Verify API. Enforce `UNIQUE (entity_id, sending_bank, trans_ref)` at $0 tokens to block duplicate/replay fraud immediately, support pluggable `SlipVerifier` adapters (direct bank Open APIs or Thai aggregators like EasySlip/SlipOK), and fall back to Vision LLM with an explicit `unverified_qr_fallback` badge.
   - **Thai PDF Rendering & PDF/A-3:** Vanilla `pdf-lib`/`pdfkit` misalign Thai combining vowels/tone marks and lack PDF/A-3 `/OutputIntents` and `/AF` metadata. Use **Typst** (single binary with native HarfBuzz Thai shaping and `--pdf-standard a-3b`) or `@cantoo/pdf-lib` + `@pdf-lib/fontkit` + `@signpdf/signpdf`, verified with `veraPDF` + ETDA XSD/Schematron in Phase 2 CI.
   - **Global Pack Pragmatism (`egm-zoom-out`, `egm-codebase-details`):** Do not hand-maintain 13,000+ US sales tax jurisdictions or PEPPOL AS4 Access Points. Provide manual tax codes + pluggable `TaxRateResolver` (Stripe Tax / Avalara) and `EInvoiceTransport` (Storecove / Oxalis) hooks in Phase 2A/2C.
3. **Critical Lifecycle Migrations for HotCode Co., Ltd. (`egm-implementation-readiness`):**
   - **Pre-Incorporation Personal → Thai Co., Ltd.:** Distinct legal persons under Thai law. **Never mutate `entity_id` in place.** Incorporation provisions a **new `entity_id`**, persists immutable `issuer_snapshot_jsonb` on every finalized document so old PDFs never change, and uses an `opening_balance` journal + selective Master Data Clone (Contacts/Items, zero ledger bleed).
   - **Non-VAT → VAT 7% Mid-Fiscal-Year:** Never use a mutable boolean `is_vat_registered`. Store an effective-dated `ops.entity_tax_registrations (entity_id, tax_regime, effective_from, effective_to, registration_number, branch_code)` table evaluated strictly against document `tax_date`. Pin `tax_regime`, `pack_version`, and computed `taxBreakdown` on every posted document so backdated pre-VAT receipts, payments of open pre-VAT invoices, and credit notes on pre-VAT invoices inherit the parent document's 0% VAT regime.
   - **Pack Rule Upgrades:** Tax rates inside `LocalizationPack` must be effective-dated (`effective_from`, `effective_to`), and historical reports (`ภ.พ. 30`, `ภ.ง.ด. 3/53`) must aggregate persisted posted tax lines rather than re-running current calculators.

---

### 4. Hermes-Style Plugin UI, Zero-Iframe Security Reality & Shared Draft Sync

1. **Zero-Iframe Security Boundary in Multi-Tenant Cloud SaaS (`egm-design`, `egm-codebase-details`, `egm-zoom-out`):**
   - Shadow DOM scopes CSS/DOM only—it provides **zero JS security isolation**. Any Tier-2 ESM Web Component executing in the host window shares the authenticated human origin, cookies/memory, `fetch`, and PWA Service Worker cache. Static JS auditing is trivially bypassed (`globalThis['fe'+'tch']`, dynamic `import('data:...')`). A malicious or compromised Tier-2 plugin can call `POST /api/v1/drafts/:id/approve` as the human owner, **nullifying the Human-Only Ledger Posting invariant**. Dynamically downloading executable third-party JS inside Capacitor also violates **Apple App Store Guideline 2.5.2**.
   - **Required Policy:**
     - **Multi-Tenant Cloud SaaS:** Ban third-party/community Tier-2 ESM plugins completely. Allow community extensions strictly as **Tier-1 declarative JSON schemas** rendered by a hardened first-party interpreter (zero raw HTML/SVG, strict CSP `script-src 'self'`). Any Tier-2 UI on Cloud SaaS must be first-party and build-time bundled (or SHA-384 SRI-pinned first-party assets).
     - **Self-Hosted / Dedicated Deployments (Phase 2C):** Allow admin-installed Tier-2 ESM plugins strictly as explicit opt-in root-trust code (warn admin clearly on enablement, SHA-256 SRI pinned).
2. **SvelteKit 5 + Tailwind v4 + Shadow DOM Fixes (`egm-codebase-details`):**
   - `shadcn-svelte` uses Tailwind CSS v4, whose `@property` rules are ignored inside Shadow Roots per browser spec. Host must hoist `@property` and canonical `--zero-*` tokens (owned in `@zeroerp/contracts`) into `document.adoptedStyleSheets`.
   - Static SvelteKit cannot add build-time routes dynamically: render plugin pages via a single catch-all route `/p/[pluginId]/[...subpath]/+page.svelte` and host-owned `<zero-plugin-host>` calling `plugin.mount(shadowRoot, ctx)` / `unmount()` from content-hashed ESM URLs (avoiding `customElements.define()` collision crashes and Svelte 5 `$state` proxy leakage). Delegate modals/toasts to host `ctx.ui.openDialog()` / `ctx.ui.toast()`.
   - **Pure HTML/CSS/JS Tier-2 Plugin Pages (Hermes Model) & React vs. Svelte 5 Note:**
     - **Tier-2 as pure HTML/CSS/JS:** Yes—a Tier-2 plugin page can be authored purely in vanilla HTML, CSS, and JS (zero framework runtime bundled) exported as a single ESM entry `mount(shadowRoot, ctx)` / `unmount()` styled via inherited `--zero-*` tokens. This avoids Tailwind v4 Shadow DOM pitfalls and works identically regardless of whether `apps/app` uses Svelte 5 or React. **However, pure HTML/CSS/JS does not change the security boundary:** vanilla JS inside Shadow DOM still shares the host origin and session cookies, so third-party Tier-2 JS remains unsafe on multi-tenant Cloud SaaS and disallowed inside Capacitor App Store binaries (Apple Guideline 2.5.2).
     - **Tier-1 in React vs. Svelte 5:** Building a Tier-1 declarative schema renderer (JSON/Zod schema -> form fields, columns, filters, reports) is the **same difficulty** in React and Svelte 5; the hard part is keeping the declarative schema tight, not the UI framework. React (`Vite + shadcn/ui + @tanstack/react-table`) trades a larger OTA `.zip` runtime bundle and more re-render tuning for broader ecosystem/contributor availability; Svelte 5 (`SvelteKit adapter-static + shadcn-svelte + @tanstack/svelte-table`) compiles smaller OTA bundles with fine-grained runes reactivity.
   - **Locked Decision (`2A` + Plugin MCP Tools):** Phase 1A ships plain core UI (Approval Inbox, Ledger, Reports) with **external chat only** (Claude/Cursor via MCP and Telegram)—deferring in-app chat directives and Tier-1/Tier-2 plugin UI renderers to Phase 2A/2C. From Day 1, however, **plugins and packs can register Read+Draft-Only MCP tools** (`registerMcpTools` in `@zeroerp/contracts` wired into `@zeroerp/mcp`), enforced by the exact same `zeroerp_mcp_ro_draft` PostgreSQL role and `actor_type = 'agent_mcp'` guardrails so external AI agents can operate any plugin workflow safely.
3. **Defense-in-Depth Read + Draft-Only MCP & Optimistic Concurrency (`egm-design`, `egm-codebase-details`, `egm-comprehension`):**
   - Enforce Read + Draft-Only across **three layers**: (1) dedicated MCP OAuth/PAT token carrying immutable `actor_type = 'agent_mcp'` (never a user session JWT), (2) API auth middleware returning `403` on approve/post/period-lock/export if `actor_type !== 'human_session'`, and (3) dedicated PostgreSQL DB role `zeroerp_mcp_ro_draft` (`SELECT` on `ops.*`/`ledger.*`, `INSERT/UPDATE` on `sys.drafts` only, zero write access on `ledger.*`) + `CHECK (posted_by_actor_type = 'human')` on `ledger.journal_entries`.
   - `sys.drafts` stores `(id, org_id, entity_id, kind, schema_version, version, status, payload_jsonb, content_sha256, source_channel, external_message_id, attachment_sha256, idempotency_key)` with `UNIQUE(entity_id, source_channel, external_message_id)` blocking webhook/agent retry duplicates and a versioned **Upcaster Registry** (`v1 -> v2 -> current`) so in-flight drafts survive deploys.
   - Every Web/Chat/Telegram approval binds `(draft_id, version, content_sha256)` and runs atomic CAS `UPDATE ... WHERE id=$1 AND version=$2 AND content_sha256=$3 AND status='pending' RETURNING *` inside the posting TX; version conflicts return `409` with a plain-English field diff so users never silently approve mutated values.
   - **Client Rendering Matrix for Directives:**
     - **In-app UI (`apps/app`):** Parses `::expense-draft{id="..."}` / `::invoice-draft{id="..."}` (strictly stripping raw HTML and external Markdown images to prevent indirect prompt-injection data exfiltration), subscribes to live draft updates over SSE, and renders financials strictly from structured DB fields (never LLM prose), locking buttons once `POSTED`.
     - **External MCP clients (Claude Desktop / Cursor):** Return plain Markdown summary tables + approval deep-link URLs (never raw `::directive{...}` markup).
     - **Telegram / LINE:** Native inline keyboards / Flex Messages + short-lived scoped Edit deep-links.

---

### 5. Self-Hosted OTA, AI/OCR Cost Economics & Dual-Audience UX

1. **Dual-Audience UX Blockers (`egm-comprehension`):**
   - **Default to Operational Drafts, Not Raw Journal Drafts:** Showing DR/CR lines (`::journal-draft`) to a solo founder who hates accounting induces blind rubber-stamping. Default to Operational Document Drafts (`::expense-draft`, `::invoice-draft`, `::payment-draft`) with a **Dual-Perspective Draft Card**: **Founder View** (plain-English vendor, amount, payment method, category, profit/cash impact; DR/CR collapsed in an *"Accounting preview (for CPA)"* drawer) vs. **CPA View** (full DR/CR table, CoA codes, tax-point status, WHT/VAT breakdown, per-user locale so an English-speaking founder and Thai CPA share one org).
   - **Separate Slips, Receipts & Tax Invoices:** Auto-match uploaded bank/PromptPay transfer slips against open bills/invoices before offering *"Create standalone expense"* to stop double-counting, and show a Thai warning badge (*"Payment slip only — missing Tax Invoice for VAT claim"*).
   - **Risk-Tiered Approval Queue:** Partition drafts into **Routine / High Confidence** (known vendor, high OCR score, matching historical category → eligible for 1-click Bulk Approve + keyboard triage `j`/`k`/`a`/`e`/`x`) vs. **Needs Attention** (low confidence, new vendor, changed bank account, amount outlier, suspected duplicate → isolated with warning badges and excluded from bulk approve).
   - **Mobile Capture & Editing Boundary:** Telegram/LINE handle Approve, Reject, 1-message quick fix, and an **"Edit" deep-link** opening a mobile-first PWA Draft Sheet (zoomable receipt image pinned above searchable vendor/category/tax pickers). Never try to edit multi-line invoices via inline chat buttons.
   - **Human-Friendly Immutability & Structured Errors:** Expose reversing entries as **"Edit & Correct"** (collapsing superseded pairs by default for founders, with a *"Show audit reversals"* toggle for CPAs). Return structured `{ code, userMessage, recoveryHint, fixTarget }` errors from synchronous ledger rejections wired to inline recovery actions (FX rate input, account picker, re-date into open period).
   - **Level 0 Cold-Start DX:** `bunx zeroerp dev` (or `docker compose up`) must run API + SPA + Postgres + seeded demo workspace in under 2 minutes with **zero external LLM keys or webhooks required**; Telegram defaults to long-polling locally; ship `zeroerp doctor`.
2. **AI/OCR Cost Economics & Webhook Burst Resilience (`egm-design`):**
   - Thai SMEs upload 200–500 receipts right before monthly WHT (7th/15th) and VAT (15th/23rd) deadlines. Processing media inside `apps/api` risks OOM kills and violates LINE's 1–2s webhook SLA, while LINE OA Thailand's ~200–300 free push messages/month exhaust after ~70 receipts if sending multi-step push alerts.
   - **Fix:** Tiered extraction pipeline (`SHA-256` dedupe $0 → digital PDF text + Thai Mini-QR $0 → Flash-class Vision LLM → escalation only on low confidence), ack webhooks in `<200ms` into a Postgres `pg-boss` queue processed by a **separate memory-capped worker process**, enforce per-org monthly OCR/LLM caps (`org_usage_ledger`) + BYOK, enforce per-sender RBAC pairing (even in group chats), and build **Telegram only in Phase 1A** (free push, long-polling), adding LINE in Phase 1B with batched Flex Messages.
3. **Self-Hosted `@zeroerp/ota` Protocol, Security & Egress Corrections (`egm-codebase-details`, `egm-design`, `egm-zoom-out`):**
   - **Wire Protocol Fix:** `@capgo/capacitor-updater`'s `updateUrl` sends an HTTPS **`POST`** (not `GET`) with `{ platform, device_id, app_id, plugin_version, version_build, version_code, version_name, ... }` and expects `{ version, url, checksum, session_key?, signature? }`. The endpoint must filter by `(platform, min_native_build, max_native_build)` so older store binaries never receive web bundles requiring newer native plugins.
   - **Security & Egress Fix:** Keep the Ed25519/RSA private signing key strictly offline in CI/HSM (never on `apps/api`), enforce monotonic `version > current_version` to prevent downgrade attacks, call `CapacitorUpdater.notifyAppReady()` only after UI hydration **and** a passing `/api/v1/compat` check (with 3-crash failsafe revert to embedded binary), and serve 3–10 MB `.zip` bundles from zero-egress object storage/CDN (e.g., Cloudflare R2)—never through Bun `apps/api`.
   - **License Hygiene:** `@capgo/capacitor-updater` client is **MPL-2.0** (compatible unmodified as an npm dependency with mobile build notices), while Capgo's self-hosted backend is **AGPL-3.0**. Any `@zeroerp/ota` server MUST be a clean-room Apache 2.0 implementation of the client wire protocol.
   - **DB/API Skew:** All production DB migrations after launch follow **Expand-and-Contract** (forward-only, `N-1` API compatible); API serves `X-ZeroERP-API-Version` + `GET /api/v1/meta/compatibility`; static SPA resolves server URL at runtime via `GET /runtime-config.json` (web) or persisted endpoint (mobile) so one artifact works across self-hosted servers; serve static SPA + `/api/v1/*` on the **same origin** behind reverse proxy to avoid iOS Safari / LINE WebView cookie breakage.
   - **Locked Decision (`3B` + Server-URL-First Connection):** Retain Capacitor + clean-room Apache 2.0 `@zeroerp/ota` (`POST /api/ota/latest` + R2 CDN egress + offline Ed25519 signing + health-gated rollback) as **Phase 2B** (author holds Apple Developer and Google Play Developer accounts). On launch, the mobile app prompts for a server URL (`<org>.zeroerpcloud.com` or any self-hosted domain), runs `GET /api/v1/meta/compatibility`, and fetches **Tier-1 declarative JSON schemas** (pure data, safe on iOS/Android). **Critical OTA & App Store Boundary:** The official HotCode App Store/Play Store binary MUST verify OTA `.zip` signatures strictly against HotCode's embedded Ed25519 public key (never accepting unsigned or third-party-signed JS bundle replacements from arbitrary self-hosted domains) and MUST NOT execute dynamically downloaded third-party Tier-2 JS inside Capacitor (Apple Guideline 2.5.2; degrade to Tier-1 or *"Open in Web Browser"* for custom self-hosted Tier-2 pages). Self-hosters wanting custom OTA signing keys build their own white-label Capacitor binary using `@zeroerp/ota`. Phase 1A/1B runs Web + PWA + Telegram/LINE so mobile binary maintenance does not block live dogfooding.
4. **Observability, 3-AM SRE Debuggability & 5–7 Year Statutory Retention:**
   - Propagate OpenTelemetry `trace_id` across webhooks → jobs → drafts → `ops.domain_events` → `ledger.journal_entries`, with PII-scrubbed `pino` JSON logs (never log Thai National IDs, bank accounts, or raw OCR text).
   - Emit OTLP metrics (`zeroerp_ledger_constraint_violations_total`, `zeroerp_doc_sequence_lock_wait_ms`, `zeroerp_ocr_qr_decode_total`, `zeroerp_draft_version_conflicts_total`, `zeroerp_ota_rollbacks_total`) and run a **Nightly Financial Integrity Watchdog** (`SUM(dr)=SUM(cr)`, Trial Balance = 0, `ops` AR/AP == `ledger` control accounts, zero sequence gaps, attachment SHA-256 verification) + `zeroerp ledger verify`.
   - Store receipts and finalized statutory PDFs in content-addressed S3-compatible `BlobStore` (versioned/WORM for 5–7 year Thai Accounting Act retention) backed by PostgreSQL WAL PITR and tested `zeroerp backup verify` restore drills.

---

### 6. Concrete Stack Locks & Commercial Viability Check

- **Locked Implementation Stack (`egm-codebase-details`, `egm-implementation-readiness`, `egm-design`):**
  - **HTTP, Validation & MCP (`5A`):** **Hono running on Bun** (`Bun.serve`, preserving a zero-rewrite Node.js LTS / Workers escape hatch for Cloud SaaS) + **Zod v4** (`z.toJSONSchema()` native JSON Schema shared across HTTP routes, `@zeroerp/mcp` `inputSchema`, LLM structured outputs, Tier-1 schemas, and SvelteKit forms) + `@hono/zod-openapi` + `@hono/mcp` (`WebStandardStreamableHTTPServerTransport` + DNS-rebinding protection) + `@hono/otel` + generated OpenAPI 3.1 typed clients (`openapi-typescript` + `openapi-fetch`).
  - **Frontend (`apps/app`):** **SvelteKit 5 strict SPA** (`@sveltejs/adapter-static`, `ssr = false`, runes only, zero server routes, `shadcn-svelte`, `@tanstack/svelte-table`) hosted same-origin by Hono `apps/api`.
  - **Database (`6A`):** **`pg` (or `postgres.js`) + Kysely + raw SQL migrations** + `kysely-codegen` + **`pg-boss`** Postgres job queue. Chosen over `Bun.sql` (early transaction-state risks) and `drizzle-kit` (weak support for PG `CONSTRAINT TRIGGER`, `EXCLUDE USING gist`, `xid8`, `FORCE ROW LEVEL SECURITY`, and cross-schema `REVOKE`/`GRANT`).
  - **Math, IDs, Thai Tools & PDF (`7A`):** `NUMERIC(20,6)` + `NUMERIC(20,10)` FX + `decimal.js`, UUIDv7 (`uuid` v11 / PG 18), `promptparse` + `zxing-wasm`, `bahttext`, **Typst** (or `@cantoo/pdf-lib` + `fontkit` + `@signpdf/signpdf` for Phase 2 PDF/A-3).
- **100% Apache 2.0 Commercial Viability Reality (`egm-design`, `egm-structural`):**
  - Keeping `@zeroerp/pack-th` Apache 2.0 means any Thai software house or accounting firm can clone and host it, and technical solo founders can self-host on a $5 VPS.
  - To sustain Cloud SaaS + Consulting revenue under 100% Apache 2.0: enforce a clear **Trademark Policy**; anchor Cloud value on hard-to-self-host managed operations (verified LINE OA / Slip Verification API credits, managed Stripe/Wise OAuth bridges, 7-year WORM receipt vault + automated PITR, managed ETDA e-Tax CA signing/relays, zero-setup multi-client CPA portal); ship all B2B consulting strictly as isolated plugins/packs (zero Core forks); keep all SaaS billing/provisioning strictly out-of-tree; and state clearly in ToS that the business/CPA remains the statutory tax filer.

---

## Goals vs. Non-Goals

* **In-Scope Goals (Phase 1A & 1B):**
  * **Phase 1A (Pre-Incorporation Live Dogfooding):** Core Ops (`ops.*`), PostgreSQL-enforced immutable double-entry Ledger (`ledger.*`) with `NUMERIC(20,6)` + multi-currency `base`/`tx` lines, `org_id` RLS + `entity_id` composite FKs, `@zeroerp/pack-th` Non-VAT mode + Thai CoA + `pack-minimal` CI conformance stub, `sys.drafts` with optimistic concurrency & duplicate ingestion idempotency, Read+Draft-Only MCP server (`stdio` + Streamable HTTP) with plugin `registerMcpTools` support, tiered OCR/Mini-QR extraction via Postgres `pg-boss` worker, Telegram bot intake/approval, SvelteKit 5 strict SPA (same-origin hosted by Hono `apps/api`, Founder vs. CPA draft cards, risk-tiered bulk approval queue, keyboard triage, external chat only), and minimal CLI (`dev`, `migrate`, `seed`, `mcp`, `doctor`, `backup`, `ledger verify`). Exit gate: **30 consecutive days of live pre-incorporation solo operations reconciled to 0.00 variance**.
  * **Phase 1B (Thai Co., Ltd. CPA Compliance Gate):** Effective-dated Non-VAT → VAT 7% transition, separate Commercial vs. Tax Documents, line-level `accrual`/`cash` tax-point (Deferred/Undue Output VAT), payment-time WHT (`ภ.ง.ด. 3/53`, gross-up, `50 ทวิ` Thai-font Typst PDF), `ภ.พ. 30` / `ภ.ง.ด. 3/53` / Trial Balance / GL exports, LINE bot adapter with batched Flex Messages, and PWA polish. Exit gate: **100% pass rate on deterministic CPA-reviewed golden fixture suite** (including Pre-Inc → Co., Ltd. entity cutover and mid-year Non-VAT → VAT 7% cutover).
* **Out-of-Scope Non-Goals (Deferred to Phase 2+ or Permanently Excluded from Core):**
  * **Phase 2A (Global OSS Launch):** `@zeroerp/pack-global` (IFRS/GAAP, Sales Tax + `TaxRateResolver` hook), decoupled `@zeroerp/connectors` (Stripe, Wise, ISO 20022 `camt.053`/OFX bank feeds), public `@zeroerp/plugin-sdk` v1.0, multi-entity consolidation UI.
  * **Phase 2B (Mobile & OTA — Locked `3B`):** Capacitor native wrappers with server-URL-first connect (`<org>.zeroerpcloud.com` or self-hosted URL) + clean-room Apache 2.0 `@zeroerp/ota` (`POST /api/ota/latest`, offline Ed25519 signing, R2 CDN egress, health-gated rollback).
  * **Phase 2C (E-Invoicing & Tier-2 UI — Locked `4A`):** ETDA PDF/A-3 + CII XML + CA `DocumentSigner`, UBL 2.1 / PEPPOL BIS 3.0 + `EInvoiceTransport`, opt-in root-trust self-hosted Web Tier-2 pure HTML/CSS/JS plugin pages (`<zero-plugin-host>`, hoisted Tailwind v4 `@property` + `--zero-*` tokens).
  * **Phase 3 (Out-of-Tree Commercial Cloud):** Multi-tenant SaaS provisioning, billing, managed OCR/LLM/LINE/Slip-Verify quotas, hosted e-Tax/PEPPOL relays, CPA multi-client portal.
  * **Permanently Excluded from Core:** Marketing automation, CRM sales pipelines, warehouse/stock inventory, payroll, hand-coded US 13,000-jurisdiction sales tax tables, untrusted third-party JS execution in multi-tenant Cloud SaaS, and direct AI/MCP writes to `ledger.*`.

---

## Alternatives Weighed

| Alternative | Decision | Reason |
| :--- | :--- | :--- |
| **Use FlowAccount / PEAK API instead of building ZeroERP** | Rejected by author | Author's primary goal is building an Apache 2.0 AI-operated ERP product to monetize via managed Cloud hosting and B2B consulting, using HotCode's greenfield books as the testbed. |
| **Proprietary / BSL / AGPL commercial packs (`pack-th`, `ota`)** | Rejected by author | Author committed to 100% Apache 2.0 across the entire open-source repo, monetizing strictly via managed Cloud SaaS and consulting. |
| **Sandboxed `<iframe>` runtime for untrusted community Tier-2 JS UI** | Rejected by author | Strict zero-iframe constraint. Resulting security tradeoff: community plugins on Cloud SaaS are restricted to Tier-1 declarative JSON schemas; Tier-2 ESM plugins are strictly opt-in high-trust self-hosted/first-party only. |
| **Asynchronous eventually-consistent `ops` → `ledger` posting queue** | Rejected | Period locks, missing FX rates, or account-mapping failures would leave `ops` marked "Paid" with no journal entry. Replaced by 1-hop synchronous in-transaction posting across separate PostgreSQL schemas (`ops.*`, `ledger.*`), reserving async queues (`pg-boss`) strictly for external I/O. |
| **Arbitrary synchronous in-tx Domain Event listener bus** | Rejected | Invites re-entrant `ops → ledger → pack → ops` loops, hidden handler ordering, and lock contention. Replaced by a pure in-memory Posting Planner applied in a strict 1-hop unidirectional DB transaction. |
| **Integer minor units (`BIGINT`) only for monetary columns** | Rejected | Fails on heterogeneous ISO 4217 currency exponents (JPY=0, KWD=3), sub-satang unit prices, and 10-decimal FX rates. Replaced by PostgreSQL `NUMERIC(20,6)` + `NUMERIC(20,10)` FX rates + `decimal.js` + JSON `DecimalString`. |
| **Elysia + TypeBox + Eden Treaty (for `apps/api` and SPA/OTA)** | Rejected by author | Author selected **Hono on Bun + Zod v4 + OpenAPI 3.1 (`openapi-fetch`)** for Cloud SaaS portability (Node.js LTS escape hatch), official `@hono/mcp` and `@hono/otel` middleware, fast `tsc` across 100+ routes, and decoupled SPA/OTA client versioning. |
| **`Bun.sql` + `drizzle-kit`** | Rejected | `pg`/`postgres` + Kysely + raw SQL migrations avoid early `Bun.sql` transaction quirks and handle PG `CONSTRAINT TRIGGER`, `EXCLUDE USING gist`, `xid8`, and `FORCE ROW LEVEL SECURITY` directly. |
| **Bundle Stripe & Wise inside `@zeroerp/pack-global`** | Rejected | Thai companies using `@zeroerp/pack-th` also bill via Stripe/Wise. Decoupled into `ExternalConnector` (`@zeroerp/connectors`). |
| **Shipping Capacitor + OTA + Tier-2 ESM + LINE + ETDA + Marketing in Phase 1** | Deferred / Cut | Too large for a solo founder pre-incorporation; split into Phase 1A (30-day live non-VAT dogfooding with Telegram), Phase 1B (CPA-verified Thai VAT/WHT + LINE), and Phase 2A–2C. |
| **Deriving `@zeroerp/ota` server from Capgo's self-hosted backend** | Rejected | Capgo's self-hosted server is AGPL-3.0, conflicting with 100% Apache 2.0. Any `@zeroerp/ota` server must be a clean-room Apache 2.0 implementation of the client wire protocol (`POST /api/ota/latest`). |

---

## Options Comparison Matrix

Side-by-side comparison of all 10 decisions to confirm before locking `concepts_brief.md` and moving to `/egm-draft`.

### Master Decision Table (All 10 Decisions at a Glance)

| # | Decision | Status | Option A | Option B | Option C | Key Tradeoff |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Phase 1 Repo Layout** | **Locked: 1B** | **1A. 2-App Modular Monolith** (`apps/api` internal folders + `apps/app`, lint-enforced boundaries) | **1B. Trimmed Acyclic Bun Workspaces** (9 Phase 1 packages + 3 apps; omit `ota`/`pack-global`/`connectors`/`plugin-sdk`) | **1C. Full 10 Workspaces on Day 1** *(all reviewers reject)* | Speed to ship vs. upfront npm workspace structure (`1A` fastest; `1B` avoids later package extraction) |
| **2** | **Phase 1A UI & Chat Surface** | **Locked: 2A + Plugin MCP** | **2A. Plain Core UI + External Chat Only + Plugin MCP Tool Registration** (Approval Inbox/Ledger/Reports; Claude/Cursor MCP + Telegram for chat; plugins register Read+Draft-Only MCP tools) | **2B. Plain Core UI + Built-In Typed Chat Cards** (in-app chat renders JSON tool outputs as native cards; no Markdown DSL / no schema engine yet) | **2C. Full Tier-1 Schema Renderer + Custom `::directive` Chat in Phase 1A** | Launch speed & zero parser bugs (`2A`/`2B`) vs. Day-1 Hermes plugin schema + custom Markdown directive engine (`2C`) |
| **3** | **Mobile App & `@zeroerp/ota`** | **Locked: 3B** | **3A. PWA + Telegram/LINE Only** (drop Capacitor & self-hosted OTA) | **3B. Phase 2B Capacitor + Clean-Room Apache 2.0 `@zeroerp/ota`** (`POST /api/ota/latest` + R2 CDN + offline Ed25519 signing; author holds Apple/Google dev accounts) | **3C. Phase 2B Single Official Store App** (accepts any self-hosted Server URL; no self-hosted OTA server) | Zero store/OTA SRE burden (`3A`) vs. instant `$0` OTA hotfixes with signing/rollback risk (`3B`) vs. self-hoster App Store ease without custom OTA (`3C`) |
| **4** | **Tier-2 Zero-Iframe ESM Policy** | **Locked: 4A** | **4A. Split Trust** (Cloud/Mobile = Tier-1 JSON + first-party only; Self-Hosted Web = opt-in admin root-trust pure HTML/CSS/JS Tier-2 plugin pages in Phase 2C) | **4B. Community Tier-2 ESM on Cloud** *(BLOCKED — breaks Human-Only Posting & Apple 2.5.2)* | **4C. Drop Tier-2 Runtime JS Plugins** (Tier-1 schemas + plugin MCP tools + standard host modules for consulting) | Self-hosted custom HTML/CSS/JS UI flexibility (`4A`) vs. zero runtime JS plugin ABI maintenance (`4C`); `4B` is unsafe |
| **5** | **HTTP & API Contract** | **Locked: 5A** | **5A. Hono (on Bun) + Zod v4 + OpenAPI 3.1 (`openapi-fetch`) + `@hono/mcp`** | **5B. Elysia (Bun-only) + TypeBox + OpenAPI 3.1 (`openapi-fetch`, no Eden Treaty)** | — | Runtime escape hatch to Node.js LTS, official `@hono/mcp`/`@hono/otel`, fast `tsc`, Zod parity with AI/MCP/Svelte (`5A`) vs. Elysia/TypeBox ergonomics (`5B`) |
| **6** | **PostgreSQL & Migrations** | **Locked: 6A** | **6A. `pg`/`postgres.js` + Kysely + Raw SQL Migrations** | **6B. `Bun.sql` + Drizzle (`drizzle-kit`)** | — | Full control over PG `CONSTRAINT TRIGGER`, `xid8`, `EXCLUDE USING gist`, `FORCE RLS` (`6A`) vs. faster basic CRUD scaffolding (`6B`) |
| **7** | **Monetary Numeric Types** | **Locked: 7A** | **7A. `NUMERIC(20,6)` + `NUMERIC(20,10)` FX + `decimal.js` + JSON `DecimalString`** | **7B. `BIGINT` Integer Minor Units Only** | — | Multi-currency ISO 4217 exponents (`JPY`/`KWD`), sub-satang pricing & 10-decimal FX (`7A`) vs. single-currency integer simplicity (`7B`) |
| **8** | **Ops ↔ Ledger Coordination** | **Locked: 8A** | **8A. 1-Hop Pure Posting Planner in 1 DB TX + `pg-boss` Outbox** | **8B. General Sync In-Tx Event Bus** | **8C. Async Eventual Queue** *(rejected — split-brain)* | Atomic rollback with linear testable code and no re-entrant loops (`8A`) vs. implicit subscriber order (`8B`) |
| **9** | **Phase 1 Messaging & Thai Scope** | **Locked: 9A** | **9A. Split Phase 1A** (Telegram + Non-VAT 30d live) **→ Phase 1B** (LINE + CPA VAT/WHT golden fixtures) | **9B. Combined Phase 1** (Telegram + LINE + VAT/WHT before starting 30d clock) | — | Fast live dogfooding without LINE push-quota/SLA drag (`9A`) vs. shipping both bots before dogfooding (`9B`) |
| **10** | **License & Commercial Moat** | **Locked: 10A** | **10A. 100% Apache 2.0 Repo + Managed Cloud Ops & Consulting** | **10B. Open-Core Split** (Apache 2.0 Core/Ledger/SDK/Basic Packs + Commercial/EE Enterprise & Cloud Features) | **10C. 100% AGPLv3 + Paid Commercial Dual-License** | Maximum OSS trust & zero CLA (`10A`) vs. paid enterprise feature moat (`10B`) vs. legal block against modified SaaS clones (`10C`) |

---

### Part A: Open Strategic Decisions (Detailed Tradeoffs)

#### Decision 1: Phase 1 Repository Layout

| Option | Phase 1 Build Speed | 24-Month Maintenance | Reversibility / Migration Cost | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- | :--- |
| **1A. 2-App Modular Monolith** (`apps/api` with lint-enforced `src/{contracts,db,ops,ledger,pack-th,mcp,ai,telegram}/` + `apps/app`) | Fastest — zero workspace graph, project-reference, or lockstep build plumbing | Low in Year 1; extract `@zeroerp/*` packages only when external users request npm installs | Low — if ESLint/Biome import-boundary rules ban cross-folder leaks from Day 1, moving folders to `packages/*` is mechanical | Cannot `npm publish` standalone `@zeroerp/ledger` or `@zeroerp/mcp` until extracted; weaker physical barrier against accidental Node/DB imports into `apps/app` unless CI checks bundle purity |
| **1B. Trimmed Acyclic Bun Workspaces** (`packages/{contracts,db,core,ledger,pack-th,runtime,mcp,ai,channels}` + `apps/{api,app,cli}`; omit `ota`, `pack-global`, `connectors`, `plugin-sdk` until Phase 2) | Medium — 1–2 extra days of workspace/tsconfig/lint setup upfront | Medium — 9 internal workspaces for a solo dev, though Bun resolves raw `.ts` exports without a build step locally | Low — matches the target `@zeroerp/*` npm layout from Day 1 with zero future folder moves | Extra `package.json`/tsconfig churn while domain boundaries are still settling during pre-incorporation dogfooding |
| **1C. Original Full 10-Workspace Monorepo on Day 1** (including `ota`, `plugin-sdk`, `pack-global`, `connectors`, `cli`) | Slowest — scaffolds 4+ empty/speculative packages with zero Phase 1 users | High — premature public ABI freezes in `plugin-sdk` and dead-code drift in `ota`/`pack-global` | High — refactoring wrong early abstractions across 10 packages slows Phase 1A delivery | Highest solo-founder stall risk; locks `LocalizationPack` and `plugin-sdk` shapes before running 30 days of live books |

*Goldfish split:* `egm-zoom-out` favors **1A**; `egm-structural` and `egm-codebase-details` favor **1B**; all reviewers reject **1C**.

---

#### Decision 2: Phase 1A Frontend, In-App Chat & Plugin UI Surface

| Option | Phase 1 Build Speed | 24-Month Maintenance | UX & Extensibility Impact | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- | :--- |
| **2A. Plain Svelte 5 Core UI + External Chat Only** (Approval Inbox, Ledger, Reports in plain Svelte 5; Claude/Cursor via MCP and Telegram serve as chat UIs; defer Tier-1 schema engine and in-app chat to Phase 2) | Fastest — cuts custom Markdown parser, SSE chat UI, and JSON form/table schema engine out of Phase 1A | Lowest — plain `shadcn-svelte` + `@tanstack/svelte-table` components only | Fast path to 30-day dogfooding; no in-app chat for non-technical SME owners who do not run Claude Desktop/Cursor | Delays testing in-app AI chat UX until Phase 2; first-party Thai forms are hand-coded Svelte until Tier-1 arrives |
| **2B. Plain Svelte 5 Core + Built-In Typed Chat Cards (No Custom Markdown DSL / No Plugin Schema Engine Yet)** (In-app chat renders structured tool-call JSON outputs as native Svelte cards like `ExpenseDraftCard`; defer Tier-1/Tier-2 plugin UI to Phase 2A/2C) | Medium — adds a clean chat drawer reusing the exact same Svelte draft cards as the Approval Inbox | Low — zero custom `::directive{...}` AST parser, zero streaming partial-tag glitches, zero speculative JSON UI DSL | Gives non-technical web/PWA users an in-app AI chat without inventing a Markdown DSL or premature plugin runtime | Requires adding Tier-1 declarative schema rendering in Phase 2A when community extensions launch |
| **2C. Full Tier-1 Declarative Schema Renderer + Custom `::directive{id="..."}` In-App Chat in Phase 1A** | Slowest — builds a custom schema-to-Svelte renderer (`visibleWhen`, validation, column/filter specs) plus `remark-directive` parser + XSS sanitizer + live SSE hydration before 1 paying user | High — JSON UI DSLs accumulate edge cases quickly on complex Thai WHT previews and split-line invoices | Delivers Hermes-style plugin UI and chat directives immediately on Day 1 | High risk of building a buggy form DSL and delaying live dogfooding by weeks; LLM syntax hallucinations require fallback handling |

*Goldfish split:* `egm-zoom-out` favors **2A** (or **2B** via typed tool-call JSON if in-app chat is needed); `egm-comprehension` stresses that whatever surface ships must default to **Operational Draft Cards** (Founder View vs. CPA View) rather than raw DR/CR `::journal-draft`.

---

#### Decision 3: Mobile App (Capacitor) & Self-Hosted `@zeroerp/ota` Strategy

| Option | Build & Store Overhead | Egress, Security & Legal Risk | Self-Hoster Experience | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- | :--- |
| **3A. Drop Native Capacitor & Self-Hosted OTA** (Responsive PWA + Telegram in Phase 1A + LINE in Phase 1B permanently) | Zero — no Apple ($99/yr) / Google developer accounts, no Xcode/Gradle CI, no App Store review cycles | Lowest — zero OTA brick loops, zero CDN egress bursts, zero MPL-2.0/AGPL-3.0 client/server licensing friction | Works out of the box on any self-hosted domain with zero mobile binary compilation | No native iOS FaceID/TouchID wrapper (WebAuthn passkeys still work in PWA), weaker iOS push notifications than Telegram/LINE, no App Store presence |
| **3B. Phase 2B Capacitor + Clean-Room Apache 2.0 `@zeroerp/ota`** (`POST /api/ota/latest` + R2 CDN egress + offline Ed25519 signing + health-gated `notifyAppReady()` rollback) | High — native iOS/Android CI pipelines, offline key management in CI/HSM, `min_native_build` compatibility matrix, clean-room Apache 2.0 server | Medium-High — misconfigured rollback or `notifyAppReady()` timing can brick mobile installs; client (`@capgo/capacitor-updater`) is MPL-2.0 (notices required); must never derive from Capgo's AGPL-3.0 server | Self-hosters still cannot easily compile/sign their own iOS store binaries unless they build from source or sideload | Delivers `$0` third-party OTA fee for HotCode Cloud/white-label B2B consulting builds, but adds real SRE burden for a solo founder |
| **3C. Phase 2B Single Official Store App (No Self-Hosted OTA)** (One HotCode-published iOS/Android Capacitor app letting any user enter their self-hosted Server URL; updates via standard App Store/Play Store releases or paid Capgo Cloud) | Medium — single binary pipeline maintained by HotCode; zero custom OTA server code | Low — eliminates custom OTA signing/rollback/egress risk and AGPL-3.0 exposure; relies on `/api/v1/meta/compatibility` | Best self-hoster mobile UX — users install from App Store/Play Store and point to their self-hosted URL (Home Assistant / Immich model) | Slower hotfix turnaround than instant OTA (1–2 day App Store review) unless using Capgo Cloud on HotCode's official app |

*Goldfish split:* `egm-zoom-out` favors **3A**; `egm-comprehension` favors **3C** if native mobile is needed; `egm-design` and `egm-codebase-details` accept **3B** only with offline Ed25519 signing, `POST /api/ota/latest`, R2 CDN egress, and strict clean-room Apache 2.0 implementation.

---

#### Decision 4: Zero-Iframe Tier-2 ESM Plugin Policy (Cloud SaaS vs. Self-Hosted)

| Option | Security & Accounting Invariant | App Store Compliance | Community Extensibility | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- | :--- |
| **4A. Cloud = Tier-1 Declarative JSON + First-Party Build-Time Only; Self-Hosted = Opt-In Admin Root-Trust Tier-2 ESM** (`<zero-plugin-host>`, hoisted Tailwind v4 `@property`, SHA-256 SRI) | Preserves Human-Only Ledger Posting on multi-tenant Cloud SaaS; honest trust warning on self-hosted | Compliant — no runtime third-party JS downloads inside Capacitor store builds | Community ships safe Tier-1 modules on Cloud and full Tier-2 Web Components on self-hosted / dedicated consulting deployments | Splits plugin capability between Cloud SaaS and self-hosted; still requires maintaining `<zero-plugin-host>` and Shadow DOM token hoisting in Phase 2C |
| **4B. Allow Community Tier-2 Zero-Iframe ESM on Multi-Tenant Cloud SaaS** (with install-time static JS checks) | **Broken** — Shadow DOM is not a JS sandbox; static JS checks are trivially bypassed (`globalThis['fe'+'tch']`, `import('data:...')`), letting a plugin silently approve drafts or poison PWA Service Workers | **Violates** Apple App Store Guideline 2.5.2 if loaded inside Capacitor | Broadest UI freedom for third-party authors | Unacceptable financial/PDPA breach risk in a multi-tenant accounting SaaS; nullifies Read+Draft-Only AI safety |
| **4C. Drop Tier-2 Runtime JS Plugins Entirely** (Tier-1 declarative JSON schemas + MCP + standard Svelte modules for consulting/self-hosted builds) | Strongest — zero runtime third-party JS ever executes in the host origin; strict CSP `script-src 'self'` | Compliant | Community extends via Tier-1 schemas, backend packs, and MCP servers; B2B consulting ships standard Svelte modules cleanly | Complex custom visualizations (e.g., bespoke Kanban/Gantt UIs) cannot be hot-loaded at runtime as zero-iframe plugins |

*Goldfish verdict:* **4B is a hard Blocker** (unanimously rejected). Choice is strictly between **4A** (honors zero-iframe Tier-2 for self-hosted/first-party in Phase 2C) and **4C** (simplest long-term maintenance).

---

### Part B: Core Technical & Roadmap Choices (Proposed Locks — Open for Override)

#### Decision 5: HTTP Framework & API Client Contract

| Option | Ecosystem & MCP Fit | Monorepo `tsc` & Versioning | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- |
| **5A. Hono + Zod / Standard Schema + OpenAPI 3.1 (`openapi-fetch`)** *(Proposed)* | Official `@hono/mcp` adapter + `@modelcontextprotocol/sdk` `WebStandardStreamableHTTPServerTransport`; one Zod schema drives routes, MCP tools, and forms | Fast `tsc` builds even past 100+ routes; versioned `/api/v1/*` OpenAPI decouples API deploys from cached SPAs/mobile binaries | Requires OpenAPI codegen step (`openapi-typescript`) when endpoints change |
| **5B. Elysia + TypeBox + Eden Treaty** | Bun-native performance and TypeBox JSON Schema export | Deep recursive TS route-tree inference slows large monorepo `tsc` builds; Eden Treaty tightly couples client/server types across cached SPA/OTA version skew | Tighter lock-in to Bun runtime; less mature official MCP HTTP middleware |

#### Decision 6: PostgreSQL Driver, Query Builder & Migrations

| Option | Advanced Postgres Feature Support | Transaction & Type Safety | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- |
| **6A. `pg` (or `postgres.js`) + Kysely + Raw SQL Migrations** *(Proposed)* | First-class support for `CONSTRAINT TRIGGER ... DEFERRABLE`, `xid8`, `EXCLUDE USING gist`, `FORCE ROW LEVEL SECURITY`, `FOR SHARE`, and cross-schema `REVOKE`/`GRANT` | `Transaction<DB>` passes cleanly across `ops.*` and `ledger.*` without ORM dirty-tracking surprises; `kysely-codegen` keeps SQL types exact | Slightly more verbose SQL migration authoring than declarative ORM diffs |
| **6B. `Bun.sql` + Drizzle (`drizzle-kit`)** | `drizzle-kit` diffing struggles with custom PG triggers, GiST exclusion constraints, RLS policies, and cross-schema role grants | `Bun.sql` has early transaction-state edge cases (`ERR_POSTGRES_INVALID_TRANSACTION_STATE`) and thinner ecosystem dialect support | Faster initial CRUD scaffolding, higher risk of migration drift on ledger invariants |

#### Decision 7: Monetary & FX Numeric Representation

| Option | Multi-Currency & Sub-Unit Accuracy | Balance & Arithmetic Ergonomics | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- |
| **7A. PostgreSQL `NUMERIC(20,6)` + `NUMERIC(20,10)` FX + `decimal.js` + JSON `DecimalString`** *(Proposed)* | Handles heterogeneous ISO 4217 exponents (`JPY=0`, `THB/USD=2`, `KWD=3`), sub-satang unit prices (`฿0.0025`), and 10-decimal BOT FX rates without precision loss | Exact base-10 arithmetic in both SQL and TS; enforces `SUM(base_debit) = SUM(base_credit)` cleanly in functional currency | Marginally slower than 64-bit integers at millions of TPS (irrelevant for SME ERP workloads) |
| **7B. `BIGINT` Integer Minor Units Only** | Breaks on mixed currency exponents without constant lookup scaling, sub-minor unit pricing, and high-precision FX rates | Fast native integer addition for single-currency domestic books | Forces awkward scaling multipliers or silent truncation on international invoices and FX conversions |

#### Decision 8: Ops ↔ Ledger Cross-Schema Coordination

| Option | Atomic Consistency | Control-Flow Clarity & Lock Safety | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- |
| **8A. 1-Hop Pure Posting Planner inside 1 PostgreSQL TX + `pg-boss` Outbox for Async I/O** *(Proposed)* | Atomic — period lock, missing FX, or account mapping errors roll back `ops.*`, `ops.domain_events`, and `ledger.*` together | Linear, unit-testable pure function (`pack.buildPostingPlan`) with zero re-entrant loops; lock held `<5ms` if zero network I/O runs inside TX | Requires discipline to pre-fetch FX rates before opening the TX and keep external webhooks strictly in post-commit outbox |
| **8B. General Synchronous In-Tx Event Bus** | Atomic within same TX | Opaque subscriber order; invites `ops → ledger → pack → ops` re-entrant deadlocks and accidental I/O inside DB locks | Harder to debug and reason about after 24 months of pack hooks |
| **8C. Asynchronous Eventually-Consistent Queue** | **Split-brain risk** — Ops can commit "Paid" while Ledger rejects due to locked period or missing FX rate | Decouples runtime latency, but demands complex compensating sagas and dead-letter reconciliation UI | Unacceptable UX and audit drift when a founder sees an invoice "Paid" missing from Trial Balance |

#### Decision 9: Phase 1 Messaging & Thai Compliance Sequencing

| Option | Time to Live Dogfooding | Thai CPA Validation Rigor | Key Tradeoffs & Failure Modes |
| :--- | :--- | :--- | :--- |
| **9A. Split Phase 1A (Telegram + Non-VAT Live 30d) → Phase 1B (LINE + CPA-Verified VAT/WHT Golden Suite)** *(Proposed)* | Fast — starts real 30-day pre-incorporation ops clock immediately with free Telegram push + local long-polling | High — validates VAT 7% service tax-point, WHT `50 ทวิ`, `ภ.พ. 30`/`ภ.ง.ด. 3/53`, and cutover migrations against CPA golden fixtures without blocking initial ops | LINE users wait until Phase 1B (still pre-incorporation / before public launch) |
| **9B. Single Combined Phase 1 (Telegram + LINE + Full VAT/WHT Before Live Ops)** | Slow — doubles webhook/Flex Message work (including LINE's 1–2s SLA and ~200–300 free push cap) before testing real AI intake once | Same final validation, but delayed feedback on real-world receipt OCR and approval UX | Higher risk of solo-founder burnout before hitting first 30 days of dogfooding |

#### Decision 10: Open-Source License & Commercial Moat (Pros & Cons)

| Option | Pros | Cons | Best Fit When... |
| :--- | :--- | :--- | :--- |
| **10A. 100% Apache 2.0 Repo + Managed Cloud Ops & Consulting** | Highest developer and enterprise legal trust; zero CLA friction; maximizes GitHub stars, community packs, and inbound B2B consulting leads; simplest single-repo governance. | Zero legal defense if a Thai competitor or accounting firm forks `@zeroerp/pack-th` and launches a competing hosted SaaS; technical founders self-host on a $5 VPS; Cloud revenue depends strictly on managed operational conveniences (verified LINE OA / Slip-Verify credits, managed Stripe/Wise OAuth, 7-year WORM vault + PITR, managed ETDA CA signing, multi-client CPA portal) and Trademark Policy. | Consulting + managed zero-ops SME/CPA Cloud hosting are the real business, and you want zero friction to community adoption (Frappe/ERPNext-style distribution). |
| **10B. Open-Core Split** (Apache 2.0 for Core, Ledger, MCP, SDK, Basic Thai/Global Packs + Proprietary/EE for Multi-Entity Consolidation, SSO/SAML, CPA Multi-Client Portal, Managed Bank/ETDA Connectors) | Keeps developer ecosystem and core accounting permissive (Apache 2.0) while giving Cloud SaaS and paid enterprise deployments tangible software exclusivity; familiar to SaaS buyers (GitLab / PostHog / Cal.com EE model). | Requires maintaining a strict `/ee` or separate repo boundary + CLA for contributors; can trigger community pushback over what moves into paid EE; extra packaging overhead for a solo founder. | You want clear feature-gated SaaS/enterprise tiers without forcing AGPLv3 onto open-source users. |
| **10C. 100% AGPLv3 + Paid Commercial Dual-License** (for closed-source or competing hosted SaaS) | Anyone can self-host free forever, **and** any competitor running a modified hosted SaaS of ZeroERP / `@zeroerp/pack-th` must either open-source all their modifications under AGPLv3 or buy a commercial license from HotCode; strong clone defense in one codebase. | Many corporate legal departments ban AGPLv3 outright even for internal use (adds friction to B2B consulting unless clients buy commercial licenses); requires a contributor CLA so HotCode holds dual-licensing rights; breaks your original Apache 2.0 commitment. | Preventing Thai/global SaaS competitors from white-labeling your code is a higher priority than frictionless enterprise legal approval. |

---

## Key Decisions & Staging for Next Steps

### Final Locked Decisions (Ready for `/egm-draft`)

1. **Decision 1 (`1B`):** Trimmed Acyclic Bun Workspaces (`contracts`, `db`, `core`, `ledger`, `pack-th`, `runtime`, `mcp`, `ai`, `channels`, `apps/api`, `apps/app`, `apps/cli`; omit `ota`, `pack-global`, `connectors`, `plugin-sdk` until Phase 2).
2. **Decision 2 (`2A` + Plugin MCP Tools):** Plain SvelteKit 5 core UI in Phase 1A with external chat only (Claude/Cursor MCP + Telegram); plugins/packs register Read+Draft-Only MCP tools from Day 1; Tier-1 schema rendering and optional in-app chat directives deferred to Phase 2A.
3. **Decision 3 (`3B` + Server-URL-First Mobile):** Phase 2B Capacitor connecting to `<org>.zeroerpcloud.com` or self-hosted URL (loads Tier-1 JSON schemas after `/api/v1/meta/compatibility`), with clean-room Apache 2.0 `@zeroerp/ota` (`POST /api/ota/latest`, R2 CDN egress, HotCode-pinned offline Ed25519 signing for official store binary, health-gated rollback).
4. **Decision 4 (`4A`):** Split Trust — Cloud SaaS and official mobile store binary allow Tier-1 declarative JSON + first-party code only; Self-Hosted Web allows opt-in admin root-trust pure HTML/CSS/JS Tier-2 plugin pages (`<zero-plugin-host>` + `--zero-*` tokens) in Phase 2C.
5. **Decision 5 (`5A`) & Frontend:** **Hono running on Bun** (`@hono/zod-openapi` + Zod v4 + `@hono/mcp` + `@hono/otel` + `openapi-fetch`) + **SvelteKit 5 strict SPA** (`adapter-static`, `ssr = false`).
6. **Decision 6 (`6A`):** `pg` (or `postgres.js`) + Kysely + raw SQL migrations + `kysely-codegen` + `pg-boss`.
7. **Decision 7 (`7A`):** PostgreSQL `NUMERIC(20,6)` + `NUMERIC(20,10)` FX + `decimal.js` + JSON `DecimalString`.
8. **Decision 8 (`8A`):** 1-Hop Pure Posting Planner inside one PostgreSQL TX + `pg-boss` outbox for async I/O.
9. **Decision 9 (`9A`):** Split Phase 1A (Telegram + Non-VAT 30-day live ops) → Phase 1B (LINE + CPA-verified Thai VAT/WHT golden fixtures).
10. **Decision 10 (`10A`):** **100% Apache 2.0** for `hotcode-dev/zeroerp` + Trademark Policy + out-of-tree proprietary Cloud ops & B2B consulting.

### Proposed `SPEC.md` Outline (Spec-Driven Development)

Each top-level section owns **one normative invariant** with zero cross-section duplication:

```markdown
# ZeroERP Technical Specification (`SPEC.md`)

## 1. Product Scope, Apache 2.0 Governance & Explicit Non-Goals
  1.1 System Identity, Dual-Market Audience & Domain Glossary
  1.2 100% Apache 2.0 Repo Boundary vs. Out-of-Tree Commercial Cloud
  1.3 Explicit Non-Goals & Deferred Capabilities

## 2. Monorepo Topology & Acyclic Dependency DAG
  2.1 Package / Module Inventory & Layer Assignments (L0–L4)
  2.2 Allowed Dependency Matrix & CI-Enforced Import Rules
  2.3 Application Entrypoints (`apps/api`, `apps/app`, `apps/cli`) & Shared Composition Root

## 3. Core Primitives, Financial Precision & Persistence Architecture
  3.1 Monetary Precision (`NUMERIC(20,6)`, `NUMERIC(20,10)` FX, `DecimalString`, `decimal.js`, Rounding)
  3.2 Multi-Tenancy (`org_id` RLS + `entity_id` Composite FKs) & Schema Ownership (`sys.*`, `ops.*`, `ledger.*`)
  3.3 Entity Timezone `DATE` Rules, Gapless `ops.document_sequences`, & Content-Addressed `BlobStore` (5–7 Yr Retention)
  3.4 Expand-and-Contract Migration Policy & Backup/PITR Verification

## 4. Ops ↔ Ledger Contract & Accounting Invariants
  4.1 Commercial vs. Tax Documents, Line-Level Tax Points, & `SystemAccountRole` Bindings
  4.2 DB-Enforced Ledger Immutability (`xid8` Append Guard, Deferred Balance Trigger, Period `FOR SHARE` Locking)
  4.3 1-Hop Synchronous Pure Posting Planner, `ops.domain_events`, & `pg-boss` Async Outbox
  4.4 Partial Multi-Currency Settlements, Realized FX Gain/Loss, Advances, Credit Notes & Reversals

## 5. `LocalizationPack` & `ExternalConnector` Contracts
  5.1 `LocalizationPack` (`packApiVersion: 1`) Interface, Effective-Dated Rules & Immutable Tax Snapshots
  5.2 Lifecycle Migrations: Pre-Incorporation -> Co., Ltd. Entity Cutover & Mid-Year Non-VAT -> VAT 7% Cutover
  5.3 First-Party Pack Spec: `@zeroerp/pack-th` (Thai CoA, Service/Goods VAT, WHT/Gross-Up, `50 ทวิ` Typst PDF, `ภ.พ. 30`/`ภ.ง.ด. 3/53`, Mini-QR + `SlipVerifier`, Phase 2C ETDA)
  5.4 Decoupled `ExternalConnector` & `@zeroerp/pack-global` Specs (Phase 2A/2C)
  5.5 Dual-Pack CI Conformance Gate (`pack-th` + `pack-minimal`)

## 6. AI-Native Staging (`sys.drafts`), MCP Server & Chat Channels
  6.1 `DraftEnvelope` Schema, Upcaster Registry, Deduplication Keys & Atomic CAS Approval
  6.2 Defense-in-Depth Read+Draft-Only MCP Server (`@zeroerp/mcp`, Plugin `registerMcpTools` Contract, `zeroerp_mcp_ro_draft` DB Role, `actor_type` Enforcement)
  6.3 Tiered Cost-Bounded OCR/LLM Pipeline (`SHA-256` -> Mini-QR/PDF -> Flash Vision -> `org_usage_ledger` Quotas)
  6.4 Messaging Adapters (Telegram Phase 1A / LINE Phase 1B, Per-Sender RBAC Pairing, Mobile Deep-Link Editing)

## 7. Universal SPA, Dual-Audience UX & Zero-Iframe Plugin UI
  7.1 SvelteKit 5 Strict SPA (`adapter-static`, Same-Origin Serving, Runtime Config, Offline/PWA)
  7.2 Founder View vs. CPA View, Risk-Tiered Bulk Approval Queue, Keyboard Triage & Structured Ledger Errors
  7.3 External MCP Markdown Summaries & Phase 2A Optional Chat Directives
  7.4 Phase 2A Tier-1 Declarative Schemas, Canonical `--zero-*` Tokens, & Phase 2C Self-Hosted Web Tier-2 Pure HTML/CSS/JS `<zero-plugin-host>` Policy

## 8. Native Mobile & Clean-Room Self-Hosted OTA (Phase 2B — Locked)
  8.1 Capacitor Wrapper, Server-URL-First Connect (`<org>.zeroerpcloud.com` or Self-Hosted), Native Secure Storage & `/api/v1/meta/compatibility` Handshake
  8.2 Clean-Room Apache 2.0 `@zeroerp/ota` (`POST /api/ota/latest`, Offline Ed25519 Signing, R2 CDN Egress, Health-Gated Rollback)

## 9. Security, AuthN/AuthZ, Observability & Operations
  9.1 Multi-Surface Auth (Same-Origin HttpOnly Cookies, Mobile/CLI Bearer+Refresh, Scoped MCP Tokens)
  9.2 Prompt-Injection & Webhook Signature Controls
  9.3 OpenTelemetry Trace Propagation, PII-Scrubbed Logs, Key Metrics & Nightly Financial Integrity Watchdog
  9.4 Level-0 `<2 Min` Self-Hosted Onboarding (`zeroerp dev`, `zeroerp doctor`)

## 10. Phased Delivery Plan & Binary Exit Gates
  10.1 Phase 1A (30-Day Pre-Inc Dogfooding) & Phase 1B (Thai CPA Golden-Fixture Compliance Gate)
  10.2 Phase 2A (Global OSS), Phase 2B (Mobile/OTA), & Phase 2C (ETDA/PEPPOL/Tier-2 UI)
  10.3 Phase 3 (Out-of-Tree Commercial Cloud & Consulting Playbook)

## Appendix A: Spec-Driven CI Verification Matrix
  • Maps every normative invariant (DB immutability, gapless concurrency, partial FX math, RLS fail-closed, MCP 403, Thai CPA golden fixtures, N-1 migration upcasters, dual-pack conformance) to executable CI gates.
```
