## What this proposes

This document proposes building **ZeroERP v1**, a 100% Apache 2.0 open-source ERP and immutable double-entry accounting backbone in a 5-layer acyclic Bun/TypeScript workspace monorepo (`packages/contracts`, `packages/db`, `packages/core`, `packages/ledger`, `packages/pack-th`, `packages/runtime`, `packages/mcp`, `packages/ai`, `packages/channels`, and `apps/{api,app,cli}`) backed by PostgreSQL, Hono, and a strict static SvelteKit 5 SPA. Operational records (`ops.*`) stay decoupled from an append-only ledger (`ledger.*`) enforced via PostgreSQL triggers, roles, deferred balance checks, fail-closed `org_id` RLS, and composite `entity_id` foreign keys, with all business logic—including built-in features and country localization (`@zeroerp/pack-th`)—wired through a unified `ZeroErpModule` registry and a single-transaction 1-hop posting pipeline. External AI assistants (via zero-LLM MCP) and chat channels (Telegram in Phase 1A, LINE in Phase 1B) operate strictly Read+Draft-Only into `sys.drafts` using tiered OCR/Mini-QR extraction, while only verified humans can approve drafts, post entries, or run plain-English "Edit & Correct" reversals via dual Founder/CPA views. Delivery is split across 56 implementation items into **Phase 1A** (30-day live pre-incorporation Non-VAT dogfooding with Telegram, CSV imports, MCP, and `<2 min` zero-key local setup) and **Phase 1B** (entity cutover to a Thai Co., Ltd., effective-dated Non-VAT → VAT 7% transition, WHT `ภ.ง.ด. 3/53` and Typst `50 ทวิ` PDFs, `ภ.พ. 30` reports, LINE messaging, and a CPA-verified golden test suite), while preserving extension seams for Phase 2+ global packs, connectors, Capacitor/OTA mobile, and out-of-tree commercial Cloud SaaS.

## How the existing system works, per this document

Per this document, **no existing ZeroERP codebase or production accounting system exists yet**—this is a greenfield v1 design and implementation plan starting from scratch. HotCode Co., Ltd. is currently a pre-incorporation, non-VAT solo business with greenfield books and no legacy data migration burden, currently facing the manual bookkeeping overhead of keying receipts, reconciling multi-currency Stripe/Wise payouts, and emailing spreadsheets to a CPA (since existing closed-source Thai SaaS tools like FlowAccount and PEAK lack open-source self-hosting and native MCP support). The predecessor artifact cited is an unlinked brainstorm brief (`concepts_brief.md`), and all 56 target files in the Detailed Implementation Plan are marked `(Create)` to establish the initial repository, database schemas, services, SPA, CLI, and CI verification pipeline.

---

* **Target:** [zeroerp_v1_architecture.md](file:///home/ntsd/git/hotcode-dev/zeroerp/docs/designs/zeroerp_v1_architecture.md#L1-L885) (`FeatureRange: 1–602` & `DetailedRange: 603–885`)
* **Reviewer Status:** `egm-comprehension` — `completed` (`3 🔴 Blockers`, `6 🟡 Majors`, `3 🟢 Nits`)

## Findings

### 🔴 Blocker

#### S6-B1. Layer 0, Layer 2, and Layer 3 package responsibilities violate the stated Acyclic Dependency DAG and lack required ports
* **Affected Scope:** Section 1, Section 5.1, Section 6.2, Detailed Implementation Plan Items 4, 8, 11, 12, 27, 44, 46, 47 (`Lines 161–206, 388, 407, 461, 580, 625, 644–645, 655–661, 727–729, 799–813`)
* **Discrepancy & Rationale:** The architecture enforces CI-checked import boundaries (`packages/contracts` is zero-I/O and browser-safe; `packages/ledger` owns `ledger.*` only and never imports `packages/core`; `packages/mcp`, `packages/ai`, and `packages/channels` import `@zeroerp/contracts` only). Five implementation items violate these rules without declaring ports in `packages/contracts/src/ports.ts` (`Line 657`):
  1. **`packages/ai` (`Line 809`)** invokes `@zeroerp/pack-th` Mini-QR decoding, `attachment_sha256` deduplication, open-bill matching against `ops.*`, and per-org quota checks in `sys.org_usage_ledger`, yet `@zeroerp/ai` cannot import `@zeroerp/pack-th`, `@zeroerp/core`, or `@zeroerp/db`, and neither `ports.ts` nor `LocalizationPack` declares those ports.
  2. **`packages/mcp` (`Lines 461, 801`)** executes queries/writes on PostgreSQL role `zeroerp_mcp_ro_draft`, yet cannot import `@zeroerp/db`, `@zeroerp/core`, or `@zeroerp/runtime`, and `ports.ts` declares no `OpsReadPort` or `DraftStorePort`.
  3. **`packages/channels` (`Line 813`)** performs `sys.chat_bindings` user pairing and per-sender RBAC validation despite importing `@zeroerp/contracts` only (with no pairing/RBAC port defined).
  4. **`packages/ledger/src/auditor.service.ts` (`Lines 580, 727–729`)** checks `ops` AR/AP subledger control equality and zero `ops.document_sequences` gaps despite `packages/ledger` owning `ledger.*` only.
  5. **`packages/contracts/src/module.ts` (`Line 388`)** returns `Hono` inside Layer 0 (`@zeroerp/contracts`, imported by `apps/app`), while `Line 407` states module routes receive Layer 1 `DbTx` (`Line 681`) without defining `ModuleRouteContext`, `ModuleServiceContext`, `ModuleDraftContext`, or `McpToolRegistrationContext`.

#### S6-B2. Human-only posting invariant (`actor_type`), Telegram/LINE chat approvals, human authentication, and RBAC are contradictory or unspecified
* **Affected Scope:** CUJ 1, CUJ 6, Section 2, Section 4, Section 6.2–6.3, Section 7, Items 19, 49, 50, 51 (`Lines 93–97, 138, 213, 224–225, 239, 273, 335, 459–461, 466–467, 474, 570, 693, 823–833`)
* **Discrepancy & Rationale:** Four parts of the human-only posting model do not align:
  1. **Mismatched `actor_type` values:** API middleware rejects `actor_type !== 'human_session'` (`Lines 460, 825`), whereas `DomainEventEnvelope` uses `actor: { type: 'human'; userId; sessionId }` (`Line 335`) and PostgreSQL enforces `CHECK (posted_by_actor_type = 'human')` (`Lines 239, 273, 461`). The complete `actor_type` enum across web cookies, JWT Bearer tokens, paired chat approvals, and `agent_mcp` is undefined.
  2. **Telegram/LINE approval flow vs `<200ms` webhook & `human_session`:** CUJ 1 (`Lines 96–97`) and Section 2 (`Line 225`) approve and post drafts from a paired Telegram button, yet webhooks authenticate via Telegram secret token + `sys.chat_bindings` (no HTTP `human_session` cookie or `sessionId`) and must acknowledge in `<200ms` by enqueuing `pg-boss` jobs (`Lines 93, 213, 466`)—yet `worker.ts` (`Line 833`) consumes no chat-approval job.
  3. **No human credential/login mechanism:** `sys.users` (`Line 693`) defines only `(locale, default_view)`. Nowhere does the document state how users log in (passwords/Argon2, passkeys, magic links, OIDC, or demo login).
  4. **Undefined RBAC role matrix:** Per-sender RBAC is cited repeatedly (`Lines 97, 467, 570, 693, 825`), but only `accountant` (`Line 138`) and implied `admin` (`Lines 401, 460, 481`) are named, with no permission matrix.

#### S6-B3. Contradictory mid-year VAT cutover logic for Credit Notes and open pre-VAT invoices
* **Affected Scope:** CUJ 5, Section 4, Section 5.4, Item 30, Phase 1B Exit Gate (`Lines 133–134, 347, 445, 741, 879`)
* **Discrepancy & Rationale:** CUJ 5 (`Line 134`) and Section 5.4 (`Line 445`) require a Month 3 Credit Note against a Month 2 pre-VAT invoice—and a Month 3 settlement of an open Month 2 pre-VAT invoice—to inherit the parent document's pinned 0% Non-VAT regime even though `CreditNotePosted` is tax-dated in Month 3 (`Line 347`). Contradicting this, Item 30 (`packages/core/src/documents.service.ts`, `Line 741`) resolves the active tax regime strictly by document `tax_date` via `ops.entity_tax_registrations`, which would erroneously apply 7% VAT to the Month 3 Credit Note and fail CUJ 5 and the Phase 1B Exit Gate (`Line 879`).

---

### 🟡 Major

#### S6-M4. CUJ 4 multi-currency Thai VAT/WHT worked example contains contradictory accounting math and unaddressed `journal_lines` constraint behavior
* **Affected Scope:** CUJ 4, Section 3.2 (`Lines 118–126, 289–305`)
* **Discrepancy & Rationale:**
  1. Issuing a `$1,000` USD service invoice at `35.00 THB/USD` books `AR ฿35,000`, Revenue, and Deferred Output VAT (`Line 123`), without specifying whether `$1,000` is VAT-inclusive (`฿32,710.28` + `฿2,289.72`) or VAT-exclusive (`AR $1,070 = ฿37,450`).
  2. The 50% advance deposit (`Line 124`) deducts 3% WHT, but the remaining `$500` settlement (`Line 125`) totals `฿17,500` (`Bank ฿16,320 + Fees ฿680 + FX Loss ฿500`) with zero 3% WHT deducted from the same corporate Thai client.
  3. `ledger.journal_lines` enforces `CHECK ((base_debit > 0 ... AND tx_debit > 0 ...) OR ...)` (`Lines 301–304`), without stating how functional-currency-only adjustment lines (`DR Realized FX Loss ฿500` or `PeriodFXRevaluationPosted`) populate `tx_currency`/`tx_debit`/`fx_rate`.

#### S6-M5. Unified Module System (`ZeroErpModule`) has broken scoped-ID routing, org-vs-entity pack disablement conflict, and missing extension seams
* **Affected Scope:** Section 1, Section 5.1, Section 5.3, Items 11, 12, 19, 40, 50 (`Lines 183, 363–407, 418–426, 657–661, 693, 785, 827–829`)
* **Discrepancy & Rationale:**
  1. Scoped module IDs containing `/` (`'@zeroerp/pack-th'`, `Lines 379, 421`) split single-segment `/api/v1/m/:moduleId/*` routes (`Lines 388, 829`).
  2. `LocalizationPack` modules are toggled per `org_id` in `sys.org_modules` (`Lines 371–372`), whereas each legal entity binds `active_pack_id` in `sys.entities` (`Line 693`); disabling an in-use pack has no defined guard or runtime behavior.
  3. Built-in modules (`core.invoicing`, etc.) claim to use the same `ZeroErpModule` route hook (`Line 365`), yet mount at `/api/v1/{documents,settlements,...}` rather than `/api/v1/m/*` (`Lines 827–829`); `ext[moduleId]` schemas exist on `LocalizationPack` (`Lines 425–426`) rather than `ZeroErpModule` (`Lines 377–396`); and `ModuleStoragePort` (`Lines 183, 657`) has no implementing file in Items 15–43.

#### S6-M6. Posting Pipeline contradictions (`buildPostingPlan` signature, tax wiring, authoritative tax snapshot store, and `Edit & Correct` mechanics)
* **Affected Scope:** Section 2, Section 3.2, Section 4, Section 5.3–5.4, Items 21, 30, 31, 42 (`Lines 228, 298, 320–324, 355, 427–429, 445, 701, 741–745, 793`)
* **Discrepancy & Rationale:**
  1. Three conflicting `buildPostingPlan` signatures appear at `Lines 228`, `323`, and `429`, alongside `OpsDomainEvent` vs `DomainEventEnvelope` naming drift.
  2. Section 4's posting pipeline (`Lines 322–324`) never invokes `pack.computeDocumentTaxes` or `pack.computeSettlementDeductions`, and because `core` cannot import `pack-*` (`Line 203`), it is unexplained how `documents.service.ts` (`Line 741`) runs pack-validated `ext JSONB`.
  3. Three competing tax snapshot stores are cited: `tax_breakdown_jsonb` (`Line 445`, absent in `0004_ops_schema.sql`), `ops.document_tax_lines` (`Line 701`), and `ledger.journal_lines.tax_rule_snapshot` (`Line 298`).
  4. `ops.commercial_documents` carries a single `journal_entry_id` (`Line 701`), leaving unclear whether `Edit & Correct` (`Line 355`) mutates rows in place or supersedes them, and how `@zeroerp/ledger` distinguishes blocked ad-hoc manual reversals from authorized `Edit & Correct`/`Void` control-account reversals.

#### S6-M7. Database security, schema, and sequence inconsistencies
* **Affected Scope:** Section 2, Section 3.1–3.3, Section 6.2, Items 16, 18, 19, 21, 32 (`Lines 235–241, 254, 269, 309, 312–314, 453, 461, 681, 689–693, 701, 749`)
* **Discrepancy & Rationale:**
  1. `ledger.journal_entries.reverses_entry_id` (`Line 269`) and `ops.commercial_documents.journal_entry_id` (`Line 701`) are single-column FKs rather than composite `(entity_id, ...)` FKs (`Line 254`).
  2. `Line 461` grants `zeroerp_mcp_ro_draft` `INSERT`/`UPDATE` on `sys.drafts` only, whereas `Line 693` also grants `UPDATE` on append-only `sys.draft_revisions` (`Line 453`), and neither lists required `SELECT` grants on `sys.drafts`, `sys.entities`, or `sys.org_modules`.
  3. `soft_closed` (`Line 312`) has no functional distinction from `locked` because the trigger rejects all non-`open` periods.
  4. `SET LOCAL ROLE ledger_writer` (`Lines 235–241`) lacks `RESET ROLE` before `ops.document_sequences` / `pg-boss` writes, and `zeroerp_app` omits `NOINHERIT` (`Line 689`).
  5. `Line 314` scopes monotonic `doc_date >= last_issued_doc_date` to tax invoice series only, whereas Item 32 (`Line 749`) applies it globally across `ops.document_sequences`, blocking backdated purchase bills.

#### S6-M8. Phase 1A vs. Phase 1B delivery gaps (Phase 1A invoice PDFs, UI i18n subsystem, and `zeroerp dev` launch gaps)
* **Affected Scope:** G1, G4, G5, CUJ 2, CUJ 6, CUJ 7, Section 1, Section 7, Items 4, 5, 18, 38, 42, 43, 51, 52–56 (`Lines 47, 50–51, 102, 138, 147–152, 191–198, 476, 625–629, 689, 771, 793–795, 833–854`)
* **Discrepancy & Rationale:**
  1. Phase 1A covers live client invoicing (`G1`, CUJ 2), bundles Typst in `Dockerfile` (`Line 629`), and enqueues PDF render jobs in `posting.orchestrator.ts` (`Line 793`), yet `typst-renderer.ts`, `invoice.typ`, and the `pdf.render` worker consumer are deferred to `[Phase 1B]`.
  2. Per-user English/Thai UI locale switching is required in Phase 1A (`G4`, Items 19 & 55), yet no i18n library, translation catalog files, or string loading architecture exists in `apps/app`.
  3. CUJ 7 (`Lines 147–148`) instructs cloning the repo and running `bunx zeroerp dev` (which resolves npm, not a local clone), `apps/cli` cannot import `apps/api`/`apps/app` yet must launch API/worker processes, non-Docker `zeroerp_migrator` provisioning is unexplained, and `docker-compose.yml` + `0001_roles_and_schemas.sql` duplicate role creation.

#### S6-M9. Undefined Thai tax rule (`payer_one_time`), vague Telegram workflows, and underspecified operational contracts
* **Affected Scope:** CUJ 1, CUJ 5, Section 5.2, Section 5.4, Section 6.3, NFRs, Items 9, 13, 26–27, 32, 36, 47, 56, Verification Plan (`Lines 96, 132, 411, 443–444, 467, 581, 649, 665, 723–729, 749, 765, 813, 853, 878`)
* **Discrepancy & Rationale:**
  1. `TaxBorneBy` includes `'payer_one_time'` (`Lines 411, 649`), but `Line 765` only states the `'payer_recurring'` formula.
  2. Telegram `"1-line reply fix"` (`Lines 96, 467, 813`) has no defined syntax or execution path, and no process is assigned to run Telegram long-polling.
  3. `unverified_qr_fallback` (`Line 443`) is absent from `DraftWarningCode` (`Line 665`) and `ops.slip_verifications` (`Line 701`), with unstated effect on `risk_tier`.
  4. Entity B `opening_balance` cutover source (`Lines 444, 749`) is unclear, `backup verify`'s `"Trial Balance hash"` (`Line 878`) is undefined in `TrialBalanceService`/`auditor.service.ts`, and Item 56 (`Line 853`) omits required `pg_dump`/`pg_restore` host binaries.

---

### 🟢 Nit

#### S6-N10. Undefined internal option codes (`1A`–`10C`), `Level-0`, `EGM`, and unlinked `concepts_brief.md`
* **Affected Scope:** `Lines 84, 158, 394, 465, 481, 491–561, 590, 605, 809, 883–885`
* **Discrepancy & Rationale:** Cryptic brainstorm option codes (`1A`–`10C`), `"Level-0"`, `"EGM"`, and unlinked `concepts_brief.md` appear without definition; option codes `1A`, `1B`, and `2A` collide with `Phase 1A`, `Phase 1B`, and `Phase 2A`.

#### S6-N11. Undefined Thailand regulatory/domain acronyms, unlinked third-party tools, and forward-referenced terms
* **Affected Scope:** `Lines 18, 72, 77, 83, 106, 120, 351, 411, 433, 436, 462, 467, 567, 575, 591, 637, 760`
* **Discrepancy & Rationale:** `ETDA`, `LINE OA`, `RD Prep .txt`, `PP36`, `TFAC/NPAEs`, `PDPA`, `TAS 21 / IAS 21`, `BOT`, `EasySlip / SlipOK`, `'สำนักงานใหญ่'`, `10-section Spec-Driven Development specification (SPEC.md)`, `Appendix A CI verification matrix`, and forward-referenced `::directive` appear without inline definitions or links.

#### S6-N12. Minor internal inconsistencies across architecture and detailed plan
* **Affected Scope:** `Lines 60, 168–172, 384, 400–402, 480, 584, 633, 683, 775, 829`
* **Discrepancy & Rationale:** `/api/v1/compat` typo (`Line 480`); `G7` Phase 1B vs `[Phase 1A]` tag (`Lines 60, 633, 775`); Layer 1 diagram omits `BlobStore` (`Lines 168–172` vs `683`); single `If-Match` header cannot carry per-draft tuples for bulk approve (`Lines 456, 829`); startup module initialization vs per-org `ctx.modules.getService()` resolution (`Lines 384, 400–402`).
