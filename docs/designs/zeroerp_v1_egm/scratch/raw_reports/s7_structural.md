# Structural Review Report — `zeroerp_v1_architecture.md` (Lines 1–602)

**Target:** `/home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md` (`Lines 1-602`, FeatureRange)  
**Standard:** `/home/ntsd/.gemini/config/plugins/egm/resources/document_standards/feature-spec-standard.md`  
**Verdict:** **FAIL (Revision Required)** — 3 Blockers, 10 Majors, 6 Nits.

---

## 🔴 Blocker

### B1. Unlinked maintainer attributions in Alternatives violate *The Alternatives Rule*
* **Affected Scope:** `Lines 489, 495, 501, 531, 536-537, 543, 549, 555` (`## Alternatives Considered` — Alternatives A, B, C, H, I, J, K, L)
* **Discrepancy & Rationale:** `feature-spec-standard.md` (`Lines 19-21`) explicitly mandates: *"Rejection rationales must state concrete technical or scope trade-offs and must not attribute a rejection to a maintainer without linking their issue, discussion, or PR."* Eight of thirteen alternatives begin with `"Rejected by author:"` without any linked issue, discussion, or PR, and Alternatives I (`Line 536`: *"violate the author's zero-iframe constraint"*) and J (`Line 543`: *"author already holds Apple and Google developer accounts"*) rely partially on personal/maintainer fiat rather than purely technical or product trade-offs.
* **Concrete Fix:** Remove all `"Rejected by author"` and personal-preference phrasing across `Lines 489, 495, 501, 531, 536-537, 543, 549, 555`. Anchor each `Reason for Rejection` strictly in concrete technical, security, licensing, UX, or business-scope trade-offs (e.g., reject iframes in Alternative I on `postMessage`/layout/focus/mobile-WebView integration complexity, and justify native mobile in Alternative J on biometrics, camera UX, and store distribution rather than developer account ownership).

### B2. Missing mandatory `## Risks & Limits` / `## Risks & Mitigations` section
* **Affected Scope:** `Lines 565-585` (document-level structural omission; standard `Lines 23-27, 38`)
* **Discrepancy & Rationale:** `feature-spec-standard.md` (`Lines 23-27, 38`) requires the specification to *"explicitly call out its own constraints"* and identify *"potential failure modes, security implications, scalability limits, and how they will be mitigated."* `## Non-Functional Requirements` (`Lines 565-585`) enumerates prescriptive targets and safeguards, but never explicitly analyzes the design's operational limits, failure modes, or residual risks—such as:
  1. `ops.document_sequences` row-lock serialization ceiling and caller behavior when `lock_timeout = '2s'` expires during month-end peaks (`Lines 314, 574`).
  2. Single-PostgreSQL vertical scaling ceiling when `sys.*`, `ops.*`, `ledger.*`, and `pg-boss` polling share one database cluster (`Line 251`).
  3. External failure modes: Vision LLM outage/hallucination, Telegram/LINE API downtime, post-commit `BlobStore` / Typst PDF write failure, `pg-boss` dead-letter poison pills, and BOT FX rate source unavailability.
  4. `ops.module_records` JSONB query/indexing ceiling for optional modules barred from DDL (`Line 405`).
  5. Packaging/runtime risk of the external Typst binary in self-hosted environments (`Line 443`) and statutory risk of `unverified_qr_fallback` receipts (`Line 443`).
* **Concrete Fix:** Add a dedicated top-level `## Risks, Limits & Mitigations` (H2) section (immediately before or after `## Non-Functional Requirements`) cataloging concrete scalability limits, failure modes, and security/compliance risks alongside blast radius and mitigation steps.

### B3. Broken PostgreSQL DDL invariants in `ledger.journal_entries` and `ledger.journal_lines`
* **Affected Scope:** `Lines 254-255, 268-269, 301-304, 351, 568` (`§3.1`, `§3.2`, `§4`, `## Non-Functional Requirements`)
* **Discrepancy & Rationale:** Two SQL definitions in `§3.2` directly break invariants declared by the spec itself:
  1. **`fx_revaluation` blocked by `journal_lines` `CHECK` constraint:** `Lines 301-304` require `(base_debit > 0 AND tx_debit > 0) OR (base_credit > 0 AND tx_credit > 0)`. However, `entry_type = 'fx_revaluation'` (`Line 268`) / `PeriodFXRevaluationPosted` (`Line 351`) adjusts the functional-currency carrying value (`base_debit > 0` or `base_credit > 0`) of a foreign-currency balance while transaction currency remains unchanged (`tx_debit = 0, tx_credit = 0`). As written, foreign-currency revaluation lines either fail the `CHECK` constraint or corrupt `tx_currency` to functional currency (`THB`) on a USD-denominated balance. (The spec also does not state what `tx_currency`/`tx_debit` values the `Realized FX Loss ฿500` line uses in `Line 125`.)
  2. **Cross-entity FK bypass:** `Line 269` defines `reverses_entry_id UUID REFERENCES ledger.journal_entries(id)` as a single-column FK instead of a composite `(entity_id, reverses_entry_id)` FK, violating the cross-entity FK protection rule on `Lines 254` and `568` and permitting Entity B to reverse an entry in Entity A. Similarly, `Line 255` permits single-column references from `ops.*` to `ledger.journal_entries(id)` rather than composite `(entity_id, journal_entry_id)`.
* **Concrete Fix:**
  1. Replace `Line 269` with `FOREIGN KEY (entity_id, reverses_entry_id) REFERENCES ledger.journal_entries (entity_id, id)` and update `Line 255` to require composite `(entity_id, journal_entry_id)` FKs from `ops.*`.
  2. Relax `Lines 301-304` to permit zero-`tx` base-currency adjustments exclusively for FX gain/loss or `fx_revaluation` lines (e.g., `(base_debit > 0 AND base_credit = 0 AND tx_debit >= 0 AND tx_credit = 0) OR ...` with `tx_debit = 0` permitted only when `fx_rate_type = 'revaluation'`), or explicitly specify that FX gain/loss and revaluation lines post in functional currency (`tx_currency = functional_currency`, `fx_rate = 1`) and document how foreign-currency subledger balances aggregate them.

---

## 🟡 Major

### M1. Heading hierarchy & section containment violation for `Additional Resources` and `Future Improvements`
* **Affected Scope:** `Lines 565, 586-599`
* **Discrepancy & Rationale:** `### Additional Resources` (`Line 588`) and `### Future Improvements` (`Line 594`) are H3 headings placed after a major 80-dash divider (`Line 586`) with no intervening H2 after `## Non-Functional Requirements` (`Line 565`). Markdown outline parsers therefore nest both sections as children of `## Non-Functional Requirements`.
* **Concrete Fix:** Promote `Line 588` to `## Additional Resources` and `Line 594` to `## Future Improvements`.

### M2. Undefined internal brainstorm codes collide with Phase identifiers
* **Affected Scope:** `Lines 158, 394, 481, 491, 493-495, 501, 507, 513, 519, 531, 537, 539-543, 551-555, 561`
* **Discrepancy & Rationale:** Sixteen opaque option codes from a prior ideation session (`1A`, `1B`, `1C`, `2A + Plugin MCP`, `3A`, `3B`, `3C`, `4A`, `5A`, `6A`, `7A`, `8A`, `9A`, `10A`, `10B`, `10C`) appear throughout `Technical Plan` and `Alternatives Considered` without ever being defined in this document, violating `feature-spec-standard.md`'s Core Principle (`Lines 8-11`: comprehensible to a fresh reader unfamiliar with prior history). Worse, `1A` (`Lines 491, 493-494`) and `2A` (`Line 531`) collide directly with `Phase 1A` and `Phase 2A`.
* **Concrete Fix:** Remove all opaque brainstorm option codes across `Lines 158-561` and refer to architectural choices by descriptive names (or `Alternative A–M`).

### M3. Direct scope contradiction in `## Non-Goals` (Phase 1A deferral listed as permanently excluded)
* **Affected Scope:** `Lines 70, 74, 77, 531, 596`
* **Discrepancy & Rationale:** `Line 77` places *"In-app chat UI and custom Markdown `::directive` parsing in Phase 1A"* under **`Permanently Excluded from Core:`** (`Line 74`), directly contradicting `Lines 70, 531, 596`, which explicitly defer optional in-app chat directives to `Phase 2A`.
* **Concrete Fix:** Remove `Line 77` from `Permanently Excluded from Core` and consolidate it into `Phase 2A Deferrals` (`Line 70`).

### M4. Broken/contradictory compatibility endpoint path (`/api/v1/meta/compatibility` vs `/api/v1/compat`)
* **Affected Scope:** `Lines 64, 473, 480, 584`
* **Discrepancy & Rationale:** `Lines 64, 473, 480 (sentence 1), 584` define the compatibility endpoint as `GET /api/v1/meta/compatibility`, while `Line 480 (sentence 2)` references `/api/v1/compat`.
* **Concrete Fix:** Change `/api/v1/compat` on `Line 480` to `/api/v1/meta/compatibility`.

### M5. Inconsistent human `actor_type` contract (`'human'` vs `'human_session'`) across auth, events, and DB layers
* **Affected Scope:** `Lines 97, 225, 239, 273, 335, 459-460, 474, 569`
* **Discrepancy & Rationale:** `ledger.journal_entries` (`Lines 239, 273, 569`) and `DomainEventEnvelope` (`Line 335`) use `actor_type = 'human'`, whereas API middleware in `§6.2` (`Line 460`) enforces `actor_type !== 'human_session'`. Additionally, `Line 460` does not explain how human approvals arriving via JWT Bearer tokens (CLI/Capacitor, `Line 474`) or paired Telegram/LINE callbacks (`Lines 97, 225`) satisfy `actor_type === 'human_session'` or populate `DomainEventEnvelope.actor.sessionId` (`Line 335`).
* **Concrete Fix:** Define one canonical `ActorType = 'human' | 'agent_mcp' | 'system_worker'` plus a separate `authChannel` (`'web_cookie' | 'jwt_bearer' | 'paired_chat'`), update `Line 460` to check `actor_type !== 'human'`, and clarify what credential/binding ID populates `actor.sessionId` (`Line 335`) for non-cookie human approvals.

### M6. CUJ 4 contains VAT/WHT accounting math gaps and commercial-flow terminology conflict
* **Affected Scope:** `Lines 118-125, 345-346`
* **Discrepancy & Rationale:**
  1. **Unspecified VAT-inclusive pricing:** `Line 120` states a `$1,000` USD service invoice at `35.00 THB/USD`, and `Line 123` books `AR ฿35,000`, Revenue, and Deferred Output VAT—without stating that `$1,000` is VAT-inclusive (for a VAT-exclusive `$1,000` invoice with 7% VAT, AR must be `$1,070 × 35 = ฿37,450`).
  2. **Missing WHT on second 50% settlement:** `Line 121` deducts 3% WHT on the first 50% payment from a corporate Thai client (`legal_type = 'corporate'`), yet `Line 125` settles the remaining `$500` as `DR Bank ฿16,320 (480 × 34) + DR Bank Fees ฿680 (20 × 34) + DR Realized FX Loss ฿500 = CR AR ฿17,500` with zero 3% WHT deduction (contrary to Thai Tor.Por. 4/2528 on service payments ≥ ฿1,000).
  3. **Advance deposit vs. partial invoice settlement clash:** `Lines 120-124` describe paying a "50% advance deposit" *after* issuing a commercial invoice (`AR ฿35,000`), conflicting with `AdvanceReceived` / `AdvanceApplied` (`Lines 345-346`), which models an advance deposit as a pre-invoice deposit liability applied against a final commercial invoice.
* **Concrete Fix:** State exact VAT-exclusive/inclusive figures in `Lines 120-125`, include the 3% WHT Receivable deduction on the final 50% payment (balancing all DR/CR lines to exact figures), and either rename the first payment to a 50% partial settlement (`SettlementPosted`) or sequence the advance deposit before final invoice issuance (`AdvanceReceived` → `AdvanceApplied`).

### M7. `buildPostingPlan` signature and `OpsDomainEvent` type mismatch across Diagram, Prose, and TypeScript contract
* **Affected Scope:** `Lines 164, 228, 323, 327, 429`
* **Discrepancy & Rationale:** Three different contracts appear for the same function:
  * `Line 228` (Diagram): `pack.buildPostingPlan(opsSnapshot, lockedFxRates)` (2 args)
  * `Line 323` (`§4` prose): `pack.buildPostingPlan(opsSnapshot, systemAccounts, lockedFxRates)` (3 args, `opsSnapshot`)
  * `Line 429` (`LocalizationPack` interface): `buildPostingPlan(event: OpsDomainEvent, accounts: SystemAccountMap, fx: LockedFxMap)` (3 args, `OpsDomainEvent`—a type referenced on `Lines 164, 429` that is never declared in `§4`, which instead defines `DomainEventEnvelope<TType, TPayload>` on `Line 327`).
* **Concrete Fix:** Standardize on one signature (e.g., `buildPostingPlan(event: OpsDomainEvent, accounts: SystemAccountMap, fx: LockedFxMap): JournalEntryPlan`) across `Lines 228, 323, 429`, and explicitly define `type OpsDomainEvent = DomainEventEnvelope<...>` in `§4` (`Lines 327-352`).

### M8. `LocalizationPack` contract omits PDF rendering & Mini-QR hooks while Core/AI leaks Thai PromptPay specifics
* **Affected Scope:** `Lines 60, 94, 177, 187, 204, 415, 418-443`
* **Discrepancy & Rationale:**
  1. `§5.4` (`Line 443`) assigns Typst PDF rendering and PromptPay Mini-QR decoding to `@zeroerp/pack-th`, while `@zeroerp/ai` (`Line 187`) depends only on `@zeroerp/contracts`. However, `LocalizationPack` (`Lines 418-439`) declares neither a `documentRenderer` port nor an `attachmentPreExtractor` / QR-decode port, and `Line 187` hardcodes `Mini-QR` directly into `@zeroerp/ai`'s pipeline.
  2. `Lines 94` and `443` enforce `UNIQUE (entity_id, sending_bank, trans_ref)` without naming the owning table. Because `sending_bank` and `trans_ref` are Thailand PromptPay fields, placing them as DDL columns in Core violates Goal G7 (`Line 60`) and `§5.3` (`Line 415`: *"Packs never alter `ops.*` or `ledger.*` DDL"*).
* **Concrete Fix:** Add optional `documentRenderer?: DocumentRendererPort` and `attachmentPreExtractor?: AttachmentPreExtractorPort` ports to `LocalizationPack` (`Lines 418-439`), update `@zeroerp/ai` (`Line 187`) to call injected pack pre-extractors generically, and define a country-agnostic replay constraint on a named table (e.g., `ops.external_events UNIQUE (entity_id, source_type, external_ref)` where `@zeroerp/pack-th` emits `source_type = 'th_promptpay_qr'`, `external_ref = "${sendingBank}:${transRef}"`).

### M9. Layer 0 isomorphism leak, `ZeroErpModule.id` URL slash collision, and closed `sys.drafts.kind` enum
* **Affected Scope:** `Lines 161, 165, 195, 379, 388-390, 407, 453, 477, 481`
* **Discrepancy & Rationale:**
  1. **Browser-bundle boundary leak:** `packages/contracts` (`Lines 161, 165, 195`) is declared pure isomorphic/browser-only for `apps/app`, yet `ZeroErpModule` (`Line 388`) references server HTTP framework `Hono` (`registerRoutes?(ctx: ModuleRouteContext): Hono`) and server `DbTx` (`Line 407`).
  2. **URL slash collision & built-in route ambiguity:** `ZeroErpModule.id` (`Line 379`) permits scoped npm IDs containing `/` (e.g., `'@zeroerp/pack-th'`), which breaks single-segment path mounting at `/api/v1/m/<moduleId>/*` (`Line 388`) and `/p/[pluginId]/[...subpath]` (`Line 481`). Furthermore, `§5.1` does not clarify why built-in modules mount at canonical `/api/v1/*` routes (e.g., `POST /api/v1/imports/csv` at `Line 477`) instead of `/api/v1/m/core.*`.
  3. **Closed `sys.drafts.kind` enum blocks plugins & core doc types:** `Line 453` limits `sys.drafts.kind` to 4 hardcoded values (`expense_draft | invoice_draft | payment_draft | journal_draft`), preventing optional modules using `registerDraftHandlers` (`Line 389`)—as well as core `credit_note` and `advance_deposit` documents (`Line 410`)—from staging drafts.
* **Concrete Fix:** Split server-only module hooks into `@zeroerp/contracts/server` (keeping root `@zeroerp/contracts` strictly isomorphic), require URL-safe single-segment slugs for `ZeroErpModule.id` (e.g., `pack-th`, with optional `packageName: '@zeroerp/pack-th'`), clarify built-in vs. `/api/v1/m/<moduleId>/*` route mounting, and make `sys.drafts.kind` an extensible namespaced string (`<moduleId>.<kind>`).

### M10. Missing `ExternalConnector` interface, incomplete DB role matrix, and misplaced `pack-minimal` CI fixture
* **Affected Scope:** `Lines 60, 64, 178, 203, 218, 235, 253, 309, 414-415, 446, 461`
* **Discrepancy & Rationale:**
  1. **Missing `ExternalConnector` contract (`Lines 64, 414-415`):** Goal G8 commits to locking `ExternalConnector` in Phase 1 and `§5.3`'s heading explicitly promises it, yet unlike `ZeroErpModule` and `LocalizationPack`, no interface definition or method contract is provided.
  2. **Incomplete PostgreSQL role topology & missing `NOINHERIT` (`Lines 218, 235, 253, 309, 461`):** `§3.1` (`Line 253`) documents only `zeroerp_migrator` and `zeroerp_app`, omitting `zeroerp_mcp_ro_draft` (abbreviated `ro_draft` on `Line 218`) and `ledger_writer` (`Lines 235, 309`, missing `zeroerp_` prefix). Crucially, `Line 309` relies on `SET LOCAL ROLE ledger_writer` from `zeroerp_app` without specifying `NOINHERIT` (otherwise PostgreSQL grants `zeroerp_app` ambient `INSERT` privileges on `ledger.*` outside `postEntry()`) or `NOBYPASSRLS` on `ledger_writer` and `zeroerp_mcp_ro_draft`, nor whether `@zeroerp/mcp` uses a separate DB connection pool.
  3. **Misplaced CI fixture (`Lines 178, 203`):** Placing `pack-minimal` under `packages/pack-th/test/pack-minimal` (`Line 178`) forces Core/Runtime dual-pack tests to reference a path inside `packages/pack-th`, undermining Import Invariant #2 (`Line 203`).
* **Concrete Fix:** Add a concise `ExternalConnector extends ZeroErpModule` interface block in `§5.3`; add a 4-role PostgreSQL privilege table in `§3.1` (`zeroerp_migrator`, `zeroerp_app` [`NOINHERIT`, `NOBYPASSRLS`], `zeroerp_ledger_writer` [`NOBYPASSRLS`], `zeroerp_mcp_ro_draft` [`NOBYPASSRLS`]) and align role names across `Lines 218, 235, 309`; relocate `pack-minimal` to `packages/runtime/test/pack-minimal` (or `test/fixtures/pack-minimal`).

---

## 🟢 Nit

### N1. Unresolvable local reference and unlinked citations in `Additional Resources`
* **Affected Scope:** `Lines 588-593`
* **Discrepancy & Rationale:** `concepts_brief.md` (`Line 590`) lacks a relative path or link (unresolvable from `docs/designs/zeroerp_v1_architecture.md`), and none of the statutory or protocol references (`Lines 591-592`) are clickable links.
* **Concrete Fix:** Link `concepts_brief.md` with its exact repository-relative path (or note it as an archived design artifact if uncommitted) and add canonical URLs for the MCP, UBL/PEPPOL, `@capgo/capacitor-updater`, Apple Guideline 2.5.2, and ETDA references.

### N2. Inconsistent horizontal rule dividers across sections
* **Affected Scope:** `Lines 7, 208, 246, 316, 358, 448, 469, 563, 586, 601`
* **Discrepancy & Rationale:** 80-dash dividers (`---...---`) appear only at `Lines 7, 563, 586, 601` (not between `Overview` through `Alternatives Considered`), while 3-dash dividers (`---`) appear between H3 subsections inside `Technical Plan`.
* **Concrete Fix:** Use one consistent divider convention (e.g., `---` only between top-level H2 sections, or omit redundant dividers where H2/H3 headings already establish hierarchy).

### N3. Near-verbatim duplication between `## Non-Goals` and `Future Improvements`
* **Affected Scope:** `Lines 70-73, 594-599`
* **Discrepancy & Rationale:** The Phase 2A, 2B, 2C, and Phase 3 bullets in `## Non-Goals` (`Lines 70-73`) are duplicated nearly word-for-word in `### Future Improvements` (`Lines 596-599`), creating a maintenance drift risk.
* **Concrete Fix:** Keep `## Non-Goals` concise (listing explicit v1 exclusions + permanent exclusions) and cross-reference `## Future Improvements` for phased roadmap details.

### N4. Omitted `org_id` in inline tenant-table column lists & missing `sys.` prefix
* **Affected Scope:** `Lines 253, 267, 313-314, 412, 445`
* **Discrepancy & Rationale:** `ops.document_sequences` (`Line 314`), `ledger.entity_system_accounts` (`Line 412`), and `ops.entity_tax_registrations` (`Line 445`) omit `org_id` in their listed columns despite `Line 253` mandating `org_id` RLS on every tenant-scoped table (unlike `ops.module_records` at `Line 405` and `sys.drafts` at `Line 453`). `entities.timezone` (`Lines 267, 313`) omits the `sys.` prefix.
* **Concrete Fix:** Include `org_id` in those three inline table signatures and write `sys.entities.timezone` on `Lines 267` and `313`.

### N5. Minor symbol/signature/SQL syntax inconsistencies
* **Affected Scope:** `Lines 165, 182, 192, 197, 311, 379-380, 390, 421-422, 506`
* **Discrepancy & Rationale:**
  * `McpToolRegistration` (`Line 165`) vs. `McpToolDefinition` (`Line 390`).
  * `LocalizationPack` (`Lines 421-422`) duplicates inherited `ZeroErpModule.id` / `version` (`Lines 379-380`) as `packId` / `packVersion`.
  * `createZeroErpRuntime({ db, blobStore, packs })` (`Line 182`) passes `packs` rather than unified `modules` (`Line 363`), and Layer 4 DAG lines (`Lines 192, 197`) omit `db`/`contracts` on `apps/api` and `apps/cli` even though they construct `db` and run `migrate`/`seed`/`backup`.
  * `Line 311` omits `CONSTRAINT TRIGGER` keywords required by PostgreSQL for `DEFERRABLE INITIALLY DEFERRED` (written correctly on `Line 506`).
* **Concrete Fix:** Align `McpToolDefinition`, remove redundant `packId`/`packVersion` (reusing `id`/`version`), pass `modules` in `createZeroErpRuntime`, add `db`/`contracts` to Layer 4 DAG edges where directly imported, and specify `CONSTRAINT TRIGGER` on `Line 311`.

### N6. Minor traceability & scope-clarity polish (`PP36`/`ภ.ง.ด. 54`, CUJ gaps, Open Question owners, Phase 2B/2C framing)
* **Affected Scope:** `Lines 25, 47, 58-59, 81-85, 411, 477, 480-481, 572, 577, 584`
* **Discrepancy & Rationale:**
  * `ภ.ง.ด. 54` (`Line 25`) and `PP36` (`Line 411`) appear in Glossary/`§5.2` without explicit assignment to v1 Goals, Non-Goals, or Future Improvements (and `PP36` is absent from `Domain Glossary`).
  * No CUJ illustrates Phase 1A Stripe/Wise CSV payout ingestion (`G1 Line 47`, `Line 477`) or Phase 1B LINE batched Flex Message capture (`G6 Line 59`).
  * `## Open Questions` (`Lines 81-85`) lack owners, decision deadlines (Phase 1A vs. Phase 1B gate), and fallback defaults.
  * Detailed Phase 2B/2C implementation mechanics (`Lines 480-481, 572, 577, 584`) sit inline with v1 requirements.
* **Concrete Fix:** Define `PP36` in the glossary and explicitly assign `ภ.ง.ด. 54`/`PP36` to Phase 1B or Phase 2+; add brief CUJ coverage (or extend CUJ 1/CUJ 4) for CSV payout import and LINE capture; add owner/gate/default to each Open Question; and label `Lines 478-481` explicitly as *"Informative Phase 2+ Seams (Not Implemented in v1)"*.