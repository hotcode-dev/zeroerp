---
type: "Reference"
title: "Monorepo architecture"
description: "ZeroERP Bun monorepo topology, the machine-enforced dependency DAG, the composed runtime, the api/worker/app/cli process split, tool-enforced guardrails, and the module/agent-safety boundary."
tags: [architecture, monorepo, runtime, dependency-graph, module-system, agent-safety]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T22:25:50.811Z
sources:
  - id: openwiki-source-739d3ff1d3f2cc6c1de83f4b
    resource: repo://.dependency-cruiser.cjs
  - id: openwiki-source-4292db9d44d00e7ab74ca188
    resource: repo://apps/api/src/app.ts
  - id: openwiki-source-d04d22ac02c0c45a07baad16
    resource: repo://apps/api/src/index.ts
  - id: openwiki-source-3675fd9968fb91b517324150
    resource: repo://apps/api/src/middleware/error-response.ts
  - id: openwiki-source-8befa3047889595a46235e80
    resource: repo://apps/api/src/routes/assistant.ts
  - id: openwiki-source-84f1ffcd61478d7f36396d4b
    resource: repo://apps/api/src/routes/bank-accounts.ts
  - id: openwiki-source-845f9b94c2a1acd1413b78ae
    resource: repo://apps/api/src/routes/consolidation.ts
  - id: openwiki-source-b4aabae48742ef055b8648bb
    resource: repo://apps/api/src/routes/quotations.ts
  - id: openwiki-source-10f08283e46121fb17e90f14
    resource: repo://apps/api/src/worker.ts
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-4e839f54cec9c8f78b51a28c
    resource: repo://packages/ai/src/assistant.ts
  - id: openwiki-source-9729f3c06d9756cd56fce46d
    resource: repo://packages/connectors/src/secret-resolver.ts
  - id: openwiki-source-b01d426ccf7fd814ec914093
    resource: repo://packages/contracts/src/primitives.ts
  - id: openwiki-source-8782c6a1aacf5614d876ac74
    resource: repo://packages/db/migrations/0014_assistant_usage_metric.sql
  - id: openwiki-source-7d67a3ed2e106b2711320fcb
    resource: repo://packages/ledger/src/consolidation.service.ts
  - id: openwiki-source-451b3fadbf59c99d5bbc625c
    resource: repo://packages/mcp/src/server.ts
  - id: openwiki-source-0a2eb5f434397bcd383ac872
    resource: repo://packages/mcp/src/tools.ts
  - id: openwiki-source-19129a447a299955a388ccbf
    resource: repo://packages/mcp/test/mcp-security.test.ts
  - id: openwiki-source-e2b74bfbc63b283e3c9e512c
    resource: repo://packages/module-sdk/src/builders.ts
  - id: openwiki-source-68d2fb545712eb7c24b891e0
    resource: repo://packages/runtime/src/connector-sync.service.ts
  - id: openwiki-source-cb48c7ca6ed62a53617dd305
    resource: repo://packages/runtime/src/index.ts
  - id: openwiki-source-0ab7fb037ba03d219814f1a3
    resource: repo://packages/runtime/src/module-registry.ts
  - id: openwiki-source-934de130cf1f751f99580cdc
    resource: repo://scripts/check-codegen-drift.ts
  - id: openwiki-source-03e41e2d27a072f0811d06d7
    resource: repo://scripts/check-financial-math.ts
  - id: openwiki-source-0c22a3a0b774bcb390c764b2
    resource: repo://scripts/check-spa-purity.ts
generated: { by: "hermes", at: "2027-01-01T22:25:50.811Z" }
---

# Monorepo architecture

ZeroERP is a private Bun workspaces monorepo (`zeroerp-monorepo`, ESM, Apache 2.0) built around a **composed runtime** (`packages/runtime`) that wires ledger, operational modules, and localization packs behind tool-enforced package boundaries. Setup and verification: [Quickstart](quickstart.md); ledger internals: [Ledger core](ledger-and-database.md); CI and production: [Operations and testing](operations-and-testing.md).

## Workspace topology

Workspaces are `packages/*` and `apps/*`, published internally as `@zeroerp/*`.

| Package | Responsibility |
| --- | --- |
| `contracts` | Shared Zod schemas, UUIDv7, money/CSV helpers; browser-safe root exports plus a `server` subpath for ports and module contracts |
| `db` | Kysely client, forward-only PostgreSQL migrations, RLS/RBAC helpers, blob store, pg-boss wiring, seed/bootstrap |
| `ledger` | Double-entry posting engine, fiscal periods, FX rates, trial balance/query, read-only multi-entity consolidation, integrity auditor |
| `core` | Operational ERP services (contacts, items, documents, settlements, bank accounts, tax registrations, sequences, attachments) and built-in modules |
| `pack-th`, `pack-global` | Localization packs: Thai statutory; global multi-currency accounting |
| `module-sdk`, `connectors` | Module authoring SDK; built-in Stripe/Wise connectors |
| `einvoice`, `ota` | ETDA PDF/A-3 + UBL/PEPPOL e-invoicing; signed OTA update store for mobile |
| `mcp`, `ai`, `channels` | MCP server (read + draft only), document OCR extraction, built-in AI Assistant grounding (ChatProvider contract; mock + Gemini), Telegram/LINE approval channels |
| `runtime` | Composition root: registries, orchestrators, Typst PDF renderer |

| App | Surface |
| --- | --- |
| `apps/api` | Hono `OpenAPIHono` server (Bun.serve), static SPA host, MCP HTTP endpoint, pg-boss worker entry |
| `apps/app` | SvelteKit 5 static SPA (Vite build); depends only on browser-safe `@zeroerp/contracts` |
| `apps/cli` | `zeroerp` CLI (citty): migrate, bootstrap, seed, doctor, mcp stdio, backup/verify |
| `apps/mobile` | Capacitor 9 iOS/Android shell wrapping the SPA, with OTA updates |

## Enforced dependency DAG

Boundaries are machine-enforced by dependency-cruiser (`bun run lint:deps`, `.dependency-cruiser.cjs`): no circular imports; **`contracts` is the leaf** (no internal deps; root entries may not import the `server`/`ports`/`module`/`localization` subpaths); foundation packages (`db`, `module-sdk`, `pack-th`, `pack-global`, `mcp`, `ai`, `channels`, `ota`, `einvoice`) depend only on `contracts`; `core` may add `db` + `module-sdk`, `ledger` may add `db`; **`runtime` may not import packs or adapters** (mcp, channels, einvoice, ota, ai) — they are injected, never imported; **`mcp` may not import LLM SDKs**; `apps/app` is browser-only (contracts root subpath only) and no app imports another app.

## Composed runtime

`createZeroErpRuntime` (`packages/runtime/src/index.ts`) is the single composition point. It accepts a `ZeroErpDb`, a `BlobStore`, optional packs/modules/pg-boss, and pluggable ports (PDF renderer, PDF/A-3 embedder, document signer, e-invoice transport, FX transport), then builds:

- **`ModuleRegistry`** — built-in + injected `ZeroErpModule` graph; validates slugs, requires `moduleApiVersion === 1` and valid semver, topologically sorts `requires` (Kahn), rejects missing deps, cycles, and version conflicts with typed errors; per-org enable/disable and builtin lock.
- **`LocalizationPackRegistry`** — the module graph filtered to `kind === "localization"` packs.
- **Ledger services** — accounts, posting, query, fiscal periods, FX rates + pack-aware `FxRateService`/`FxResolverService`, integrity auditor, watchdog.
- **`PostingOrchestrator`** — the single path from documents/settlements into posted journals (sequences, periods, upcasters, FX, pg-boss).
- **Domain services** — `DraftService` (+ `UpcasterRegistry`), e-invoice, bank reconciliation, close cockpit, CPA pack, and the core operational services, including the procurement, sourcing, and sales-quotation engines and their `ProcurementOrchestrator`.

Default PDF rendering is `TypstPdfRenderer`; every port is swappable by the host app.

## Process split

- **API server** (`apps/api/src/index.ts`): composes the runtime with both packs, core modules, and `BUILTIN_CONNECTORS`, serves via `Bun.serve`; pg-boss runs **enqueue-only** (`noSupervisor: true`) so job execution belongs to the worker; asserts production security config at boot; graceful SIGINT/SIGTERM shutdown.
- **Worker** (`apps/api/src/worker.ts`): separate process connecting strictly as `zeroerp_worker_ro_draft` (zero ledger writes); executes OCR, PDF render, and channel-notify jobs; Telegram polling updates are forwarded to the API webhook endpoint, never acted on locally.
- **HTTP app** (`apps/api/src/app.ts`): auth (`requireAuth`/`requireEntity`/`requireHuman`), CSRF origin guard, security headers, rate limiting, client-version guards; one global `onError` maps cross-cutting domain failures to structured JSON exactly once (`ZodError`→400, `LedgerDomainError`→422 with its `fixTarget` hints, missing Typst→503 `PDF_RENDERER_UNAVAILABLE`) so route handlers re-throw instead of repeating mapping branches — route-level `LedgerDomainError` catches in the ledger route family share one `ledgerDomainErrorResponse` helper (structured payload, 422 by default, per-code overrides `PERIOD_CONCURRENT_POSTING`/`CONSOLIDATION_SCOPE_MISMATCH`→409 and `LEDGER_PERIOD_NOT_FOUND`→404), while factory-owned error classes are mapped exactly once by a per-factory `onError` (the `quotations.ts` precedent, now extended to the three bank-accounts statement factories: `StatementValidationError` → canonical wire shape via the shared `statementValidationErrorErrorResponse` helper, everything else rethrown); mounts the stateless MCP HTTP endpoint (`POST /mcp`), the RBAC-gated in-app AI Assistant chat group `/api/v1/assistant` (read-only grounded answers under a monthly per-org usage quota), the read-only multi-entity consolidation group `/api/v1/ledger/consolidation` (trial-balance, P&L, balance sheet — registered **before** `/api/v1/ledger` because Hono merges sub-app middleware in registration order, and gated by `requireHuman` plus per-entity `ledger:read`), OTA routes, and serves the built SPA with a path-traversal-guarded `index.html` fallback.
- **CLI** (`apps/cli`): operational commands including `doctor`, which verifies the five PostgreSQL roles exist and that only `zeroerp_migrator` holds `BYPASSRLS`.

## Guardrails that define "done"

1. **Financial math** — money never uses floating point; `scripts/check-financial-math.ts` compiles the financial files and fails on `Number()`/`parseFloat()` calls or arithmetic on number types (escape hatch: explicit `// financial-math-ok`). Use integer minor units or `decimal.js`.
2. **SPA purity** — `scripts/check-spa-purity.ts` fails if any `+server.*` or `hooks.server.*` file appears under `apps/app/src`.
3. **Committed generated types** — `bun run db:codegen` (kysely-codegen; numeric/date columns typed `string`) and `bun run openapi:generate` outputs are committed contracts; `scripts/check-codegen-drift.ts` re-runs both pipelines and fails on drift.

## Extension seams and the agent-safety boundary

- **Modules**: implement `ZeroErpModule` (`moduleApiVersion: 1`) via `@zeroerp/module-sdk`; `defineModule` validates slug, semver, permissions, and Tier-1 UI schemas at load time. Capabilities: scoped storage (`ops.module_records` under FORCE RLS), API routes mounted at `/api/v1/m/<moduleId>/*` only when enabled in `sys.org_modules` and behind `requireHuman()`, Tier-1 declarative UI, MCP tools, CLI commands, agent skills. Built-in graph: `CORE_BUILTIN_MODULES` (core.parties/invoicing/expenses/settlements) plus optional budgets/people/reimbursements/payroll registered by `apps/api`.
- **Packs**: implement `LocalizationPack` and inject via `packs`; the runtime never imports packs (dependency-cruiser `runtime-no-packs-or-adapters`).
- **Connector secrets**: connector config may only reference env vars whose names match the single canonical allowlist `CONNECTOR_ENV_VAR_PATTERN` (`/^ZEROERP_CONN_[A-Z0-9_]+$/`, exported from `@zeroerp/contracts`) — shared by `@zeroerp/runtime`'s connector-sync validation and `@zeroerp/connectors` config schemas (`ConnectorEnvVarNameSchema`) + secret resolver, so no connector can drift into reading arbitrary env vars (e.g. `DATABASE_URL`).
- **Agents never post**: `buildZeroErpMcpTools` registers entity-scoped read queries, draft staging/reject/restore, and reversible master-data CRUD — it *never registers approve, post, period-lock, or hard-delete tools*. MCP sessions run on the `zeroerp_mcp_ro_draft` role (zero ledger writes, draft writes guarded to `status='pending'`, restrictive per-entity RLS), and approval paths sit behind `requireHuman()`, which rejects `agent_mcp`/`service` actors. The MCP server creates a fresh stateless `Server` per HTTP request, bound to one `(orgId, entityId)` gateway; the per-request `WebStandardStreamableHTTPServerTransport` is constructed with `enableJsonResponse: true`, so `POST /mcp` answers with a complete JSON-RPC response in a single JSON body instead of an SSE stream.
- **Built-in AI Assistant (Increment 1)**: `POST /api/v1/assistant/chat` (mounted at `/api/v1/assistant`) grounds an in-app read-only chat in live RBAC-scoped ERP data: behind `requireEntity` + `dashboard:read` (human guard — no permission-bypass reads), it may execute only the `readOnly`-filtered MCP tool surface plus an assistant-local `get_dashboard_summary` Close-Cockpit tool (injected via the `extraTools` hook), caps the provider loop at 6 rounds with a single termination rule (stop when `toolCalls` is absent/empty), never runs write or hallucinated tools, meters every turn against the per-org `assistant_chat` usage quota (`sys.org_usage_ledger`, `ZEROERP_MONTHLY_ASSISTANT_CAP` default 500, `429 QUOTA_EXCEEDED` when exhausted), and selects a deterministic mock provider or Gemini via `ZEROERP_AI_MODE` (`buildChatProvider`, `packages/ai`).
