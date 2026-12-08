# Stage 7 — Critic Review Report (`FeatureRange: Lines 1–602`)

* **Target:** [zeroerp_v1_architecture.md](file:///home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md#L1-L602) (`FeatureRange: Lines 1–602`)
* **Standard:** [feature-spec-standard.md](file:///home/ntsd/.gemini/config/plugins/egm/resources/document_standards/feature-spec-standard.md)
* **Verdict:** **FAIL — Revisions Required** (`8 🔴 Blockers`, `14 🟡 Majors`, `5 🟢 Nits` deduplicated across 3 reviewers)

## Reviewer Status

| Reviewer | Scope | Standard | Status | Raw Counts |
| :--- | :--- | :--- | :--- | :--- |
| `egm-design` | `Lines 1–602` | `feature-spec-standard.md` | `completed` | 5 🔴, 6 🟡, 2 🟢 |
| `egm-structural` | `Lines 1–602` | `feature-spec-standard.md` | `completed` | 3 🔴, 10 🟡, 6 🟢 |
| `egm-style` | `Lines 1–602` | Style & Copy-Edit Rubric | `completed` | 4 🔴, 7 🟡, 3 🟢 |

---

## 🔴 Blockers

### S7-B1. Broken PostgreSQL Security Boundary (`zeroerp_app` + `SET LOCAL ROLE ledger_writer` + Raw `DbTx` + Unbounded Worker Role)
* **Sources:** `egm-design` B1, `egm-structural` M10 (part 2)
* **Affected Scope:** `Lines 218, 235–242, 253, 309, 405–407, 461, 466, 568`
* **Finding:**
  1. `Line 407` claims optional module HTTP routes receive a `zeroerp_app` `DbTx` with zero direct write access to `ledger.*`. Under PostgreSQL role semantics, for `SET LOCAL ROLE ledger_writer` (`Lines 235, 309`) to work, `zeroerp_app` must be a member of `ledger_writer`. Without `NOINHERIT`, `zeroerp_app` inherits `INSERT` directly; even with `NOINHERIT`, any optional module holding raw `zeroerp_app` `DbTx` can run `SET LOCAL ROLE ledger_writer`, spoof `posted_by_actor_type = 'human'`, mutate `ops.*`/`sys.*` directly, or run `SET LOCAL app.current_org_id = '<victim_org_id>'` to bypass tenant RLS.
  2. `SET LOCAL ROLE ledger_writer` at Step 5 (`Line 235`) is never followed by `RESET ROLE` before Step 7 (`UPDATE ops.document_sequences`) and Step 8 (`pg-boss` enqueue), causing runtime permission errors or collapsing role separation.
  3. `apps/api/src/worker.ts` (`Lines 194, 466`) has no restricted DB role; parsing untrusted uploads/Typst on `zeroerp_app` exposes cross-tenant RLS and `ledger_writer` access.
  4. In-process `ZeroErpModule` code shares full Bun heap trust; the spec enforces Split Trust on browser plugins (`Line 481`) without an equivalent server-side trust boundary for multi-tenant Cloud SaaS.
  5. `§3.1` (`Line 253`) documents only 2 of the 4 DB roles (omitting `zeroerp_mcp_ro_draft`, abbreviated `ro_draft` at `Line 218`, and `ledger_writer`, missing `NOBYPASSRLS` and `NOINHERIT`).
* **Fix:** Never pass raw `zeroerp_app` `DbTx` to optional modules (expose `ModuleStoragePort` and runtime APIs only); restrict in-process `ZeroErpModule` on multi-tenant Cloud SaaS to first-party audited modules (third-party extensions out-of-process via MCP/webhooks); call `RESET ROLE` immediately after `ledger.postEntry` and add a complete 4-role privilege table (`zeroerp_migrator`, `zeroerp_app [NOINHERIT, NOBYPASSRLS]`, `zeroerp_ledger_writer [NOBYPASSRLS]`, `zeroerp_mcp_ro_draft [NOBYPASSRLS]`, plus `zeroerp_worker_ro_draft` for `worker.ts`).

### S7-B2. PostgreSQL Schema & Trigger Contradictions Break Period Close, TAS 21 FX Revaluation, Reversal Uniqueness, and Year-End Close
* **Sources:** `egm-design` B2, `egm-structural` B3
* **Affected Scope:** `Lines 143, 254–255, 268–312, 351, 412, 568`
* **Finding:**
  1. **Period Lock & CoA Lockout:** `REVOKE UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA ledger` (`Line 309`) plus an unconditional `BEFORE UPDATE OR DELETE` trigger breaks `ledger.fiscal_periods` (`FOR UPDATE` and `UPDATE status = 'locked'`, `Lines 143, 312`) and mutable configuration tables (`ledger.accounts`, `ledger.entity_system_accounts`, `ledger.fx_rates`).
  2. **`journal_lines` `CHECK` Breaks TAS 21 FX Revaluation:** `Lines 301–304` mandate `(base_debit > 0 AND tx_debit > 0) OR (base_credit > 0 AND tx_credit > 0)`, blocking `PeriodFXRevaluationPosted` (`Line 351`) where functional-currency (`THB`) carrying value adjusts while foreign-currency (`USD`) balance stays unchanged (`tx_debit = 0, tx_credit = 0`). No constraint validates `tx_currency = functional_currency => fx_rate = 1 AND tx = base`.
  3. **Cross-Entity FK Bypass & Double-Reversal Race:** `reverses_entry_id UUID REFERENCES ledger.journal_entries(id)` (`Line 269`) and `ops.*` → `ledger.journal_entries(id)` (`Line 255`) are single-column FKs violating `Line 254`; `reverses_entry_id` lacks `UNIQUE (entity_id, reverses_entry_id) WHERE reverses_entry_id IS NOT NULL`; `ledger.journal_entries` lacks `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`.
  4. **Dead `soft_closed` State & Missing `NOT FOUND` Guard:** `Line 312` defines `soft_closed` then rejects all non-`open` periods in `BEFORE INSERT`, and omits fail-closed handling when no period covers `entry_date`.
  5. **Missing `'closing'` `entry_type`:** `Line 268` omits `'closing'` for year-end P&L close to `RETAINED_EARNINGS` (`Line 412`).
* **Fix:** Scope immutability revokes/triggers strictly to `ledger.journal_entries` and `ledger.journal_lines`; allow zero-`tx` base adjustments on `fx_revaluation` (or explicitly model functional-currency FX adjustment lines) and enforce functional-currency identity; use composite `(entity_id, reverses_entry_id)`, `(entity_id, journal_entry_id)`, and `(org_id, entity_id)` FKs plus a partial unique index on `reverses_entry_id`; add `'closing'` to `entry_type`; define `soft_closed` CPA-adjusting semantics and explicit `IF NOT FOUND` failure.

### S7-B3. Fatal Transaction Ordering Dependency on `ops.document_sequences`, Chronological Date Lockout, and Voided Tax Invoices
* **Sources:** `egm-design` B3
* **Affected Scope:** `Lines 26, 112, 133, 230–243, 314, 324, 347, 435`
* **Finding:**
  1. **Circular Dependency with Immutable Ledger:** Step 6 inserts immutable `ledger.journal_entries` and `ledger.journal_lines` (`tax_rule_snapshot`), while Step 7 allocates `ops.document_sequences` (`Lines 230–243, 324`). Because `ledger.*` cannot be updated after Step 6, the minted Tax Invoice or `50 ทวิ` number cannot be stored in `tax_rule_snapshot` or `ops.domain_events`, contradicting `Line 435`.
  2. **Chronological Date Deadlock:** Enforcing `doc_date >= last_issued_doc_date` (`Line 314`) permanently blocks approving late-arriving Wise payouts or prior-month `50 ทวิ` documents once a later-dated document exists in the same sequence, and aborts unordered Bulk Approve batches mid-flight (`CUJ 3`).
  3. **Missing Cancelled Tax Invoice State:** Under Thai Revenue Code §86/4, voided Tax Invoices (`Line 355`) must keep their allocated number with `status = 'cancelled'` (`0.00` row in `ภ.พ. 30`), never deleted or reused.
* **Fix:** Allocate `ops.document_sequences` immediately *before* inserting `ops.tax_documents`, `ops.domain_events`, and `ledger.*` (keeping `<5ms` lock duration since zero network I/O runs in-TX); specify `period_key` granularity per `doc_type` (`YYYY-MM` vs `YYYY`), chronological sorting for Bulk Approve, and explicit late-item recovery policy; model `ops.tax_documents.status = 'cancelled'` with `0.00` reporting in `ภ.พ. 30`.

### S7-B4. Thai Statutory Tax & Accounting Errors (Broken CUJ 4 Math & FX Tax-Point Law, Wrong WHT Gross-Up, Missing `ภ.พ. 36`, Corrupt Locked-Period Reversals, Unpaid Credit Notes)
* **Sources:** `egm-design` B4, `egm-structural` M6, `egm-style` B2
* **Affected Scope:** `Lines 25, 58, 116, 118–126, 345–347, 355, 411–412, 435, 445`
* **Finding:**
  1. **CUJ 4 Math, WHT & Thai Revenue Code §9 / §78/1 Violation (`Lines 118–126`):** Fails to state whether `$1,000` USD is VAT-inclusive (`฿32,710.28` + `฿2,289.72`) or VAT-exclusive (`AR $1,070 = ฿37,450`); omits 3% WHT on the second `$500` service payment to the same Thai corporate client (violating Tor.Por. 4/2528); illegally reclassifies Deferred VAT at stale commercial invoice rate `35.00` instead of payment-date BOT buy rate (`34.00`) per §78/1 & §9; and conflates post-invoice partial payment with pre-invoice `AdvanceReceived` (`Lines 345–346`).
  2. **Wrong Thai WHT Gross-Up Formula (`Line 411`):** `payer_recurring` uses `gross = net / (1 - r)`, `WHT = net * r / (1 - r)`, whereas `payer_one_time` (`ออกให้ครั้งเดียว`) uses `gross = net * (1 + r)`, `WHT = net * r * (1 + r)`.
  3. **Missing `ภ.พ. 36` & Delayed Vendor Tax Invoice Flow:** Under Thai Revenue Code §83/6, a Thai Co., Ltd. must file `ภ.พ. 36` (7% reverse-charge VAT on foreign SaaS/cloud/LLM services like AWS/Cloudflare/AI) even before VAT registration, yet `G6` (`Line 58`) omits `ภ.พ. 36` / `ภ.ง.ด. 54`. `SystemAccountRole` (`Line 412`) omits `VAT_INPUT_DEFERRED` and `FX_*_UNREALIZED`, and no event attaches a delayed vendor Tax Invoice to a previously posted PromptPay bank slip.
  4. **Locked-Period "Edit & Correct" Corrupts Filed Returns (`Lines 116, 355, 435`):** Re-dating reversals of a locked prior month into the current open month injects adjustments into current-month `ภ.พ. 30` / `ภ.ง.ด. 53` instead of generating an amended return (`ยื่นเพิ่มเติม`) for the original month.
  5. **Unpaid Service Credit Notes (`Line 347`):** Credit Notes on unpaid/partially paid service invoices must reduce Undue/Deferred Output VAT without issuing a §86/10 Tax Credit Note on untaxed amounts.
* **Fix:** Rewrite CUJ 4 with explicit VAT-exclusive/inclusive math, 3% WHT on both payments, payment-date BOT buy-rate VAT conversion (posting VAT FX delta to FX Gain/Loss), and clear partial-settlement vs advance terminology; split `payer_one_time` and `payer_recurring` WHT formulas; add `ภ.พ. 36` to Phase 1B `G6`, add `VAT_INPUT_DEFERRED` / `FX_*_UNREALIZED`, and add a `TaxInvoiceAttached`/`InputVatClaimed` event; tag locked-period statutory corrections as `prior_period_amendment` (excluded from current-month returns); handle unpaid service Credit Notes in `CreditNotePosted`.

### S7-B5. Non-Compliance with `feature-spec-standard.md`: Missing Mandatory `## Risks & Limits` Section & Prohibited Unlinked `"Rejected by author"` Rationales
* **Sources:** `egm-design` B5, `egm-structural` B1, `egm-structural` B2, `egm-style` M6 (part)
* **Affected Scope:** `Lines 483–585`
* **Finding:**
  1. **Missing `## Risks & Limits` Section:** `feature-spec-standard.md` mandates an explicit section covering failure modes, security implications, scalability limits, and mitigations. The doc jumps from `Alternatives Considered` (`Line 483`) to `Non-Functional Requirements` (`Line 565`) without analyzing `pg-boss` WAL contention, un-snapshotted Trial Balance scans, single-row `document_sequences` lock serialization, `ops.module_records` indexing ceilings, worker OOM retry storms, LLM hallucination/forged-slip residual risk, or Typst external binary risk.
  2. **Prohibited Maintainer Attribution (`Lines 489, 495, 501, 531, 536–537, 543, 549, 555`):** Eight alternatives cite unlinked `"Rejected by author:"` or personal fiat (`"author's zero-iframe constraint"`, `"author already holds Apple and Google developer accounts"`), violating `feature-spec-standard.md` (`Lines 19–21`). Alternative K (`Line 549`) also relies on a broken calculation: React+ReactDOM (~45 KB gzipped) is `<1.5%` of the 3–10 MB OTA bundle budget (`Line 577`).
  3. **Missing Major Architectural Alternatives:** Omits evaluations for Typst vs Chromium/WeasyPrint/`pdf-lib`, `pg-boss` on the ledger DB vs Redis/dedicated queue DB, in-process `ZeroErpModule` vs out-of-process MCP/webhooks, and shared-DB RLS vs schema/DB-per-tenant.
* **Fix:** Add a top-level `## Risks, Limits & Mitigations` H2 section; remove all unlinked `"Rejected by author"` / personal-fiat attributions and replace with concrete technical/scope trade-offs; fix Alternative K's rationale; add the 4 missing architectural alternatives.

### S7-B6. Undefined Internal Brainstorm Option Codes (`1A`–`10C`) Collide with Release Phase Names
* **Sources:** `egm-style` B1, `egm-structural` M2, `egm-design` N1
* **Affected Scope:** `Lines 158, 394, 481, 491–561`
* **Finding:** Sixteen undefined internal brainstorm codes (`1A`, `1B`, `1C`, `2A + Plugin MCP`, `3A–3C`, `4A`, `5A`, `6A`, `7A`, `8A`, `9A`, `10A–10C`) appear without legend, and `1A`, `1B`, `2A`, `3A–3C` collide directly with milestone labels (`Phase 1A`, `Phase 1B`, `Phase 2A`, `Phase 3`).
* **Fix:** Strip all internal option codes and replace them with descriptive architectural labels.

### S7-B7. Direct Scope Contradiction in `## Non-Goals` for In-App Chat `::directive` Parsing
* **Sources:** `egm-style` B4, `egm-structural` M3
* **Affected Scope:** `Lines 70, 74–77, 531, 596`
* **Finding:** `Line 77` places *"In-app chat UI and custom Markdown `::directive` parsing in Phase 1A"* under **`Permanently Excluded from Core`**, directly contradicting `Lines 70, 531, 596`, which classify optional in-app chat directives as a **Phase 2A Deferral**.
* **Fix:** Remove `Line 77` from `Permanently Excluded from Core` and merge it into `Phase 2A Deferrals` (`Line 70`).

### S7-B8. Conflicting API Compatibility Endpoint Path (`/api/v1/meta/compatibility` vs. `/api/v1/compat`)
* **Sources:** `egm-style` B3, `egm-structural` M4, `egm-design` N2 (part 1)
* **Affected Scope:** `Lines 64, 473, 480, 584`
* **Finding:** `Line 480` uses `/api/v1/meta/compatibility` in sentence 1 and `/api/v1/compat` in sentence 2.
* **Fix:** Replace `/api/v1/compat` on `Line 480` with `/api/v1/meta/compatibility`.

---

## 🟡 Majors

### S7-M1. MCP Staging Vulnerabilities (Risk-Tier Downgrade, Missing `entity_id` RLS, PDPA PII Exposure, Missing `Origin` & Draft CAS)
* **Sources:** `egm-design` M1
* **Affected Scope:** `Lines 253, 453–462, 569, 571`
* **Finding:** Blanket `UPDATE` on `sys.drafts` lets a prompt-injected MCP agent downgrade `risk_tier = 'routine'` and clear `warnings_jsonb`; RLS only filters `org_id` (not `entity_id`) for `zeroerp_mcp_ro_draft`; raw `SELECT` on `ops.*` exposes Thai National IDs and vendor bank accounts to external LLMs; Streamable HTTP MCP checks `Host` but omits `Origin` validation and `expected_version` CAS on draft `PATCH` edits.
* **Fix:** Recompute `risk_tier` and `warnings_jsonb` server-side/in trigger and revoke direct `UPDATE` on those columns from `zeroerp_mcp_ro_draft`; enforce `entity_id` RLS on `zeroerp_mcp_ro_draft`; mask PII fields in MCP read projections; enforce `Origin` + `Host` allowlists and `expected_version` CAS on draft edits.

### S7-M2. Telegram 64-Byte `callback_data` Overflow, High-Risk Chat Approvals, `SameSite=Strict` Breakage, `actor_type` Drift & LINE `replyToken` TTL
* **Sources:** `egm-design` M2, `egm-structural` M5
* **Affected Scope:** `Lines 96–97, 106, 225, 239, 273, 335, 443, 456, 459–460, 467, 474, 569`
* **Finding:**
  1. Serializing `(draft_id, expected_version, content_sha256)` (`Line 456`) exceeds Telegram's hard 64-byte `callback_data` limit (`400 BUTTON_DATA_INVALID`).
  2. Allowing 1-tap Telegram approval on `needs_attention` / `unverified_qr_fallback` slips (`Lines 96, 443`) bypasses high-risk Web Inbox verification.
  3. `SameSite=Strict` cookies (`Line 474`) break top-level cross-site deep-links from Telegram, LINE, and Claude/Cursor (`CUJ 1`, `CUJ 2`).
  4. `actor_type` drifts between `'human'` (`Lines 239, 273, 335, 569`) and `'human_session'` (`Line 460`), and `DomainEventEnvelope.actor.sessionId` (`Line 335`) has no value for paired chat or CLI JWT approvals.
  5. LINE's ~60s `replyToken` TTL conflicts with async OCR + batched Flex Messages (`Line 467`), risking free-tier Push quota exhaustion.
* **Fix:** Use `<32`-byte opaque action tokens or compact `callback_data`; disable inline chat Approve for `needs_attention` / `unverified_qr_fallback` drafts; switch to `SameSite=Lax` + `Origin`/CSRF check; standardize `ActorType = 'human' | 'agent_mcp' | 'system_worker'` plus `authSurface` (`web_cookie | jwt_bearer | paired_chat`); define LINE `replyToken` vs Push fallback quota policy.

### S7-M3. Chained Module Runtime Gaps (Org-vs-Entity Pack Mismatch, Per-Org Proxy, Multi-Replica Staleness, Slash Collision, Closed `sys.drafts.kind`)
* **Sources:** `egm-design` M3, `egm-structural` M9 (parts 2–3)
* **Affected Scope:** `Lines 252, 363–408, 415, 444–445, 453, 477, 481`
* **Finding:** `sys.org_modules` is org-scoped while packs are entity-scoped (no guard against disabling an active entity's pack); startup `provideServices` lacks a per-org request proxy; in-memory `ModuleRegistry` drifts across API replicas and `worker.ts`; `cascadeDisable` leaves orphaned drafts/jobs; scoped IDs (`@zeroerp/pack-th`) break single-segment `/api/v1/m/<moduleId>/*` and `/p/[pluginId]/*` routes; built-in route mounting at `/api/v1/*` vs `/api/v1/m/*` is unexplained; closed `sys.drafts.kind` enum (`Line 453`) blocks plugin drafts, credit notes, and advances; `ops.module_records` lacks `schema_version` and indexing strategy.
* **Fix:** Pin `active_pack_id` on `sys.entities` and block disabling referenced packs; proxy `ctx.modules.getService()` per org with `LISTEN/NOTIFY` cache invalidation; handle disabled-module drafts/jobs explicitly; enforce URL-safe single-segment `ZeroErpModule.id` slugs (separate `packageName`); make `sys.drafts.kind` extensible (`<moduleId>.<kind>`); add `schema_version` and optional indexed keys to `ops.module_records`.

### S7-M4. Missing Core Operational Contracts (BOT FX Ingestion, Bank/Wise Reconciliation, Bulk-Approve TX Semantics, RBAC Matrix, Tax Registration Overlap Guard)
* **Sources:** `egm-design` M4
* **Affected Scope:** `Lines 47, 70, 95, 97, 112, 138, 322, 445, 460, 477`
* **Finding:** Phase 1 BOT FX ingestion and holiday fallback are unowned (`@zeroerp/connectors` is Phase 2A); no bank-reconciliation status or cross-channel Telegram-vs-CSV deduplication prevents double-posting; Bulk Approve (`CUJ 3`) leaves single-TX vs per-draft-TX and error semantics undefined; RBAC roles (`accountant`, `admin`, founder) have no permission matrix; `ops.entity_tax_registrations` (`Line 445`) lacks an `EXCLUDE USING gist` overlap constraint.
* **Fix:** Specify a Phase 1 BOT FX fetcher + prior-business-day holiday rule; add a minimal bank-statement matching/dedupe contract; specify chronologically sorted per-draft TXs with per-item result array for Bulk Approve; add an RBAC permission table; add `EXCLUDE USING gist` on `ops.entity_tax_registrations`.

### S7-M5. Layer-0 Browser Package Leak (`Hono`), Missing `LocalizationPack` Ports, Thai Leaks in Core, Missing `ExternalConnector`, and Misplaced `pack-minimal`
* **Sources:** `egm-design` M5, `egm-structural` M8, `egm-structural` M9 (part 1), `egm-structural` M10 (parts 1 & 3)
* **Affected Scope:** `Lines 60, 64, 94, 161–166, 177–178, 187, 195, 203–206, 388, 407, 412–443`
* **Finding:**
  1. `ZeroErpModule.registerRoutes` (`Line 388`) pulls server `Hono` (and `DbTx`, `Line 407`) into browser-safe Layer 0 `@zeroerp/contracts`.
  2. `LocalizationPack` omits `documentRenderer` and `attachmentPreExtractor` (Mini-QR) ports while `@zeroerp/ai` (`Line 187`) hardcodes `Mini-QR`.
  3. Core leaks Thailand-specific `formatBranchCode` (`Line 433`), `slipVerifier` (`Line 436`), and unnamed PromptPay `(sending_bank, trans_ref)` columns (`Lines 94, 443`).
  4. `ExternalConnector` (`Lines 64, 414`) has no interface definition.
  5. Placing `pack-minimal` under `packages/pack-th/test/pack-minimal` (`Line 178`) undermines Core/Runtime isolation from `pack-th` (`Line 203`).
* **Fix:** Split server module hooks into `@zeroerp/contracts/server`; add `documentRenderer` and `attachmentPreExtractor` ports to `LocalizationPack`; generalize `formatBranchCode`/`slipVerifier` and use a country-agnostic `ops.payment_proof_fingerprints` / `ops.external_events` replay constraint; define `ExternalConnector`; move `pack-minimal` outside `packages/pack-th/`.

### S7-M6. Multi-Tenant `BlobStore` Collisions, WORM Staging Bloat, Typst Injection/Distribution, Worker Burst Limits & Watchdog Scaling
* **Sources:** `egm-design` M6
* **Affected Scope:** `Lines 51, 94, 443, 465–466, 575–576, 580–581`
* **Finding:** Global `attachment_sha256` keys create cross-tenant collision/side-channel hazards; raw Telegram uploads written straight to WORM archive spam/rejected drafts; local FS `BlobStore` + crash-consistent backup ordering are unspecified; interpolating untrusted text into Typst risks template injection and non-Docker Typst/font provisioning is omitted; LLM cost caps, image downscaling, worker concurrency/DLQ notifications, and Nightly Watchdog O(N) S3 `HEAD` + multi-tenant RLS iteration are missing.
* **Fix:** Namespace blobs `<org_id>/<entity_id>/staging/<sha256>` promoting to `/statutory/<sha256>` (WORM) on post; pass untrusted data to Typst via JSON `sys.inputs` + `--root` + bundled fonts + `zeroerp doctor`; add 2048px downscaling, concurrency/timeout/DLQ/cost-cap bounds, and sampled/incremental Watchdog blob verification.

### S7-M7. Conflicting `buildPostingPlan` Signatures & Undeclared `OpsDomainEvent` Type
* **Sources:** `egm-structural` M7
* **Affected Scope:** `Lines 164, 228, 323, 327, 429`
* **Finding:** Three signatures appear across the Diagram (`Line 228`: 2 args), `§4` prose (`Line 323`: 3 args with `opsSnapshot`), and `LocalizationPack` (`Line 429`: 3 args with undeclared `OpsDomainEvent` instead of `DomainEventEnvelope`).
* **Fix:** Standardize on one signature across all three locations and declare `type OpsDomainEvent = DomainEventEnvelope<...>` in `§4`.

### S7-M8. Heading Hierarchy Bug (`Additional Resources` & `Future Improvements` Nested Under NFRs)
* **Sources:** `egm-structural` M1, `egm-style` N1 (part 1)
* **Affected Scope:** `Lines 565, 586–599`
* **Finding:** `### Additional Resources` (`Line 588`) and `### Future Improvements` (`Line 594`) are H3 headings nested under `## Non-Functional Requirements` (`Line 565`).
* **Fix:** Promote both to H2 (`## Additional Resources`, `## Future Improvements`).

### S7-M9. Run-On Sentences (79–118 Words) & Inline Schema Walls Impairing Scannability
* **Sources:** `egm-style` M1
* **Affected Scope:** `Lines 64, 453, 480`
* **Finding:** Goals `G8` (113 words), `sys.drafts` inline column list (79 words), and mobile/OTA block (118 words) bury requirements in dense single-sentence walls.
* **Fix:** Break `Line 64` into bullets, extract `sys.drafts` (`Line 453`) into a concise SQL block, and split `Line 480` into three sub-bullets.

### S7-M10. Four-Way Repetition of Phase 2+ Roadmap Causing Wording Drift
* **Sources:** `egm-style` M2, `egm-structural` N3
* **Affected Scope:** `Lines 64, 70–73, 478–481, 594–599`
* **Finding:** Phase 2A–3 deliverables are repeated four times and already drift (`consolidation reports` vs `views`; `veraPDF` omitted in Non-Goals).
* **Fix:** Keep detailed Phase 2A–3 plans once in `## Future Improvements`, condense `## Non-Goals` to concise scope exclusions with a cross-reference, and restrict `§7` strictly to Phase 1 seams.

### S7-M11. Uncalibrated Performance, Market, Schedule, and PDPA/GDPR Claims (`CALIBRATE`)
* **Sources:** `egm-style` M3
* **Affected Scope:** `Lines 36, 51, 59, 150, 465, 467, 500, 530, 548, 560, 567, 574`
* **Finding:** Ten claims lack evidence or measurable boundaries: absolute market claim (`Line 36`), `<2 min` excluding image downloads (`Lines 51, 150`), subjective `PWA install polish` (`Line 59`), unbenchmarked `~10ms` Mini-QR (`Line 465`), fuzzy `~200–300` LINE quota (`Lines 467, 560`), unbenchmarked `past 100+ routes` (`Line 500`), unsupported `by weeks` (`Line 530`), unbenchmarked React re-render claim (`Line 548`), `PDPA / GDPR` heading covering log redaction only (`Line 567`), and `<5ms` lock duration stated as fact rather than target budget (`Line 574`).
* **Fix:** Calibrate all 10 statements to verifiable, bounded language and rename `Line 567` to `Security, PII Hygiene & Multi-Tenant Isolation` (or document retention/subject-rights controls).

### S7-M12. Internal Terminology, Component Naming, and Factual Contradictions
* **Sources:** `egm-style` M4
* **Affected Scope:** `Lines 18, 28, 41, 129, 183, 218, 227, 309, 318, 389, 407, 411, 476, 488, 519, 571`
* **Finding:** `HotCode Co., Ltd. is currently pre-incorporation` (`Line 18` vs Entity B at `Line 129`); `flagship open-source Cloud hosting` (`Line 488` vs closed-source Phase 3 Cloud at `Lines 18, 73`); inverted delegation phrasing (`Line 41`); `PostingOrchestrator` introduced late (`Lines 389, 407` vs `Posting Planner`); `ro_draft` abbreviation (`Line 218`); imprecise `capitalizes into the expense` (`Line 28`); conflated allowlist vs redaction (`Line 571`); `Phase 1A Screens` containing Phase 1B `Statutory Reports` (`Line 476`); `PP36`/`PND 54` notation drift (`Line 411`).
* **Fix:** Apply exact terminology fixes across all 9 items and add `ภ.พ. 36` to the Domain Glossary.

### S7-M13. Undefined Internal Jargon, Unresolvable `concepts_brief.md` Reference, and Unexpanded Acronyms
* **Sources:** `egm-style` M5, `egm-structural` N1
* **Affected Scope:** `Lines 15, 18, 83–84, 106, 120, 123, 141, 166, 183, 351, 432, 459, 462, 465, 481, 554, 567, 588–593`
* **Finding:** `Level-0`, `::directive` (forward-referenced 425 lines early), `EGM`, `bahttext`, unlinked `concepts_brief.md`, unlinked external citations in `Additional Resources`, ambiguous `--zero-* token manifest` (CSS custom properties), and 17 acronyms (`MCP`, `LINE OA`, `WORM`, `WAL PITR`, `ETDA CA`, `GL`, `RD Prep`, `BYOK`, `RBAC`, `BOT`, `AR`, `CoA`, `CAS`, `TAS 21/IAS 21`, `PAT`, `SRI`, `CLA`, `PDPA`) appear without first-use definitions.
* **Fix:** Define terms and expand acronyms on first use, clarify CSS custom properties, link canonical external specs, and remove or properly link `concepts_brief.md`.

### S7-M14. Marketing Fluff, Informal Slang, Time-Relative `"next year"`, and Uncommitted CI Tool
* **Sources:** `egm-style` M6, `egm-style` M7
* **Affected Scope:** `Lines 11, 18, 36–39, 64, 158, 259, 310, 324, 365, 444, 487–560, 575, 578`
* **Finding:** Promotional phrasing (`100% Apache 2.0`, `steals founder time`, `maximize developer trust`), slang (`±0.01 sub-unit dust`, `freezes premature ABIs`, `OOM-kill`, `3-AM SRE`, `dogfooding`, `weekend wrapper`), stale time-relative `"next year"` (`Lines 18, 39, 560`), and uncommitted `dependency-cruiser or Biome/ESLint` (`Line 158`).
* **Fix:** Replace fluff/slang with neutral engineering phrasing, replace `"next year"` with `in 2027` / `upon Phase 1B incorporation`, and commit to `dependency-cruiser` on `Line 158`.

---

## 🟢 Nits

### S7-N1. Schema & Compliance Precision Polish
* **Sources:** `egm-design` N2 (parts 2–5), `egm-structural` N4, `egm-structural` N5 (part 4)
* **Affected Scope:** `Lines 253, 259, 267, 277, 296–297, 310–314, 385–386, 412, 425–426, 445, 506, 591`
* **Fix:** Replace `ZodTypeAny` with Zod v4 `z.ZodType`; enforce functional-currency minor-unit rounding scale on `base_*`; document `pg_restore` / `created_xid` trigger interaction; add `is_continuous_contract` WHT flag; include `org_id` on `ops.document_sequences`, `ledger.entity_system_accounts`, and `ops.entity_tax_registrations`; qualify `sys.entities.timezone`; specify `CONSTRAINT TRIGGER` at `Line 311`.

### S7-N2. Minor Symbol & Wiring Polish
* **Sources:** `egm-structural` N5 (parts 1–3)
* **Affected Scope:** `Lines 165, 182, 192, 197, 379–380, 390, 421–422`
* **Fix:** Unify `McpToolRegistration` / `McpToolDefinition`; remove duplicate `packId`/`packVersion` on `LocalizationPack`; pass `modules` in `createZeroErpRuntime`; add direct `db`/`contracts` edges to Layer 4 DAG lines.

### S7-N3. Traceability & Scope-Clarity Polish
* **Sources:** `egm-structural` N6
* **Affected Scope:** `Lines 25, 47, 58–59, 81–85, 411, 477, 480–481, 572, 577, 584`
* **Fix:** Assign `ภ.ง.ด. 54`/`PP36` explicitly to Phase 1B or Phase 2+; cover CSV payout import and LINE capture in CUJs; add owner/gate/default to each Open Question; label `Lines 478–481` as informative Phase 2+ seams.

### S7-N4. Inconsistent Horizontal Rule Dividers
* **Sources:** `egm-structural` N2, `egm-style` N1 (part 2)
* **Affected Scope:** `Lines 7, 208, 246, 316, 358, 448, 469, 563, 586, 601`
* **Fix:** Standardize horizontal rules to `---`.

### S7-N5. Verbal Tics (`strict`/`strictly` 24×), Filler Words, CUJ 1 Scope Leak, and Prose Mechanics
* **Sources:** `egm-style` N2, `egm-style` N3
* **Affected Scope:** `Lines 18, 41, 94–97, 111, 116, 134, 142, 147, 161, 178, 185, 314, 355, 365, 374, 400, 405–407, 415, 443–444, 455–456, 571, 574–575, 580, 584`
* **Fix:** Trim redundant `strict`/`strictly` and subjective adverbs (`cleanly`, `accurately`); remove conditional VAT note from Non-VAT CUJ 1 (`Line 95`); fix actorless gerunds, Kahn's algorithm wording (`Line 400`), `pack-minimal` indentation (`Line 178`), `TX` → `transaction`, and clarify Thai filing deadlines (`Line 575`).
