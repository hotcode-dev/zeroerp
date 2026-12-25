# ZeroERP

**Open-source, modular, AI-native ERP for modern businesses** — start with what you need and add modules for invoicing, expenses, payroll, bank reconciliation, tax filing, and accounting as you grow (Apache 2.0).

Built for teams working alongside AI assistants: AI can scan receipts, prepare drafts, and reconcile transactions automatically, while your team stays in control of final approvals and your financial records stay accurate and tamper-proof.

> **Status: `v0.1.0` Public Preview** — self-hosted Docker Compose & GitHub source release. Database migrations are forward-only; npm SDK packages (`@zeroerp/module-sdk`, `@zeroerp/cli`) will be published once APIs stabilize.

## Key Capabilities

- **PostgreSQL-Enforced Double-Entry Ledger**: Immutable posted journals, integer minor-unit arithmetic (zero floating-point financial math), fiscal period locking, multi-currency FX revaluation, and strict Row-Level Security (RLS).
- **Least-Privilege Role Separation**: Separate PostgreSQL roles for migrations (`zeroerp_migrator`), API (`zeroerp_app`), background workers (`zeroerp_worker_ro_draft`), and AI/MCP agents (`zeroerp_mcp_ro_draft`).
- **Localization Packs**:
  - `pack.th` — Thai statutory accounting, VAT (`PP30`), WHT (`PND3` / `PND53` / `50 Tawi`), Bank of Thailand FX rates, and Typst-rendered statutory PDFs.
  - `pack.global` — Multi-currency international accounting with OFX / ISO 20022 `camt.053` bank statement imports and Stripe / Wise connectors.
- **E-Invoicing**: ETDA PDF/A-3 embedded XML and UBL / PEPPOL pipelines (`@zeroerp/einvoice`).
- **AI-Native & Agent-Safe**: Built-in Streamable HTTP & stdio MCP server (`@zeroerp/mcp`) scoped strictly to read + draft operations — AI agents can prepare drafts and reconcile data but can never post to the ledger without human approval.
- **Modular SDK**: Scoped `ops.module_records` storage, RBAC routes, Tier-1 declarative UI, CLI/MCP hooks, and opt-in Tier-2 sandboxed web modules (`@zeroerp/module-sdk`).
- **Web, CLI & Mobile**: Static SvelteKit 5 SPA (`apps/app`), full operational CLI (`apps/cli`), and Capacitor 9 native mobile shell (`apps/mobile`) with Apache 2.0 OTA updates (`@zeroerp/ota`).

## Architecture

| Path | Responsibility |
| --- | --- |
| `packages/contracts` | Shared Zod schemas, UUIDv7, money/CSV helpers |
| `packages/db` | Kysely client, forward-only PostgreSQL migrations, RLS helpers, seed & bootstrap |
| `packages/ledger` | Double-entry posting engine, trial balance, financial statements, integrity auditor |
| `packages/core` | Operational ERP modules (invoicing, expenses, settlements, bank recon, budgets) |
| `packages/pack-th` & `packages/pack-global` | Country/regional tax, statutory reporting, and COA packs |
| `packages/module-sdk` & `packages/connectors` | Module SDK + built-in Stripe/Wise connectors |
| `packages/einvoice` | ETDA PDF/A-3 and UBL/PEPPOL e-invoicing |
| `packages/mcp`, `packages/ai`, `packages/channels` | MCP server, OCR extraction, Telegram/LINE approval channels |
| `packages/runtime` | Composed runtime wiring & Typst PDF renderer |
| `apps/api` | Hono OpenAPI server, static SPA host, and `pg-boss` background worker |
| `apps/app` | SvelteKit 5 static SPA |
| `apps/cli` | `zeroerp` CLI (`migrate`, `bootstrap`, `seed`, `mcp`, backup/verify) |
| `apps/mobile` | Capacitor 9 iOS/Android wrapper |

For deep design documentation, see [docs/designs/zeroerp_v1_architecture.md](docs/designs/zeroerp_v1_architecture.md).

## 2-Minute Local Quickstart (Development)

Requires [Bun 1.4.5+](https://bun.sh/), Docker, and [Typst 0.15.1+](https://typst.app/) (a runtime dependency for statutory PDF generation — the API and worker shell out to the `typst` binary when rendering PP30 / PND3 / PND53 / 50 Tawi PDFs).

**Recommended — one command.** The `zeroerp` CLI in this checkout bootstraps everything: if PostgreSQL is not reachable, it starts the `postgres` service with `docker compose up -d postgres` (when Docker is available) and waits for readiness; then it runs the forward-only migrations, idempotently seeds the demo workspace, and launches the API, the background worker, and the SPA together in one process tree (Ctrl-C stops all three). If PostgreSQL still cannot be reached, it exits non-zero with a single line telling you how to start it:

```bash
cp .env.example .env
bun install
bun apps/cli/src/index.ts dev
```
Once up, open `http://localhost:5173` and sign in with the demo credentials (`founder@zeroerp.local` / `zeroerp-demo-password`).

Invoke the repo's CLI as `bun apps/cli/src/index.ts <command>`: `bunx zeroerp` resolves to the npm-published `zeroerp` package, not this checkout.

Once the stack is up, run `bun apps/cli/src/index.ts doctor` for a machine-checked environment diagnosis: it verifies the five least-privilege PostgreSQL roles, FORCE RLS on the ledger/sys/ops tables, and the ledger triggers, exiting non-zero on any failure.

**Fallback — manual two-terminal flow.** The API only enqueues `pg-boss` jobs (receipt OCR extraction, statutory PDF rendering, channel notifications), and the worker is their sole consumer, so they run in **separate terminals**:

```bash
cp .env.example .env
docker compose up -d postgres
bun install
bun run db:migrate
bun run db:seed
bun run dev          # terminal 1: API + web app
bun run dev:worker   # terminal 2: background worker (job consumer)
```

Without the worker, uploaded receipts are never extracted and statutory PDFs never render.

Without the Typst binary the stack still starts, but statutory PDF downloads that are not already cached in the blob store return `503 PDF_RENDERER_UNAVAILABLE` with install instructions (previously cached PDFs keep serving); set `TYPST_BIN` in `.env` if `typst` is not on `PATH`. Tests that require Typst (or poppler for PDF text extraction) skip with a printed reason when the binary is missing.

Default local demo credentials (development only): `founder@zeroerp.local` / `zeroerp-demo-password` — unchanged for both paths.

Run the test suite:

```bash
bun run lint
bun run lint:deps
bun run typecheck
bun run build
bun run test
bun run test:app
bun run test:db
```

## Production Self-Hosting (Docker)

ZeroERP ships a hardened production Compose stack ([docker-compose.prod.yml](docker-compose.prod.yml)) using multi-arch images from `ghcr.io/hotcode-dev/zeroerp` with:

- Non-root container execution and `/api/v1/health` checks
- Fail-fast startup validation rejecting default/weak secrets, insecure HTTPS cookies, and dev DB passwords
- One-shot `migrate` init container before `api` and `worker` start
- Optional automatic HTTPS via Caddy (`--profile caddy`)
- Idempotent production workspace bootstrap (`bun run db:bootstrap` / `zeroerp bootstrap`)

See the full guide in [docs/runbooks/self-hosting.md](docs/runbooks/self-hosting.md).

## Security & Contributing

- **Security vulnerabilities**: Report privately via [GitHub Security Advisories](https://github.com/hotcode-dev/zeroerp/security/advisories/new). See [SECURITY.md](SECURITY.md).
- **Contributing**: Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).
- **Changelog**: See [CHANGELOG.md](CHANGELOG.md).

## License & Trademarks

Licensed under the [Apache License 2.0](LICENSE). See [TRADEMARK.md](TRADEMARK.md) for ZeroERP and HotCode brand guidelines.
