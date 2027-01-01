---
type: "Reference"
title: "Ledger core and database security"
description: "ZeroERP's trust core: integer-minor-unit money, five least-privilege PostgreSQL roles, fail-closed tenant RLS, forward-only migrations, the double-entry posting engine, DB-enforced immutability, fiscal periods, and integrity auditing."
tags: [ledger, postgresql, rls, migrations, double-entry, security]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T22:25:50.811Z
sources:
  - id: openwiki-source-845f9b94c2a1acd1413b78ae
    resource: repo://apps/api/src/routes/consolidation.ts
  - id: openwiki-source-7ba12f6b74bea416aaf65f42
    resource: repo://apps/app/src/lib/components/NewDocumentDialog.svelte
  - id: openwiki-source-bfcf10691cadee160df0e50c
    resource: repo://apps/app/test/fiscal-today.test.ts
  - id: openwiki-source-7e9091de2d6558ec69b77d2a
    resource: repo://docker/postgres/init-roles.sql
  - id: openwiki-source-63cb24262d520c69eedb4114
    resource: repo://packages/contracts/src/coa-templates.ts
  - id: openwiki-source-a1044c6b6eb06739dac6bb7d
    resource: repo://packages/contracts/src/consolidation-tree.ts
  - id: openwiki-source-b01d426ccf7fd814ec914093
    resource: repo://packages/contracts/src/primitives.ts
  - id: openwiki-source-364ce491a12d4235636fdc18
    resource: repo://packages/core/src/procurement.service.ts
  - id: openwiki-source-939914b73cf21e7519efe6e1
    resource: repo://packages/db/migrations/0003_ledger_schema.sql
  - id: openwiki-source-dc7383b8680e1a24d58c9cee
    resource: repo://packages/db/src/client.ts
  - id: openwiki-source-23fc9e09c7b018900c923c9d
    resource: repo://packages/db/src/coa-seed.ts
  - id: openwiki-source-fa90ecff53a168d8d9d90427
    resource: repo://packages/db/src/migrator.ts
  - id: openwiki-source-d3f58416d66e2c5e6c157df6
    resource: repo://packages/db/src/tx.ts
  - id: openwiki-source-4a7fe256990a83230171db25
    resource: repo://packages/ledger/src/auditor.service.ts
  - id: openwiki-source-7d67a3ed2e106b2711320fcb
    resource: repo://packages/ledger/src/consolidation.service.ts
  - id: openwiki-source-d9162b5d4f3934eac0b34f48
    resource: repo://packages/ledger/src/periods.service.ts
  - id: openwiki-source-384aacd2ab068ee82aad2e4c
    resource: repo://packages/ledger/src/posting.service.ts
  - id: openwiki-source-6d6f9bfa4e48060042ae049c
    resource: repo://packages/ledger/src/query.service.ts
  - id: openwiki-source-cb48c7ca6ed62a53617dd305
    resource: repo://packages/runtime/src/index.ts
  - id: openwiki-source-8179a95e2bebe130d67ec93f
    resource: repo://tests/conformance/coa-templates-single-source.test.ts
generated: { by: "hermes", at: "2027-01-01T22:25:50.811Z" }
---

# Ledger core and database security

The ledger is ZeroERP's trust core: PostgreSQL itself enforces immutability, tenant isolation, and least privilege, so application bugs cannot silently corrupt financial records. Wiring: [Monorepo architecture](architecture.md); local setup: [Quickstart](quickstart.md).

## Money model

Monetary amounts are **integer minor units carried as decimal strings** (`DecimalString`), never JS floats:

- `pg` type parsers preserve PostgreSQL `NUMERIC` (OID 1700) and `DATE` (OID 1082) as strings (`packages/db/src/client.ts`).
- All ledger arithmetic uses `decimal.js`; the repo-wide float ban is enforced by `scripts/check-financial-math.ts` (see [Architecture](architecture.md#guardrails-that-define-done)).
- kysely-codegen mirrors this: numeric and date columns are typed `string` in generated DB types.

## Five least-privilege PostgreSQL roles

`docker/postgres/init-roles.sql` bootstraps five roles outside SQL migrations; `.env.example` maps each to a connection URL:

| Role | Attributes | Used by |
| --- | --- | --- |
| `zeroerp_migrator` | `LOGIN BYPASSRLS` | `DATABASE_MIGRATOR_URL` — migrations, bootstrap, seed, CLI doctor; DDL owner, never runtime traffic |
| `zeroerp_app` | `LOGIN NOINHERIT NOBYPASSRLS` | `DATABASE_URL` — API server + CLI runtime; `SELECT/INSERT/UPDATE` on `sys.*`, `ops.*`, `jobs.*`, mutable `ledger.*`; `SELECT` only on journal tables |
| `zeroerp_ledger_writer` | `NOLOGIN NOBYPASSRLS` | Assumed only inside `withLedgerWriterRole`; `SELECT/INSERT` on `ledger.journal_entries`/`journal_lines`, zero writes to `ops.*`/`sys.*`/`jobs.*` |
| `zeroerp_mcp_ro_draft` | `LOGIN NOBYPASSRLS` | `DATABASE_MCP_URL` — MCP pool; read on sys/ops/ledger, draft writes guarded to `status='pending'`, zero ledger writes |
| `zeroerp_worker_ro_draft` | `LOGIN NOBYPASSRLS` | `DATABASE_WORKER_URL` — worker; `jobs.*` + draft/attachment writes, zero ledger writes |

- `zeroerp_app` assumes `zeroerp_ledger_writer` **only via explicit `SET LOCAL ROLE`** (`GRANT ... WITH INHERIT FALSE, SET TRUE`); `withLedgerWriterRole(tx, fn)` (`packages/db/src/tx.ts`) confines the assumption to one transaction (`RESET ROLE` on success; rollback reverts it).
- CLI `doctor` verifies all five roles exist and that only `zeroerp_migrator` holds `BYPASSRLS`.

## Fail-closed tenant RLS

Every `org_id`-scoped table across `sys.*`, `ops.*`, `ledger.*` gets `ENABLE` + `FORCE ROW LEVEL SECURITY` with a policy comparing `org_id` to the transaction-local GUC `app.current_org_id` — applied to both `USING` and `WITH CHECK`, so an unset GUC matches zero rows (fail-closed). `runInOrgTx` (`packages/db/src/tx.ts`) is the only sanctioned entry: it validates the org UUID, sets the GUC via `set_config(..., true)`, and applies transaction-scoped `lock_timeout`/`statement_timeout`. The MCP role carries a **restrictive** policy pinning `entity_id` to the session token, so an agent bound to one entity can never see another's rows. Pre-authentication lookups use narrow `SECURITY DEFINER` resolvers owned by the migrator (`sys.resolve_login`, `sys.resolve_session`, `sys.resolve_api_key`, `sys.resolve_chat_binding`).

## Forward-only migrations

`packages/db/src/migrator.ts` (`bun run db:migrate`) is a raw-SQL runner executed strictly as `zeroerp_migrator`:

- `packages/db/migrations/0001…0014*.sql` apply in name order, each in its own transaction.
- Applied files are tracked in `public._migrations` with **SHA-256 checksums**; an applied file whose content changed is a hard error ("Migrations are forward-only") — never edit a shipped migration; corrections are new forward files. `0014_assistant_usage_metric.sql` demonstrates the correction pattern: it drops and re-adds the `sys.org_usage_ledger` metric CHECK constraint to include `assistant_chat` (mirroring the `UsageQuotaPort` metric union in `packages/contracts/src/ports.ts`) instead of editing `0002`.
- The pg-boss `jobs` schema is bootstrapped once after `0001`.

## Default chart of accounts seeding

The default CoA templates are **single-sourced** in `packages/contracts/src/coa-templates.ts` (`THAI_COA_TEMPLATE` / `GLOBAL_COA_TEMPLATE` as `CoaSeedPlan`s — pure data, no financial math): `@zeroerp/pack-th` and `@zeroerp/pack-global` expose them through thin `coaTemplate()` wrappers, and `packages/db/src/coa-seed.ts`'s `getDefaultCoaPlan(packId)` returns the same constants, so the production entity-seeding path and the bootstrap/demo seeding path can never diverge — and `@zeroerp/db` seeds accounts without importing the packs (dependency-DAG safe). `seedDefaultCoa` idempotently inserts `ledger.accounts` and `ledger.entity_system_accounts` (reusing existing account codes, upgrading the control-account flag, `ON CONFLICT (entity_id, role) DO NOTHING` on system-role mappings), respecting the tax regime — `inactiveInNonVat` accounts seed active only under `vat_registered`, plus a `sales_tax` exception for the `VAT_OUTPUT` system account. Both `bootstrapWorkspace` (pack from `ZEROERP_BOOTSTRAP_PACK`, default `pack.global`) and `seedDemoWorkspace` (`pack.th`) call it inside the same transaction with `taxRegime: "non_vat"`; a conformance test (`packages/db/test/bootstrap.test.ts`) asserts both templates cover every `SystemAccountRole`.

## Double-entry posting engine

`LedgerPostingService.postEntry` (`packages/ledger/src/posting.service.ts`) is the single write path into the journals:

1. The plan is validated against `JournalEntryPlanSchema` (Zod).
2. **Subledger guard**: manual `reversal` entries touching control accounts (AR, AP, Cash, VAT, WHT) are rejected (`SUBLEDGER_DIRECT_REVERSAL_FORBIDDEN`) — corrections go through Edit & Correct / Void / Credit Note on the operational document.
3. Balance is validated with `decimal.js`; a non-zero diff ≤ `0.01` is absorbed into the configured rounding account, anything larger fails `LEDGER_UNBALANCED_ENTRY`.
4. Inserts run inside `withLedgerWriterRole`; the deferred balance constraint trigger (`ledger.trg_journal_entries_balanced`) is validated `IMMEDIATE` right after insert and restored to `DEFERRED` so multi-entry transactions work.
5. PostgreSQL errors map to structured `LedgerDomainError` codes with `fixTarget` recovery hints (e.g. `LEDGER_PERIOD_LOCKED`).

### Immutability invariants (DB-enforced)

- Unconditional `BEFORE UPDATE OR DELETE` triggers on `ledger.journal_entries`/`journal_lines` raise `LEDGER_IMMUTABLE_ENTRY` — posted rows can never be edited or deleted at any privilege level (`0003_ledger_schema.sql`).
- `REVOKE UPDATE, DELETE, TRUNCATE` on both journal tables from every runtime role.
- Corrections are **offsetting reversal entries** (`entry_type: 'reversal'`, `reverses_entry_id`), keeping a complete audit trail.

### Fiscal periods

`FiscalPeriodStatus` is `open | soft_closed | locked` (`packages/contracts/src/primitives.ts`):

- A trigger (`ledger.guard_fiscal_period_transition`) makes `locked` irreversible — never back to open or soft_closed.
- `transitionStatus` (`packages/ledger/src/periods.service.ts`) acquires a `FOR UPDATE` row lock and verifies an optimistic **snapshot token** (`COUNT(*) : MAX(id)` over the append-only journals in range), so concurrent postings cannot slip in during a close.
- `soft_closed` blocks operational postings but allows CPA adjustments; posting into a missing/locked period fails with structured errors.
- Fiscal "today" is single-sourced in `todayFiscalDate()`/`addDaysToFiscalDate()` (`packages/contracts/src/primitives.ts`): the canonical `YYYY-MM-DD` in Asia/Bangkok (the default entity timezone for pack.th), used across core/runtime/api/app date defaults — the SPA imports the same helpers and `apps/app/test/fiscal-today.test.ts` is a source guard that fails if raw-UTC date fabrication re-enters `apps/app/src` — a raw-UTC default lands one day early between Bangkok 00:00–06:59, shifting tax-effective, bill, price-validity, reconciliation, and balance-sheet dates.

## Integrity auditing

`LedgerIntegrityAuditor` (`packages/ledger/src/auditor.service.ts`) is strictly `ledger.*`-scoped (zero `ops.*` queries): unbalanced entries, trial-balance net (must be zero for `ok`), control-account balances (AR/AP/CASH_DEFAULT), referenced `attachment_sha256`s. Cross-schema reconciliation (AR/AP vs `ops.*`, sequence gaps) runs one layer up in `packages/runtime`'s `IntegrityWatchdogService` on the pg-boss `integrity.watchdog` queue.

## Read-only multi-entity consolidation

`ConsolidationService` (`packages/ledger/src/consolidation.service.ts`) is a strictly read-only multi-entity aggregator: it merges per-entity trial balances into group-level statements — consolidated trial balance, P&L, and balance sheet — served read-only at `/api/v1/ledger/consolidation` behind `requireHuman` plus per-entity `ledger:read` (403). It deduplicates repeated entity IDs, never posts to the ledger, and derives the P&L and balance sheet through the same generic helpers (`deriveProfitAndLossFromRows`, `deriveBalanceSheetFromRows`, `computeTrialBalanceDigest` in `query.service.ts`) the single-entity reports use, so consolidated and per-entity statements stay structurally identical.

The service builds up in three increments, each fail-closed — a partially translated or silently mixed result is never returned:

- **Increment 1 (no `reportingCurrency`)**: same-currency entities only. Scope violations — an entity outside the org (invisible under RLS → `NOT_IN_ORG` exclusion), or a functional-currency mismatch — raise a typed `CONSOLIDATION_SCOPE_MISMATCH` (HTTP 409) listing structured exclusion reasons instead of aggregating a subset.
- **Increment 2 (`reportingCurrency` set)**: entities whose functional currency differs are translated into the reporting currency at their period-end rate — the latest `ledger.fx_rates` row with `rate_date` ≤ as-of date, ties broken by rate-type precedence (`mid` > `execution` > `central_bank_buy` > `central_bank_sell`); translation is `amount × rate` (rate = units of quote per 1 unit of base, the posting-flow convention). An entity/currency pair with no usable rate fails closed with `CONSOLIDATION_FX_RATE_MISSING` (HTTP 422) before any merging, naming entity/pair/date. Every translated contribution discloses the applied `fx` metadata (rate, rateDate, source, rateType), so no consolidated row can silently mix currencies.
- **Increment 3 (every request)**: entities on different localization packs are allowed. A fail-closed pre-pass resolves every entity's COA codes — per its `active_pack_id` — onto a shared consolidation account tree single-sourced in `packages/contracts/src/consolidation-tree.ts` (pure data derived at module load from `THAI_COA_TEMPLATE`/`GLOBAL_COA_TEMPLATE`, so it can never drift from the seeding templates; the role-first anchor rule is pinned by `tests/conformance/consolidation-account-tree.test.ts`). Unmapped codes or unknown packs raise `CONSOLIDATION_ACCOUNT_UNMAPPED` (HTTP 422) naming entity/pack/code. Merging is keyed on tree-node codes; rows disclose `accountTreeId` (`group-coa-v1`), and every contribution discloses `sourcePackId` + `mappedFromCode` for cross-pack traceability.

## FX rates, blobs, and job queues

- `FxRateService` upserts country-agnostic rates with prior-business-day holiday fallback; `manual_override` rates are protected from automated overwrites by a service check and a DB trigger (`ledger.guard_fx_manual_override`).
- `BlobStore` port: `LocalFsBlobStore` (`.zeroerp-blobs`) and `S3BlobStore`, tenant-scoped keys (`orgId/entityId/sha256`); attachments are content-addressed via `attachment_sha256`.
- pg-boss queues: `ocr.extract`, `channel.notify`, `pdf.render`, `integrity.watchdog`. The API server is enqueue-only (`noSupervisor: true`); `apps/api/src/worker.ts` is the sole executor, bound to `zeroerp_worker_ro_draft`.
