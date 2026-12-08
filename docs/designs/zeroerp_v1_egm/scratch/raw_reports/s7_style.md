# Style & Technical Copy-Edit Review: `docs/designs/zeroerp_v1_architecture.md` (Lines 1–602)

---

## 🔴 Blocker

### B1. Unexplained Internal Decision Codes Collide with Phase Names
* **Affected Scope:** Technical Plan §1, §7, and Alternatives Considered (`Lines 158, 481, 491, 493–495, 501, 507, 513, 519, 531, 537, 539, 541–543, 551, 553–555, 561`)
* **Style Rationale:** The document embeds 15 undefined internal brainstorm option IDs (`1A`, `1B`, `1C`, `2A + Plugin MCP`, `3A`, `3B`, `3C`, `4A`, `5A`, `6A`, `7A`, `8A`, `9A`, `10A`, `10B`, `10C`) that have no legend or definition anywhere in the text. Worse, `1A`, `1B`, `2A`, and `3A–3C` collide directly with the document's milestone labels (`Phase 1A`, `Phase 1B`, `Phase 2A`, `Phase 3`), producing confusing statements such as `` `1A` (...) removes workspace/tsconfig setup during Phase 1A `` (`Line 493`) and `trimmed acyclic Bun workspace layout (1B)` (`Line 158`).
* **Concrete Rewrites:**
  * `Line 158`: Replace `trimmed acyclic Bun workspace layout (`1B`)` with `trimmed acyclic Bun workspace layout`.
  * `Line 481`: Replace `(Split-Trust Tier-2 Pure HTML/CSS/JS Plugin Pages — `4A`)` with `(Split-Trust Tier-2 Pure HTML/CSS/JS Plugin Pages)`.
  * `Lines 491–495`: Replace `1A`, `1B`, `1C` with descriptive names: `the 2-app modular monolith`, `the trimmed acyclic workspace`, and `the full 10-workspace monorepo`.
  * `Lines 501, 507, 513, 519, 531, 537, 539–543, 551–555, 561`: Remove all parenthetical option codes (`5A`, `6A`, `7A`, `8A`, `2A + Plugin MCP`, `4A`, `3A/3B/3C`, `10A/10B/10C`, `9A`) and refer to alternatives by plain descriptive phrases (e.g., `dropping native mobile/OTA`, `shipping a single store binary without OTA`, `open-core split`, `AGPLv3 dual-license`).

### B2. Ambiguous and Numerically Contradictory Worked Accounting Example in CUJ 4
* **Affected Scope:** Critical User Journeys — CUJ 4 (`Lines 118–125`)
* **Style Rationale:** Two precision gaps break the arithmetic of the flagship Thai multi-currency example:
  1. `Line 120` states a `$1,000` USD invoice at `35.00 THB/USD` for a VAT-registered Thai Co., Ltd. without specifying whether `$1,000` is VAT-inclusive or VAT-exclusive. `Line 123` books `AR ฿35,000`, which requires `$1,000` to be VAT-inclusive (pre-VAT base `฿32,710.28`, Deferred VAT `฿2,289.72`), yet neither base nor VAT amounts are stated.
  2. `Line 121` deducts 3% WHT on the first 50% deposit, while `Line 125` settles the remaining `$500` USD (`CR AR ฿17,500`) as `DR Bank ฿16,320 + DR Bank Fees ฿680 + DR Realized FX Loss ฿500 = ฿17,500`, omitting 3% WHT entirely on the second payment to the same Thai corporate client.
* **Concrete Rewrite (`Lines 120–125`):** Explicitly state whether `$1,000` USD is VAT-exclusive (`$1,070` gross, `AR ฿37,450`) or VAT-inclusive (`AR ฿35,000`, pre-VAT `฿32,710.28`, Deferred VAT `฿2,289.72`), and either include the corresponding `DR WHT Receivable` line on the second installment or explicitly state why WHT applies only to a domestic THB deposit (or use a single consistent payment scenario whose journal lines balance with WHT included).

### B3. Conflicting API Compatibility Endpoint Path
* **Affected Scope:** Technical Plan §7 (`Line 480`, compared against `Lines 64, 473, 584`)
* **Style Rationale:** `Line 480` refers to the compatibility endpoint as `/api/v1/meta/compatibility` in its first sentence and `/api/v1/compat` in its second sentence, introducing a broken contract path in the specification.
* **Concrete Rewrite (`Line 480`):** Replace `after UI hydration + `/api/v1/compat`` with `after UI hydration and a passing `/api/v1/meta/compatibility` check`.

### B4. Contradictory Scope Classification for In-App Chat Directives
* **Affected Scope:** Non-Goals (`Lines 74–77`, compared against `Lines 70, 531, 596`)
* **Style Rationale:** `Line 77` lists `In-app chat UI and custom Markdown ::directive parsing in Phase 1A` under **Permanently Excluded from Core**, directly contradicting `Lines 70`, `531`, and `596`, which classify optional in-app chat directives as a **Phase 2A Deferral**.
* **Concrete Rewrite:** Remove `Line 77` from **Permanently Excluded from Core** and merge the Phase 1A note into the **Phase 2A Deferrals** bullet on `Line 70`: `optional in-app chat UI and custom Markdown ::directive parsing (Phase 1A relies on external Claude/Cursor via MCP and Telegram)`.

---

## 🟡 Major

### M1. Run-On Sentences and Inline Schema Walls Impairing Scannability
* **Affected Scope:** Goals G8 (`Line 64`), Technical Plan §6.1 (`Line 453`), Technical Plan §7 (`Line 480`)
* **Style Rationale:** Three critical architectural paragraphs exceed 75–115 words per sentence with nested parentheticals:
  * `Line 64` (`G8`): A 113-word single sentence enumerating all Phase 1 contracts and the entire Phase 2A–3 roadmap.
  * `Line 453` (`§6.1`): A 79-word run-on sentence listing 19 `sys.drafts` columns and inline enum brackets, contrasting sharply with the clean SQL definitions in §3.2.
  * `Line 480` (`§7`): A 118-word block combining mobile onboarding, compatibility gating, OTA signing, CDN egress, crash rollback, MPL-2.0 notices, and white-label builds.
* **Concrete Rewrites:**
  * `Line 64`: Split into a 2-sentence goal plus a short bullet list of locked Phase 1 contracts (`ZeroErpModule` v1, `/api/v1/*` OpenAPI 3.1, `/api/v1/meta/compatibility`, `LocalizationPack` v1, `ExternalConnector`, static SPA, `org_id` RLS) and reference `Future Improvements` for Phase 2+ consumers.
  * `Line 453`: Extract `sys.drafts` fields into a concise `sql` table definition (matching §3.2) followed by one sentence on `sys.draft_revisions`.
  * `Line 480`: Break into three short sub-bullets: **Server-URL Onboarding**, **OTA Protocol & Signing (`@zeroerp/ota`)**, and **Health-Gated Rollback & White-Label Builds**.

### M2. Four-Way Repetition of the Phase 2+ Roadmap Causing Wording Drift
* **Affected Scope:** Goals G8 (`Line 64`), Non-Goals (`Lines 70–73`), Technical Plan §7 (`Lines 478–481`), Future Improvements (`Lines 594–599`)
* **Style Rationale:** Phase 2A, 2B, 2C, and 3 deliverables are restated four times. `Lines 70–73` and `Lines 596–599` are near-verbatim duplicates that have already drifted (`multi-entity consolidation reports` vs. `views`; `Sales Tax + TaxRateResolver` vs. `manual Sales Tax + pluggable TaxRateResolver for Stripe Tax/Avalara`; `veraPDF` omitted in Non-Goals).
* **Concrete Rewrite:** Maintain the detailed Phase 2A–3 roadmap once under **Future Improvements**; condense **Non-Goals** (`Lines 70–73`) to one-line scope exclusions pointing to **Future Improvements**; restrict **§7 Phase 2+ Seams** (`Lines 478–481`) strictly to the concrete interfaces and routes reserved in Phase 1 code.

### M3. Uncalibrated Performance, Market, Schedule, and Compliance Claims
* **Affected Scope:** The Problem (`Line 36`), Goals (`Lines 51, 59`), CUJ 7 (`Line 150`), §6.3 (`Lines 465, 467`), Alternatives C/H/K/M (`Lines 500, 530, 548, 560`), NFRs (`Lines 567, 574`)
* **Style Rationale & Editorial Actions:** Several capability, latency, market, and compliance statements outrun evidence or lack measurable boundaries:
  * `Line 36` (`CALIBRATE`): `has no open, self-hostable ERP built natively around MCP and chat-driven workflows` is an unverified absolute market claim.
    * *Rewrite:* `Existing open-source ERPs are not designed around MCP tool execution and chat-based draft approval.`
  * `Lines 51, 150` (`CALIBRATE`): `in under 2 minutes` does not specify whether initial Docker image pulls and dependency installs are excluded.
    * *Rewrite:* `in under 2 minutes (after initial image and dependency downloads) on a standard development machine.`
  * `Line 59` (`CALIBRATE`): `plus PWA install polish` is subjective and untestable.
    * *Rewrite:* `plus installable PWA support (Web App Manifest, install prompt, and cached application shell).`
  * `Line 465` (`CALIBRATE`): `PromptPay Mini-QR decode ($0, ~10ms)` states an unbenchmarked latency figure as fact (WASM decoding on phone photos varies widely).
    * *Rewrite:* `digital PDF text extraction and local PromptPay Mini-QR decoding ($0 LLM cost)`.
  * `Lines 467, 560` (`CALIBRATE`): `LINE OA Thailand's ~200–300 free push quota` uses a fuzzy unverified figure.
    * *Rewrite:* `LINE OA Thailand's free-tier monthly push-message quota`.
  * `Line 500` (`CALIBRATE`): `slows monorepo tsc past 100+ routes` states an unbenchmarked threshold (and `past 100+` is redundant).
    * *Rewrite:* `degrades monorepo TypeScript type-checking performance as route count scales`.
  * `Line 530` (`CALIBRATE`): `Delays the 30-day live dogfooding loop by weeks` is an unsupported schedule claim.
    * *Rewrite:* `Adds custom schema-renderer and Markdown parser scope before Phase 1A operational validation can start.`
  * `Line 548` (`CALIBRATE`): `heavier re-render tuning on dense accounting grids` is an unbenchmarked judgment.
    * *Rewrite:* `requires explicit memoization and render tuning on large accounting tables`.
  * `Line 567` (`CALIBRATE`): Heading `Security & Privacy (PDPA / GDPR / Multi-Tenant Isolation)` implies full PDPA/GDPR compliance controls, while the body specifies only log PII redaction (without addressing data subject rights vs. 5–7 year statutory retention).
    * *Rewrite:* `Security, PII Hygiene & Multi-Tenant Isolation` (or document explicit PDPA/GDPR controls and retention exemptions).
  * `Line 574` (`CALIBRATE`): `holding ops.document_sequences row locks for <5ms` reads as observed behavior rather than a target budget.
    * *Rewrite:* `targeting <5ms row-lock duration on ops.document_sequences at the end of the transaction`.

### M4. Internal Terminology, Component Naming, and Factual Contradictions
* **Affected Scope:** Overview (`Line 18`), Glossary (`Line 28`), The Problem (`Line 41`), §2 (`Line 218`), §3.3 (`Line 309`), §5.1–5.2 (`Lines 389, 405, 407, 411, 415`), §7 (`Line 476`), Alternative A (`Line 488`), NFRs (`Line 571`)
* **Style Rationale:** Internal naming and technical phrasing contradict other sections of the document:
  * **Entity naming (`Line 18` vs. `Line 129`):** `Line 18` writes `HotCode Co., Ltd. is currently pre-incorporation`, contradicting `Line 129` and §5.4 where `HotCode Co., Ltd.` is created as a distinct corporate entity (Entity B) only upon incorporation. *Rewrite (`Line 18`):* `HotCode currently operates pre-incorporation (non-VAT), with incorporation as HotCode Co., Ltd. planned for 2027.`
  * **Open-source Cloud contradiction (`Line 488` vs. `Lines 18, 73`):** `Line 488` says `flagship open-source Cloud hosting`, contradicting `Lines 18` and `73` (Cloud SaaS is closed-source and out-of-tree). *Rewrite:* `HotCode's open-source product, managed Cloud SaaS hosting, and B2B AI-ERP consulting business.`
  * **Inverted delegation phrasing (`Line 41`):** `strict country-agnostic Core primitives delegated to pluggable LocalizationPack modules` reverses the relationship. *Rewrite:* `country-agnostic Core primitives that delegate statutory tax and reporting rules to pluggable LocalizationPack modules`.
  * **Component name drift (`Lines 183, 227, 318, 389, 407, 519`):** `PostingOrchestrator` appears on `Lines 389` and `407` without being introduced in §4 (which uses `1-hop posting pipeline` and `Posting Planner`). Standardize on one name (e.g., introduce `PostingOrchestrator` in §4).
  * **DB role drift (`Line 218` vs. `Lines 101, 235, 309, 461`):** `Line 218` abbreviates `zeroerp_mcp_ro_draft` to `ro_draft`. Use the exact identifier `zeroerp_mcp_ro_draft` (and consider prefixing `ledger_writer` to `zeroerp_ledger_writer` for consistency with `zeroerp_migrator` and `zeroerp_app`).
  * **Accounting terminology error (`Line 28`):** `cannot reduce ภ.พ. 30 and capitalizes into the expense or asset account` is imprecise (expenses are expensed, not capitalized; `ภ.พ. 30` is a return, not a numeric amount). *Rewrite:* `cannot be claimed as an Input VAT credit on ภ.พ. 30 and is added to the underlying expense or capitalized into the asset cost.`
  * **Log allowlist vs. redaction contradiction (`Line 571`):** `Allowlist-based pino JSON logs strictly scrub...` conflates allowlisting (including only approved keys) with scrubbing/redaction (masking sensitive values). *Rewrite:* `Allowlist-based pino log serializers omit non-approved fields by default, and redaction filters mask Thai 13-digit National IDs, bank account numbers, salaries, and raw OCR text.`
  * **Mislabeled screen scope (`Line 476`):** `Phase 1A Screens (External Chat Only)` includes `Statutory Reports (Phase 1B)`. *Rewrite:* `Web SPA Screens (Phase 1A/1B — External Chat Only):`.
  * **Thai form notation drift (`Line 411`):** `PP36`/`PND 54` breaks the `ภ.พ. 30` / `ภ.ง.ด. 3 / 53 / 54` convention used elsewhere, and `ภ.พ. 36` is absent from the Glossary. *Rewrite:* `ภ.พ. 36 (P.P. 36) / ภ.ง.ด. 54 (P.N.D. 54)` and add `ภ.พ. 36` to the Glossary.

### M5. Undefined Internal Jargon, Broken Context References, and Unexpanded Acronyms
* **Affected Scope:** Overview (`Lines 15, 18`), Open Questions (`Lines 83–84`), CUJ 2/4/6 (`Lines 106, 120, 123, 141`), §1 (`Lines 166, 183`), §4 (`Line 351`), §5.3 (`Line 432`), §6.2–6.3 (`Lines 459, 462, 465`), §7 (`Line 481`), Alternative L (`Line 554`), NFRs (`Line 567`), Additional Resources (`Line 590`)
* **Style Rationale:** A fresh reader encounters unexplained internal workflow terms and unexpanded acronyms:
  * **Undefined internal terms:** `Level-0 local evaluation` / `Level-0 local dev` (`Lines 84, 465`) is never defined. `::directive` markup (`Lines 106, 462`) is forbidden 425 lines before being explained in Alternative H (`Line 527`). `EGM brainstorm synthesis` and bare filename `concepts_brief.md` (`Line 590`) leak internal methodology jargon and omit a resolvable path. `bahttext` (`Line 432`) is unexplained code shorthand.
  * **Ambiguous token term (`Line 166`):** `canonical --zero-* token manifest` does not clarify that these are CSS design tokens (not auth or LLM tokens).
  * **Unexpanded acronyms on first use:** `MCP` (`Line 15`, expanded only at `Line 592`), `LINE OA`, `WORM`, `WAL PITR`, `ETDA CA` (`Line 18`), `GL` (`Line 58`), `RD Prep` (`Line 83`), `BYOK` (`Line 84`), `RBAC` (`Line 97`), `BOT` (`Line 120`, expanded only at `Line 591`), `AR` (`Line 123`), `CoA` (`Line 141`), `CAS` (`Line 183`), `TAS 21 / IAS 21` (`Line 351`), `PAT` (`Line 459`), `SRI` (`Line 481`), `CLA` (`Line 554`), `PDPA` (`Line 567`).
* **Concrete Rewrites:**
  * Replace `Level-0 local evaluation`/`dev` (`Lines 84, 465`) with `zero-credential local evaluation`/`development`.
  * Replace `(never raw ::directive markup)` (`Lines 106, 462`) with `(never custom in-app chat directive syntax)`.
  * Replace `Line 590` with a repo-relative link if `concepts_brief.md` is tracked, or remove the internal `EGM brainstorm synthesis` reference.
  * Replace `canonical --zero-* token manifest` (`Line 166`) with `canonical --zero-* CSS custom property manifest`.
  * Expand each acronym on first occurrence (e.g., `Model Context Protocol (MCP)`, `Write-Once-Read-Many (WORM)`, `Write-Ahead Log Point-in-Time Recovery (WAL PITR)`, `Chart of Accounts (CoA)`, `General Ledger (GL)`, `Compare-And-Swap (CAS)`, `Bank of Thailand (BOT)`, `Bring Your Own Key (BYOK)`).

### M6. Marketing Fluff, Subjective Judgments, and Informal Slang
* **Affected Scope:** Overview (`Lines 11, 18`), The Problem (`Lines 36–39`), Goals (`Line 64`), §3.2–3.3 (`Lines 259, 310`), §4 (`Line 324`), §5.1/5.4 (`Lines 365, 444`), Alternatives A/B/D/E/F/I/J/L/M (`Lines 487–489, 494–495, 501, 506, 512, 518, 531, 536–537, 543, 549, 554–555, 560`), NFRs (`Lines 575, 578`)
* **Style Rationale:** Promotional phrasing, subjective characterizations, and conversational slang weaken engineering objectivity:
  * **Marketing/hyperbole:** `100% Apache 2.0` (`Lines 11, 18, 542, 555` — Apache 2.0 is binary; use `Apache 2.0` or `exclusively Apache 2.0`), `accounting backbone` (`Line 11` → `accounting ledger`), `maximize developer and enterprise trust` (`Line 18` → `eliminate CLA and dual-license legal friction`), `cutting back-office labor` (`Line 18` → `automating routine bookkeeping workflows`), `Manual bookkeeping steals founder time` (`Line 36` → `High manual bookkeeping overhead`), `In the AI era, gated CRUD boilerplate is cheap to clean-room rewrite` (`Line 554` → `Gating standard CRUD features offers low long-term defensibility`).
  * **Subjective & personal framing:** `audit-failing gaps` (`Line 37` → `incomplete audit trails`), `naive data models` (`Line 39` → `single-entity, boolean-VAT schemas`), `thinner Kysely dialect support` (`Line 506` → `less mature Kysely dialect support`), `brittle scaling multipliers` (`Line 512` → `per-currency scaling multipliers prone to conversion errors`), `violate the author's zero-iframe constraint` (`Line 536` → state the technical rationale: layout sizing, focus management, theming, and `postMessage` overhead), `Rejected by author:` (`Lines 489, 495, 501, 531, 537, 543, 549, 555` → remove this repetitive meta-prefix and state the architectural decision directly, e.g., `HotCode already maintains Apple and Google developer accounts` on `Line 543`).
  * **Informal slang:** `±0.01 sub-unit dust` (`Line 259` → `±0.01 rounding differences`), `closing the hole` (`Line 310` → `preventing`), `mint statutory sequence number` (`Line 324` → `allocate the statutory sequence number`), `zero extra workspace sprawl` (`Line 365` → `avoiding additional workspace packages in Phase 1A`), `zero ledger bleed` (`Line 444` → `isolated ledger history`), `weekend Telegram + Vision LLM wrapper` (`Line 487` → `lightweight Telegram and Vision LLM wrapper`), `freezes premature ABIs` (`Line 494` → `locks package contracts before Phase 1A operational validation` — TypeScript packages expose APIs/contracts, not binary ABIs), `split-brain accounting` (`Line 518` → `divergent operational and ledger state`), `OOM-kill` (`Line 575` → `exhaust memory in`), `3-AM SRE Debuggability` (`Line 578` → `Incident Forensics`), `dogfooded from Day 1` (`Line 64` → `exercised by built-in modules from Phase 1A`), `dogfooding clock` (`Line 560` → `Phase 1A operational validation`).

### M7. Time-Relative Phrases and Uncommitted Tool Selection
* **Affected Scope:** Overview (`Line 18`), The Problem (`Line 39`), Technical Plan §1 (`Line 158`), Alternative M (`Line 560`)
* **Style Rationale:**
  * `next year` (`Lines 18, 39, 560`) in a document dated `2026-12-08` becomes ambiguous or stale after the calendar year rolls over.
  * `Line 158` leaves the CI boundary tool undecided inline (`dependency-cruiser or Biome/ESLint boundary checks`) without committing to one tool or tracking it under Open Questions.
* **Concrete Rewrites:**
  * `Lines 18, 39, 560`: Replace `next year` with `in 2027` (or `upon Phase 1B incorporation`).
  * `Line 158`: Commit to a single CI enforcement tool (e.g., `dependency-cruiser`), or move the tool choice to **Open Questions**.

---

## 🟢 Nit

### N1. Heading Hierarchy Bug and Inconsistent Horizontal Rules
* **Affected Scope:** Additional Resources & Future Improvements (`Lines 588, 594`) and section dividers (`Lines 7, 208, 246, 316, 358, 448, 469, 563, 586, 601`)
* **Style Rationale:** `### Additional Resources` (`Line 588`) and `### Future Improvements` (`Line 594`) use H3 (`###`), nesting them incorrectly under `## Non-Functional Requirements` (`Line 565`). Horizontal rules alternate arbitrarily between 80 hyphens and 3 hyphens.
* **Concrete Rewrite:** Promote `Line 588` and `Line 594` to `## Additional Resources` and `## Future Improvements`, and standardize all horizontal rules to `---`.

### N2. Filler Words, Synonym Redundancy, and Verbal Tics (`strict`/`strictly`)
* **Affected Scope:** Throughout (`Lines 18, 41, 134, 142, 161, 185, 355, 365, 374, 405–407, 443–444, 455, 571, 584`)
* **Style Rationale:** `strict`/`strictly` appears 24 times across 602 lines, mostly as filler. Several sentences also contain redundant word pairs or subjective adverbs (`cleanly`, `accurately`, `exact same`).
* **Concrete Rewrites:**
  * `Line 134`: `apply 7% VAT accurately` → `apply 7% VAT`.
  * `Line 142`: `aggregates persisted posted tax snapshots deterministically` → `aggregates posted tax snapshots (producing identical output regardless of later tax-rate changes)`.
  * `Line 161`: `Pure Isomorphic Contracts (Zero I/O, 100% Browser + Bun safe)` → `Runtime-Agnostic Contracts (Zero I/O, Browser- and Bun-Compatible)`.
  * `Line 185`: `Pure zero-LLM MCP server` → `Zero-LLM MCP server`.
  * `Line 355`: `Manual ad-hoc reversals` → `Direct manual reversals`.
  * `Line 365`: `Built-In System Modules (builtin: true — Fixed & Non-Uninstallable)` → `Built-In System Modules (builtin: true)`.
  * `Lines 365, 374`: `exact same` → `same`.
  * `Line 443`: `marked unverified_qr_fallback when unverified` (tautology) → `flagged unverified_qr_fallback when no SlipVerifier is configured or verification fails`.
  * `Line 444`: `Strictly provisions` → `Provisions`.
  * `Line 455`: `upgrades in-flight JSONB drafts cleanly across deploys` → `migrates pending JSONB draft payloads to the current schema version on read across deployments`.
  * `Line 584`: `handles 426 Upgrade Required cleanly` → `prompts the user to reload or upgrade on 426 Upgrade Required`.

### N3. CUJ Conditional Scope, Actorless Gerunds, and Minor Prose Mechanics
* **Affected Scope:** CUJ 1/3/7 (`Lines 94–95, 97, 111, 116, 147`), §1 (`Line 178`), §3.3 (`Line 314`), §5.1–5.3 (`Lines 400, 405–406, 415`), §6.1 (`Line 456`), NFRs (`Lines 574–575, 580`)
* **Style Rationale & Concrete Rewrites:**
  * `Line 94`: `at $0 tokens` mixes currency and token units → `with zero LLM tokens ($0)`.
  * `Line 95` (`RELOCATE`): CUJ 1's `Given` (`Line 90`) specifies a Non-VAT pre-incorporation entity, so the conditional `when VAT mode is active` belongs in Phase 1B / §5.4 rather than inside this Non-VAT journey.
  * `Lines 97, 116`: Replace actorless gerund subjects (`Approving verifies...`, `confirming atomically updates...`) with active voice (`When the founder approves the draft, the API verifies...`; `Confirming the dialog updates...`).
  * `Line 111`: Lists 4 anomaly categories for `5 flagged items`; insert `including` (`5 flagged items, including low OCR confidence, ...`).
  * `Line 147`: `holds zero LLM API keys` → `has no LLM API keys`.
  * `Line 178`: `packages/pack-th/test/pack-minimal` is indented as a top-level Layer 2 sibling of `packages/pack-th`; nest it under `packages/pack-th` in the tree diagram.
  * `Line 314`: The general invariant `Zero network I/O is permitted inside DB transactions (lock_timeout = '2s', statement_timeout = '5s')` is buried inside bullet 6 (`Gapless statutory sequences`); promote it to its own bullet in §3.3.
  * `Line 400`: Kahn's algorithm sorts/detects cycles in an existing graph rather than building it → `constructs the transitive dependency graph and validates topological order via Kahn's algorithm`.
  * `Lines 405, 415`: Align the two descriptions of extension storage (`stored under ext[moduleId] keys in the ext JSONB column`) and drop the duplicate DDL prohibition on `Line 415`.
  * `Lines 456, 574`: Replace informal `TX` in prose with `transaction`.
  * `Line 575`: Clarify Thai filing deadlines for non-Thai readers: `Thai WHT (7th paper / 15th e-Filing) and VAT (15th paper / 23rd e-Filing) deadlines`.
  * `Line 580`: Replace `ops AR/AP == ledger control accounts` and `BlobStore hash existence` with `matching ops AR/AP totals against ledger control accounts` and `presence of referenced content hashes in BlobStore`.
