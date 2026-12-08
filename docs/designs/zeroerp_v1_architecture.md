# ZeroERP: Core Architecture, Ops-to-Ledger Engine & Thai Compliance (v1)

*   **Author:** ntsd
*   **Status:** Proposed (Path B — Revised After EGM Review)
*   **Date:** 2026-12-08

---

## Overview

**ZeroERP** (`github.com/hotcode-dev/zeroerp`, npm scope `@zeroerp/*`, CLI `zeroerp`) is an Apache 2.0 open-source Enterprise Resource Planning (ERP) and immutable double-entry accounting ledger built by **HotCode** using Bun, TypeScript, PostgreSQL, Hono, and SvelteKit (Svelte 5).

ZeroERP serves two overlapping audiences:

1.  **Global solo founders, indie development agencies, and lean startups** billing in multiple currencies (such as USD and EUR via Stripe and Wise) who want external AI assistants via the Model Context Protocol (MCP) and chat bots to stage invoices, capture receipts, and categorize expenses with minimal manual bookkeeping.
2.  **Thailand SMEs and Thai Certified Public Accountants (CPAs)** requiring statutory tax compliance—including pre-incorporation non-VAT tracking, effective-dated VAT 7% registration (goods accrual vs. service cash tax-point rules), Withholding Tax (WHT: `ภ.ง.ด. 3/53`, `50 ทวิ` certificates), Thai bank transfer slip ingestion via Telegram and LINE Official Account (LINE OA), and CPA-ready exports.

HotCode currently operates pre-incorporation (non-VAT), with incorporation as **HotCode Co., Ltd.** planned for 2027, starting with greenfield books and no legacy data migration burden. The open-source repository remains exclusively Apache 2.0 to eliminate Contributor License Agreement (CLA) and dual-license friction; commercial monetization lives out-of-tree via **closed-source managed Cloud SaaS hosting** (`zeroerpcloud.com`—operating LINE OA and bank-slip verification credits, managed Stripe/Wise OAuth, 7-year Write-Once-Read-Many [WORM] receipt storage with Write-Ahead Log Point-in-Time Recovery [WAL PITR], managed Electronic Transactions Development Agency [ETDA] Certificate Authority [CA] signing, and multi-client CPA workspaces) and **B2B AI-ERP implementation consulting** focused on automating routine bookkeeping workflows.

### Domain Glossary

| Term | Plain-English Meaning & System Effect |
| :--- | :--- |
| **`ภ.พ. 30` (P.P. 30)** | Thai monthly VAT return summarizing Output VAT collected minus recoverable Input VAT paid. |
| **`ภ.พ. 36` (P.P. 36)** | Thai monthly reverse-charge VAT return (7% self-assessed VAT) required under Thai Revenue Code §83/6 when paying foreign service providers (such as cloud, SaaS, or Vision LLM vendors) for services used in Thailand—applicable even before VAT registration. |
| **`ภ.ง.ด. 3 / 53 / 54` (P.N.D. 3 / 53 / 54)** | Thai monthly Withholding Tax (WHT) returns: `3` for individual payees, `53` for Thai juristic companies, and `54` for cross-border payments to foreign companies. |
| **`50 ทวิ` (50 Tawi)** | Statutory WHT certificate issued to a payee whenever WHT is deducted upon payment, requiring an annual sequential book/number, Buddhist Era (`CE + 543`) date, and Thai spelled-out amount (`บาทถ้วน`, formatted via `bahttext`). |
| **Service Tax-Point & Undue VAT** | Under Thai Revenue Code §78/1, VAT on services becomes legally due upon **cash payment** (or earlier tax invoice issuance), not on commercial invoice issuance. Issuing a service invoice records **Deferred/Undue Output VAT** (`ภาษีขายยังไม่ถึงกำหนด`), which reclassifies to **Output VAT Payable** only as cash settles, converted to THB at the payment-date Bank of Thailand (BOT) average buying rate (§9). |
| **Non-Deductible Input VAT (`ภาษีซื้อต้องห้าม`)** | Input VAT on legally disallowed expenses (such as client entertainment) or vendor invoices lacking mandatory seller/buyer 13-digit Tax ID and 5-digit branch code (`00000`, Head Office / `สำนักงานใหญ่`). It cannot be claimed as an Input VAT credit on `ภ.พ. 30` and is added to the underlying expense or capitalized into the asset cost. |
| **Reversing Entry** | Because posted accounting entries cannot be edited or deleted, fixing an error posts a new offsetting entry (swapping debits and credits) alongside the replacement entry so the audit trail remains intact. |
| **PromptPay Mini-QR** | Standardized EMVCo QR code printed on Thai bank transfer slips containing `(sendingBank, transRef)` only—not the transfer amount or recipient account. Used for zero-token duplicate/replay blocking, not standalone amount verification. |

---

## The Problem

Solo entrepreneurs and small tech businesses in Thailand and globally face four unresolved back-office problems:

1.  **High manual bookkeeping overhead:** Traditional ERPs and cloud accounting apps are designed around manual data entry—keying in thermal receipts, matching Stripe/Wise foreign-currency payouts, drafting invoices, and emailing spreadsheets to an external CPA every month. Existing open-source ERPs are not designed around MCP tool execution and chat-based draft approval.
2.  **Unconstrained AI automation breaks accounting integrity and user trust:** Letting an AI agent write directly into mutable financial tables creates silent ledger corruption, duplicate expenses on webhook retries, and incomplete audit trails. Conversely, forcing a non-accountant founder to verify raw debit/credit journal drafts (`DR 5210 / DR 1154 / CR 2110`) causes approval fatigue and blind rubber-stamping.
3.  **Dual-market compliance falls into a gap between global tools and Thai SaaS:** Global developer-focused tools ignore Thai statutory requirements—separate commercial invoices vs. tax invoices, service cash-basis Undue VAT, payment-time WHT deductions and gross-ups, 5-digit branch codes, Thai glyph shaping in PDFs, 5–7 year statutory receipt retention, and distinguishing a bank transfer slip (not valid for VAT claims) from a full tax invoice. Existing Thai accounting tools (such as FlowAccount and PEAK) are closed-source, lack MCP-native extensibility, and cannot serve as HotCode's open-source product base for Cloud SaaS and B2B consulting.
4.  **Pre-incorporation to VAT-registered transitions corrupt single-entity, boolean-VAT schemas:** A solo founder starting pre-incorporation (personal income tax, non-VAT), incorporating a Thai Co., Ltd. in 2027 (a distinct legal person), and later crossing the 1.8M THB VAT registration threshold mid-fiscal-year will corrupt historical financial statements and prior-period tax returns if the system mutates entity metadata in place or stores VAT status as a bare boolean.

**Proposed Direction:** Build ZeroERP as an acyclic Bun/TypeScript workspace monorepo pairing a mutable operational layer (`ops.*`) with a PostgreSQL-enforced append-only double-entry ledger (`ledger.*`), country-agnostic Core primitives that delegate statutory tax and reporting rules to pluggable `LocalizationPack` modules (starting with `@zeroerp/pack-th`), a unified chained `ZeroErpModule` architecture exercised by built-in domains from Phase 1A, a defense-in-depth read+draft-only AI/MCP staging pipeline (`sys.drafts`), and a dual-perspective SvelteKit (Svelte 5) Single-Page Application (SPA) offering plain-English Founder View and debit/credit CPA View.

---

## Goals

### Phase 1A — Pre-Incorporation Live Validation (v1 MVP)

*   **G1 (30-Day Live Pre-Incorporation Operations):** Run 30 consecutive days of live HotCode pre-incorporation operations (Telegram receipt/slip capture, multi-currency USD/THB Stripe/Wise CSV payouts, and MCP-drafted client invoices) with 100% human approval before posting, zero direct SQL fixes, and `0.00` reconciliation variance against bank and Wise statements.
*   **G2 (Database-Enforced Accounting & Tenant Integrity):** Enforce double-entry balance (`SUM(base_debit) = SUM(base_credit)` in entity functional currency), append-only immutability on posted ledger rows, non-overlapping fiscal period locking, gapless statutory document numbering under concurrency, fail-closed `org_id` Row-Level Security (RLS), and `entity_id` composite foreign keys directly inside PostgreSQL.
*   **G3 (Defense-in-Depth Read+Draft-Only AI & Plugin MCP):** Allow core and module-registered MCP tools (`registerMcpTools`) and OCR pipelines to query financials (with Personally Identifiable Information [PII] redaction) and stage drafts in `sys.drafts` with duplicate-ingestion idempotency and Compare-And-Swap (CAS) optimistic concurrency (`version` + `content_sha256`), while blocking all non-human actors from approving drafts, posting to `ledger.*`, or locking periods across the credential, API middleware, and PostgreSQL role/constraint layers.
*   **G4 (Dual-Audience Approval & Recovery UX):** Present founders with plain-English Operational Drafts (Founder View), risk-tiered bulk approval with keyboard triage (`j`/`k`/`a`/`e`/`x`), and a plain-language **"Edit & Correct"** flow over reversing entries—while giving CPAs full debit/credit previews (CPA View), structured actionable ledger error recovery, and per-user English/Thai locale selection on the same organization.
*   **G5 (Under-2-Minute Self-Host Cold Start):** Enable any developer to launch the API, SvelteKit (Svelte 5) SPA, PostgreSQL, and a seeded demo workspace (`docker compose up` or `bun run dev` / `zeroerp dev`) in under 2 minutes (after initial Docker image and dependency downloads) on a standard development machine with zero external LLM API keys or public HTTPS webhooks required (local mock extractor fallback, Telegram long-polling, and `zeroerp doctor`).

### Phase 1B — Thai Co., Ltd. CPA Compliance Gate (v1 Complete)

*   **G6 (CPA-Verified Thai Statutory Suite):** Pass a deterministic golden fixture suite with zero failures validated against Thai CPA spreadsheet parity, covering:
    *   Pre-incorporation Personal → Thai Co., Ltd. cutover via a new `entity_id`, immutable `issuer_snapshot_jsonb`, opening balances, and selective master-data clone.
    *   Mid-year Non-VAT → VAT 7% cutover via effective-dated `ops.entity_tax_registrations` without mutating historical periods, open pre-VAT invoices, or credit notes on pre-VAT invoices.
    *   Goods (accrual) vs. Services (cash/Undue VAT at payment-date BOT buy rate) line-level tax points, advance deposits, delayed vendor Tax Invoice Input VAT claims (`VAT_INPUT_DEFERRED`), partial multi-currency USD→THB settlements with realized FX gain/loss, WHT (`ภ.ง.ด. 3/53`, `'payer_one_time'` and `'payer_recurring'` gross-ups, Thai-font Typst `50 ทวิ` PDFs), non-deductible Input VAT, `ภ.พ. 30` / `ภ.ง.ด. 3/53` reports, `ภ.พ. 36` reverse-charge foreign-service summary CSV, Prior-Period Amendment Diff (`ยื่นเพิ่มเติม`), and Trial Balance / General Ledger (GL) exports.
    *   LINE Messaging API adapter with `<200ms` webhook acknowledgment and batched Flex Messages, plus installable Progressive Web App (PWA) support (Web App Manifest, install prompt, and cached application shell).
*   **G7 (Zero Country Conditionals in Core):** Pass a Dual-Pack CI Conformance Matrix (`@zeroerp/pack-th` alongside an in-repo `pack-minimal` flat-tax stub) verifying that Core and Ledger execute without Thailand-specific rules.

### Platform Seam Goals (Forward Compatibility for Phase 2+)

*   **G8 (Locked v1 Extension Contracts):** Lock the core Phase 1 contracts so Phase 2A–3 extensions (detailed in [Future Improvements](#future-improvements)) add on without Core or Ledger schema rewrites:
    *   Unified `ZeroErpModule` (`moduleApiVersion: 1`) registry with topological dependency chaining, exercised by non-disableable built-in modules (`builtin: true`) alongside per-org toggleable optional modules in `sys.org_modules`.
    *   Versioned `/api/v1/*` OpenAPI 3.1 contracts and `GET /api/v1/meta/compatibility`.
    *   `LocalizationPack` (`packApiVersion: 1`) and `ExternalConnector` module contracts.
    *   Static SvelteKit (Svelte 5) SPA (`@sveltejs/adapter-static`, `ssr = false`) and fail-closed `org_id` RLS.

---

## Non-Goals

The following are out of scope for v1 (`Phase 1A` and `Phase 1B`)—see [Future Improvements](#future-improvements) for the phased Phase 2A–3 roadmap:

*   **Deferred to Phase 2A:** Global localization pack (`@zeroerp/pack-global`), live bank/payment connectors (`@zeroerp/connectors`), public `@zeroerp/plugin-sdk`, Tier-1 declarative JSON-to-Svelte UI schema renderer, optional in-app chat UI and custom Markdown directive syntax (Phase 1A/1B rely on external Claude/Cursor via MCP, Telegram, and LINE), automated `ภ.พ. 36` / `ภ.ง.ด. 54` e-filing generators, automated BOT FX cron fetching, full bank-statement reconciliation state machines, and multi-entity consolidation views.
*   **Deferred to Phase 2B:** Native Capacitor iOS/Android mobile shells and clean-room Apache 2.0 `@zeroerp/ota`.
*   **Deferred to Phase 2C:** ETDA PDF/A-3 + UN/CEFACT Cross-Industry Invoice (CII) XML signing, OASIS Universal Business Language (UBL) 2.1 / PEPPOL BIS 3.0 transport, and self-hosted Web Tier-2 pure HTML/CSS/JS plugin pages.
*   **Out-of-Tree Phase 3 Commercial Cloud:** Multi-tenant SaaS tenant provisioning, subscription billing, managed OCR/LLM/LINE/Slip-Verify credit-pack routing, hosted e-Tax/PEPPOL relays, S3 Object Lock WORM lifecycle promotion, and multi-client CPA agency portals. None of this code enters `hotcode-dev/zeroerp`.
*   **Permanently Excluded from Core:**
    *   Marketing automation, CRM sales pipelines, warehouse/stock inventory, and payroll (built as external MCP servers or optional `feature` modules).
    *   Hand-coded US 13,000-jurisdiction sales tax tables or PEPPOL AS4 Access Point servers.
    *   Third-party untrusted JavaScript execution inside multi-tenant Cloud SaaS or official Capacitor App Store binaries (prohibited to preserve the Human-Only Ledger Posting invariant and Apple App Store Guideline 2.5.2).
    *   Direct AI/MCP writes to finalized `ops.*` documents or `ledger.*` tables.

---

## Open Questions

*   **Question 1 (Thai CPA Reference Partner Sign-Off — Owner: Founder, Gate: Milestone `1B.1`):** Confirm the external Thai CPA partner who will sign off on the Phase 1B golden fixture spreadsheet parity. *Locked implementation default:* `exceljs` `.xlsx` + RFC 4180 UTF-8 BOM `.csv` matching standard Thai Revenue Department RD Prep (e-Filing preparation software) column schemas defined in the Detailed Implementation Plan.
*   **Question 2 (Production Bring-Your-Own-Key [BYOK] Vision Model Override — Owner: Founder, Gate: Milestone `1A.4`):** Confirm whether live Phase 1A operations require a secondary Vision provider beyond Google Gemini. *Locked implementation default:* `@google/genai` SDK with `gemini-2.5-flash` (primary), `gemini-2.5-pro` (escalation on confidence `< 0.85` or user retry), `unpdf` for Tier-2 digital PDF text extraction, and deterministic `MockExtractor` for zero-credential local evaluation.

---

## Critical User Journeys (CUJs)

### CUJ 1: Mobile Receipt & Bank Slip Capture via Telegram (Solo Founder — Phase 1A)

*   **Given:** The founder has paired their Telegram user ID to their ZeroERP user via a signed web deep-link and operates a pre-incorporation Non-VAT entity in `Asia/Bangkok` timezone.
*   **When:** The founder forwards a Thai PromptPay bank transfer slip photo (and later a merchant receipt) to the ZeroERP Telegram bot.
*   **Then:**
    1.  The webhook validates the Telegram secret token via constant-time comparison, inserts into `ops.external_events` (`ON CONFLICT DO NOTHING`) to deduplicate `external_message_id`, enqueues a `pg-boss` `ocr.extract` job, and returns HTTP `200` in `<200ms`.
    2.  The worker stores the uploaded image under `<org_id>/<entity_id>/<sha256>` in `BlobStore`, invokes the injected pack `paymentProofExtractor` (`promptparse` + `zxing-wasm`) with zero LLM tokens (`$0`), blocks duplicate replays via `UNIQUE (entity_id, proof_kind, external_ref)` in `ops.payment_proof_fingerprints`, and runs tiered Vision extraction only when required.
    3.  Because the image is a bank transfer slip (payment proof), the extractor first attempts to match open bills/invoices by amount and date before staging a standalone expense draft.
    4.  Telegram sends a plain-English Founder View summary card. If `risk_tier = 'routine'`, the card includes **Approve**, **Reject**, and an **Edit** deep-link opening the mobile PWA Draft Sheet (zoomable receipt image pinned above searchable pickers); if `risk_tier = 'needs_attention'` (including `unverified_qr_fallback` slips), inline **Approve** is omitted and only **Reject** and **Edit in App** appear.
    5.  When the founder taps **Approve** on a routine draft, `apps/api` verifies the `<40`-byte compact `callback_data` (`draft_id`, `expected_version`, `content_sha256` prefix) and per-sender Role-Based Access Control (RBAC), synchronously writes the operational record and balanced double-entry ledger entry in one PostgreSQL transaction (~20ms, zero network I/O), and replies with the immutable journal reference.

### CUJ 2: AI-Drafted Client Invoice via External MCP Client & CSV Payout Intake (Solo Founder + Claude/Cursor — Phase 1A)

*   **Given:** The founder connects Claude Desktop or Cursor to ZeroERP via `zeroerp mcp` (`stdio`) or Streamable HTTP (`/mcp`) using a scoped MCP token (`actor_type = 'agent_mcp'`, backed by PostgreSQL role `zeroerp_mcp_ro_draft` bound to one `entity_id`).
*   **When:** The founder asks the AI assistant to draft a `$2,500` USD consulting invoice for an existing client, uploads a monthly Stripe/Wise CSV payout file (`POST /api/v1/imports/csv`), and the agent attempts to post or approve a draft directly.
*   **Then:**
    1.  The MCP tool queries read-only masked contact/invoice history and stages an Operational Draft (`core.invoice`, `version = 1`) in `sys.drafts`; CSV import deduplicates rows via `ops.external_events`, flags potential duplicates against already-captured Telegram slips (`amount`, `currency`, `date ± 2d`), and stages payment/expense drafts.
    2.  Any direct attempt by the MCP token to invoke approve, post, or period-lock fails with `403 Forbidden` at the API middleware and lacks PostgreSQL write privileges on `ledger.*`.
    3.  The MCP tool returns a plain Markdown summary table and a clickable approval deep-link URL to `apps/app` (never custom in-app chat directive syntax).
    4.  The founder opens the deep-link in the SvelteKit SPA (authenticated via `SameSite=Lax` cookie), reviews or edits line items, approves the invoice, and exports a clean English USD invoice via the browser `@media print` view (with Typst statutory PDFs added in Phase 1B). If the AI updated the draft concurrently (`version = 2`), the UI blocks approval with a `409 Conflict` field diff instead of silently approving unseen values.

### CUJ 3: Risk-Tiered Bulk Approval & Plain-English Error Correction (Founder vs. CPA — Phase 1A/1B)

*   **Given:** 35 pending drafts sit in the Approval Inbox: 30 routine high-confidence receipts from known vendors and 5 flagged items, including low OCR confidence, a new vendor bank account, an amount outlier, and a suspected duplicate.
*   **When:** The founder triages the inbox in `apps/app` using keyboard shortcuts (`j`/`k`/`a`/`e`/`x`), bulk-approves the 30 routine items (sorted chronologically by `doc_date`, executed in independent per-draft transactions), and later discovers a `$1,000` expense posted in a locked prior month should have been `$100`.
*   **Then:**
    1.  The 5 *Needs Attention* drafts are visually isolated with explicit warning badges and excluded from 1-click Bulk Approve (also rejected server-side with `422` if submitted to `/bulk-approve`); every card renders structured DB fields only (never raw LLM prose) and highlights newly changed bank details.
    2.  To fix the posted `$1,000` error, the founder clicks **"Edit & Correct"** (never manually writing debits/credits).
    3.  Because the original period is locked, the UI displays which period is locked and why, offering **"Post correction in open period"**. Confirming the dialog supersedes the original operational document (preserving its audit link), posts the reversing and replacement ledger entries in the earliest open period, tags any VAT/WHT-filed document as `prior_period_amendment` (excluding it from the current month's `ภ.พ. 30` / `ภ.ง.ด. 53` and surfacing it for amended filing `ยื่นเพิ่มเติม`), and collapses superseded pairs in Founder View (visible to CPAs via **"Show audit reversals"**).

### CUJ 4: Multi-Currency USD Service Invoice with 50% Partial Settlements, 3% WHT & Payment-Date FX VAT (Thai Co., Ltd. — Phase 1B)

*   **Given:** A VAT-registered Thai Co., Ltd. entity (functional currency `THB`) issues a **VAT-exclusive `$1,000.00` USD** consulting service invoice (`7% VAT = $70.00`, gross `$1,070.00 USD`, `tax_point = 'cash'` per line) at BOT average buying rate `35.00 THB/USD` to a corporate Thai client (`legal_type = 'corporate'`).
*   **When:** The client makes two 50% partial settlements (`$535.00` gross = `$500.00` service base + `$35.00` VAT each): Settlement #1 on the invoice date at BOT buying rate `35.00 THB/USD` (net of 3% WHT), and Settlement #2 later into Wise when the BOT buying rate is `34.00 THB/USD` (net of 3% WHT at payment-date BOT rate, plus a `$20.00` Wise transfer fee). *(Pre-invoice deposits follow the separate `AdvanceReceived` → `AdvanceApplied` deposit-liability flow.)*
*   **Then:**
    1.  **Commercial Service Invoice Issued (no Tax Invoice sequence consumed):** Books `DR Accounts Receivable (AR) ฿37,450.00` (`$1,070.00 × 35.00`), `CR Service Revenue ฿35,000.00` (`$1,000.00 × 35.00`), and `CR Deferred/Undue Output VAT ฿2,450.00` (`$70.00 × 35.00`).
    2.  **50% Partial Settlement #1 (`35.00 THB/USD`):** Client withholds 3% WHT on the `$500.00` pre-VAT base (`$15.00 × 35.00 = ฿525.00`) and remits `$520.00` (`฿18,200.00`). Atomically allocates statutory Tax Invoice #1 (`ops.document_sequences`), books `DR Bank ฿18,200.00`, `DR WHT Receivable ฿525.00`, `CR AR ฿18,725.00`, and reclassifies `DR Deferred Output VAT ฿1,225.00` → `CR Output VAT Payable ฿1,225.00` (`ภ.พ. 30` reportable).
    3.  **Final 50% Partial Settlement #2 (`34.00 THB/USD`, `$20.00` Wise fee):** Client withholds 3% WHT at payment-date BOT buy rate (`$15.00 × 34.00 = ฿510.00`), remitting `$520.00` (`$500.00` received in Wise + `$20.00` fee). Per Thai Revenue Code §78/1 and §9, Tax Invoice #2 computes Output VAT Payable at the payment-date BOT buy rate (`$35.00 × 34.00 = ฿1,190.00`), while clearing the remaining invoice-date Deferred VAT (`฿1,225.00`) nets a `฿35.00` VAT FX gain against the `฿535.00` AR FX loss (`฿500.00` net Realized FX Loss). Atomically allocates Tax Invoice #2 and books:
        *   `DR Bank (Wise) ฿17,000.00` (`$500.00 × 34.00`)
        *   `DR Bank Fees Expense ฿680.00` (`$20.00 × 34.00`)
        *   `DR WHT Receivable ฿510.00` (`$15.00 × 34.00`)
        *   `DR Deferred Output VAT ฿1,225.00`
        *   `DR Realized FX Loss ฿500.00`
        *   `CR AR ฿18,725.00` (`$535.00 × 35.00`)
        *   `CR Output VAT Payable ฿1,190.00` (`$35.00 × 34.00`)
        *   *(Total DR `฿19,915.00` = Total CR `฿19,915.00`; AR closes to exact `0.00 USD` and `0.00 THB`; Deferred VAT closes to `0.00 THB`; Output VAT Payable totals `฿2,415.00` matching Tax Invoices #1 + #2.)*

### CUJ 5: Pre-Incorporation → Thai Co., Ltd. Cutover & Mid-Year Non-VAT → VAT 7% Transition (Phase 1B)

*   **Given:** The founder has 6 months of posted pre-incorporation Non-VAT records under Entity A, incorporates `HotCode Co., Ltd.` (Entity B), operates Entity B Non-VAT for 2 months (with one unpaid Month 2 invoice), and registers for VAT 7% effective Month 3 Day 1.
*   **When:** The founder runs the incorporation cutover workflow, later activates VAT registration effective Month 3 Day 1, and in Month 3 collects Month 2's unpaid invoice and issues a Credit Note on a Month 2 invoice.
*   **Then:**
    1.  Incorporation provisions a new `entity_id` (Entity B) rather than mutating Entity A; selective Master Data Clone copies Contacts/Items with fresh IDs and sequences and isolated ledger history; Entity B's initial capital/balances are entered via an explicit `opening_balance` journal draft (not auto-copied from personal Entity A); Entity A's finalized PDFs retain their immutable `issuer_snapshot_jsonb`.
    2.  VAT cutover inserts an effective-dated row in `ops.entity_tax_registrations` (`effective_from = Month 3 Day 1`) and activates the `TAX_INVOICE` sequence without altering prior sequences.
    3.  Both the Month 3 payment of Month 2's open invoice and the Month 3 Credit Note against a Month 2 invoice inherit the parent invoice's pinned 0% Non-VAT regime, while all Month 3 new service invoices apply 7% VAT.

### CUJ 6: Month-End Thai CPA Close, Delayed Vendor Tax Invoice & LINE Capture (External CPA Role — Phase 1B)

*   **Given:** An external Thai CPA holds an `accountant` role with Thai UI locale on the same organization where the founder uses English UI locale; a staff member also forwards receipts via LINE OA.
*   **When:** The founder attaches a vendor's full Tax Invoice received 5 days after a posted PromptPay bank slip (`VAT_INPUT_DEFERRED` → `VAT_INPUT`), and the CPA reviews month-end entries, generates statutory exports, and locks the fiscal period.
*   **Then:**
    1.  LINE OA webhooks verify raw-body HMAC-SHA256, acknowledge in `<200ms`, respond within the `<60s` `replyToken` fast path where possible, and batch async Flex Message notifications to conserve LINE OA Thailand's free-tier monthly push-message quota.
    2.  Attaching the delayed vendor Tax Invoice triggers `TaxInvoiceAttached`, reclassifying `VAT_INPUT_DEFERRED` → `VAT_INPUT` in the Tax Invoice's claim month without double-booking the underlying expense.
    3.  The CPA sees full debit/credit lines, Thai Chart of Accounts (CoA) labels (`name_local`), tax-point status, WHT/VAT breakdowns, and audit reversals without changing the founder's English Founder View.
    4.  Exporting `ภ.พ. 30` (Sales/Purchase VAT reports including `0.00` `CANCELLED` Tax Invoices), `ภ.ง.ด. 3` / `ภ.ง.ด. 53`, `ภ.พ. 36` foreign-service summary CSV, Prior-Period Amendment Diff (`ยื่นเพิ่มเติม`), Thai-font Typst `50 ทวิ` PDFs (Buddhist Era dates and `บาทถ้วน`), Trial Balance, and GL aggregates persisted `ops.document_tax_lines` snapshots (producing identical output regardless of later tax-rate changes) and matches the CPA reference spreadsheet to `0.00` variance.
    5.  Locking the fiscal period acquires `FOR UPDATE` on `ledger.fiscal_periods` and blocks any concurrent or subsequent posting dated inside that period.

### CUJ 7: Under-2-Minute Self-Hosted Local Evaluation (OSS Developer — Phase 1A)

*   **Given:** A developer clones `hotcode-dev/zeroerp` with Docker or Bun + PostgreSQL installed and has no LLM API keys or Telegram/LINE bot tokens.
*   **When:** The developer runs `docker compose up` (or `bun run dev` / `zeroerp dev`) and runs `zeroerp doctor`.
*   **Then:**
    1.  PostgreSQL migrations (`sys.*`, `ops.*`, `ledger.*`, `jobs.*`), seeded demo workspace, Hono API, isolated worker, and SvelteKit (Svelte 5) SPA start in under 2 minutes (after initial image and dependency downloads) on one local origin.
    2.  Uploading a sample receipt in the browser invokes the deterministic `MockExtractor`, stages a draft, allows 1-click approval into the immutable ledger, and exports a balanced Trial Balance CSV.
    3.  `zeroerp doctor` verifies database roles, RLS/immutability triggers, `typst` binary/font availability (for Phase 1B), and optional LLM/Telegram configuration with actionable setup instructions.

---

## Technical Plan (Architecture)

### 1. Monorepo Topology & Acyclic Dependency DAG

ZeroERP uses a 12-workspace acyclic Bun layout enforcing Layer 0–4 boundaries via `dependency-cruiser` (for internal `@zeroerp/*` workspace imports) and custom TypeScript guardrail scripts. Phase 2A–2C packages (`plugin-sdk`, `pack-global`, `connectors`, `ota`) are omitted from the v1 source tree until needed.

```text
Layer 0 — Runtime-Agnostic Contracts (Zero I/O)
  └── packages/contracts          (@zeroerp/contracts)
      • Root export `@zeroerp/contracts` (100% Browser + Bun safe, zero server/DB deps):
        DecimalString, CurrencyCode, FxRateType, FiscalDate, UUIDv7, ActorType, AuthSurface,
        SystemAccountRole, OpsDomainEvent catalog, DraftEnvelope Zod v4 schemas, StructuredLedgerError
      • Server subpath `@zeroerp/contracts/server` (CI-blocked from `apps/app`):
        ZeroErpModule (moduleApiVersion: 1), LocalizationPack (packApiVersion: 1), ExternalConnector,
        McpToolDefinition, Ports (LedgerQueryPort, ModuleStoragePort, BlobStore, DocumentExtractorPort,
        PaymentProofExtractorPort, PaymentProofVerifierPort, PdfRendererPort, ChannelAdapter,
        McpGatewayPort, UsageQuotaPort, OpenDocumentMatchPort, AttachmentDedupePort,
        ChatBindingRbacPort, TaxSnapshotQueryPort, FxRateProviderPort)

Layer 1 — Persistence & Transaction Kernel
  └── packages/db                 (@zeroerp/db)         ──▶ contracts
      • pg (node-postgres) + Kysely client, TransactionManager (Unit of Work), forward SQL migrator,
        LocalFsBlobStore + S3BlobStore adapters, pg-boss client helper
      • Owns `sys.*` schema (13 tables) and `jobs.*` (pg-boss queue)

Layer 2 — Independent Domain Engines & Localization Packs (ZERO cross-imports between siblings)
  ├── packages/core               (@zeroerp/core)       ──▶ contracts, db    (owns `ops.*` + built-in core.* modules)
  ├── packages/ledger             (@zeroerp/ledger)     ──▶ contracts, db    (owns `ledger.*` + core.ledger module)
  └── packages/pack-th            (@zeroerp/pack-th)    ──▶ contracts        (Thai CoA, VAT/WHT, Typst templates/fonts, Mini-QR, BOT FX)

Layer 3 — Composition Root & Protocol / AI / Channel Adapters
  ├── packages/runtime            (@zeroerp/runtime)    ──▶ contracts, db, core, ledger
  │   • Single Composition Root `createZeroErpRuntime({ db, blobStore, modules })`
  │   • ModuleRegistry (built-in + chained optional modules), PostingOrchestrator (1-hop pipeline),
  │     DraftService + UpcasterRegistry, McpGatewayPort impl, IntegrityWatchdogService, TypstRenderer, Telemetry
  ├── packages/mcp                (@zeroerp/mcp)        ──▶ contracts
  │   • Zero-LLM MCP server (`stdio` + stateless per-request Streamable HTTP) + plugin `registerMcpTools`
  ├── packages/ai                 (@zeroerp/ai)         ──▶ contracts
  │   • Tiered extraction (SHA-256 -> PDF/injected PaymentProofExtractor -> Vision LLM -> MockExtractor)
  └── packages/channels           (@zeroerp/channels)   ──▶ contracts
      • Phase 1A: Telegram (`grammy`, webhook + worker polling); Phase 1B: LINE (WebCrypto HMAC + Flex Messages)

Layer 4 — Applications (No cross-app TS imports)
  ├── apps/api                    ──▶ contracts, db, runtime, pack-th, mcp, ai, channels
  │   • Hono on Bun + @hono/zod-openapi + @hono/otel + same-origin static SPA host
  │   • Dedicated worker entrypoint (`apps/api/src/worker.ts`) running pg-boss OCR/PDF/Watchdog + Telegram polling
  ├── apps/app                    ──▶ contracts (root browser export ONLY; CI blocks `@zeroerp/contracts/server` & Node/DB)
  │   • SvelteKit (Svelte 5) static SPA (`@sveltejs/adapter-static`, `ssr = false`, `prerender = false`), `openapi-fetch`
  └── apps/cli                    ──▶ contracts, db, runtime, pack-th, mcp
      • `zeroerp` CLI binary: `dev`, `migrate`, `seed`, `mcp`, `doctor`, `backup`, `ledger verify`

Conformance & Golden Test Harness (Outside Layer 2 packages)
  └── tests/conformance/          ──▶ contracts, db, core, ledger, runtime, pack-th
      • `pack-minimal.stub.ts`, `dual-pack-conformance.test.ts` (Phase 1B G7), `fixtures/cpa-golden/*.json`
```

**CI-Enforced Import Invariants (`.dependency-cruiser.cjs`, internal `@zeroerp/*` workspace imports):**
1. `core` never imports `ledger`; `ledger` never imports `core`.
2. `core` and `ledger` never import `pack-*`, `mcp`, `ai`, or `channels`.
3. `pack-th` internal workspace imports are restricted to `@zeroerp/contracts` (pinned third-party npm libraries such as `decimal.js`, `zod`, `promptparse`, `zxing-wasm`, `bahttext`, `exceljs` are permitted).
4. `mcp`, `ai`, and `channels` internal workspace imports are restricted to `@zeroerp/contracts`; `mcp` never imports `ai`, `channels`, or any LLM SDK.
5. `apps/app` imports root `@zeroerp/contracts` and generated OpenAPI types only (CI blocks `@zeroerp/contracts/server`, Node/Bun built-ins, and all other workspace packages).
6. No cross-app imports (`apps/api`, `apps/app`, `apps/cli` never import one another).

---

### 2. End-to-End Data Flow

```text
  [Telegram / LINE] ──(webhook <200ms)──▶ [apps/api] ──▶ [ops.external_events dedupe] ──▶ [pg-boss jobs.*]
             │                                                                                    │
             │ (routine callback_query: <40B compact token, sync ~20ms TX)       (isolated worker: zeroerp_worker_ro_draft)
             ▼                                                                                    ▼
  [apps/api PostingOrchestrator]  ◀──(human approval only)         [Claude / Cursor] ──▶ [@zeroerp/mcp]   [@zeroerp/ai]
             │                         (Web SPA / PWA / Chat)        (agent_mcp)       (zeroerp_mcp_ro_draft)
             │                                                            │                     │
             │                                                            └──────────┬──────────┘
             │                                                                       ▼
             │                                              [sys.drafts (version, content_sha256, risk_tier)]
             ▼
  [Pre-TX: Fetch required FX rates from ledger.fx_rates (zero DB locks held)]
             │
             ▼
  ┌─────────────────────────── Single PostgreSQL Transaction (`runInOrgTx`) ──────────────────────────┐
  │ 1. SELECT set_config('app.current_org_id', $orgId, true)   + SET LOCAL lock/statement timeouts    │
  │ 2. CAS UPDATE sys.drafts (id, version, content_sha256, status='pending') + FOR UPDATE open docs   │
  │ 3. Pure in-memory: pack.computeDocumentTaxes / Deductions + pack.buildPostingPlan(event, acct, fx)│
  │ 4. Atomic sequence upsert: INSERT/ON CONFLICT ops.document_sequences (monotonic on tax_invoice/50)│
  │ 5. INSERT ops.* doc + issuer_snapshot_jsonb + ops.document_tax_lines + ops.tax_documents + event  │
  │ 6. try { SET LOCAL ROLE zeroerp_ledger_writer;                                                    │
  │          INSERT ledger.journal_entries + ledger.journal_lines                                     │
  │            • BEFORE INSERT entry: force created_xid, FOR SHARE fiscal_period (open/soft_closed)   │
  │            • BEFORE INSERT lines: check created_xid, functional-currency scale & identity         │
  │            • CHECK posted_by_actor_type = 'human'                                                 │
  │    } finally { RESET ROLE; }                                                                      │
  │ 7. Transactional pg-boss outbox enqueue via `{ db: toPgBossDb(tx) }` (PDF render [1B] / notify)   │
  │ 8. COMMIT -> DEFERRED CONSTRAINT TRIGGER: COUNT(*) >= 2, SUM(base_dr) = SUM(base_cr)              │
  └───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

### 3. Persistence, Multi-Tenancy & PostgreSQL-Enforced Ledger Invariants

#### 3.1 Schema Ownership, 5-Role Privilege Matrix & Fail-Closed RLS

*   **Four schemas in one PostgreSQL 19 database:** `sys.*` (`@zeroerp/db`), `ops.*` (`@zeroerp/core`), `ledger.*` (`@zeroerp/ledger`), and `jobs.*` (`pg-boss`).
*   **Dual scoping (`org_id` + `entity_id`):** `org_id` is the tenant isolation boundary; `entity_id` is the legal company boundary within an org (supporting Pre-Incorporation Entity A and Thai Co., Ltd. Entity B side by side).
*   **Bootstrap vs. Migration Separation:** Cluster roles and login credentials are created once outside SQL migrations via `docker/postgres/init-roles.sql` (or hosting provider setup on managed PostgreSQL), so SQL migrations `0001`–`0004` never require cluster `CREATEROLE` privileges.
*   **PostgreSQL Role & Grant Matrix:**

| Role | Attributes | Purpose & Exact Privileges |
| :--- | :--- | :--- |
| `zeroerp_migrator` | `LOGIN` (DDL owner) | Runs forward SQL migrations `0001`–`0004`, initializes `pg-boss` `jobs.*` schema, owns all tables and `SECURITY DEFINER` pre-auth functions. Never used by runtime traffic. |
| `zeroerp_app` | `LOGIN NOINHERIT NOBYPASSRLS` | Primary `apps/api` and `apps/cli` role. Member of `zeroerp_ledger_writer` via `GRANT zeroerp_ledger_writer TO zeroerp_app WITH INHERIT FALSE, SET TRUE` (PostgreSQL 16+). `SELECT, INSERT, UPDATE` on `sys.*`, `ops.*`, `jobs.*`, and mutable `ledger.{accounts,entity_system_accounts,fiscal_periods,fx_rates}` (`DELETE` revoked on `accounts`/`fiscal_periods`); `SELECT` only on `ledger.{journal_entries,journal_lines}`; `EXECUTE` on `sys.resolve_*` functions. |
| `zeroerp_ledger_writer` | `NOLOGIN NOBYPASSRLS` | Accidental-write guardrail assumed strictly inside `@zeroerp/ledger`'s `withLedgerWriterRole(tx, fn)` (`try { SET LOCAL ROLE ... } finally { RESET ROLE }`). `USAGE` on `ledger`; `SELECT, INSERT` on `ledger.{journal_entries,journal_lines}`; `SELECT` on `ledger.accounts`; `SELECT, UPDATE` on `ledger.fiscal_periods` (required for `FOR SHARE` lock). Zero writes to `ops.*`, `sys.*`, or `jobs.*`. |
| `zeroerp_mcp_ro_draft` | `LOGIN NOBYPASSRLS` | Dedicated pool for `@zeroerp/mcp` (`McpGatewayPort`). `SELECT` on `sys.{entities,org_modules,drafts,draft_revisions}`, `ops.*`, `ledger.*`; `INSERT, UPDATE` on `sys.drafts` (guarded by trigger blocking changes to `risk_tier`/`warnings_jsonb`/`status` + RLS `WITH CHECK (status = 'pending' AND entity_id = ...)`); `SELECT, INSERT` only on append-only `sys.draft_revisions`. Zero `ledger.*` or `ops.*` write privileges. |
| `zeroerp_worker_ro_draft` | `LOGIN NOBYPASSRLS` | Dedicated pool for `apps/api/src/worker.ts` (parsing untrusted uploads and rendering PDFs). `SELECT, INSERT, UPDATE, DELETE` on `jobs.*`; `SELECT, INSERT, UPDATE` on `sys.drafts`; `SELECT, INSERT` on `sys.draft_revisions`, `sys.org_usage_ledger`, `ops.attachments`, `ops.payment_proof_fingerprints`; `UPDATE` on `ops.tax_documents` (strictly `pdf_attachment_sha256` column); `SELECT` on lookup and read-only Watchdog tables; `EXECUTE` on `sys.resolve_chat_binding`. Zero `zeroerp_ledger_writer` membership and zero writes to finalized `ops.commercial_documents` or `ledger.*`. |

*   **Fail-Closed RLS & Pre-Auth Bootstrap:** `sys.orgs` and `sys.users` are global non-RLS tables. Every `org_id`-scoped table across `sys.*`, `ops.*`, and `ledger.*` runs `ALTER TABLE ... ENABLE ROW LEVEL SECURITY; ALTER TABLE ... FORCE ROW LEVEL SECURITY;` with policy `org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid` (applied to `USING` and `WITH CHECK`, returning 0 rows when unset). To prevent unauthenticated lookup deadlocks before `org_id` is known, `0002_sys_schema.sql` defines four narrow `SECURITY DEFINER` resolver functions owned by `zeroerp_migrator` (`SET search_path = pg_catalog, sys`): `sys.resolve_login(email_normalized)`, `sys.resolve_session(token_hash)`, `sys.resolve_api_key(key_hash)`, and `sys.resolve_chat_binding(channel, external_user_id)`, returning only the resolved identity tuple `(org_id, entity_id, user_id, role, actor_type, scopes)` while keeping direct table scans fail-closed. In addition, `zeroerp_mcp_ro_draft` policies enforce `entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid` across `sys.drafts`, `ops.*`, and `ledger.*`.
*   **Cross-Entity FK Protection & One-Way Schema Coupling:** Entity-scoped parent tables declare `UNIQUE (entity_id, id)` and child tables enforce composite foreign keys (including `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`, `FOREIGN KEY (entity_id, reverses_entry_id) REFERENCES ledger.journal_entries (entity_id, id)`, and `FOREIGN KEY (entity_id, journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED` from `ops.*`). `ledger.journal_entries` stores opaque `(source_module, source_type, source_event_id)` with `UNIQUE (entity_id, source_event_id)` and zero foreign keys pointing back to `ops.*`.

#### 3.2 Monetary Precision, Multi-Currency & Functional Balance

*   All monetary amounts use PostgreSQL `NUMERIC(20,6)` and exchange rates use `NUMERIC(20,10)`. Never `FLOAT` or JS `number`.
*   Wire/JSON payloads represent amounts and rates as branded decimal strings (`DecimalString`); TypeScript arithmetic uses `decimal.js` with pack-configured rounding (`ROUND_HALF_UP` for Thailand) and a designated `ROUNDING_VARIANCE` system account for `±0.01` rounding residuals.
*   Core `ledger.journal_entries` and `ledger.journal_lines` invariants (complete DDL for all 34 tables appears in the Detailed Implementation Plan):
    *   `ledger.journal_entries`: UUIDv7 `id`, `org_id`, `entity_id` (`FK (org_id, entity_id)` → `sys.entities`), `entry_date DATE` (evaluated in `sys.entities.timezone`), `entry_type IN ('standard', 'reversal', 'opening_balance', 'fx_revaluation', 'closing')`, `reverses_entry_id` (`FK (entity_id, reverses_entry_id)` + partial `UNIQUE (entity_id, reverses_entry_id) WHERE reverses_entry_id IS NOT NULL` blocking concurrent double-reversals), `source_module`, `source_type`, `source_event_id` (`UNIQUE (entity_id, source_event_id)`), `posted_by_actor_type TEXT NOT NULL CHECK (posted_by_actor_type = 'human')`, `posted_by_user_id`, `trace_id`, `attachment_sha256`, `created_xid xid8 NOT NULL` (forced via trigger), `posted_at TIMESTAMPTZ`.
    *   `ledger.journal_lines`: UUIDv7 `id`, `org_id`, `entity_id`, `entry_id`, `account_id` (composite entity FKs), `tx_currency CHAR(3)`, `tx_debit`/`tx_credit NUMERIC(20,6)`, `fx_rate NUMERIC(20,10) > 0`, `fx_rate_type IN ('identity', 'central_bank_buy', 'central_bank_sell', 'mid', 'execution')`, `fx_rate_source`, `fx_rate_date DATE`, `base_debit`/`base_credit NUMERIC(20,6)`, `is_functional_adjustment BOOLEAN NOT NULL DEFAULT false`. The row `CHECK` enforces `(NOT is_functional_adjustment AND ((base_debit > 0 AND base_credit = 0 AND tx_debit > 0 AND tx_credit = 0) OR (base_credit > 0 AND base_debit = 0 AND tx_credit > 0 AND tx_debit = 0))) OR (is_functional_adjustment AND tx_debit = 0 AND tx_credit = 0 AND ((base_debit > 0 AND base_credit = 0) OR (base_credit > 0 AND base_debit = 0)))`—allowing TAS 21 / IAS 21 `fx_revaluation` and `ROUNDING_VARIANCE` base-only lines without corrupting foreign-currency balances.

#### 3.3 DB-Enforced Immutability, Balance, Period Locking & Gapless Sequences

1.  **Scoped append-only immutability:** In `0003_ledger_schema.sql` (after table creation), `REVOKE UPDATE, DELETE, TRUNCATE ON ledger.journal_entries, ledger.journal_lines FROM zeroerp_app, zeroerp_ledger_writer, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;` plus unconditional `BEFORE UPDATE OR DELETE` trigger raising `ERRCODE = 'P0001'` (`LEDGER_IMMUTABLE_ENTRY`). Mutable `ledger.{accounts,entity_system_accounts,fiscal_periods,fx_rates}` remain updatable by `zeroerp_app` subject to state-transition triggers (`locked` fiscal periods cannot transition back; accounts are soft-archived only).
2.  **Post-commit line-append guard & unspoofable `created_xid`:** A `BEFORE INSERT` trigger on `ledger.journal_entries` overwrites `NEW.created_xid := pg_current_xact_id()`. A `BEFORE INSERT` trigger on `ledger.journal_lines` rejects inserts where `ledger.journal_entries.created_xid <> pg_current_xact_id()` (`LEDGER_POST_COMMIT_APPEND`), validates functional-currency identity (`tx_currency = functional_currency => fx_rate = 1 AND tx = base`), enforces entity minor-unit scale on `base_debit`/`base_credit`, and restricts `is_functional_adjustment = true` to `entry_type = 'fx_revaluation'` or `ROUNDING_VARIANCE`.
3.  **Single-execution deferred balance check:** `CREATE CONSTRAINT TRIGGER ... AFTER INSERT ON ledger.journal_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW` runs once per entry at `COMMIT`, asserting `COUNT(*) >= 2`, `SUM(base_debit) = SUM(base_credit)` (`LEDGER_UNBALANCED_ENTRY`), and `SUM(tx_debit) = SUM(tx_credit)` whenever all non-adjustment lines share one currency.
4.  **Race-free fiscal periods (`open` / `soft_closed` / `locked`):** `ledger.fiscal_periods` enforces `EXCLUDE USING gist (entity_id WITH =, daterange(start_date, end_date, '[]') WITH &&)` with `status IN ('open', 'soft_closed', 'locked')`. The `BEFORE INSERT` trigger on `ledger.journal_entries` acquires `SELECT status FROM ledger.fiscal_periods WHERE entity_id = NEW.entity_id AND NEW.entry_date BETWEEN start_date AND end_date FOR SHARE`. If `NOT FOUND`, it raises `LEDGER_PERIOD_NOT_FOUND`; if `'locked'`, it raises `LEDGER_PERIOD_LOCKED`; if `'soft_closed'`, it blocks operational subledger posting while allowing CPA `ManualJournalPosted`, `PeriodFXRevaluationPosted`, and `entry_type = 'closing'` entries. Closing a period acquires `FOR UPDATE`.
5.  **Entity timezone `DATE` rule:** Business and tax dates (`entry_date`, `issue_date`, `tax_date`) are stored as PostgreSQL `DATE` evaluated in `sys.entities.timezone` (such as `Asia/Bangkok`), preventing `00:00–06:59 ICT` transactions on the 1st of a month from shifting into the prior UTC month.
6.  **Transaction I/O and timeout rule:** Zero network I/O is permitted inside database transactions. `runInOrgTx` applies `SET LOCAL lock_timeout = '2s'` and `SET LOCAL statement_timeout = '5s'` per posting transaction (never pool-wide, preventing aborts on `pg-boss` sweeps or full-year GL queries).
7.  **Gapless statutory sequences:** `ops.document_sequences (org_id, entity_id, branch_code, doc_type, period_key, last_seq, last_issued_doc_date)` enforces `UNIQUE (entity_id, branch_code, doc_type, period_key)` (`period_key = 'YYYY-MM'` for Tax Invoices, `'YYYY'` for `50 ทวิ`) and allocates via atomic `INSERT ... ON CONFLICT DO UPDATE ... WHERE (NOT $enforce_monotonic OR last_issued_doc_date IS NULL OR EXCLUDED.last_issued_doc_date >= last_issued_doc_date) RETURNING last_seq`. Monotonic date validation applies strictly to Thai output `tax_invoice` and `wht_certificate` series (never purchase bills or expenses), immediately prior to inserting `ops.tax_documents`, `ops.domain_events`, and `ledger.*` so minted numbers are persisted immutably.

---

### 4. Ops ↔ Ledger 1-Hop Posting Pipeline (`PostingOrchestrator`) & Domain Event Contract

Instead of an arbitrary synchronous event listener bus, `@zeroerp/runtime`'s **`PostingOrchestrator`** executes a single-hop unidirectional pipeline:

1.  **Pre-transaction FX lookup:** Fetch required exchange rates from `ledger.fx_rates` (`rate_date <= $date ORDER BY rate_date DESC LIMIT 1` for weekend/holiday fallback, or manual/execution override) before opening the transaction.
2.  **In-transaction row locks & pure plan generation:** Inside `runInOrgTx`, acquire `FOR UPDATE` locks on `sys.drafts` (CAS checking `id`, `version`, `content_sha256`, `status = 'pending'`) and referenced open `ops.commercial_documents` (preventing concurrent over-settlement races), then compute taxes/deductions (`pack.computeDocumentTaxes` / `pack.computeSettlementDeductions`) and the pure in-memory journal plan via `pack.buildPostingPlan(event, accounts, fx)` (`<0.5ms`, zero I/O).
3.  **In-transaction atomic writes:** Allocate `ops.document_sequences` (when required) → write `ops.*` records + `issuer_snapshot_jsonb` + `ops.document_tax_lines` (single authoritative persisted tax snapshot store) + `ops.tax_documents` + `ops.domain_events` → execute `withLedgerWriterRole(tx, () => ledger.postEntry(tx, plan))` → enqueue `pg-boss` outbox jobs via `{ db: toPgBossDb(tx) }` → `COMMIT`.

```ts
export type ActorType = 'human' | 'agent_mcp' | 'system_worker';
export type AuthSurface = 'web_cookie' | 'jwt_bearer' | 'chat_paired' | 'mcp_token';

export interface HumanPostingActor {
  type: 'human';
  userId: string;
  authSurface: 'web_cookie' | 'jwt_bearer' | 'chat_paired';
  sessionId?: string;          // present for web_cookie / jwt_bearer
  chatBindingId?: string;      // present for chat_paired
  externalMessageId?: string;  // present for chat_paired
}

export interface DomainEventEnvelope<TType extends OpsEventType = OpsEventType, TPayload = unknown> {
  eventId: string;             // UUIDv7 — written to ledger.journal_entries.source_event_id
  eventType: TType;
  schemaVersion: number;
  orgId: string;
  entityId: string;
  occurredAt: string;          // ISO-8601 UTC
  accountingDate: FiscalDate;  // YYYY-MM-DD (sys.entities.timezone)
  actor: HumanPostingActor;
  correlationId: string;       // OpenTelemetry trace_id
  idempotencyKey: string;
  payload: TPayload;
}

export type OpsEventType =
  | 'SalesInvoicePosted'
  | 'PurchaseBillPosted'
  | 'SettlementPosted'           // N:M SettlementAllocation[] + bookingFx + settlementFx + bankFees[] + deductions[]
  | 'AdvanceReceived'            // Pre-invoice deposit liability; triggers Thai deposit tax-point immediately
  | 'AdvanceApplied'             // Applies deposit liability against final commercial invoice without double-taxing
  | 'CreditNotePosted'           // Carries originalDocumentId, originalTaxInvoiceNo?, reasonCode; splits unpaid Undue VAT vs paid §86/10 CN
  | 'DebitNotePosted'
  | 'TaxInvoiceAttached'         // Links delayed vendor Tax Invoice to posted payment slip; reclassifies VAT_INPUT_DEFERRED -> VAT_INPUT
  | 'ManualJournalPosted'        // CPA adjustments, opening balances, and year-end 'closing' entries
  | 'EntryReversed'              // Reverses non-subledger entry or orchestrator-authorized Void / Edit-and-Correct pair
  | 'PeriodFXRevaluationPosted'; // TAS 21 / IAS 21 period-end unrealized FX (Phase 1 manual; Phase 2 automated)

export type OpsDomainEvent = DomainEventEnvelope<OpsEventType, OpsEventPayloadMap[OpsEventType]>;
```

**Subledger Reversal Rule, `Edit & Correct` & Structured Errors:**
*   Direct manual reversals against subledger control accounts (`AR_CONTROL`, `AP_CONTROL`, `CASH_DEFAULT`, `VAT_*`, `WHT_*`) are blocked by `@zeroerp/ledger` (`SUBLEDGER_DIRECT_REVERSAL_FORBIDDEN`). Authorized reversals pass an explicit `orchestratorAuthorized: true` flag from `PostingOrchestrator`'s `Edit & Correct`, `Void`, or `CreditNote` flows.
*   **Non-mutating `Edit & Correct`:** `ops.commercial_documents` never overwrites posted financial fields in place. Instead, `Edit & Correct` marks the prior document `status = 'superseded'` with `reversal_journal_entry_id`, inserts a replacement document linked via `supersedes_document_id`, and posts the reversing + replacement ledger entries atomically (dated in the earliest open period when the original period is locked; returns `NO_OPEN_FISCAL_PERIOD` if none exists). If the original document was included in a locked VAT/WHT period, the replacement carries `tax_reporting_action = 'prior_period_amendment'` so it never corrupts the current open month's `ภ.พ. 30` / `ภ.ง.ด. 53` and appears in the Prior-Period Amendment Diff (`ยื่นเพิ่มเติม`).
*   Every validation or posting rollback returns a typed `StructuredLedgerError`: `{ code, userMessage, technicalDetail, recoveryHint, fixTarget }` so the SPA renders inline recovery controls and external MCP agents receive actionable feedback.

---

### 5. Unified Module System (`ZeroErpModule`), `LocalizationPack` & Lifecycle Migrations

#### 5.1 Unified Module System (Built-In Non-Disableable vs. Optional Chained Modules)

Every business capability registers through one unified **`ZeroErpModule`** (`moduleApiVersion: 1`, exported from `@zeroerp/contracts/server`) managed by `ModuleRegistry` in `@zeroerp/runtime` and persisted per org in `sys.org_modules (org_id, module_id, builtin, enabled, config_jsonb, enabled_at)`. Module IDs use URL-safe single-segment slugs matching `^[a-z][a-z0-9._-]{1,63}$` (storing npm package names separately in `packageName`).

*   **Built-In System Modules (`builtin: true` — Fixed & Non-Disableable):** Automatically seeded as `enabled = true` upon org creation; attempting to disable returns domain error `MODULE_BUILTIN_LOCKED` (HTTP `400`). Built-in modules live in trusted `@zeroerp/ledger` and `@zeroerp/core`, exposing canonical `/api/v1/*` routes while exercising the same registry metadata, service contracts, and dependency graph as optional modules:
    *   `core.ledger` (`@zeroerp/ledger` — immutable double-entry ledger, CoA, fiscal periods, FX)
    *   `core.parties` (`@zeroerp/core` — shared contacts, items, attachments)
    *   `core.invoicing` (`@zeroerp/core` — sales invoices, credit/debit notes, receipts, tax documents, sequences)
    *   `core.expenses` (`@zeroerp/core` — purchase bills, receipts, payment-proof matching)
    *   `core.settlements` (`@zeroerp/core` — N:M payments, realized FX, advance deposits, CSV import)
*   **Optional Modules (`builtin: false` — Toggleable Per Org):**
    *   `kind: 'localization'` (`id: 'pack.th'`, `packageName: '@zeroerp/pack-th'`; Phase 2A `pack.global`) — extends `ZeroErpModule` with `LocalizationPack`. Each legal entity binds its active pack in `sys.entities.active_pack_id`; attempting to disable a localization module referenced by any active entity in the org returns `MODULE_IN_USE_BY_ENTITY` (HTTP `409`).
    *   `kind: 'connector'` (Phase 2A `@zeroerp/connectors`) — extends `ZeroErpModule` with `ExternalConnector`.
    *   `kind: 'feature'` (Phase 2+ add-ons such as CRM, Projects, Inventory) — mounts dynamic HTTP routes at `/api/v1/m/:moduleId/*`, drafts (`<moduleId>.<kind>`), MCP tools, and UI slots.

```ts
export interface ZeroErpModule {
  readonly moduleApiVersion: 1;
  readonly id: string;                           // URL-safe slug: 'core.invoicing', 'pack.th', 'ext.crm'
  readonly packageName?: string;                 // npm package name, e.g. '@zeroerp/pack-th'
  readonly version: string;                      // semver
  readonly kind: 'system' | 'feature' | 'localization' | 'connector';
  readonly builtin: boolean;                     // true => cannot be disabled
  readonly requires?: Readonly<Record<string, string>>;         // hard semver deps
  readonly optionalRequires?: Readonly<Record<string, string>>; // soft semver deps used only when enabled for org
  readonly configSchema?: z.ZodType;             // validated into sys.org_modules.config_jsonb
  readonly partyExtensionSchema?: z.ZodType;     // validated into ops.contacts.ext[moduleId]
  readonly documentExtensionSchema?: z.ZodType;  // validated into ops.commercial_documents.ext[moduleId]
  readonly recordSchemas?: Readonly<Record<string, { currentVersion: number; schema: z.ZodType; upcasters?: Record<number, (raw: unknown) => unknown> }>>;
  provideServices?(ctx: ModuleServiceContext): Record<string, unknown>;
  registerRoutes?(ctx: ModuleRouteContext): ModuleRouteHandler; // mounted at /api/v1/m/:moduleId/* (optional modules)
  registerDraftHandlers?(ctx: ModuleDraftContext): DraftHandlerMap;
  registerMcpTools?(ctx: McpToolRegistrationContext): McpToolDefinition[]; // Read+Draft-Only
  readonly ui?: {
    navItems?: readonly ModuleNavSlot[];
    tier1Schemas?: readonly Tier1UiSchema[];     // Phase 2A declarative JSON schemas
    tier2Pages?: readonly Tier2HtmlJsPage[];     // Phase 2C self-hosted Web only
  };
}
```

**Chained Module Dependencies, Multi-Replica Sync & Inter-Module Calls (`A → B → C`):**
*   **Topological Resolution & Cycle Rejection:** `ModuleRegistry` constructs the transitive dependency graph and validates topological order via Kahn's algorithm at startup and on every `sys.org_modules` mutation. Circular chains fail with `MODULE_DEPENDENCY_CYCLE` (HTTP `400`); missing modules or semver violations fail with `MODULE_DEPENDENCY_MISSING` or `MODULE_VERSION_INCOMPATIBLE` (HTTP `422`), reporting the full dependency path (`A → B@^1.2.0 → C@^1.0.0`).
*   **Explicit Transitive Enable / Disable:** Enabling `A` when transitive dependencies `[C, B]` are disabled for the org returns `MODULE_DEPENDENCIES_DISABLED` (HTTP `409`) unless the admin passes `enableWithDependencies: true` (enabling `C → B → A` atomically in one transaction). Disabling `C` checks the full reverse closure (`[B, A]`) and returns `MODULE_DEPENDENCY_CONFLICT` (HTTP `409`) unless `cascadeDisable: true` is passed (always rejecting if any module in the chain is `builtin: true` or bound to `sys.entities.active_pack_id`).
*   **Per-Org Service Proxy & Multi-Replica Invalidation:** Startup registration instantiates module metadata once; per-request execution wraps `ctx.modules.getService<TB>('ext.b')` in an org-scoped proxy verifying both static declaration (`requires` / `optionalRequires`) and live `sys.org_modules.enabled` state for the current `org_id` (throwing `MODULE_UNDECLARED_DEPENDENCY` or `MODULE_DISABLED` otherwise). Mutations to `sys.org_modules` execute `NOTIFY zeroerp_org_modules_changed, '<org_id>'` so all API replicas and `worker.ts` invalidate cached per-org module enablement maps immediately.
*   **In-Flight Drafts & Jobs on Disable:** Disabling a module (or cascade) hides its `/api/v1/m/:moduleId/*` routes, MCP tools, and nav items, transitions pending `sys.drafts` owned by that module to `status = 'module_disabled'`, and causes `worker.ts` to skip queued jobs for disabled modules while **never deleting** historical `ledger.*` entries or `ops.domain_events`.

**Mandatory Module Security Guardrails:**
1.  **Zero Raw `DbTx` & Zero DDL for Optional Modules:** Optional modules never `ALTER` `ops.*` or `ledger.*` and **never receive a raw `zeroerp_app` `DbTx`**. They persist module-owned records exclusively through `ModuleStoragePort` backed by `ops.module_records (org_id, entity_id, module_id, record_type, record_id, schema_version, unique_key, sort_key, data_jsonb)` (binding `org_id`, `entity_id`, and `module_id` internally under `FORCE ROW LEVEL SECURITY`) and store namespaced metadata under `ext[moduleId]` validated by Zod v4 schemas.
2.  **Server-Side Split Trust:** On multi-tenant Cloud SaaS (Phase 3), in-process `ZeroErpModule` execution is restricted strictly to first-party audited modules; third-party Cloud integrations execute out-of-process via MCP and webhooks. Third-party in-process modules are permitted only on self-hosted root-trust deployments.
3.  **Zero Accounting/AI Bypass:** All financial posting across module chains must flow through `@zeroerp/runtime`'s human-approved `PostingOrchestrator`. Module MCP tools execute exclusively through `McpGatewayPort` on `zeroerp_mcp_ro_draft` and session-bound `entity_id`.

#### 5.2 Core Primitives Enabling Zero Country Conditionals

*   **Commercial vs. Tax Documents:** `ops.commercial_documents` (`invoice`, `bill`, `receipt`, `credit_note`, `debit_note`, `advance_deposit`) is separate from `ops.tax_documents` (`tax_invoice`, `tax_credit_note`, `wht_certificate`). One commercial service invoice links to `0..N` tax documents through `ops.payment_allocations`.
*   **Line-Level Tax Primitives:** Every document line carries `tax_point: 'accrual' | 'cash'`, `tax_deductibility: 'deductible' | 'non_deductible' | 'exempt'`, `is_reverse_charge: boolean` (supporting Thai `ภ.พ. 36` [P.P. 36] / `ภ.ง.ด. 54` [P.N.D. 54]), `tax_borne_by: 'payee' | 'payer_one_time' | 'payer_recurring'`, and `is_continuous_contract: boolean` (supporting Tor.Por. 4/2528 WHT on recurring `<฿1,000` service contracts). Counterparties carry `legal_type: 'individual' | 'corporate' | 'foreign_corporate'`.
*   **Semantic System Accounts:** `@zeroerp/ledger` resolves automated posting targets strictly through `ledger.entity_system_accounts (org_id, entity_id, role, account_id)` using canonical `SystemAccountRole` enums: `AR_CONTROL`, `AP_CONTROL`, `CASH_DEFAULT`, `BANK_FEES_EXPENSE`, `ADVANCE_DEPOSIT_LIABILITY`, `VENDOR_ADVANCES`, `FX_GAIN_REALIZED`, `FX_LOSS_REALIZED`, `FX_GAIN_UNREALIZED`, `FX_LOSS_UNREALIZED`, `ROUNDING_VARIANCE`, `VAT_OUTPUT`, `VAT_OUTPUT_DEFERRED`, `VAT_INPUT`, `VAT_INPUT_DEFERRED`, `WHT_PAYABLE`, `WHT_RECEIVABLE`, `WHT_ABSORBED_EXPENSE`, `OPENING_BALANCE_EQUITY`, `OWNER_EQUITY`, and `RETAINED_EARNINGS`.

#### 5.3 `LocalizationPack` (`packApiVersion: 1`) & `ExternalConnector` Contracts

Both `LocalizationPack` and `ExternalConnector` extend `ZeroErpModule` (`kind: 'localization'` and `kind: 'connector'`). Payment and bank integrations stay decoupled in `ExternalConnector` so Thai companies running `pack.th` can also run global connectors without conflict.

```ts
export interface LocalizationPack extends ZeroErpModule {
  readonly kind: 'localization';
  readonly packApiVersion: 1;
  readonly countryCode: string;                  // 'TH' | 'XX' (minimal stub)
  coaTemplate(): CoaSeedPlan;                    // name_en, name_local, SystemAccountRole map
  computeDocumentTaxes(ctx: TaxContext, asOfDate: FiscalDate): TaxComputationResult;
  computeSettlementDeductions(ctx: SettlementTaxContext, asOfDate: FiscalDate): DeductionResult;
  buildPostingPlan(event: OpsDomainEvent, accounts: SystemAccountMap, fx: LockedFxMap): JournalEntryPlan;
  formatters: {
    formatLegalDate(date: FiscalDate, locale: string): string;     // e.g. Buddhist Era CE+543
    formatAmountInWords(amount: DecimalString, currency: string, locale: string): string; // Thai bahttext
    formatSubUnitCode?(code: string, locale: string): string;      // e.g. '00000' -> 'สำนักงานใหญ่' (Head Office)
  };
  statutoryReports: readonly StatutoryReportDefinition[];          // Pure formatters over TaxSnapshotQueryPort DTOs
  resolveDocumentTemplate?(kind: StatutoryDocKind): DocumentTemplateSpec; // Template path + fontDirs for PdfRendererPort
  paymentProofExtractor?: PaymentProofExtractorPort;               // Pure extractor (e.g. PromptPay Mini-QR)
  paymentProofVerifier?: PaymentProofVerifierPort;                 // Optional external verifier (e.g. EasySlip / SlipOK)
  fxRateProvider?: FxRateProviderPort;                             // Optional central bank daily rate importer (e.g. BOT)
  eInvoiceSerializer?: EInvoiceSerializerPort;                     // Phase 2C: ETDA CII XML / UBL 2.1 PEPPOL
  documentSigner?: DocumentSignerPort;                             // Phase 2C: .p12 / KMS / HSM
}

export interface ExternalConnector extends ZeroErpModule {
  readonly kind: 'connector';
  readonly connectorApiVersion: 1;
  readonly providerKey: string;                  // e.g. 'stripe', 'wise', 'iso20022_camt053'
  syncExternalEvents(ctx: ConnectorSyncContext): Promise<ExternalEventBatch>; // Writes ops.external_events -> sys.drafts only
  handleWebhook?(req: Request, ctx: ConnectorWebhookContext): Promise<Response>;
}
```

#### 5.4 `@zeroerp/pack-th` (`id: 'pack.th'`) Specifics & Lifecycle Cutover Mechanics

*   **Thai WHT Gross-Up Rules:**
    *   `'payee'` (payee bears WHT): `wht = base * r`; cash remitted = `base - wht`.
    *   `'payer_one_time'` (`ออกให้ครั้งเดียว`, payer absorbs WHT once): assessable income on `50 ทวิ` = `base * (1 + r)`; `wht = base * r * (1 + r)` (e.g., on `฿10,000` at 3%: `฿309.00`); vendor receives `฿10,000.00`, payer books `WHT_ABSORBED_EXPENSE ฿309.00`.
    *   `'payer_recurring'` (`ออกให้ตลอดไป`, payer absorbs WHT indefinitely): `gross = base / (1 - r)`; `wht = gross - base` (e.g., on `฿10,000` at 3%: `฿309.28`); vendor receives `฿10,000.00`, payer books `WHT_ABSORBED_EXPENSE ฿309.28`.
*   **Thai Statutory Rendering & PromptPay Mini-QR:** Phase 1B renders `50 ทวิ`, Tax Invoices, Receipts, and Credit Notes using **Typst** (`>= 0.13`, native HarfBuzz Thai shaping for stacked vowels/tone marks; `--pdf-standard a-3b` ready for Phase 2C ETDA PDF/A-3) invoked safely via `Bun.spawn(['typst', 'compile', '--root', rootDir, '--font-path', fontDir, '--ignore-system-fonts', ...])` reading JSON data from a temp file inside `--root` (zero template string interpolation, eliminating template injection and `ARG_MAX` limits). Phase 1A decodes PromptPay Mini-QR via `promptparse` + `zxing-wasm` (`prepareZXingModule({ wasmBinary })` loaded from disk), storing `(proof_kind = 'th_promptpay_qr', external_ref = "${sendingBank}:${transRef}")` in `ops.payment_proof_fingerprints` to block duplicate replays before invoking an optional external slip verifier (such as EasySlip or SlipOK) or Vision LLM. Unverified slips receive `DraftWarningCode = 'UNVERIFIED_QR_FALLBACK'` and force `risk_tier = 'needs_attention'`.
*   **Pre-Incorporation Personal → Thai Co., Ltd. Cutover (Phase 1B):** Provisions a **new `entity_id`** (legal persons are never mutated in place), runs selective Master Data Clone (Contacts/Items copied with fresh IDs and sequences, isolated ledger history), and stages manual `opening_balance` entries for Entity B's initial registered capital/balances against `OPENING_BALANCE_EQUITY`. Every finalized document persists `issuer_snapshot_jsonb` so re-rendered historical PDFs never drift.
*   **Mid-Year Non-VAT → VAT 7% Cutover (Phase 1B):** Evaluates effective-dated `ops.entity_tax_registrations (org_id, entity_id, tax_regime, effective_from, effective_to, registration_number, branch_code)` protected by `EXCLUDE USING gist` against `tax_date` for new standalone documents. Every posted document pins `(pack_id, pack_version, tax_regime)` and persists its immutable tax breakdown in `ops.document_tax_lines`. Credit Notes, Debit Notes, and settlements referencing an existing commercial document **inherit the parent document's pinned tax regime** (preserving 0% Non-VAT on pre-VAT invoices).
*   **Dual-Pack CI Conformance Gate (`G7`, Phase 1B):** `tests/conformance/dual-pack-conformance.test.ts` runs Core and Ledger integration tests against both `@zeroerp/pack-th` and `pack-minimal` (flat 0%/5% stub) verifying Core and Ledger execute without Thai-specific rules.

---

### 6. AI Staging (`sys.drafts`), Read+Draft-Only MCP, Tiered OCR & Channels

#### 6.1 `sys.drafts` Staging State Machine & Concurrency

All AI, OCR, CSV-import, and MCP writes land in `sys.drafts` with append-only `sys.draft_revisions` tracking every OCR, MCP, and human edit:

| Field Group | Columns & Constraints |
| :--- | :--- |
| **Identity & Scoping** | `id UUID PK` (UUIDv7), `org_id UUID NOT NULL`, `entity_id UUID NOT NULL` (`FK (org_id, entity_id)` → `sys.entities`), `module_id TEXT NOT NULL DEFAULT 'core.expenses'`, `kind TEXT NOT NULL` (`core.expense \| core.invoice \| core.payment \| core.journal \| core.credit_note \| core.advance_deposit \| <moduleId>.<kind>`) |
| **State & Risk** | `status TEXT NOT NULL CHECK (status IN ('pending','posted','rejected','superseded','module_disabled'))`, `risk_tier TEXT NOT NULL CHECK (risk_tier IN ('routine','needs_attention'))`, `warnings_jsonb JSONB NOT NULL DEFAULT '[]'` (server-computed only) |
| **Versioning & Payload** | `schema_version INTEGER NOT NULL DEFAULT 1`, `version INTEGER NOT NULL DEFAULT 1`, `payload_jsonb JSONB NOT NULL`, `content_sha256 TEXT NOT NULL` |
| **Provenance & Dedupe** | `source_actor TEXT NOT NULL`, `source_channel TEXT NOT NULL`, `external_message_id TEXT`, `attachment_sha256 TEXT`, `idempotency_key TEXT`, `committed_ref UUID`, `expires_at TIMESTAMPTZ` (`DEFAULT now() + interval '90 days'`). Unique constraints: `UNIQUE (entity_id, source_channel, external_message_id) WHERE external_message_id IS NOT NULL` and `UNIQUE (entity_id, idempotency_key) WHERE idempotency_key IS NOT NULL`. |

*   **Schema evolution:** An explicit **Upcaster Registry** (`v1 -> v2 -> current`) migrates pending JSONB draft payloads to the current schema version on read across deployments; un-upcastable drafts display an explicit re-extract state rather than HTTP `500`.
*   **Atomic CAS approval:** Every Web and Telegram/LINE approve action transmits `(draft_id, expected_version, content_sha256)` (or 12-hex prefix in compact Telegram callbacks) and runs `UPDATE sys.drafts SET status = 'posted', version = version + 1 WHERE id = $1 AND version = $2 AND content_sha256 LIKE $3 || '%' AND status = 'pending' RETURNING *` inside the posting transaction. Mismatches return `409 Conflict` with a plain-English field diff (and `DRAFT_VERSION_CONFLICT` snapshot for MCP clients).

#### 6.2 Three-Layer Read+Draft-Only MCP Enforcement & Plugin MCP Tools

1.  **Credential Layer:** MCP uses scoped Personal Access Tokens (PATs) or OAuth tokens carrying immutable `actor_type = 'agent_mcp'` and session-bound `entity_id` (LLM arguments cannot switch entities arbitrarily), with draft-creation rate limits (`60 drafts/hour/key`).
2.  **API Middleware Layer:** Hono auth middleware rejects `actor.type !== 'human'` with `403 Forbidden` on approve, post, period-lock, export, and admin routes.
3.  **PostgreSQL & Gateway Layer:** `@zeroerp/mcp` interacts with PostgreSQL exclusively through `McpGatewayPort` (`packages/runtime/src/mcp-gateway.ts`) on the `zeroerp_mcp_ro_draft` pool with both `app.current_org_id` and `app.current_entity_id` set via `set_config(..., true)`. `McpGatewayPort` masks sensitive PII (Thai National IDs, bank account numbers, salaries) on read projections. Database triggers and `WITH CHECK` policies prevent `zeroerp_mcp_ro_draft` from setting `status = 'posted'` or altering server-computed `risk_tier` / `warnings_jsonb`, and `sys.draft_revisions` permits `SELECT, INSERT` only.
4.  **Stateless Per-Request MCP & Plugin Tools:** `@zeroerp/pack-th` (Phase 1B) and optional modules declare Zod v4 MCP tools via `registerMcpTools()`. `@zeroerp/mcp` supports `StdioServerTransport` (`zeroerp mcp`) and **per-request stateless `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })`** mounted in Hono with both `Host` and `Origin` allowlist checks (preventing shared concurrent transport corruption and localhost DNS-rebinding/CSRF attacks). Tool outputs return plain Markdown tables and clickable `apps/app` approval deep-links (never custom in-app chat directive syntax).

#### 6.3 Tiered Cost-Bounded OCR (`@zeroerp/ai`) & Channels (`@zeroerp/channels`)

*   **Tiered extraction:** (1) `ops.attachments.sha256` deduplication (`$0`) → (2) digital PDF text (`unpdf`) + injected `PaymentProofExtractorPort` PromptPay Mini-QR decode (`$0` LLM cost) → (3) `2048px` max-dimension downscale (`sharp`) + user-supplied (BYOK) `gemini-2.5-flash` Vision LLM via `@google/genai` with Zod v4 structured output → (4) escalation to `gemini-2.5-pro` only when field confidence `< 0.85` or on user retry; deterministic `MockExtractor` runs in zero-credential local development.
*   **Quota & worker isolation:** Slow media fetch, OCR, PDF rendering (`[Phase 1B]`), and Watchdog jobs run in `apps/api/src/worker.ts` (`pg-boss`, `ocr.extract` concurrency `teamSize: 2`, max attachment `15 MB`, isolated DB role `zeroerp_worker_ro_draft`). `sys.org_usage_ledger` enforces configurable monthly BYOK OCR/token spending caps (default `1,000` Vision extractions/month; upon cap exhaustion, falls back to manual Draft Sheet entry with a `QUOTA_EXCEEDED` banner rather than dropping receipts).
*   **Channels:**
    *   **Phase 1A — Telegram (`grammy`):** Webhook verifies `X-Telegram-Bot-Api-Secret-Token` via `crypto.timingSafeEqual` and acknowledges in `<200ms`; local long-polling (`ZEROERP_TELEGRAM_MODE=polling`) runs strictly in `worker.ts` (never both API and worker). User pairing uses 5-minute HMAC-signed web tokens (`sys.chat_bindings`) and enforces per-sender ZeroERP RBAC even in group chats. Inline keyboards use compact 40-byte `callback_data` (`a:<base64url-16B-uuid>:<ver>:<sha256-12hex>`); routine approvals execute synchronously in `apps/api` (~20ms), while edits and all `needs_attention` / `unverified_qr_fallback` drafts open the mobile PWA Draft Sheet deep-link.
    *   **Phase 1B — LINE (WebCrypto HMAC-SHA256 + `fetch`):** Verifies raw-body `X-Line-Signature` (`c.req.arrayBuffer()` + `crypto.timingSafeEqual`), acknowledges in `<200ms`, replies on the free `<60s` `replyToken` fast path whenever extraction completes within 45s, and batches slower/multi-photo results into coalesced Flex Messages to conserve LINE OA Thailand's free-tier monthly push-message quota.

---

### 7. HTTP API (`apps/api`), SvelteKit (Svelte 5) Strict SPA (`apps/app`) & Phase 2+ Seams

*   **Hono on Bun (`apps/api`):** Mounts versioned `/api/v1/*` routes using `@hono/zod-openapi@^1.1.0` + Zod v4 (`z.ZodType` + `.meta({ id })` so `openapi-typescript` emits named types), `@hono/otel`, `X-ZeroERP-API-Version`, `GET /api/v1/meta/compatibility`, and `GET /runtime-config.json`. Serves the static SvelteKit `build/` bundle on the same origin, with SPA `index.html` fallback explicitly skipping `/api/*` and `/mcp` (returning JSON `404` on unknown API paths).
*   **Multi-Surface Auth & RBAC:**
    *   Same-origin Web/PWA uses `HttpOnly; SameSite=Lax; Path=/` session cookies (`Secure` controlled by `ZEROERP_COOKIE_SECURE`, default `true` in production and `false` on local HTTP) paired with `Origin` + `X-ZeroERP-CSRF: 1` validation on all cookie-authenticated mutating routes (preserving cross-site deep-links from Telegram, LINE, and Claude/Cursor).
    *   CLI and Phase 2B Capacitor mobile use short-lived JWT Bearer (`jose`, 15 min) + rotating refresh tokens stored hashed in `sys.sessions` (30 days); MCP uses scoped `agent_mcp` tokens in `sys.api_keys`.
    *   **RBAC Permission Matrix:**

| Action / Route Group | `owner` | `admin` | `accountant` (CPA) | `member` | `agent_mcp` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Read documents, drafts, ledger, trial balance | Yes | Yes | Yes | Yes (non-admin) | Masked read (`entity_id`) |
| Stage / edit pending drafts (`sys.drafts`) | Yes | Yes | Yes | Yes | Yes (CAS + server risk) |
| Approve routine / `needs_attention` drafts & Bulk Approve | Yes | Yes | Yes (if org-enabled) | No | **403 + DB denied** |
| Run `Edit & Correct` / `Void` / `Credit Note` | Yes | Yes | Yes | No | **403 + DB denied** |
| Post `ManualJournalPosted` / `FX Revaluation` / `closing` | Yes | Yes | Yes | No | **403 + DB denied** |
| Lock / `soft_closed` fiscal periods & export statutory returns | Yes | Yes | Yes | No | **403 + DB denied** |
| Toggle `sys.org_modules`, manage API/MCP keys, run entity cutover | Yes | Yes | No | No | **403 + DB denied** |

*   **SvelteKit (Svelte 5) Strict SPA (`apps/app`):** Configured with `@sveltejs/adapter-static` (`fallback: 'index.html'`), `export const ssr = false; export const prerender = false;` in root `+layout.ts`, Svelte 5 runes (`$state`, `$derived`, `$props`), zero server routes (`+server.ts`, `+page.server.ts`, `+layout.server.ts`, `hooks.server.ts`), generated `openapi-fetch` client, `shadcn-svelte`, `@tanstack/svelte-table`, CSS custom properties in `apps/app/src/styles/tokens.css`, and typed `en`/`th` i18n dictionaries (`apps/app/src/lib/i18n/`).
    *   **Web SPA Screens (Phase 1A/1B — External Chat Only):** Login, Approval Inbox (Founder View vs. CPA View toggle, Routine bulk-approve vs. Needs Attention isolation, zoomable side-by-side receipt/PDF viewer, keyboard triage `j`/`k`/`a`/`e`/`x`, inline structured ledger error recovery), Mobile/Desktop Draft Sheet (`/drafts/[id]`), Operational Documents (Invoices/Bills/Payments/CSV import + `@media print` Phase 1A English invoice + **"Edit & Correct"**), Ledger Explorer & Fiscal Period Lock, Trial Balance / GL Reports (Phase 1A) extended with Thai Statutory Reports (Phase 1B), and Settings (Entity Switcher, Module Manager showing built-in locks and transitive dependency previews, Per-User Locale, Telegram/LINE Pairing, Cutover).
*   **Phase 1A Stripe/Wise Intake:** `POST /api/v1/imports/csv` ingests Stripe/Wise USD payout CSVs into `ops.external_events`, flags potential duplicates against already-captured Telegram slips (`amount`, `currency`, `date ± 2d`), and stages operational drafts in `sys.drafts` for human approval.
*   **Informative Phase 2+ Seams Reserved in Phase 1 (Not Implemented in v1):**
    *   *Phase 2A:* `ZeroErpModule.ui.tier1Schemas` placeholder types, `ExternalConnector` interface, and `ops.external_events` intake table.
    *   *Phase 2B:* Static SPA + `GET /runtime-config.json`, `GET /api/v1/meta/compatibility` (`min_web_version`, `min_native_version`), `X-ZeroERP-Client-Version` → `426 Upgrade Required` handling, and JWT + rotating refresh tokens.
    *   *Phase 2C:* `ZeroErpModule.ui.tier2Pages` placeholder types, centralized `--zero-*` CSS custom properties, and `LocalizationPack` optional `eInvoiceSerializer` / `documentSigner` hooks.

---

## Alternatives Considered

### Alternative A: Integrate FlowAccount / PEAK API Instead of Building ZeroERP

*   **Pros:** Eliminates months of accounting and Thai tax engineering for a pre-incorporation solo business; provides native `50 ทวิ`, `ภ.พ. 30`, and `ภ.ง.ด. 3/53` filings for ~฿200–500/month via a lightweight Telegram and Vision LLM wrapper.
*   **Cons:** Closed-source SaaS with no self-hosting, no native MCP architecture, and no path to build HotCode's open-source product, managed Cloud SaaS hosting, and B2B AI-ERP consulting business.
*   **Reason for Rejection:** ZeroERP is HotCode's primary open-source product and B2B consulting platform rather than an internal bookkeeping integration; building the ledger directly enables self-hosting, MCP-native staging, and commercial Cloud services.

### Alternative B: 2-App Modular Monolith or Full 16-Workspace Monorepo (With Phase 2 Packages) on Day 1

*   **Pros:** A 2-app modular monolith removes workspace/tsconfig setup during Phase 1A; scaffolding every Phase 1–2 package (`ota`, `plugin-sdk`, `pack-global`, `connectors`) upfront pre-creates the full long-term directory tree.
*   **Cons:** A 2-app monolith defers physical `@zeroerp/*` package boundaries and browser-bundle separation until Phase 2A extraction; scaffolding Phase 2 packages creates empty packages with zero v1 consumers and locks premature contracts before operational validation.
*   **Reason for Rejection:** Selected the 12-workspace acyclic Bun layout for active v1 layers only, keeping physical package isolation for `contracts`, `db`, `core`, `ledger`, `pack-th`, `runtime`, `mcp`, `ai`, and `channels` while excluding Phase 2+ packages until needed.

### Alternative C: Elysia + TypeBox + Eden Treaty for `apps/api` and Client RPC

*   **Pros:** High synthetic Bun HTTP throughput, native TypeBox JSON Schema definitions, and zero-codegen end-to-end TypeScript RPC via Eden Treaty.
*   **Cons:** Ties `apps/api` to the Bun runtime without a Node.js LTS fallback for paid Cloud SaaS customers; Eden Treaty couples client/server types tightly across cached SvelteKit SPA and future mobile version skew and degrades monorepo TypeScript type-checking performance as route count scales; lacks official `@hono/otel` and standard Web Fetch portability.
*   **Reason for Rejection:** Selected **Hono on Bun + Zod v4 + `@hono/zod-openapi` + `openapi-fetch`** for Node.js LTS runtime portability, decoupled versioned OpenAPI 3.1 clients, and unified Zod v4 schemas across HTTP, MCP, and Vision LLM outputs.

### Alternative D: `Bun.sql` + Drizzle (`drizzle-kit`) for Persistence & Migrations

*   **Pros:** Fast native Bun PostgreSQL bindings and declarative TypeScript schema-to-migration scaffolding for CRUD tables.
*   **Cons:** `Bun.sql` carries early transaction-state edge cases (`ERR_POSTGRES_INVALID_TRANSACTION_STATE`) and less mature Kysely dialect support; `drizzle-kit` diffing struggles with PostgreSQL `CONSTRAINT TRIGGER ... DEFERRABLE`, `EXCLUDE USING gist`, `xid8`, `FORCE ROW LEVEL SECURITY`, and cross-schema `REVOKE`/`GRANT` role separation.
*   **Reason for Rejection:** Replaced by `pg` (`node-postgres`) + Kysely + raw SQL migrations + `kysely-codegen`, sharing one `pg.Pool` natively across Kysely and `pg-boss` while giving direct SQL control over every database-enforced accounting invariant.

### Alternative E: Integer Minor Units (`BIGINT`) Only for Monetary Columns

*   **Pros:** Fast native 64-bit integer addition with no floating-point error for single-currency domestic ledgers.
*   **Cons:** Fails on heterogeneous ISO 4217 currency exponents (`JPY = 0`, `THB/USD = 2`, `KWD = 3`), sub-minor unit pricing (`10,000 × ฿0.0025`), and 6–10 decimal BOT exchange rates without per-currency scaling multipliers prone to conversion errors.
*   **Reason for Rejection:** Replaced by PostgreSQL `NUMERIC(20,6)` for amounts, `NUMERIC(20,10)` for exchange rates, `decimal.js` arithmetic, and JSON `DecimalString` serialization.

### Alternative F: Asynchronous Ops → Ledger Queue or General Synchronous In-Tx Event Bus

*   **Pros:** An async queue decouples operational API latency from ledger writes; a general sync event bus allows arbitrary packages to subscribe to operational events dynamically.
*   **Cons:** An async queue creates divergent operational and ledger state whenever a locked fiscal period, missing FX rate, or unmapped account causes ledger posting to reject an invoice already marked `PAID` in Ops; a general sync event bus inside a DB transaction invites re-entrant `ops → ledger → pack → ops` loops, opaque handler ordering, and accidental network I/O holding DB locks.
*   **Reason for Rejection:** Replaced by a deterministic 1-hop pure in-memory `PostingOrchestrator` executed inside one PostgreSQL transaction, reserving `pg-boss` async jobs strictly for post-commit side effects.

### Alternative G: Bundle Stripe & Wise Integrations Inside `@zeroerp/pack-global`

*   **Pros:** One fewer interface concept in the initial specification.
*   **Cons:** Conflates payment/bank transport feeds with statutory tax regimes. HotCode and other Thai tech companies run `pack.th` alongside Stripe and Wise, which would force conflicting dual-pack installs or duplicated connector code across every country pack.
*   **Reason for Rejection:** Decoupled payment and bank integrations into a separate `ExternalConnector` interface (`@zeroerp/connectors` in Phase 2A), keeping `LocalizationPack` focused on CoA, tax rules, posting plans, and statutory compliance.

### Alternative H: In-App Chat Markdown DSL (`::directive`) + Tier-1 Schema Renderer in Phase 1A

*   **Pros:** Ships an embedded conversational UI and declarative plugin forms in Phase 1A.
*   **Cons:** Adds custom schema-renderer, streaming Markdown directive AST parser, and XSS sanitizer scope before Phase 1A operational validation can start, and declarative JSON forms struggle with Thai WHT gross-up and split-line previews.
*   **Reason for Rejection:** Phase 1A ships dedicated SvelteKit (Svelte 5) screens with external chat surfaces only (Claude/Cursor via MCP and Telegram) plus plugin `registerMcpTools` support, deferring Tier-1 schema rendering and optional in-app chat directives to Phase 2A.

### Alternative I: Sandboxed `<iframe>` or Community Tier-2 Zero-Iframe JS on Multi-Tenant Cloud SaaS

*   **Pros:** Sandboxed iframes isolate untrusted third-party JS via browser origin boundaries; permitting community zero-iframe ESM on Cloud would allow arbitrary runtime custom pages for hosted tenants.
*   **Cons:** Sandboxed iframes degrade accounting UX through fixed-height layout clipping, modal/focus-trap breaks, duplicated theme stylesheets, mobile WebView quirks, and `postMessage` serialization overhead. Conversely, executing untrusted community zero-iframe JS inside the host SPA origin (even inside Shadow DOM) gives plugins full access to session cookies, `fetch`, Service Workers, and `POST /api/v1/drafts/:id/approve`—breaking Human-Only Ledger Posting and violating Apple App Store Guideline 2.5.2.
*   **Reason for Rejection:** Rejected iframes on UX/WebView complexity and rejected untrusted Cloud Tier-2 JS on security and App Store grounds. Replaced by Split Trust: Cloud SaaS and official mobile binaries permit Tier-1 declarative JSON and first-party code only; self-hosted Web permits opt-in admin root-trust Tier-2 pages in Phase 2C.

### Alternative J: Drop Native Mobile/OTA, Ship Without OTA, or Derive `@zeroerp/ota` from Capgo's Backend

*   **Pros:** Dropping native mobile eliminates store maintenance; shipping without OTA avoids custom OTA server work; reusing Capgo's official self-hosted backend saves server code.
*   **Cons:** Dropping native mobile gives up biometric login, native camera UX, and store distribution; omitting OTA slows hotfixes behind 1–2 day App Store review unless paying for Capgo Cloud; Capgo's official self-hosted backend is licensed **AGPL-3.0**, conflicting with ZeroERP's Apache 2.0 repository commitment.
*   **Reason for Rejection:** Retained Phase 2B Capacitor with server-URL-first onboarding and a clean-room Apache 2.0 `@zeroerp/ota` server to preserve native UX, fast hotfixes, and license compatibility.

### Alternative K: React (Vite Strict SPA) Instead of SvelteKit (Svelte 5) Strict SPA

*   **Pros:** Upstream-first `shadcn/ui`, broader contributor pool, and mature `@tanstack/react-table` ecosystem.
*   **Cons:** Requires explicit memoization (`useMemo`/`React.memo`) and render tuning on large editable accounting tables and adds virtual DOM reconciliation overhead compared to Svelte 5's fine-grained compiled runes reactivity.
*   **Reason for Rejection:** Selected SvelteKit (Svelte 5) static SPA (`@sveltejs/adapter-static`, `ssr = false`) for fine-grained compiled runes reactivity on dense accounting tables and compact compiled client bundles.

### Alternative L: Open-Core Split or AGPLv3 + Paid Commercial Dual-License

*   **Pros:** Open-core gates enterprise features (SSO, multi-entity consolidation, CPA portal) for paid on-premise licenses; AGPLv3 legally forces competing modified hosted SaaS forks to open-source or buy a commercial license.
*   **Cons:** Gating standard CRUD features offers low long-term defensibility, while open-core and AGPLv3 dual-licensing introduce CLA overhead, `/ee` build splits, and corporate legal-review friction that slow adoption and B2B consulting sales.
*   **Reason for Rejection:** Locked Apache 2.0 across `hotcode-dev/zeroerp`, anchoring commercial defensibility on `TRADEMARK.md`, CPA verification trust, B2B consulting, and out-of-tree managed Cloud operations.

### Alternative M: Combined Phase 1 Shipping Telegram, LINE, and Corporate VAT/WHT Before Live Validation

*   **Pros:** Delivers both Thai messaging channels and full VAT/WHT workflows in a single milestone.
*   **Cons:** Doubles webhook, media-fetch, and Flex Message maintenance (including LINE's webhook SLA and free-tier push quota) before validating AI receipt ingestion once, delaying Phase 1A operational validation on VAT features that cannot be filed until HotCode incorporates in 2027.
*   **Reason for Rejection:** Split into Phase 1A (Telegram + Non-VAT 30-day live validation across Milestones `1A.1`–`1A.5`) followed by Phase 1B (LINE + CPA-verified VAT/WHT golden fixture suite across Milestones `1B.1`–`1B.2`).

### Alternative N: Headless Chromium / `pdf-lib` Instead of Typst for Thai Statutory PDFs

*   **Pros:** Chromium renders standard HTML/CSS directly; `pdf-lib` is pure JavaScript with no external binary.
*   **Cons:** Headless Chromium adds >300 MB container bloat and high per-render RAM spikes during month-end bursts; `pdf-lib` lacks OpenType/HarfBuzz shaping and misrenders Thai stacked vowels and tone marks (`ปุ๋ย`, `นี้`, `ผู้`) on legal `50 ทวิ` certificates.
*   **Reason for Rejection:** Selected HTML `@media print` for Phase 1A English client invoices (zero backend binary) and Typst (`>= 0.13`, bundled HarfBuzz + Thai fonts, `--pdf-standard a-3b`) for Phase 1B Thai statutory PDFs.

### Alternative O: Redis / BullMQ Instead of PostgreSQL `pg-boss`

*   **Pros:** High-throughput in-memory job dispatch and isolates queue I/O from the ledger database.
*   **Cons:** Adds a second stateful datastore to `<2 min` self-hosted cold start (`G5`) and loses single-transaction atomic outbox guarantees (risking lost PDF/notification jobs or phantom enqueues on rollback).
*   **Reason for Rejection:** Selected `pg-boss` v10 on schema `jobs` sharing the PostgreSQL instance for atomic transactional outbox enqueues and single-database self-hosting, with queue retention and dedicated worker concurrency limiting WAL growth.

### Alternative P: Out-of-Process MCP/Webhooks Only Instead of In-Process `ZeroErpModule` in v1

*   **Pros:** Eliminates `ModuleRegistry`, topological/semver chaining, `ops.module_records`, and multi-replica cache invalidation from v1, shrinking Phase 1A scope significantly.
*   **Cons:** Delays exercising the chained built-in/optional module manifest (`requires` / `optionalRequires`, `enableWithDependencies`, `cascadeDisable`) and `ModuleStoragePort` boundary until Phase 2A, increasing refactor churn when adding optional business modules.
*   **Reason for Rejection:** Retained `ZeroErpModule` in v1 (hardened with URL-safe slug IDs, entity-pack disable guards, `ModuleStoragePort` isolation without raw `DbTx`, `LISTEN/NOTIFY` cache invalidation, and server-side Split Trust) to lock the long-term chained module foundation upfront.

### Alternative Q: Schema-per-Tenant or Database-per-Tenant Instead of Shared-DB `org_id` RLS

*   **Pros:** Stronger physical storage isolation and simpler per-tenant restore/offboarding.
*   **Cons:** Running migrations across hundreds of tenant schemas/databases multiplies operational complexity and connection-pool overhead for future multi-tenant Cloud SaaS while adding zero benefit for single-tenant self-hosters.
*   **Reason for Rejection:** Selected shared PostgreSQL schemas with fail-closed `FORCE ROW LEVEL SECURITY` (`org_id`), composite `(entity_id, id)` FKs, and `SECURITY DEFINER` pre-auth lookup resolvers.

---

## Risks, Limits & Mitigations

| Risk / Limit | Failure Mode & Blast Radius | Concrete Mitigation |
| :--- | :--- | :--- |
| **`ops.document_sequences` Lock Serialization** | High concurrent month-end Tax Invoice approvals serialize on one `(entity_id, branch_code, doc_type, period_key)` row; exceeding `lock_timeout = '2s'` fails individual approvals. | Allocate sequence strictly inside the zero-I/O posting transaction (targeting `<5ms` lock duration); Bulk Approve runs independent per-draft transactions sorted chronologically and returns per-item retryable errors (`SEQUENCE_LOCK_TIMEOUT`). |
| **Shared PostgreSQL (`pg-boss` + Ledger WAL Contention)** | Heavy `pg-boss` OCR/PDF job churn shares WAL and autovacuum I/O with `ledger.*` and `ops.*` on a single PostgreSQL node. | Bound `ocr.extract` concurrency (`teamSize: 2`), configure `pg-boss` archive/delete retention (`archiveCompletedAfterSeconds: 86400`, `deleteAfterDays: 7`), run `noSupervisor: true` on `apps/api`, and move `pg-boss` to a separate DB in Phase 3 Cloud if queue throughput exceeds single-node IOPS. |
| **Un-Snapshotted Trial Balance & Watchdog Scaling** | Summing full-history `ledger.journal_lines` and checking S3 `HEAD` for every receipt over 7 years degrades linearly as ledger volume grows past ~1M lines. | Index `ledger.journal_lines (entity_id, account_id)` and `ledger.journal_entries (entity_id, entry_date)`; Nightly Watchdog checks blobs incrementally (last 24h posted entries + 1% random historical sample) iterating per-org cleanly; introduce period-close balance snapshots in Phase 2A if Trial Balance exceeds 500ms. |
| **`ops.module_records` EAV Indexing Ceiling** | Optional modules barred from DDL cannot create arbitrary relational tables or multi-column B-tree indexes across heterogeneous JSONB payloads. | Provide indexed `unique_key` and `sort_key` columns plus GIN index on `data_jsonb` and `schema_version` upcasters; high-scale relational extensions beyond ~100k records per entity should run as external services via MCP/connectors. |
| **Vision LLM Hallucination & Forged Bank Slips (`unverified_qr_fallback`)** | Vision models can misread amounts/Tax IDs, and an attacker can edit the visible THB amount on a genuine PromptPay slip while keeping a valid Mini-QR. | Force `unverified_qr_fallback` and low-confidence (`<0.85`) drafts into `needs_attention` (blocking inline Telegram Approve and 1-click Bulk Approve), display structured DB fields side-by-side with the zoomable receipt image, and support optional `PaymentProofVerifierPort` (bank Open API / EasySlip / SlipOK) in Phase 1B. |
| **Worker OOM & Untrusted Parser Exploits** | 4K mobile photos, malformed PDFs, or untrusted Typst template inputs can exhaust memory or attempt filesystem reads inside the worker. | Run `apps/api/src/worker.ts` in a separate memory-capped container (`512 MB`) on restricted role `zeroerp_worker_ro_draft` (zero `ledger.*` writes); cap uploads at `15 MB`, downscale images to max `2048px`, pass Typst data strictly via JSON file inside `--root` with `--ignore-system-fonts` and a 15s subprocess timeout, and notify users on DLQ exhaustion. |
| **Typst External Binary & Non-Docker Distribution** | Self-hosters running outside Docker may lack `typst >= 0.13` or Thai fonts (`Sarabun`), breaking Phase 1B PDF exports. | Bundle `Sarabun` `.ttf` fonts inside `packages/pack-th/fonts/`, pin `typst >= 0.13` in `Dockerfile`, verify binary + font presence in `zeroerp doctor`, and keep Phase 1A invoice printing on browser HTML `@media print`. |
| **Premature `ZeroErpModule` Contract Freeze (Path B Trade-Off)** | Locking `moduleApiVersion: 1` before Phase 2A optional modules ship risks needing `moduleApiVersion: 2` if real connectors/features require additional hooks. | Version the manifest explicitly (`moduleApiVersion: 1`), keep optional hooks nullable, and reserve Phase 2A `tier1Schemas` / `tier2Pages` as non-normative placeholder types until Phase 2A/2C. |
| **Bun Runtime Production Edge Cases** | Unexpected Bun regressions under sustained production load could affect self-hosted or Cloud APIs. | Standardize HTTP on Web-Standard Hono and PostgreSQL on `pg` (`node-postgres`) + `uuidv7` so `apps/api` can fall back to Node.js 22 LTS without application rewrites. |

---

## Non-Functional Requirements

*   **Security, PII Hygiene & Multi-Tenant Isolation:**
    *   **Tenant & Entity Isolation:** Five least-privilege PostgreSQL roles with `NOBYPASSRLS` and fail-closed `FORCE ROW LEVEL SECURITY` on `org_id` (plus `entity_id` RLS for `zeroerp_mcp_ro_draft`); composite `(entity_id, id)` foreign keys across `ops.*` and `ledger.*`; `SECURITY DEFINER` pre-auth resolvers (`sys.resolve_*`).
    *   **AI & Prompt-Injection Defense:** 3-layer Read+Draft-Only enforcement (`agent_mcp` credential → API `403` middleware → `zeroerp_mcp_ro_draft` DB role + DB `CHECK (posted_by_actor_type = 'human')` + trigger-protected `risk_tier`/`warnings_jsonb`). Approval UI renders financials exclusively from structured DB fields (never raw LLM prose), highlights first-time/changed payee bank accounts, and strips external HTML/images from rendered summaries.
    *   **Webhooks & Chat Access Control:** Verify Telegram secret token and LINE raw-body HMAC-SHA256 using `crypto.timingSafeEqual` before parsing; require 5-minute signed user pairing (`sys.chat_bindings`) and per-sender ZeroERP RBAC validation on every approval callback, including inside group chats.
    *   **PII Hygiene & Retention:** Allowlist-based `pino` log serializers omit non-approved fields by default, and redaction filters mask Thai 13-digit National IDs, bank account numbers, salaries, and raw OCR text. `McpGatewayPort` masks PII fields before sending read responses to external LLM providers. Statutory accounting records follow Thailand Accounting Act 5–7 year retention (exempt from erasure requests under Personal Data Protection Act [PDPA] statutory legal obligation grounds).
*   **Performance, Latency & LLM Token Economics:**
    *   **Transaction & Webhook SLAs:** Webhook intake routes acknowledge in `<200ms` via `ops.external_events` + `pg-boss`; DB transactions forbid network I/O (`SET LOCAL lock_timeout = '2s'`, `SET LOCAL statement_timeout = '5s'`), targeting `<5ms` row-lock duration on `ops.document_sequences`.
    *   **Month-End Burst Isolation:** OCR, Mini-QR decoding, and Phase 1B Typst PDF generation execute in `apps/api/src/worker.ts` (capped at `512 MB`, `teamSize: 2`, `15 MB` max upload, `2048px` image downscale, 15s Typst timeout) so 200–500 receipt bursts before Thai WHT (7th paper / 15th e-Filing) and VAT (15th paper / 23rd e-Filing) deadlines cannot exhaust memory in `apps/api`.
    *   **Token Budget Controls:** Tiered extraction (`SHA-256` dedupe `$0` → PDF text + Mini-QR `$0` → `gemini-2.5-flash` → selective `<0.85` escalation), bounded pagination (`limit <= 100`) on all MCP read tools, configurable per-org monthly caps in `sys.org_usage_ledger` (targeting `< $0.50` per 1,000 receipts on Flash-tier pricing with manual fallback on cap exhaustion), and BYOK key support.
*   **Observability, Incident Forensics & Statutory Retention:**
    *   **Distributed Tracing & Forensics:** Propagate OpenTelemetry `trace_id` across webhooks → `pg-boss` jobs → `sys.drafts` → `ops.domain_events` → `ledger.journal_entries`. Persist `pack_id`, `pack_version`, `ops.document_tax_lines`, `fx_rate_source`, and `sys.draft_revisions` for every posted entry.
    *   **Actionable Metrics & Watchdog:** Shared OTel meters in `packages/runtime/src/telemetry.ts` emit `zeroerp_ledger_constraint_violations_total`, `zeroerp_doc_sequence_lock_wait_ms`, `zeroerp_ocr_qr_decode_total`, and `zeroerp_draft_version_conflicts_total` from both `apps/api` and `worker.ts`. Nightly Watchdog (`integrity.watchdog`) and CLI `zeroerp ledger verify` assert balanced entries, zero Trial Balance drift, matching `ops` AR/AP totals against `ledger` control accounts, zero sequence gaps, and incremental/sampled presence of referenced content hashes in `BlobStore`.
    *   **5–7 Year Thai Statutory Retention:** Store source receipts and finalized PDFs under tenant-namespaced keys (`<org_id>/<entity_id>/<sha256>`) in S3-compatible `BlobStore` (or local filesystem in dev) paired with full schema+data `pg_dump -Fc` / `pg_restore` backup drills (`zeroerp backup verify`, restoring into an empty database so active `created_xid` triggers are applied cleanly after data load).
*   **Rollout, Backward Compatibility & Rollback:**
    *   **Expand-and-Contract DB Migrations:** All post-launch migrations are forward-only and backward-compatible with API release `N-1`. Never run destructive `down()` migrations on accounting tables.
    *   **API & SPA Compatibility:** Versioned `/api/v1/*` with `X-ZeroERP-API-Version` header and `GET /api/v1/meta/compatibility` (`min_web_version`, `min_native_version`). Static SPA loads runtime config via `GET /runtime-config.json` and prompts the user to reload or upgrade on `426 Upgrade Required`. `sys.drafts` runs a `schema_version` Upcaster Registry so pending drafts survive deployments.

---

## Additional Resources

*   Thailand Statutory References: [Thai Revenue Code](https://www.rd.go.th/english/37749.html) (§78 Goods VAT accrual, §78/1 Service VAT cash tax-point & advances, §9 Foreign-currency BOT conversion, §82/10 & §86/10 Credit Notes, §83/6 Reverse-charge `ภ.พ. 36`, §86/4 Mandatory Tax Invoice fields & sequential numbering), Revenue Department Order Tor.Por. 4/2528 (WHT ฿1,000 threshold, continuous contracts & income types), Thai Accounting Act B.E. 2543 (5–7 year retention), [Bank of Thailand EMVCo Mini-QR Specification](https://www.bot.or.th/), [ETDA Standard 3-2560 (UN/CEFACT CII e-Tax Invoice)](https://etax.rd.go.th/).
*   Protocol & Platform References: [Model Context Protocol Streamable HTTP Specification](https://modelcontextprotocol.io/specification), [OASIS UBL 2.1](https://docs.oasis-open.org/ubl/UBL-2.1/UBL-2.1.html) / [PEPPOL BIS Billing 3.0](https://docs.peppol.eu/poacc/billing/3.0/), [`@capgo/capacitor-updater`](https://github.com/Cap-go/capacitor-updater) (MPL-2.0 client protocol), [Apple App Store Review Guideline 2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements), [Typst Documentation](https://typst.app/docs/).

---

## Future Improvements

*   **Phase 2A (Global Open-Source Launch):** `@zeroerp/pack-global` (IFRS/GAAP templates, manual Sales Tax + pluggable `TaxRateResolver` for Stripe Tax/Avalara), decoupled `@zeroerp/connectors` (live automated Stripe, Wise, BOT FX cron, ISO 20022 `camt.053`/OFX bank feeds + full bank reconciliation state machine), automated `ภ.พ. 36` / `ภ.ง.ด. 54` e-filing generators, public `@zeroerp/plugin-sdk` v1.0, Tier-1 declarative UI schema renderer, optional in-app chat UI and custom Markdown directive parsing, and multi-entity consolidation views.
*   **Phase 2B (Native Mobile & Clean-Room Self-Hosted OTA):** Official Capacitor iOS/Android app with server-URL-first connection (`<org>.zeroerpcloud.com` or self-hosted domain) and clean-room Apache 2.0 `@zeroerp/ota` (`POST /api/ota/latest`, offline Ed25519 signing in CI/HSM pinned in the store binary, R2 CDN `.zip` egress, health-gated `CapacitorUpdater.notifyAppReady()` after UI hydration + `/api/v1/meta/compatibility` with 3-crash revert failsafe; white-label builds for custom self-host OTA keys).
*   **Phase 2C (E-Invoicing & Self-Hosted Web Tier-2 UI):** ETDA PDF/A-3 + CII XML + `DocumentSigner` (`.p12`/KMS/HSM validated via `veraPDF`), UBL 2.1 / PEPPOL BIS 3.0 + `EInvoiceTransport`, and self-hosted Web opt-in Tier-2 pure HTML/CSS/JS plugin pages (`/p/[pluginId]/[...subpath]`, `<zero-plugin-host>`, SHA-256 SRI ESM URLs, `document.adoptedStyleSheets`, hoisted Tailwind v4 `@property` + `--zero-*` tokens).
*   **Phase 3 (Out-of-Tree Commercial Cloud & Consulting Ecosystem):** Separate SaaS control plane repository for multi-tenant provisioning, subscription billing, managed OCR/LLM/LINE/Slip-Verify credit quotas, S3 Object Lock WORM staging-to-statutory promotion, hosted ETDA/PEPPOL relays, and a multi-client CPA agency portal.

---

## Detailed Implementation Plan

This plan enumerates every repository file to create or modify for **v1 (`Phase 1A` and `Phase 1B`)** across the 12-workspace Layer 0–4 Bun layout and `tests/conformance/`. Phase 2A–2C packages (`plugin-sdk`, `pack-global`, `connectors`, `ota`) are excluded from this plan. Execution is divided into seven ordered, buildable, independently testable milestones (**`1A.1`–`1A.5`** and **`1B.1`–`1B.2`**) with zero mixed-phase file entries.

---

### Pinned Dependencies, Runtime Tooling & Environment Matrix

*   **Runtime & Infrastructure Pins:** Bun `>= 1.2`, PostgreSQL Docker image `postgres:19-alpine`, Typst `>= 0.13` (installed in `Dockerfile` starting Milestone `1B.2`), Node.js `22 LTS` fallback compatibility.
*   **Pinned Libraries by Concern:**
    *   *DB & Queue:* `pg@^8.13`, `kysely@^0.27`, `kysely-codegen@^0.18`, `pg-boss@^10.1` (`migrate: false`, `noSupervisor: true` on `apps/api`, `boss.createQueue(...)` at boot).
    *   *API, Validation & OpenAPI:* `hono@^4.7`, `zod@^4.0` (`z.ZodType`, `.meta({ id })`), `@hono/zod-openapi@^1.1.0`, `openapi-typescript@^7`, `openapi-fetch@^0.13`, `@hono/otel`, `@opentelemetry/sdk-node`, `@opentelemetry/exporter-metrics-otlp-http`, `@opentelemetry/exporter-trace-otlp-http`, `pino@^9`.
    *   *Auth, Crypto & Identity:* `Bun.password` (Argon2id password hashing), `jose@^6` (HS256/EdDSA JWT Bearer + refresh), `uuidv7@^1.0`, `semver@^7.6`.
    *   *Financial, Storage & CLI:* `decimal.js@^10.4`, `@aws-sdk/client-s3@^3` + `@aws-sdk/s3-request-presigner@^3` (for S3/R2/MinIO), `citty@^0.1` (CLI parsing), `fast-check@^3` (property testing).
    *   *AI, MCP & Channels:* `@modelcontextprotocol/sdk@^1.12` (`StdioServerTransport` + `WebStandardStreamableHTTPServerTransport`), `@google/genai@^1` (`gemini-2.5-flash` / `gemini-2.5-pro`), `unpdf@^0.12`, `sharp@^0.33`, `grammy@^1.34` (Telegram), native WebCrypto HMAC-SHA256 + `fetch` (LINE).
    *   *Thailand Pack (`@zeroerp/pack-th`):* `promptparse@^0.3`, `zxing-wasm@^2` (`prepareZXingModule({ wasmBinary })` loading `zxing_reader.wasm` from disk), `bahttext@^1`, `exceljs@^4.4`.
    *   *Frontend & Testing (`apps/app`):* `@sveltejs/kit@^2`, `svelte@^5`, `@sveltejs/adapter-static@^3`, `tailwindcss@^4`, `shadcn-svelte`, `@tanstack/svelte-table@^8`, `pdfjs-dist@^4` (canvas PDF receipt preview), `vitest@^3`, `@testing-library/svelte@^5`, `happy-dom@^16`.
*   **Required Environment Variables (`.env.example`):**
    *   `DATABASE_URL` (`zeroerp_app`), `DATABASE_MIGRATOR_URL` (`zeroerp_migrator`), `DATABASE_MCP_URL` (`zeroerp_mcp_ro_draft`), `DATABASE_WORKER_URL` (`zeroerp_worker_ro_draft`)
    *   `ZEROERP_PORT` (`3000`), `ZEROERP_PUBLIC_ORIGIN` (`http://localhost:3000`), `ZEROERP_COOKIE_NAME` (`zeroerp_sid`), `ZEROERP_COOKIE_SECURE` (`false` in dev, `true` in prod), `ZEROERP_JWT_SECRET`, `ZEROERP_PAIRING_SECRET`
    *   `ZEROERP_MCP_ALLOWED_HOSTS` (`localhost,127.0.0.1`), `ZEROERP_MCP_ALLOWED_ORIGINS` (`http://localhost:3000`)
    *   `ZEROERP_BLOB_BACKEND` (`local` | `s3`), `ZEROERP_BLOB_LOCAL_DIR` (`./.zeroerp-blobs`), `ZEROERP_S3_ENDPOINT`, `ZEROERP_S3_BUCKET`, `ZEROERP_S3_REGION`, `ZEROERP_S3_ACCESS_KEY_ID`, `ZEROERP_S3_SECRET_ACCESS_KEY`
    *   `ZEROERP_AI_MODE` (`mock` | `gemini`), `GEMINI_API_KEY`, `ZEROERP_AI_PRIMARY_MODEL` (`gemini-2.5-flash`), `ZEROERP_AI_ESCALATION_MODEL` (`gemini-2.5-pro`), `ZEROERP_MONTHLY_OCR_CAP` (`1000`)
    *   `ZEROERP_TELEGRAM_MODE` (`disabled` | `polling` | `webhook`), `ZEROERP_TELEGRAM_BOT_TOKEN`, `ZEROERP_TELEGRAM_WEBHOOK_SECRET`
    *   `ZEROERP_LINE_CHANNEL_SECRET`, `ZEROERP_LINE_CHANNEL_ACCESS_TOKEN` (`[Milestone 1B.2]`)
    *   `OTEL_EXPORTER_OTLP_ENDPOINT` (optional; disabled if unset), `ZEROERP_MIN_WEB_VERSION` (`0.1.0`), `ZEROERP_MIN_NATIVE_VERSION` (`0.1.0`)

---

### Complete Database Schema Specification (Migrations `0001`–`0004`, 34 Tables)

*   **Bootstrap (`docker/postgres/init-roles.sql`):** Creates cluster roles `zeroerp_migrator`, `zeroerp_app` (`LOGIN NOINHERIT NOBYPASSRLS`), `zeroerp_ledger_writer` (`NOLOGIN NOBYPASSRLS`), `zeroerp_mcp_ro_draft` (`LOGIN NOBYPASSRLS`), and `zeroerp_worker_ro_draft` (`LOGIN NOBYPASSRLS`), sets passwords from Docker env vars, and runs `GRANT zeroerp_ledger_writer TO zeroerp_app WITH INHERIT FALSE, SET TRUE;`.
*   **Migration `0001_extensions_and_schemas.sql`:** `CREATE EXTENSION IF NOT EXISTS btree_gist;` and `CREATE SCHEMA IF NOT EXISTS sys, ops, ledger, jobs;` plus schema `USAGE` grants (`pg-boss` `jobs.*` tables are created by `zeroerp_migrator` via `PgBoss.migrate()` right after `0001`).
*   **Migration `0002_sys_schema.sql` (13 Tables + 4 Pre-Auth `SECURITY DEFINER` Functions):**

| Table | RLS | Key Columns, Types & Constraints |
| :--- | :---: | :--- |
| `sys.orgs` | Global | `id UUID PK`, `slug TEXT UNIQUE NOT NULL`, `name TEXT NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` |
| `sys.users` | Global | `id UUID PK`, `email TEXT NOT NULL`, `email_normalized TEXT UNIQUE NOT NULL`, `password_hash TEXT NOT NULL`, `display_name TEXT NOT NULL`, `locale TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en','th'))`, `default_view TEXT NOT NULL DEFAULT 'founder' CHECK (default_view IN ('founder','cpa'))`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` |
| `sys.entities` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL REFERENCES sys.orgs(id)`, `legal_name TEXT NOT NULL`, `legal_name_local TEXT`, `legal_type TEXT NOT NULL CHECK (legal_type IN ('sole_proprietor','thai_co_ltd','other_corporate'))`, `timezone TEXT NOT NULL DEFAULT 'Asia/Bangkok'`, `functional_currency CHAR(3) NOT NULL DEFAULT 'THB'`, `functional_currency_scale SMALLINT NOT NULL DEFAULT 2`, `active_pack_id TEXT NOT NULL`, `tax_id TEXT`, `branch_code TEXT DEFAULT '00000'`, `address_jsonb JSONB NOT NULL DEFAULT '{}'`, `is_active BOOLEAN NOT NULL DEFAULT true`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (org_id, id)` |
| `sys.org_modules` | `org_id` | `org_id UUID NOT NULL REFERENCES sys.orgs(id)`, `module_id TEXT NOT NULL`, `builtin BOOLEAN NOT NULL DEFAULT false`, `enabled BOOLEAN NOT NULL DEFAULT false`, `config_jsonb JSONB NOT NULL DEFAULT '{}'`, `enabled_at TIMESTAMPTZ`, `PRIMARY KEY (org_id, module_id)`, `CHECK (NOT builtin OR enabled = true)` |
| `sys.org_memberships` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL REFERENCES sys.orgs(id)`, `user_id UUID NOT NULL REFERENCES sys.users(id)`, `role TEXT NOT NULL CHECK (role IN ('owner','admin','accountant','member'))`, `allow_accountant_approve BOOLEAN NOT NULL DEFAULT false`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (org_id, user_id)` |
| `sys.sessions` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL REFERENCES sys.orgs(id)`, `user_id UUID NOT NULL REFERENCES sys.users(id)`, `auth_surface TEXT NOT NULL CHECK (auth_surface IN ('web_cookie','jwt_bearer'))`, `token_hash TEXT UNIQUE NOT NULL`, `refresh_token_hash TEXT UNIQUE`, `expires_at TIMESTAMPTZ NOT NULL`, `revoked_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` |
| `sys.api_keys` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `created_by_user_id UUID NOT NULL REFERENCES sys.users(id)`, `name TEXT NOT NULL`, `key_prefix TEXT NOT NULL`, `key_hash TEXT UNIQUE NOT NULL`, `actor_type TEXT NOT NULL CHECK (actor_type IN ('agent_mcp','service'))`, `scopes TEXT[] NOT NULL`, `last_used_at TIMESTAMPTZ`, `revoked_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `sys.drafts` | `org_id` (+`entity_id` MCP) | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `module_id TEXT NOT NULL`, `kind TEXT NOT NULL`, `schema_version INTEGER NOT NULL DEFAULT 1`, `version INTEGER NOT NULL DEFAULT 1`, `status TEXT NOT NULL CHECK (status IN ('pending','posted','rejected','superseded','module_disabled'))`, `risk_tier TEXT NOT NULL CHECK (risk_tier IN ('routine','needs_attention'))`, `warnings_jsonb JSONB NOT NULL DEFAULT '[]'`, `payload_jsonb JSONB NOT NULL`, `content_sha256 TEXT NOT NULL`, `source_actor TEXT NOT NULL`, `source_channel TEXT NOT NULL`, `external_message_id TEXT`, `attachment_sha256 TEXT`, `idempotency_key TEXT`, `approval_idempotency_key TEXT`, `committed_ref UUID`, `expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '90 days'`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`, partial `UNIQUE (entity_id, source_channel, external_message_id) WHERE external_message_id IS NOT NULL`, partial `UNIQUE (entity_id, idempotency_key) WHERE idempotency_key IS NOT NULL`. Trigger blocks `zeroerp_mcp_ro_draft` from modifying `risk_tier`, `warnings_jsonb`, `committed_ref`, or non-`'pending'` `status`. |
| `sys.draft_revisions` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `draft_id UUID NOT NULL REFERENCES sys.drafts(id)`, `version INTEGER NOT NULL`, `actor_type TEXT NOT NULL`, `actor_id TEXT NOT NULL`, `payload_jsonb JSONB NOT NULL`, `content_sha256 TEXT NOT NULL`, `diff_summary_jsonb JSONB`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (draft_id, version)` (append-only: `REVOKE UPDATE, DELETE` from all runtime roles). |
| `sys.chat_bindings` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `user_id UUID NOT NULL REFERENCES sys.users(id)`, `channel TEXT NOT NULL CHECK (channel IN ('telegram','line'))`, `external_user_id TEXT NOT NULL`, `external_chat_id TEXT`, `paired_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `revoked_at TIMESTAMPTZ`, `UNIQUE (channel, external_user_id)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `sys.org_usage_ledger` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL REFERENCES sys.orgs(id)`, `entity_id UUID`, `period_month CHAR(7) NOT NULL`, `metric TEXT NOT NULL CHECK (metric IN ('vision_extract','vision_escalate','pdf_render'))`, `units INTEGER NOT NULL CHECK (units > 0)`, `input_tokens INTEGER NOT NULL DEFAULT 0`, `output_tokens INTEGER NOT NULL DEFAULT 0`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `INDEX (org_id, period_month, metric)` |
| `sys.audit_log` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL REFERENCES sys.orgs(id)`, `entity_id UUID`, `actor_type TEXT NOT NULL`, `actor_id TEXT NOT NULL`, `action TEXT NOT NULL`, `target_type TEXT NOT NULL`, `target_id TEXT NOT NULL`, `trace_id TEXT NOT NULL`, `metadata_jsonb JSONB NOT NULL DEFAULT '{}'`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` |
| `sys.idempotency_keys` | `org_id` | `org_id UUID NOT NULL REFERENCES sys.orgs(id)`, `scope TEXT NOT NULL`, `key TEXT NOT NULL`, `request_hash TEXT NOT NULL`, `response_status SMALLINT NOT NULL`, `response_body_jsonb JSONB NOT NULL`, `expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours'`, `PRIMARY KEY (org_id, scope, key)` |

*   **Migration `0003_ledger_schema.sql` (6 Tables + Immutability/Period/Balance Triggers + Table Grants):**

| Table | RLS | Key Columns, Types & Constraints |
| :--- | :---: | :--- |
| `ledger.accounts` | `org_id` (+`entity_id` MCP) | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `code TEXT NOT NULL`, `name_en TEXT NOT NULL`, `name_local TEXT`, `account_type TEXT NOT NULL CHECK (account_type IN ('asset','liability','equity','revenue','expense'))`, `normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit'))`, `is_control_account BOOLEAN NOT NULL DEFAULT false`, `is_active BOOLEAN NOT NULL DEFAULT true`, `archived_at TIMESTAMPTZ`, `UNIQUE (entity_id, id)`, `UNIQUE (entity_id, code)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ledger.entity_system_accounts` | `org_id` | `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `role TEXT NOT NULL`, `account_id UUID NOT NULL`, `PRIMARY KEY (entity_id, role)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`, `FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id)` |
| `ledger.fiscal_periods` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `name TEXT NOT NULL`, `start_date DATE NOT NULL`, `end_date DATE NOT NULL`, `status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','soft_closed','locked'))`, `locked_by_user_id UUID`, `locked_at TIMESTAMPTZ`, `CHECK (start_date <= end_date)`, `EXCLUDE USING gist (entity_id WITH =, daterange(start_date, end_date, '[]') WITH &&)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` + trigger preventing `locked` → non-`locked` transitions. |
| `ledger.fx_rates` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `base_currency CHAR(3) NOT NULL`, `quote_currency CHAR(3) NOT NULL`, `rate_date DATE NOT NULL`, `rate_type TEXT NOT NULL CHECK (rate_type IN ('central_bank_buy','central_bank_sell','mid','execution'))`, `rate NUMERIC(20,10) NOT NULL CHECK (rate > 0)`, `source TEXT NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, base_currency, quote_currency, rate_date, rate_type)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ledger.journal_entries` | `org_id` (+`entity_id` MCP) | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `entry_date DATE NOT NULL`, `entry_type TEXT NOT NULL CHECK (entry_type IN ('standard','reversal','opening_balance','fx_revaluation','closing'))`, `reverses_entry_id UUID`, `source_module TEXT NOT NULL`, `source_type TEXT NOT NULL`, `source_event_id UUID NOT NULL`, `posted_by_actor_type TEXT NOT NULL CHECK (posted_by_actor_type = 'human')`, `posted_by_user_id UUID NOT NULL`, `trace_id TEXT NOT NULL`, `attachment_sha256 TEXT`, `created_xid xid8 NOT NULL DEFAULT pg_current_xact_id()`, `posted_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, id)`, `UNIQUE (entity_id, source_event_id)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`, `FOREIGN KEY (entity_id, reverses_entry_id) REFERENCES ledger.journal_entries (entity_id, id)`, partial `UNIQUE (entity_id, reverses_entry_id) WHERE reverses_entry_id IS NOT NULL`, `INDEX (entity_id, entry_date)`. |
| `ledger.journal_lines` | `org_id` (+`entity_id` MCP) | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `entry_id UUID NOT NULL`, `account_id UUID NOT NULL`, `tx_currency CHAR(3) NOT NULL`, `tx_debit NUMERIC(20,6) NOT NULL DEFAULT 0 CHECK (tx_debit >= 0)`, `tx_credit NUMERIC(20,6) NOT NULL DEFAULT 0 CHECK (tx_credit >= 0)`, `fx_rate NUMERIC(20,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0)`, `fx_rate_type TEXT NOT NULL DEFAULT 'identity' CHECK (fx_rate_type IN ('identity','central_bank_buy','central_bank_sell','mid','execution'))`, `fx_rate_source TEXT NOT NULL DEFAULT 'system'`, `fx_rate_date DATE NOT NULL`, `base_debit NUMERIC(20,6) NOT NULL DEFAULT 0 CHECK (base_debit >= 0)`, `base_credit NUMERIC(20,6) NOT NULL DEFAULT 0 CHECK (base_credit >= 0)`, `is_functional_adjustment BOOLEAN NOT NULL DEFAULT false`, `FOREIGN KEY (entity_id, entry_id) REFERENCES ledger.journal_entries (entity_id, id)`, `FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id)`, `CHECK` per §3.2, `INDEX (entity_id, account_id)`. |

*   **Migration `0004_ops_schema.sql` (15 Tables):**

| Table | RLS | Key Columns, Types & Constraints |
| :--- | :---: | :--- |
| `ops.contacts` | `org_id` (+`entity_id` MCP) | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `contact_type TEXT NOT NULL CHECK (contact_type IN ('customer','vendor','both'))`, `legal_type TEXT NOT NULL CHECK (legal_type IN ('individual','corporate','foreign_corporate'))`, `name TEXT NOT NULL`, `name_local TEXT`, `tax_id TEXT`, `sub_unit_code TEXT`, `bank_code TEXT`, `bank_account_last4 TEXT`, `bank_account_hash TEXT`, `ext JSONB NOT NULL DEFAULT '{}'`, `is_active BOOLEAN NOT NULL DEFAULT true`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, id)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.items` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `sku TEXT`, `name TEXT NOT NULL`, `name_local TEXT`, `default_tax_point TEXT NOT NULL DEFAULT 'cash' CHECK (default_tax_point IN ('accrual','cash'))`, `default_account_id UUID`, `unit_price NUMERIC(20,6)`, `currency CHAR(3)`, `ext JSONB NOT NULL DEFAULT '{}'`, `is_active BOOLEAN NOT NULL DEFAULT true`, `UNIQUE (entity_id, id)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.entity_tax_registrations` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `tax_regime TEXT NOT NULL CHECK (tax_regime IN ('non_vat','vat_registered'))`, `effective_from DATE NOT NULL`, `effective_to DATE`, `registration_number TEXT`, `branch_code TEXT NOT NULL DEFAULT '00000'`, `CHECK (effective_to IS NULL OR effective_from <= effective_to)`, `EXCLUDE USING gist (entity_id WITH =, daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.attachments` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `sha256 CHAR(64) NOT NULL`, `blob_key TEXT NOT NULL`, `mime_type TEXT NOT NULL`, `byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 15728640)`, `original_filename TEXT`, `uploaded_by_actor TEXT NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, sha256)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.commercial_documents` | `org_id` (+`entity_id` MCP) | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `doc_type TEXT NOT NULL CHECK (doc_type IN ('invoice','bill','receipt','credit_note','debit_note','advance_deposit'))`, `doc_number TEXT NOT NULL`, `status TEXT NOT NULL CHECK (status IN ('posted','partially_paid','paid','voided','superseded'))`, `contact_id UUID NOT NULL`, `issue_date DATE NOT NULL`, `due_date DATE`, `tax_date DATE NOT NULL`, `currency CHAR(3) NOT NULL`, `fx_rate NUMERIC(20,10) NOT NULL DEFAULT 1`, `fx_rate_type TEXT NOT NULL DEFAULT 'identity'`, `subtotal_tx NUMERIC(20,6) NOT NULL`, `tax_total_tx NUMERIC(20,6) NOT NULL DEFAULT 0`, `grand_total_tx NUMERIC(20,6) NOT NULL`, `open_balance_tx NUMERIC(20,6) NOT NULL`, `grand_total_base NUMERIC(20,6) NOT NULL`, `pack_id TEXT NOT NULL`, `pack_version TEXT NOT NULL`, `tax_regime TEXT NOT NULL`, `tax_reporting_action TEXT NOT NULL DEFAULT 'normal' CHECK (tax_reporting_action IN ('normal','prior_period_amendment'))`, `parent_document_id UUID`, `supersedes_document_id UUID`, `journal_entry_id UUID NOT NULL`, `reversal_journal_entry_id UUID`, `issuer_snapshot_jsonb JSONB NOT NULL`, `attachment_sha256 CHAR(64)`, `ext JSONB NOT NULL DEFAULT '{}'`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, id)`, `UNIQUE (entity_id, doc_type, doc_number)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`, `FOREIGN KEY (entity_id, contact_id) REFERENCES ops.contacts (entity_id, id)`, `FOREIGN KEY (entity_id, parent_document_id) REFERENCES ops.commercial_documents (entity_id, id)`, `FOREIGN KEY (entity_id, supersedes_document_id) REFERENCES ops.commercial_documents (entity_id, id)`, `FOREIGN KEY (entity_id, journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED` |
| `ops.commercial_document_lines` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `document_id UUID NOT NULL`, `line_no SMALLINT NOT NULL`, `item_id UUID`, `description TEXT NOT NULL`, `account_id UUID NOT NULL`, `quantity NUMERIC(20,6) NOT NULL`, `unit_price_tx NUMERIC(20,6) NOT NULL`, `line_amount_tx NUMERIC(20,6) NOT NULL`, `tax_point TEXT NOT NULL CHECK (tax_point IN ('accrual','cash'))`, `tax_deductibility TEXT NOT NULL CHECK (tax_deductibility IN ('deductible','non_deductible','exempt'))`, `is_reverse_charge BOOLEAN NOT NULL DEFAULT false`, `tax_borne_by TEXT NOT NULL DEFAULT 'payee' CHECK (tax_borne_by IN ('payee','payer_one_time','payer_recurring'))`, `is_continuous_contract BOOLEAN NOT NULL DEFAULT false`, `wht_income_type TEXT`, `UNIQUE (document_id, line_no)`, `FOREIGN KEY (entity_id, document_id) REFERENCES ops.commercial_documents (entity_id, id)` |
| `ops.document_tax_lines` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `document_id UUID NOT NULL`, `tax_document_id UUID`, `payment_id UUID`, `tax_type TEXT NOT NULL CHECK (tax_type IN ('vat_output','vat_output_deferred','vat_input','vat_input_deferred','vat_non_deductible','vat_reverse_charge','wht_payable','wht_receivable'))`, `tax_rate NUMERIC(10,6) NOT NULL`, `taxable_base_tx NUMERIC(20,6) NOT NULL`, `tax_amount_tx NUMERIC(20,6) NOT NULL`, `taxable_base_base_ccy NUMERIC(20,6) NOT NULL`, `tax_amount_base_ccy NUMERIC(20,6) NOT NULL`, `tax_point_date DATE NOT NULL`, `tax_month CHAR(7) NOT NULL`, `tax_reporting_action TEXT NOT NULL DEFAULT 'normal'`, `wht_income_type TEXT`, `pnd_form TEXT CHECK (pnd_form IN ('pnd3','pnd53','pnd54'))`, `counterparty_tax_id_snapshot TEXT`, `counterparty_branch_snapshot TEXT`, `counterparty_name_snapshot TEXT NOT NULL`, `pack_id TEXT NOT NULL`, `pack_version TEXT NOT NULL`, `FOREIGN KEY (entity_id, document_id) REFERENCES ops.commercial_documents (entity_id, id)`, `INDEX (entity_id, tax_type, tax_month)` |
| `ops.tax_documents` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `doc_type TEXT NOT NULL CHECK (doc_type IN ('tax_invoice','tax_credit_note','wht_certificate'))`, `doc_number TEXT NOT NULL`, `wht_book_no TEXT`, `wht_seq_no INTEGER`, `status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','cancelled'))`, `issue_date DATE NOT NULL`, `commercial_document_id UUID NOT NULL`, `payment_id UUID`, `payment_allocation_id UUID`, `cancelled_at TIMESTAMPTZ`, `cancelled_reason TEXT`, `pdf_attachment_sha256 CHAR(64)`, `issuer_snapshot_jsonb JSONB NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, id)`, `UNIQUE (entity_id, doc_type, doc_number)`, `FOREIGN KEY (entity_id, commercial_document_id) REFERENCES ops.commercial_documents (entity_id, id)` |
| `ops.payments` | `org_id` (+`entity_id` MCP) | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound'))`, `contact_id UUID NOT NULL`, `payment_date DATE NOT NULL`, `currency CHAR(3) NOT NULL`, `gross_amount_tx NUMERIC(20,6) NOT NULL`, `bank_fee_tx NUMERIC(20,6) NOT NULL DEFAULT 0`, `wht_deducted_tx NUMERIC(20,6) NOT NULL DEFAULT 0`, `net_cash_tx NUMERIC(20,6) NOT NULL`, `settlement_fx_rate NUMERIC(20,10) NOT NULL DEFAULT 1`, `settlement_fx_type TEXT NOT NULL DEFAULT 'identity'`, `cash_account_id UUID NOT NULL`, `journal_entry_id UUID NOT NULL`, `attachment_sha256 CHAR(64)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, id)`, `FOREIGN KEY (entity_id, contact_id) REFERENCES ops.contacts (entity_id, id)`, `FOREIGN KEY (entity_id, journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED` |
| `ops.payment_allocations` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `payment_id UUID NOT NULL`, `document_id UUID NOT NULL`, `allocated_doc_ccy NUMERIC(20,6) NOT NULL CHECK (allocated_doc_ccy > 0)`, `settled_functional_ccy NUMERIC(20,6) NOT NULL`, `realized_fx_gain_loss NUMERIC(20,6) NOT NULL DEFAULT 0`, `tax_document_id UUID`, `FOREIGN KEY (entity_id, payment_id) REFERENCES ops.payments (entity_id, id)`, `FOREIGN KEY (entity_id, document_id) REFERENCES ops.commercial_documents (entity_id, id)` |
| `ops.document_sequences` | `org_id` | `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `branch_code TEXT NOT NULL DEFAULT '00000'`, `doc_type TEXT NOT NULL`, `period_key TEXT NOT NULL`, `last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0)`, `last_issued_doc_date DATE`, `PRIMARY KEY (entity_id, branch_code, doc_type, period_key)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.payment_proof_fingerprints` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `proof_kind TEXT NOT NULL`, `external_ref TEXT NOT NULL`, `verification_status TEXT NOT NULL CHECK (verification_status IN ('verified','unverified_qr_fallback','failed'))`, `attachment_sha256 CHAR(64) NOT NULL`, `raw_payload_jsonb JSONB NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, proof_kind, external_ref)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.domain_events` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `event_type TEXT NOT NULL`, `schema_version INTEGER NOT NULL DEFAULT 1`, `accounting_date DATE NOT NULL`, `actor_jsonb JSONB NOT NULL`, `correlation_id TEXT NOT NULL`, `idempotency_key TEXT NOT NULL`, `payload_jsonb JSONB NOT NULL`, `occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, idempotency_key)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.external_events` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `provider TEXT NOT NULL`, `external_event_id TEXT NOT NULL`, `event_date DATE`, `amount_tx NUMERIC(20,6)`, `currency CHAR(3)`, `raw_payload_jsonb JSONB NOT NULL`, `draft_id UUID`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (entity_id, provider, external_event_id)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |
| `ops.module_records` | `org_id` | `id UUID PK`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `module_id TEXT NOT NULL`, `record_type TEXT NOT NULL`, `schema_version INTEGER NOT NULL DEFAULT 1`, `unique_key TEXT`, `sort_key TEXT`, `data_jsonb JSONB NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`, partial `UNIQUE (entity_id, module_id, record_type, unique_key) WHERE unique_key IS NOT NULL`, `INDEX (entity_id, module_id, record_type, sort_key)`, `GIN (data_jsonb)`, `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)` |

---

### Complete HTTP API Route Table (`apps/api`)

*   **Entity Scoping Convention:** Every entity-scoped route under `/api/v1/*` requires header `X-ZeroERP-Entity-Id: <uuid>` (validated against `sys.entities` within the authenticated `org_id`; missing/invalid returns `400 ENTITY_HEADER_REQUIRED` or `404 ENTITY_NOT_FOUND`). All routes inspect optional `X-ZeroERP-Client-Version` (`<web|native>:<semver>`) and return `426 Upgrade Required` if below `ZEROERP_MIN_WEB_VERSION` / `ZEROERP_MIN_NATIVE_VERSION`.

| Method & Path | Milestone | Auth & Min Role | Request / Headers / Response & Errors |
| :--- | :---: | :--- | :--- |
| `GET /runtime-config.json` | `1A.4` | Public | `{ apiBaseUrl, publicOrigin, minWebVersion, aiMode }` |
| `GET /api/v1/meta/compatibility` | `1A.4` | Public | `{ apiVersion: "1", minWebVersion, minNativeVersion, serverVersion }` |
| `POST /api/v1/auth/login` | `1A.4` | Public | `{ email, password, surface: 'web_cookie' \| 'jwt_bearer' }` → sets cookie or returns `{ accessToken, refreshToken, user, orgs, entities }` (`401`) |
| `POST /api/v1/auth/refresh`, `/logout`, `GET /api/v1/auth/me` | `1A.4` | Human | Refresh rotation (`401` on reuse), revoke session, return `{ user, orgs, entities, role, locale, defaultView }` |
| `PATCH /api/v1/auth/preferences` | `1A.4` | Human (`member+`) | `{ locale?: 'en' \| 'th', defaultView?: 'founder' \| 'cpa' }` |
| `GET/POST/DELETE /api/v1/auth/api-keys` | `1A.4` | Human (`admin+`) | Scoped `agent_mcp` key creation bound to `entity_id` (returns plaintext once) & revocation |
| `POST /api/v1/auth/chat-pairing/token`, `POST .../confirm` | `1A.4` | Human (`member+`) | Issues 5-min HMAC pairing token; confirms `sys.chat_bindings` |
| `GET/POST /api/v1/entities` | `1A.4` | Human (`admin+` POST) | List/create legal entities within org |
| `POST /api/v1/entities/cutover/incorporation` | `1B.1` | Human (`owner/admin`) | Provisions Entity B, clones selected Contacts/Items, returns `{ newEntityId, clonedContacts, clonedItems }` |
| `GET/POST /api/v1/entities/tax-registrations` | `1B.1` | Human (`owner/admin`) | Lists/inserts effective-dated `ops.entity_tax_registrations` (`409 TAX_REGISTRATION_OVERLAP`) |
| `GET /api/v1/modules`, `PATCH /api/v1/modules/:moduleId` | `1A.4` | Human (`admin+` PATCH) | Lists modules + dependency graph; toggles `{ enabled, enableWithDependencies?, cascadeDisable?, config? }` (`400 MODULE_BUILTIN_LOCKED`, `409 MODULE_DEPENDENCIES_DISABLED` / `MODULE_DEPENDENCY_CONFLICT` / `MODULE_IN_USE_BY_ENTITY`, `422 MODULE_DEPENDENCY_MISSING` / `MODULE_VERSION_INCOMPATIBLE`) |
| `ALL /api/v1/m/:moduleId/*` | `1A.4` | Auth + `moduleEnabledGuard` | Dynamic router mount for enabled optional modules (`404` when disabled) |
| `GET/POST/PATCH /api/v1/contacts`, `/api/v1/contacts/:id` | `1A.4` | Human (`member+`) | Counterparty CRUD with pack-validated `ext[moduleId]` and `bank_account_hash` change tracking |
| `GET/POST/PATCH /api/v1/items`, `/api/v1/items/:id` | `1A.4` | Human (`member+`) | Item/service catalog CRUD (`default_tax_point`, `default_account_id`) |
| `POST /api/v1/attachments`, `GET /api/v1/attachments/:sha256` | `1A.4` | Human (`member+`) | Multipart upload (`<= 15 MB`) → `ops.attachments` + optional `ocr.extract` trigger; authenticated stream download |
| `GET/POST /api/v1/drafts`, `GET/PATCH /api/v1/drafts/:id` | `1A.4` | Human (`member+`) | Paginated inbox split (`routine` / `needs_attention`), stage draft, CAS `PATCH` (`expectedVersion` → `409 DraftConflictDiff`) |
| `POST /api/v1/drafts/:id/approve`, `.../reject` | `1A.4` | Human (`owner/admin`, opt `accountant`) | Headers: `Idempotency-Key`; Body: `{ expectedVersion, contentSha256 }` → `200 { documentId, journalEntryId, docNumber }` (`403` for `agent_mcp`, `409 DraftConflictDiff`, `422 StructuredLedgerError`) |
| `POST /api/v1/drafts/bulk-approve` | `1A.4` | Human (`owner/admin`) | Body: `{ items: [{ draftId, expectedVersion, contentSha256 }] }`; rejects `needs_attention` (`422`), sorts chronologically by `doc_date`, executes independent per-draft TXs returning `{ succeeded: [...], failed: [...] }` |
| `GET /api/v1/documents`, `GET /api/v1/documents/:id` | `1A.4` | Human (`member+`) | Lists/fetches posted commercial documents + linked `tax_documents` + `document_tax_lines` |
| `POST /api/v1/documents/:id/edit-correct`, `.../void`, `.../credit-note` | `1A.4` (`credit-note` `1B.1`) | Human (`accountant+`) | Unified atomic reversal + supersession (`422 NO_OPEN_FISCAL_PERIOD`) |
| `POST /api/v1/documents/:id/attach-tax-invoice` | `1B.1` | Human (`accountant+`) | Attaches delayed vendor Tax Invoice (`TaxInvoiceAttached`: `VAT_INPUT_DEFERRED` → `VAT_INPUT`) |
| `GET/POST /api/v1/settlements` | `1A.4` | Human (`owner/admin`) | Lists/posts N:M settlements (`SettlementPosted`) with realized FX, bank fees & WHT |
| `GET /api/v1/ledger/accounts`, `POST/PATCH ...`, `GET /api/v1/ledger/entries`, `POST /api/v1/ledger/manual-journals` | `1A.4` | Human (`accountant+` writes) | CoA CRUD (soft-archive only), paginated GL entries, manual/opening/closing/revaluation entries |
| `GET/POST /api/v1/ledger/periods`, `POST /api/v1/ledger/periods/:id/status` | `1A.4` | Human (`accountant+`) | Fiscal period list/create and `FOR UPDATE` transitions (`open` → `soft_closed` → `locked`) |
| `GET/POST /api/v1/ledger/fx-rates`, `GET /api/v1/ledger/trial-balance`, `/pnl`, `/balance-sheet` | `1A.4` | Human (`member+` GET) | Manual/BOT FX rate CRUD + Phase 1A Trial Balance, GL, P&L, and Balance Sheet JSON/CSV |
| `POST /api/v1/imports/csv` | `1A.4` | Human (`member+`) | Multipart Stripe/Wise CSV upload → `ops.external_events` dedupe + cross-channel duplicate warning → `sys.drafts` |
| `GET /api/v1/reports/statutory/:reportId` (`pp30`, `pnd3`, `pnd53`, `pp36`, `amendments`) & `GET /api/v1/tax-documents/:id/pdf` | `1B.2` | Human (`accountant+`) | `.xlsx` (`exceljs`) / `.csv` statutory exports and Typst PDF download (`50 ทวิ`, Tax Invoices) |
| `POST /api/v1/webhooks/telegram`, `POST /api/v1/webhooks/line` | `1A.4` / `1B.2` | Signed Webhook | Constant-time token/HMAC verification, `ops.external_events` dedupe, `<200ms` ack (`pg-boss` for media, sync ~20ms for routine Telegram approve) |
| `POST /mcp` | `1A.4` | `agent_mcp` PAT | Stateless per-request `McpServer` + `WebStandardStreamableHTTPServerTransport`, `Host` + `Origin` allowlists |

---

### Deterministic Financial, Risk-Tier, Slip-Matching & Error-Tag Specifications

*   **PostgreSQL `P0001` Trigger Error Tag Protocol:** Every ledger/ops trigger raises `ERRCODE = 'P0001'` with message prefix `<ERROR_CODE>: <detail>`: `LEDGER_IMMUTABLE_ENTRY`, `LEDGER_POST_COMMIT_APPEND`, `LEDGER_UNBALANCED_ENTRY`, `LEDGER_PERIOD_NOT_FOUND`, `LEDGER_PERIOD_LOCKED`, `LEDGER_PERIOD_SOFT_CLOSED`, `LEDGER_FUNCTIONAL_SCALE_MISMATCH`, `LEDGER_FUNCTIONAL_IDENTITY_MISMATCH`, `LEDGER_INVALID_ADJUSTMENT_LINE`, `MCP_DRAFT_FIELD_FORBIDDEN`. `posting.service.ts` parses the prefix into typed `StructuredLedgerError` codes (`fixTarget`: `'open_period_picker' | 'fx_rate_input' | 'account_mapper' | 'draft_editor' | 'none'`). Rounding adjustment is permitted strictly when `abs(sumBaseDebit - sumBaseCredit) <= 0.01`.
*   **Thai WHT Income-Type Rate Table (`packages/pack-th/src/tax-calculator.ts`):**
    *   `transport`: `1%`; `advertising`: `2%`; `service_professional` / `contractor`: `3%`; `rent_property` / `prize`: `5%`; `foreign_service_pnd54`: `15%` (subject to treaty override).
    *   Threshold rule (Tor.Por. 4/2528): WHT applies when pre-VAT invoice/payment total `>= 1000.00 THB` OR `line.is_continuous_contract = true`. Rounding uses `Decimal.ROUND_HALF_UP` per document tax group (2 decimal places for `THB`).
    *   Routing: `contact.legal_type = 'individual'` → `pnd3`; `'corporate'` → `pnd53`; `'foreign_corporate'` → `pnd54`.
*   **Thai TFAC/NPAEs CoA Seed Rows (`packages/pack-th/src/coa.ts`):** Seeds 21 core accounts (`1110 Cash & Bank` [`CASH_DEFAULT`], `1120 Accounts Receivable` [`AR_CONTROL`, control], `1130 Vendor Advances` [`VENDOR_ADVANCES`], `1151 Input VAT` [`VAT_INPUT`, inactive in Non-VAT], `1152 Deferred Input VAT` [`VAT_INPUT_DEFERRED`, inactive in Non-VAT], `1155 WHT Receivable` [`WHT_RECEIVABLE`], `2110 Accounts Payable` [`AP_CONTROL`, control], `2120 Customer Advance Deposits` [`ADVANCE_DEPOSIT_LIABILITY`], `2151 Output VAT Payable` [`VAT_OUTPUT`, inactive in Non-VAT], `2152 Deferred/Undue Output VAT` [`VAT_OUTPUT_DEFERRED`, inactive in Non-VAT], `2155 WHT Payable` [`WHT_PAYABLE`], `3100 Owner / Share Capital` [`OWNER_EQUITY`], `3200 Retained Earnings` [`RETAINED_EARNINGS`], `3900 Opening Balance Equity` [`OPENING_BALANCE_EQUITY`], `4100 Service Revenue`, `4200 Goods Sales Revenue`, `4910 Realized FX Gain` [`FX_GAIN_REALIZED`], `4920 Unrealized FX Gain` [`FX_GAIN_UNREALIZED`], `5100 Cost of Services / Software`, `5210 Operating Expenses`, `5220 Bank & Transfer Fees` [`BANK_FEES_EXPENSE`], `5230 WHT Absorbed Expense` [`WHT_ABSORBED_EXPENSE`], `5910 Realized FX Loss` [`FX_LOSS_REALIZED`], `5920 Unrealized FX Loss` [`FX_LOSS_UNREALIZED`], `5990 Rounding Variance` [`ROUNDING_VARIANCE`]) with English (`name_en`) and Thai (`name_local`) labels.
*   **EMVCo PromptPay Mini-QR TLV Tags (`packages/pack-th/src/mini-qr.ts`):** Tag `00` (nested payload: subtag `00` = API ID `000001`, subtag `01` = 3-digit `sendingBank`, subtag `02` = `transRef`), Tag `51` (optional country `TH`), Tag `63` (4-hex-digit CRC-16/CCITT-FALSE, zero-padded to 4 uppercase hex chars so leading-zero checksums like `00A4` verify accurately).
*   **Multi-Currency Settlement & Sequence Rules:**
    *   Signed FX gain/loss: For AR (`inbound`), `fxDelta = (settlementFx - bookingFx) * allocatedDocCcy` (positive = `FX_GAIN_REALIZED`, negative = `FX_LOSS_REALIZED`); for AP (`outbound`), sign is inverted (`(bookingFx - settlementFx) * allocatedDocCcy`). When one payment combines Advance Deposit application, WHT deduction, and bank fees: (1) apply Advance Deposit against commercial balance first (zero new WHT/VAT on already-taxed advance); (2) compute WHT on remaining pre-VAT settled service base at payment-date BOT buy rate; (3) book bank fees to `BANK_FEES_EXPENSE` at `settlementFx`; (4) reclassify proportional Deferred VAT at payment-date BOT buy rate (delta to FX Gain/Loss).
    *   Document number format (`sequences.service.ts`): `${prefix}-${periodKey}-${String(seq).padStart(4, '0')}` (e.g., `INV-202612-0001`, `TIV-202612-0001`, `CN-202612-0001`, `WHT-2026-0001`, `BILL-202612-0001`).
*   **Draft Risk-Tier Thresholds, Slip Matching & `MockExtractor`:**
    *   `DraftWarningCode` enum: `'LOW_CONFIDENCE' | 'DUPLICATE_ATTACHMENT' | 'DUPLICATE_INVOICE_NO' | 'DUPLICATE_PAYMENT_PROOF' | 'POSSIBLE_CSV_DUPLICATE' | 'NEW_OR_CHANGED_BANK_ACCOUNT' | 'AMOUNT_OUTLIER' | 'MISSING_TAX_INVOICE' | 'UNVERIFIED_QR_FALLBACK'`. Any warning sets `risk_tier = 'needs_attention'`; zero warnings + known active contact sets `risk_tier = 'routine'`.
    *   Cutoffs: `LOW_CONFIDENCE` when any core field (`amount`, `date`, `vendor`) confidence `< 0.85`; `AMOUNT_OUTLIER` when vendor has `>= 5` prior posted bills and `amount > 3 * rolling_median` (suppressed during cold-start `< 5` bills); bank slip-to-open-bill matching searches `ops.commercial_documents` with `status IN ('posted','partially_paid')`, `issue_date BETWEEN slip_date - 45d AND slip_date + 3d`, matching either `open_balance_tx ± 0.01` OR WHT-adjusted net (`open_balance_tx - wht ± 0.01`, preferring closest date on ties).
    *   `MockExtractor`: returns deterministic fixture `{ vendorName: 'Demo Cloud Vendor', docDate: '<today>', currency: 'THB', amount: '1250.00', confidence: 0.96, lines: [{ description: 'Demo Cloud Hosting', amount: '1250.00' }] }` seeded from filename/SHA-256 prefix for reproducible local tests.
*   **Statutory Export Column Layouts (`packages/pack-th/src/reports.ts`, `exceljs` `.xlsx` + UTF-8 BOM `.csv`):**
    *   `ภ.พ. 30` Sales/Purchase VAT: `[seq, tax_date, tax_invoice_no, status, counterparty_name, counterparty_tax_id, counterparty_branch, taxable_base_thb, vat_amount_thb, notes]` (cancelled Tax Invoices included with `0.00` amounts).
    *   `ภ.ง.ด. 3` / `ภ.ง.ด. 53`: `[seq, payment_date, wht_cert_no, counterparty_tax_id, counterparty_branch, counterparty_name, income_type, wht_rate_pct, paid_base_thb, wht_amount_thb, tax_borne_by_code]`.
    *   `ภ.พ. 36` Summary: `[seq, payment_date, document_no, vendor_name, country_code, currency, tx_amount, fx_rate, base_thb, reverse_charge_vat_thb]`.
    *   Trial Balance / GL: standard CPA columns `[account_code, name_en, name_local, opening_dr, opening_cr, period_dr, period_cr, closing_dr, closing_cr]` / `[entry_date, entry_id, source_type, doc_number, account_code, description, tx_currency, tx_debit, tx_credit, fx_rate, base_debit, base_credit]`.

---

### Target Files by Verifiable Milestone (Explicit Allowlist)

#### Milestone `1A.1` — Root Tooling, Layer 0 Contracts & Layer 1 PostgreSQL Kernel

*Exit Checkpoint:* `bun run typecheck`, `bun run lint`, `bun run lint:deps`, `bun run db:migrate`, `bun run db:codegen && git diff --exit-code packages/db/src/generated/db.d.ts`, and `bun run test:db` (`driver-smoke.test.ts` & `rls-and-immutability.test.ts`) pass with zero errors.

##### 1. Root Workspace, Tooling & Governance Files (Create — `Milestone 1A.1`; `LICENSE` Verify Existing)
*   **Files:**
    *   `package.json`
    *   `tsconfig.base.json`
    *   `bunfig.toml`
    *   `biome.json`
    *   `.dependency-cruiser.cjs`
    *   `.kysely-codegenrc.json`
    *   `.gitignore`
    *   `.dockerignore`
    *   `.env.example`
    *   `docker-compose.yml`
    *   `Dockerfile`
    *   `docker/postgres/init-roles.sql`
    *   `.github/workflows/ci.yml`
    *   `README.md`
    *   `TRADEMARK.md`
    *   `LICENSE` *(Verify existing Apache 2.0 text)*
*   **Proposed Changes:** Configure Bun workspaces (`packages/*`, `apps/*`) and root scripts (`dev`, `build`, `typecheck`, `lint`, `lint:deps`, `test`, `test:app`, `test:db`, `openapi:generate`, `db:migrate`, `db:codegen`). Pin `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes` in `tsconfig.base.json`; wire branch-coverage thresholds (`>= 90%` / `>= 80%`) in `bunfig.toml`; configure formatting and standard lint rules in `biome.json`. Configure `.kysely-codegenrc.json` (`dateParser: "string"`, `numericParser: "string"`, `xid8: "string"` override, excluding `jobs.*` and `public._migrations`). Enforce internal `@zeroerp/*` Layer 0–4 DAG rules in `.dependency-cruiser.cjs` (including blocking `apps/app` from `@zeroerp/contracts/server`). Provision `postgres:19-alpine` + `docker/postgres/init-roles.sql` (5 roles + `WITH INHERIT FALSE, SET TRUE`), `apps/api`, and memory-capped `worker.ts` (`512 MB`) in `docker-compose.yml` and `Dockerfile`. Document `<2 min` local quickstart in `README.md` and trademark rules in `TRADEMARK.md`.

##### 2. Static Architecture Guardrail Scripts (Create — `Milestone 1A.1`)
*   **Files:**
    *   `scripts/check-spa-purity.ts`
    *   `scripts/check-financial-math.ts`
*   **Proposed Changes:** Invoked by `bun run lint`. `check-spa-purity.ts` fails if any file matches `+server.*`, `+page.server.*`, `+layout.server.*`, or `hooks.server.*` under `apps/app/src/`. `check-financial-math.ts` runs the TypeScript Compiler API (`ts.createProgram`) rejecting binary/compound arithmetic operators (`+`, `-`, `*`, `/`, `%`, `**`) on `number` operands and `parseFloat`/`Number(` calls inside `packages/ledger/src/`, `packages/core/src/settlements.service.ts`, and `packages/pack-th/src/tax-calculator.ts`.

##### 3. Layer 0 — `@zeroerp/contracts` Package Files (Create — `Milestone 1A.1`)
*   **Files:**
    *   `packages/contracts/package.json`
    *   `packages/contracts/tsconfig.json`
    *   `packages/contracts/src/index.ts`
    *   `packages/contracts/src/primitives.ts`
    *   `packages/contracts/src/events.ts`
    *   `packages/contracts/src/drafts.ts`
    *   `packages/contracts/src/server.ts`
    *   `packages/contracts/src/ports.ts`
    *   `packages/contracts/src/module.ts`
    *   `packages/contracts/src/localization.ts`
    *   `packages/contracts/test/contracts.test.ts`
*   **Proposed Changes:** Expose dual exports in `package.json`: root `.` (`src/index.ts`, browser + Bun safe, zero `hono`/server/DB imports) and `./server` (`src/server.ts`, server-only module and port types). Define branded `DecimalString`, `CurrencyCode`, country-agnostic `FxRateType` (`identity` | `central_bank_buy` | `central_bank_sell` | `mid` | `execution`), `FiscalDate`, `UUIDv7` (`uuidv7`), `ActorType`, `AuthSurface`, all 21 `SystemAccountRole` entries, `TaxPoint`, `TaxDeductibility`, `TaxBorneBy`, and `CounterpartyLegalType` in `primitives.ts`. Define `DomainEventEnvelope`, `OpsEventType` (all 11 events including `TaxInvoiceAttached`), `OpsDomainEvent`, `JournalEntryPlan`, and `StructuredLedgerError` in `events.ts`. Define extensible `DraftKind`, `DraftStatus`, `DraftRiskTier`, `DraftWarningCode`, `DraftEnvelope`, and `DraftConflictDiff` in `drafts.ts`. Define all 15 port interfaces canonically in `ports.ts` (`LedgerQueryPort`, `ModuleStoragePort`, `BlobStore`, `DocumentExtractorPort`, `PaymentProofExtractorPort`, `PaymentProofVerifierPort`, `PdfRendererPort`, `ChannelAdapter`, `McpGatewayPort`, `UsageQuotaPort`, `OpenDocumentMatchPort`, `AttachmentDedupePort`, `ChatBindingRbacPort`, `TaxSnapshotQueryPort`, `FxRateProviderPort`). Define `ZeroErpModule`, `ModuleRouteHandler`, `ModuleRouteContext`, `ModuleServiceContext`, `ModuleDraftContext`, `McpToolRegistrationContext`, `McpToolDefinition`, `LocalizationPack`, and `ExternalConnector` using Zod v4 `z.ZodType` in `module.ts` and `localization.ts`. Verify schemas and serialization invariants in `contracts.test.ts`.

##### 4. Layer 1 — `@zeroerp/db` Persistence Kernel, Migrations & Tests (Create — `Milestone 1A.1`)
*   **Files:**
    *   `packages/db/package.json`
    *   `packages/db/tsconfig.json`
    *   `packages/db/src/index.ts`
    *   `packages/db/src/client.ts`
    *   `packages/db/src/tx.ts`
    *   `packages/db/src/migrator.ts`
    *   `packages/db/src/blob-store.ts`
    *   `packages/db/src/seed.ts`
    *   `packages/db/migrations/0001_extensions_and_schemas.sql`
    *   `packages/db/migrations/0002_sys_schema.sql`
    *   `packages/db/migrations/0003_ledger_schema.sql`
    *   `packages/db/migrations/0004_ops_schema.sql`
    *   `packages/db/src/generated/db.d.ts`
    *   `packages/db/test/driver-smoke.test.ts`
    *   `packages/db/test/rls-and-immutability.test.ts`
*   **Proposed Changes:** Configure `pg` OID parsers (`1082` DATE → string, `1700` NUMERIC → string) and separate connection pools (`zeroerp_app`, `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`) plus `pg-boss` v10 helpers (`migrate: false`, `noSupervisor` flag, `createQueue`) in `client.ts`. Implement `runInOrgTx(orgId, fn)` using `SELECT set_config('app.current_org_id', $1, true)` + `SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '5s';`, `withLedgerWriterRole(tx, fn)` using `try { SET LOCAL ROLE zeroerp_ledger_writer; ... } finally { RESET ROLE; }`, and `toPgBossDb(tx)` in `tx.ts`. Implement forward-only SQL migrator (also running `PgBoss.migrate()` as `zeroerp_migrator`) in `migrator.ts`, tenant-namespaced `LocalFsBlobStore` and `S3BlobStore` (`<org_id>/<entity_id>/<sha256>`) in `blob-store.ts`, and idempotent demo workspace seed in `seed.ts`. Author migrations `0001`–`0004` matching the 34-table schema specification and generate `db.d.ts`. Verify driver types, 5-role grants, pre-auth `sys.resolve_*` resolvers, fail-closed RLS (`USING` + `WITH CHECK`), composite FKs, double-reversal uniqueness, `created_xid` spoofing block, `COUNT(*) < 2` rejection, `fx_revaluation` `CHECK`, and `FOR SHARE`/`FOR UPDATE` period locks in `driver-smoke.test.ts` and `rls-and-immutability.test.ts`.

---

#### Milestone `1A.2` — Layer 2 Ledger, Core Domain & Non-VAT `@zeroerp/pack-th`

*Exit Checkpoint:* `bun test packages/ledger packages/core packages/pack-th` passes with `>= 90%` branch coverage on `packages/ledger` and `packages/pack-th` Non-VAT calculators, and `settlements-and-sequences.test.ts` 20-way concurrency suite passes.

##### 5. Layer 2 — `@zeroerp/ledger` Package Files (Create — `Milestone 1A.2`)
*   **Files:**
    *   `packages/ledger/package.json`
    *   `packages/ledger/tsconfig.json`
    *   `packages/ledger/src/index.ts`
    *   `packages/ledger/src/posting.service.ts`
    *   `packages/ledger/src/accounts.service.ts`
    *   `packages/ledger/src/query.service.ts`
    *   `packages/ledger/src/periods.service.ts`
    *   `packages/ledger/src/fx.service.ts`
    *   `packages/ledger/src/auditor.service.ts`
    *   `packages/ledger/test/ledger.test.ts`
*   **Proposed Changes:** Export `core.ledger` built-in `ZeroErpModule` descriptor (`builtin: true`) and ledger services from `index.ts`. Implement `LedgerPostingService` (`DbTx`-only, `decimal.js` balance + `<= 0.01` `ROUNDING_VARIANCE`, `withLedgerWriterRole`, subledger control-account reversal guard, `P0001` → `StructuredLedgerError` mapping) in `posting.service.ts`. Separate CoA seeding and soft-archive mutations into `accounts.service.ts`, keeping `LedgerQueryService` (`query.service.ts`, implementing `LedgerQueryPort`: Trial Balance, GL, P&L, Balance Sheet, deterministic Trial Balance SHA-256 digest) read-only. Implement `FiscalPeriodService` (`open` → `soft_closed` → `locked` `FOR UPDATE`) in `periods.service.ts`, country-agnostic `FxRateService` (`rate_date <= $date` fallback + injected `FxRateProviderPort`) in `fx.service.ts`, and `ledger.*`-only `LedgerIntegrityAuditor` in `auditor.service.ts`. Add property-based (`fast-check`) and edge-case tests in `ledger.test.ts`.

##### 6. Layer 2 — `@zeroerp/core` Package Files (Create — `Milestone 1A.2`)
*   **Files:**
    *   `packages/core/package.json`
    *   `packages/core/tsconfig.json`
    *   `packages/core/src/index.ts`
    *   `packages/core/src/modules/builtin-modules.ts`
    *   `packages/core/src/contacts.service.ts`
    *   `packages/core/src/items.service.ts`
    *   `packages/core/src/attachments.service.ts`
    *   `packages/core/src/documents.service.ts`
    *   `packages/core/src/settlements.service.ts`
    *   `packages/core/src/sequences.service.ts`
    *   `packages/core/src/tax-registrations.service.ts`
    *   `packages/core/src/external-events.service.ts`
    *   `packages/core/src/module-records.service.ts`
    *   `packages/core/test/settlements-and-sequences.test.ts`
*   **Proposed Changes:** Define built-in non-disableable `ZeroErpModule` descriptors (`core.parties`, `core.invoicing`, `core.expenses`, `core.settlements`, `builtin: true`) in `builtin-modules.ts`. Implement Contacts (`bank_account_hash` change detection, injected pack Zod validation on `ext`), Items, Attachments (`<= 15 MB`), Commercial/Tax Documents (resolving tax regime by `tax_date` for standalone docs and **inheriting parent document's pinned `tax_regime`/`pack_id`/`pack_version`** for Credit/Debit Notes and settlements), Multi-Currency Settlements (N:M allocations, realized FX, bank fees), Atomic Gapless Sequences (`INSERT ... ON CONFLICT DO UPDATE`, monotonic strictly on `tax_invoice` / `wht_certificate`), Effective-Dated Tax Registrations, External Events deduplication (CSV/webhooks + `(amount, currency, date ± 2d)` cross-channel warning lookup), and `ModuleStoragePort` (`ops.module_records` with `schema_version` upcasting) in `module-records.service.ts`. Verify 20-way concurrent sequence allocation and multi-currency AR zero-balance settlement in `settlements-and-sequences.test.ts`.

##### 7. Layer 2 — `@zeroerp/pack-th` Non-VAT Foundation (Create — `Milestone 1A.2`)
*   **Files:**
    *   `packages/pack-th/package.json`
    *   `packages/pack-th/tsconfig.json`
    *   `packages/pack-th/src/index.ts`
    *   `packages/pack-th/src/coa.ts`
    *   `packages/pack-th/src/schemas.ts`
    *   `packages/pack-th/src/tax-calculator.ts`
    *   `packages/pack-th/src/posting-rules.ts`
    *   `packages/pack-th/src/mini-qr.ts`
    *   `packages/pack-th/src/formatters.ts`
    *   `packages/pack-th/src/bot-fx.ts`
    *   `packages/pack-th/test/pack-th-unit.test.ts`
*   **Proposed Changes:** Export `thaiLocalizationPack` (`id: 'pack.th'`, `packageName: '@zeroerp/pack-th'`, `packApiVersion: 1`). Seed the 21 bilingual TFAC/NPAEs CoA accounts in `coa.ts`; validate 13-digit Mod-11 Thai Tax ID and 5-digit branch code (`00000`) in `schemas.ts`; implement Non-VAT `0%` tax calculator and pure `buildPostingPlan()` rules in `tax-calculator.ts` and `posting-rules.ts`; implement `PaymentProofExtractorPort` using `promptparse` + `zxing-wasm` (`prepareZXingModule({ wasmBinary })`, TLV tags `00.01`, `00.02`, leading-zero CRC-16) in `mini-qr.ts`; implement Buddhist Era, `bahttext`, and `formatSubUnitCode` in `formatters.ts`; implement `FxRateProviderPort` BOT rate CSV/manual importer in `bot-fx.ts`. Verify Mod-11, CRC-16 leading-zero, `bahttext`, Buddhist Era, and Non-VAT posting plans in `pack-th-unit.test.ts`.

---

#### Milestone `1A.3` — Layer 3 Runtime, Chained ModuleRegistry, Drafts, PostingOrchestrator & Zero-LLM MCP

*Exit Checkpoint:* `bun test packages/runtime packages/mcp` passes with `>= 90%` branch coverage on `posting.orchestrator.ts`, exhaustive `A → B → C` module chain tests pass, and `mcp-security.test.ts` verifies 3-layer isolation.

##### 8. Layer 3 — `@zeroerp/runtime` Composition Root, Orchestrator & Tests (Create — `Milestone 1A.3`)
*   **Files:**
    *   `packages/runtime/package.json`
    *   `packages/runtime/tsconfig.json`
    *   `packages/runtime/src/index.ts`
    *   `packages/runtime/src/module-registry.ts`
    *   `packages/runtime/src/drafts.service.ts`
    *   `packages/runtime/src/upcasters.ts`
    *   `packages/runtime/src/posting.orchestrator.ts`
    *   `packages/runtime/src/mcp-gateway.ts`
    *   `packages/runtime/src/integrity-watchdog.service.ts`
    *   `packages/runtime/src/telemetry.ts`
    *   `packages/runtime/test/module-registry.test.ts`
    *   `packages/runtime/test/posting-orchestrator.test.ts`
    *   `packages/runtime/test/upcasters.test.ts`
*   **Proposed Changes:** Implement `ModuleRegistry` (`module-registry.ts`) with Kahn's topological sort, semver validation (`MODULE_DEPENDENCY_CYCLE`, `MODULE_DEPENDENCY_MISSING`, `MODULE_VERSION_INCOMPATIBLE`), `builtin: true` lock (`MODULE_BUILTIN_LOCKED`), active-entity pack disable guard (`MODULE_IN_USE_BY_ENTITY`), atomic `enableWithDependencies` / `cascadeDisable` (transitioning disabled-module pending drafts to `module_disabled`), per-org `ctx.modules.getService()` proxy, and PostgreSQL `LISTEN/NOTIFY` (`zeroerp_org_modules_changed`) cache invalidation. Implement `DraftService` (`drafts.service.ts`) with deterministic risk-tier thresholds (`< 0.85` confidence, `> 3×` median outlier with `>= 5` vendor history, duplicate/bank-change/`UNVERIFIED_QR_FALLBACK`), append-only `sys.draft_revisions`, and `UpcasterRegistry` (`upcasters.ts`). Implement `PostingOrchestrator` (`posting.orchestrator.ts`) running FX pre-fetch, in-TX `FOR UPDATE` draft+document locks, in-TX pure `buildPostingPlan()`, atomic sequence allocation, `ops.*` + `ledger.postEntry`, transactional `pg-boss` outbox, Bulk Approve per-draft TXs (chronologically sorted, `422` on `needs_attention`), and non-mutating **"Edit & Correct"** / Void (`NO_OPEN_FISCAL_PERIOD`, `prior_period_amendment`). Implement `McpGatewayPort` (`mcp-gateway.ts`) on `zeroerp_mcp_ro_draft` with `(org_id, entity_id)` RLS and PII masking; implement cross-schema `IntegrityWatchdogService` (`integrity-watchdog.service.ts`) reconciling `ops` AR/AP vs `ledger` controls, sequences, and incremental/sampled `BlobStore` checks; define shared OTel meters in `telemetry.ts`. Wire all ports in `createZeroErpRuntime({ db, blobStore, modules })` (`index.ts`).

##### 9. Layer 3 — `@zeroerp/mcp` Server & Security Suite (Create — `Milestone 1A.3`)
*   **Files:**
    *   `packages/mcp/package.json`
    *   `packages/mcp/tsconfig.json`
    *   `packages/mcp/src/index.ts`
    *   `packages/mcp/src/server.ts`
    *   `packages/mcp/src/tools.ts`
    *   `packages/mcp/test/mcp-security.test.ts`
*   **Proposed Changes:** Implement `@modelcontextprotocol/sdk` factory (`server.ts`) supporting `StdioServerTransport` and **per-request stateless `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })`** consuming `McpGatewayPort` only (zero direct DB or LLM imports). Register core bounded (`limit <= 100`) read tools (`get_trial_balance`, `list_documents`, `list_pending_drafts`, `search_contacts`) and draft tools (`stage_invoice_draft`, `stage_expense_draft`, `update_draft` with `expectedVersion` CAS) plus module `registerMcpTools()` mounting (`tools.ts`), emitting plain Markdown tables and `apps/app` deep-links. Verify `403`, PG permission denied, cross-`entity_id` RLS block, PII masking, `risk_tier` tamper rejection, and `DRAFT_VERSION_CONFLICT` in `mcp-security.test.ts`.

---

#### Milestone `1A.4` — Layer 3 AI/Telegram & Layer 4 HTTP API + Isolated Worker

*Exit Checkpoint:* `bun test packages/ai packages/channels apps/api/test/api-e2e.test.ts` passes (covering Phase 1A CUJs 1, 2, 3, and 7 + negative auth/webhook/quota/CSV tests), and `bun run openapi:generate && git diff --exit-code apps/app/src/lib/api/schema.d.ts` succeeds.

##### 10. Layer 3 — `@zeroerp/ai` Tiered Extractor (Create — `Milestone 1A.4`)
*   **Files:**
    *   `packages/ai/package.json`
    *   `packages/ai/tsconfig.json`
    *   `packages/ai/src/index.ts`
    *   `packages/ai/src/extractor.ts`
    *   `packages/ai/src/vision-provider.ts`
    *   `packages/ai/src/mock-extractor.ts`
    *   `packages/ai/test/extractor.test.ts`
*   **Proposed Changes:** Implement 4-tier extraction in `extractor.ts` using injected ports only (`AttachmentDedupePort`, `PaymentProofExtractorPort`, `OpenDocumentMatchPort`, `UsageQuotaPort`): SHA-256 deduplication → `unpdf` digital text + pack payment-proof extractor → `sharp` `2048px` downscale + `@google/genai` `gemini-2.5-flash` structured output (`vision-provider.ts`) → `gemini-2.5-pro` escalation (`< 0.85` confidence). Enforce `sys.org_usage_ledger` caps with manual-entry fallback, slip-to-open-bill matching (`±45d/+3d`, exact or WHT-adjusted `±0.01`), and deterministic `MockExtractor` (`mock-extractor.ts`).

##### 11. Layer 3 — `@zeroerp/channels` Telegram Adapter (Create — `Milestone 1A.4`)
*   **Files:**
    *   `packages/channels/package.json`
    *   `packages/channels/tsconfig.json`
    *   `packages/channels/src/index.ts`
    *   `packages/channels/src/telegram.ts`
    *   `packages/channels/test/channels.test.ts`
*   **Proposed Changes:** Implement Telegram adapter (`grammy`) using `ChatBindingRbacPort`: constant-time `X-Telegram-Bot-Api-Secret-Token` verification, 5-minute HMAC user pairing, per-sender RBAC validation, compact 40-byte `callback_data` (`a:<base64url-16B-uuid>:<ver>:<sha256-12hex>`), inline **Approve** strictly on `routine` drafts only (omitted on `needs_attention` / `unverified_qr_fallback`), **Reject**, and mobile PWA Edit deep-link. Verify 64-byte callback bounds, RBAC enforcement, and high-risk inline approval suppression in `channels.test.ts`.

##### 12. Layer 4 — `apps/api` Server, Auth, All 12 Phase 1A Route Modules, Worker & E2E Tests (Create — `Milestone 1A.4`)
*   **Files:**
    *   `apps/api/package.json`
    *   `apps/api/tsconfig.json`
    *   `apps/api/src/index.ts`
    *   `apps/api/src/app.ts`
    *   `apps/api/src/worker.ts`
    *   `apps/api/src/services/auth.service.ts`
    *   `apps/api/src/middleware/auth.ts`
    *   `apps/api/src/routes/auth.ts`
    *   `apps/api/src/routes/entities.ts`
    *   `apps/api/src/routes/modules.ts`
    *   `apps/api/src/routes/contacts.ts`
    *   `apps/api/src/routes/items.ts`
    *   `apps/api/src/routes/attachments.ts`
    *   `apps/api/src/routes/drafts.ts`
    *   `apps/api/src/routes/documents.ts`
    *   `apps/api/src/routes/settlements.ts`
    *   `apps/api/src/routes/ledger.ts`
    *   `apps/api/src/routes/imports.ts`
    *   `apps/api/src/routes/webhooks.ts`
    *   `apps/api/src/scripts/export-openapi.ts`
    *   `apps/api/test/api-e2e.test.ts`
*   **Proposed Changes:** Compose Hono (`@hono/zod-openapi@^1.1.0`, `@hono/otel`, allowlist + redaction `pino` logger, `X-ZeroERP-API-Version`, `X-ZeroERP-Entity-Id`, `X-ZeroERP-Client-Version` → `426`, `GET /api/v1/meta/compatibility`, `GET /runtime-config.json`, stateless `/mcp` with `Host`+`Origin` guards, same-origin static `apps/app/build/` fallback skipping `/api/*` and `/mcp`) in `app.ts`. Implement Argon2id login, `SameSite=Lax` + `ZEROERP_COOKIE_SECURE` + `Origin`/`X-ZeroERP-CSRF` cookies, JWT+refresh rotation (`jose`), RBAC matrix enforcement, and `actor.type !== 'human'` → `403` guard in `auth.service.ts` and `middleware/auth.ts`. Implement all 12 Phase 1A route modules matching the HTTP API Route Table (including HTTP `400`/`409`/`422` mapping for `ModuleRegistry` errors, `Idempotency-Key` replay via `sys.idempotency_keys`, synchronous ~20ms Telegram routine approval, and `<200ms` `ops.external_events` webhook dedupe). Run `ocr.extract` (`teamSize: 2`), `channel.notify`, scheduled `integrity.watchdog`, and Telegram long-polling (`ZEROERP_TELEGRAM_MODE=polling`) inside `worker.ts` on `zeroerp_worker_ro_draft` (listening to `zeroerp_org_modules_changed`). Export DB-less OpenAPI 3.1 JSON via `export-openapi.ts`. Verify happy paths and negative auth, CSRF, webhook signature, quota exhaustion, CSV idempotency, and concurrent approval cases in `api-e2e.test.ts`.

---

#### Milestone `1A.5` — Layer 4 SvelteKit (Svelte 5) Strict SPA & `zeroerp` CLI

*Exit Checkpoint:* `bun run build` emits `apps/app/build/index.html` with zero server routes/imports; `bun run test:app` (`vitest`) and `bun test apps/cli` pass; `docker compose up` / `zeroerp dev` reaches seeded local demo in `<2 min` with `zeroerp doctor` and `zeroerp ledger verify` passing.

##### 13. Layer 4 — `apps/app` SvelteKit (Svelte 5) Strict SPA & Component Tests (Create — `Milestone 1A.5`)
*   **Files:**
    *   `apps/app/package.json`
    *   `apps/app/tsconfig.json`
    *   `apps/app/svelte.config.js`
    *   `apps/app/vite.config.ts`
    *   `apps/app/vitest.config.ts`
    *   `apps/app/components.json`
    *   `apps/app/src/app.html`
    *   `apps/app/src/app.css`
    *   `apps/app/src/styles/tokens.css`
    *   `apps/app/src/lib/i18n/index.ts`
    *   `apps/app/src/lib/i18n/en.ts`
    *   `apps/app/src/lib/i18n/th.ts`
    *   `apps/app/src/lib/api/client.ts`
    *   `apps/app/src/lib/api/schema.d.ts`
    *   `apps/app/src/lib/components/DraftCard.svelte`
    *   `apps/app/src/lib/components/BulkApprovalTable.svelte`
    *   `apps/app/src/lib/components/ReceiptViewer.svelte`
    *   `apps/app/src/lib/components/StructuredErrorRecovery.svelte`
    *   `apps/app/src/lib/components/EditCorrectDialog.svelte`
    *   `apps/app/src/routes/+layout.ts`
    *   `apps/app/src/routes/+layout.svelte`
    *   `apps/app/src/routes/+page.svelte`
    *   `apps/app/src/routes/login/+page.svelte`
    *   `apps/app/src/routes/inbox/+page.svelte`
    *   `apps/app/src/routes/drafts/[id]/+page.svelte`
    *   `apps/app/src/routes/documents/+page.svelte`
    *   `apps/app/src/routes/ledger/+page.svelte`
    *   `apps/app/src/routes/reports/+page.svelte`
    *   `apps/app/src/routes/settings/+page.svelte`
    *   `apps/app/test/inbox.test.ts`
*   **Proposed Changes:** Configure `@sveltejs/adapter-static` (`fallback: 'index.html'`), `export const ssr = false; export const prerender = false;` in `+layout.ts`, Vite dev proxy (`/api/*`, `/mcp`, `/runtime-config.json` → `http://localhost:3000`) in `vite.config.ts`, and `vitest` + `@testing-library/svelte` + `happy-dom` in `vitest.config.ts`. Define `--zero-*` CSS custom properties in `src/styles/tokens.css` and typed English/Thai UI dictionaries in `src/lib/i18n/{index,en,th}.ts`. Generate `schema.d.ts` via `openapi-typescript` and wrap `openapi-fetch` (attaching `X-ZeroERP-Entity-Id`, `X-ZeroERP-CSRF: 1`, `X-ZeroERP-Client-Version`, mapping `426` and `409 DraftConflictDiff`) in `client.ts`. Build Svelte 5 runes UI components (`ReceiptViewer` using `pdfjs-dist` canvas for PDF receipts and pan/zoom `<img>` for photos; `@media print` English USD invoice layout in `documents/+page.svelte`; Phase 1A Trial Balance/GL/P&L view in `reports/+page.svelte`; Module Manager with built-in locks and transitive dependency previews in `settings/+page.svelte`). Verify Founder vs CPA views, `needs_attention` bulk-approve exclusion, `409` diffs, and `StructuredErrorRecovery` in `inbox.test.ts`.

##### 14. Layer 4 — `apps/cli` (`zeroerp`) Binary & Tests (Create — `Milestone 1A.5`)
*   **Files:**
    *   `apps/cli/package.json`
    *   `apps/cli/tsconfig.json`
    *   `apps/cli/src/index.ts`
    *   `apps/cli/test/cli.test.ts`
*   **Proposed Changes:** Set `"name": "zeroerp"` and `"bin": { "zeroerp": "./src/index.ts" }` in `apps/cli/package.json` so `bunx zeroerp` resolves directly. Implement `--json`-capable subcommands using `citty` and `@zeroerp/runtime`: `zeroerp dev` (detects `DATABASE_URL` or invokes `docker compose up -d postgres`, runs migrations + demo seed, spawns workspace API + worker + Vite dev via `Bun.spawn` with zero cross-app TS imports), `zeroerp migrate`, `zeroerp seed`, `zeroerp mcp` (`StdioServerTransport`), `zeroerp doctor` (checks DB roles, triggers, RLS, optional LLM/Telegram/LINE config, and Typst availability), `zeroerp backup` / `zeroerp backup verify` (invokes host `pg_dump -Fc` / `pg_restore` into a clean temp database plus `BlobStore` copy and compares `LedgerQueryService`'s deterministic Trial Balance SHA-256 digest), and `zeroerp ledger verify`.

---

#### Milestone `1B.1` — Thai Co., Ltd. Cutover, Mid-Year VAT 7%, WHT, Delayed Tax Invoices & Dual-Pack Conformance (`G7`)

*Exit Checkpoint:* `bun test tests/conformance/dual-pack-conformance.test.ts` passes against both `pack.th` and `pack-minimal`, and all Thai CPA golden fixture math tests match the CPA reference oracle to `0.00` variance.

##### 15. Core Cutover Service & Delayed Tax Invoice Support (Create/Modify — `Milestone 1B.1`)
*   **Files:**
    *   `packages/core/src/cutover.service.ts` *(Create)*
    *   `packages/core/src/documents.service.ts` *(Modify)*
    *   `packages/core/src/settlements.service.ts` *(Modify)*
    *   `packages/core/test/settlements-and-sequences.test.ts` *(Modify)*
    *   `apps/api/src/routes/entities.ts` *(Modify)*
    *   `apps/api/src/routes/documents.ts` *(Modify)*
*   **Proposed Changes:** Implement `EntityCutoverService` (`cutover.service.ts`) for **Pre-Incorporation → Thai Co., Ltd.** cutover (new `entity_id`, selective Contact/Item clone, `opening_balance` staging) and **Non-VAT → VAT 7%** effective-dated registration + `TAX_INVOICE` sequence activation + inactive VAT CoA activation. Extend `documents.service.ts`, `settlements.service.ts`, and routes with `CreditNotePosted` (splitting unpaid Undue VAT vs paid §86/10 Tax Credit Note), `TaxInvoiceAttached` (`VAT_INPUT_DEFERRED` → `VAT_INPUT`), `ops.tax_documents.status = 'cancelled'` (`0.00` in `ภ.พ. 30`), and `is_prior_period_amendment` tagging on locked-period corrections.

##### 16. `@zeroerp/pack-th` VAT/WHT Engine & Thai MCP Tools (Modify/Create — `Milestone 1B.1`)
*   **Files:**
    *   `packages/pack-th/src/tax-calculator.ts` *(Modify)*
    *   `packages/pack-th/src/posting-rules.ts` *(Modify)*
    *   `packages/pack-th/src/mcp-tools.ts` *(Create)*
    *   `packages/pack-th/src/index.ts` *(Modify)*
    *   `packages/pack-th/test/pack-th-unit.test.ts` *(Modify)*
*   **Proposed Changes:** Add 7% VAT goods accrual vs service cash/Undue VAT (reclassified at payment-date BOT buy rate with VAT FX delta to FX Gain/Loss), non-deductible Input VAT capitalization, WHT `1/2/3/5%` rate table, `>= ฿1,000` / `is_continuous_contract` trigger, `'payer_one_time'` (`base * r * (1 + r)`) and `'payer_recurring'` (`net / (1 - r)`) gross-ups, `ภ.ง.ด. 3/53/54` routing, and `is_reverse_charge` (`ภ.พ. 36`). Register Thai read+draft-only MCP tools (`th_estimate_wht`, `th_preview_pp30`, `th_draft_wht_payment`) using `TaxSnapshotQueryPort` in `mcp-tools.ts`.

##### 17. Dual-Pack Conformance Harness (`G7`) & CPA Golden Fixtures (Create — `Milestone 1B.1`)
*   **Files:**
    *   `tests/conformance/pack-minimal.stub.ts`
    *   `tests/conformance/dual-pack-conformance.test.ts`
    *   `tests/conformance/fixtures/cpa-golden/entity-a-preinc-nonvat.json`
    *   `tests/conformance/fixtures/cpa-golden/entity-b-midyear-vat-cutover.json`
    *   `tests/conformance/fixtures/cpa-golden/cuj4-usd-service-wht-fx.json`
    *   `tests/conformance/fixtures/cpa-golden/wht-grossup-and-non-deductible-vat.json`
    *   `tests/conformance/fixtures/cpa-golden/delayed-tax-invoice-and-prior-amendment.json`
    *   `tests/conformance/fixtures/cpa-golden/pack-upgrade-reproducibility.json`
*   **Proposed Changes:** Relocate conformance tests outside `packages/pack-th/` so Layer 2 purity holds cleanly. Run Core + Ledger + Runtime integration suites against both `pack.th` and `pack-minimal` (flat `0%`/`5%` stub), and assert exact `0.00` variance across all 6 Thai CPA golden scenarios.

---

#### Milestone `1B.2` — Typst Thai-Font PDFs, Statutory Reports, LINE Messaging & PWA

*Exit Checkpoint:* Automated Typst compilation + extracted text/font verification for `50 ทวิ` (`Buddhist Era`, `บาทถ้วน`, embedded `Sarabun`), `.xlsx`/`.csv` statutory parity, LINE HMAC/Flex tests, and PWA static build pass in CI.

##### 18. Typst PDF Templates, Fonts, Reports & Worker Renderer (Create/Modify — `Milestone 1B.2`)
*   **Files:**
    *   `packages/pack-th/fonts/Sarabun-Regular.ttf` *(Create)*
    *   `packages/pack-th/fonts/Sarabun-Bold.ttf` *(Create)*
    *   `packages/pack-th/fonts/OFL.txt` *(Create)*
    *   `packages/pack-th/templates/invoice.typ` *(Create)*
    *   `packages/pack-th/templates/tax-invoice-receipt.typ` *(Create)*
    *   `packages/pack-th/templates/credit-note.typ` *(Create)*
    *   `packages/pack-th/templates/wht-50-tawi.typ` *(Create)*
    *   `packages/pack-th/src/reports.ts` *(Create)*
    *   `packages/pack-th/src/index.ts` *(Modify — wire `resolveDocumentTemplate` & `statutoryReports`)*
    *   `packages/runtime/src/typst-renderer.ts` *(Create)*
    *   `packages/runtime/src/posting.orchestrator.ts` *(Modify — enqueue `pdf.render` when pack provides template)*
    *   `apps/api/src/routes/reports.ts` *(Create)*
    *   `apps/api/src/worker.ts` *(Modify — consume `pdf.render` with 15s timeout)*
    *   `Dockerfile` *(Modify — pin `typst >= 0.13` binary)*
*   **Proposed Changes:** Author `reports.ts` (`exceljs` `.xlsx` + UTF-8 BOM `.csv` for `ภ.พ. 30` including `0.00` cancelled Tax Invoices, `ภ.ง.ด. 3`, `ภ.ง.ด. 53`, `ภ.พ. 36` summary, Prior-Period Amendment Diff, Trial Balance, GL) consuming `TaxSnapshotQueryPort` DTOs only. Author Typst templates consuming JSON input files inside `--root` with `--font-path` and `--ignore-system-fonts` via `Bun.spawn` in `typst-renderer.ts`, persisting rendered PDFs to `BlobStore` and updating `ops.tax_documents.pdf_attachment_sha256`.

##### 19. LINE Messaging Adapter, Statutory SPA Views & PWA Manifest (Create/Modify — `Milestone 1B.2`)
*   **Files:**
    *   `packages/channels/src/line.ts` *(Create)*
    *   `packages/channels/src/index.ts` *(Modify)*
    *   `packages/channels/test/channels.test.ts` *(Modify)*
    *   `apps/api/src/routes/webhooks.ts` *(Modify — add `POST /api/v1/webhooks/line`)*
    *   `apps/api/test/api-e2e.test.ts` *(Modify — add CUJ 4–6 & LINE/PDF assertions)*
    *   `apps/app/static/manifest.webmanifest` *(Create)*
    *   `apps/app/src/service-worker.ts` *(Create)*
    *   `apps/app/src/routes/reports/+page.svelte` *(Modify — add Thai statutory export & `50 ทวิ` PDF controls)*
    *   `apps/app/src/routes/settings/+page.svelte` *(Modify — add LINE pairing & incorporation/VAT cutover UI)*
    *   `.github/workflows/ci.yml` *(Modify — enable Phase 1B golden fixture & Typst PDF regression jobs)*
*   **Proposed Changes:** Implement LINE raw-body HMAC-SHA256 verification (`c.req.arrayBuffer()` + `crypto.timingSafeEqual`), `<200ms` acknowledgment, `<60s` `replyToken` fast-path reply, and coalesced Flex Message batching. Add installable PWA manifest and shell caching in `apps/app`, plus Thai statutory report downloads and cutover settings controls.

---

### Verification Plan

*   **Compilation, Schema Drift & Static Build:**
    *   `bun run typecheck` (all 12 workspaces + `tests/conformance/` pass TypeScript checks with zero errors).
    *   `bun run db:codegen && git diff --exit-code packages/db/src/generated/db.d.ts` (zero generated Kysely DB type drift).
    *   `bun run openapi:generate && git diff --exit-code apps/app/src/lib/api/schema.d.ts` (zero OpenAPI 3.1 client drift).
    *   `bun run build` (SvelteKit `@sveltejs/adapter-static` outputs `apps/app/build/index.html` with zero errors, zero server routes, and zero server-package imports).
*   **Static Analysis & Guardrails:**
    *   `bun run lint` (`biome check`, `scripts/check-spa-purity.ts`, and `scripts/check-financial-math.ts` pass with zero violations).
    *   `bun run lint:deps` (`dependency-cruiser` passes with zero internal `@zeroerp/*` Layer 0–4 DAG violations).
*   **Unit, Property & Frontend Component Tests:**
    *   `bun test --coverage packages/contracts packages/core packages/ledger packages/pack-th packages/runtime packages/ai packages/mcp packages/channels apps/cli` covering `decimal.js` rounding, multi-currency FX math, `'payer_one_time'` & `'payer_recurring'` WHT gross-ups, `฿1,000` threshold + continuous-contract override, Thai Mod-11 Tax ID negative tests, `bahttext`, Buddhist Era formatting, PromptPay Mini-QR TLV/leading-zero CRC-16 parsing, `UpcasterRegistry`, `ModuleRegistry` chains, `PostingOrchestrator`, Telegram 40-byte callback bounds, and CLI subcommands.
    *   `bun run test:app` (`vitest run` with `@testing-library/svelte` + `happy-dom`) verifying `apps/app/test/inbox.test.ts` (Founder vs CPA views, `needs_attention` exclusion, `409` diff modal, `StructuredErrorRecovery`).
*   **Test Coverage Enforcement (`bunfig.toml` & `.github/workflows/ci.yml`):**
    *   `>= 90%` branch coverage across `packages/ledger/src/`, `packages/pack-th/src/{tax-calculator,posting-rules}.ts`, and `packages/runtime/src/posting.orchestrator.ts`.
    *   `>= 80%` branch coverage across `packages/core/src/`, `packages/mcp/src/`, `packages/ai/src/`, and `packages/channels/src/`.
*   **Database, Concurrency & Security Integration Tests (`bun run test:db` against `postgres:19-alpine`):**
    *   **DB Immutability, Balance & Scale:** Direct SQL `UPDATE`/`DELETE` on `ledger.journal_entries` / `ledger.journal_lines` throws `P0001`; post-commit `INSERT` into `ledger.journal_lines` with different `xid8` or spoofed `created_xid` throws `P0001`; `COUNT(*) < 2`, unbalanced entries, invalid `fx_revaluation` flags, double-reversals (`23505`), and functional-currency scale mismatches roll back at `COMMIT`.
    *   **Multi-Tenancy, Pre-Auth & Entity Isolation:** Queries without `SELECT set_config('app.current_org_id', ..., true)` return 0 rows (`FORCE ROW LEVEL SECURITY`); cross-org `INSERT` violates `WITH CHECK`; `sys.resolve_*` pre-auth functions resolve valid credentials without exposing other tables; cross-entity references fail composite FKs; overlapping `ops.entity_tax_registrations` fail GiST exclusion.
    *   **Concurrency, Sequences & Idempotency:** 20 parallel posting requests (with 5 forced rollbacks) yield gapless `0001..0015`; monotonic date regression on `tax_invoice` returns `TAX_INVOICE_DATE_REGRESSION` while backdated purchase bills succeed; concurrent period close (`FOR UPDATE`) vs posting (`FOR SHARE`) allows zero entries into `locked` periods, and `soft_closed` blocks operational posts while permitting CPA `ManualJournalPosted`; duplicate concurrent `POST /api/v1/drafts/:id/approve` yields one `200` and one `409` (same `Idempotency-Key` replays cached `200`); duplicate Telegram `external_message_id` and `ops.payment_proof_fingerprints` are blocked.
    *   **3-Layer MCP & Worker Isolation:** `agent_mcp` returns `403` on approve/post/period-lock/export; `zeroerp_mcp_ro_draft` receives PostgreSQL permission denied on `ledger.*`, `ops.*`, `sys.draft_revisions UPDATE`, `risk_tier` tampering, and cross-`entity_id` reads; MCP read responses mask National IDs and bank accounts; `zeroerp_worker_ro_draft` receives permission denied on `ledger.*` and `ops.commercial_documents` writes; invalid `Origin`/`Host` headers on `/mcp` return `403`.
    *   **Dual-Pack Conformance (`[Milestone 1B.1]`):** `tests/conformance/dual-pack-conformance.test.ts` passes against both `pack.th` and `pack-minimal`.
    *   **Chained Module Registry:** Attempting to disable `builtin: true` returns `400 MODULE_BUILTIN_LOCKED`; disabling a pack bound to `sys.entities.active_pack_id` returns `409 MODULE_IN_USE_BY_ENTITY`; chained `A → B@^1.0.0 → C@^1.0.0` tests verify `400 MODULE_DEPENDENCY_CYCLE`, `422 MODULE_DEPENDENCY_MISSING` / `MODULE_VERSION_INCOMPATIBLE`, `409 MODULE_DEPENDENCIES_DISABLED` vs atomic `enableWithDependencies`, `409 MODULE_DEPENDENCY_CONFLICT` vs `cascadeDisable` (transitioning pending drafts to `module_disabled` while preserving ledger entries), `MODULE_UNDECLARED_DEPENDENCY` on `ctx.modules.getService()`, and `LISTEN/NOTIFY` cross-instance cache invalidation.
    *   **Draft Schema Upcasting:** Unapproved drafts seeded at `schemaVersion = N - 1` migrate to current `schemaVersion` via `UpcasterRegistry` with zero validation errors or data loss.
*   **E2E & Milestone Acceptance Gates:**
    *   **Phase 1A Exit Gate (`Milestone 1A.5`):** `docker compose up` (and `zeroerp dev`) reaches a working demo workspace in `<2 min` (after image/dependency downloads) with zero external keys; `zeroerp doctor` and `zeroerp ledger verify` pass; `apps/api/test/api-e2e.test.ts` passes CUJs 1–3 and 7 plus negative auth/CSRF/webhook/quota/CSV tests; 30 consecutive days of live HotCode pre-incorporation operations reconcile to `0.00` variance against bank/Wise statements with Month 1 locked; `zeroerp backup verify` restores a `pg_dump -Fc` archive into an empty PostgreSQL instance plus `BlobStore` producing an identical Trial Balance SHA-256 digest.
    *   **Phase 1B Exit Gate (`Milestone 1B.2`):** All 6 CPA golden fixtures in `tests/conformance/fixtures/cpa-golden/` pass with zero failures; automated Typst compilation of `50 ทวิ` (`wht-50-tawi.typ`) succeeds and extracted PDF text/font assertions verify Buddhist Era dates, `บาทถ้วน` output, and embedded `Sarabun` font; `ภ.พ. 30`, `ภ.ง.ด. 3/53`, `ภ.พ. 36` summary, Prior-Period Amendment Diff, Trial Balance, and GL exports match the CPA reference oracle to `0.00` variance; LINE HMAC/Flex and PWA static build checks pass.

---

*Drafted and revised under Path B with EGM*
