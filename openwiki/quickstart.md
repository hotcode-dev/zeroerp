---
type: "Reference"
title: "Quickstart"
description: "ZeroERP local setup in two minutes via the one-command `zeroerp dev` path (with the manual two-terminal fallback), the `zeroerp doctor` health check, env handling, verification commands, local-environment gotchas, and the routing table to the deep-dive pages."
tags: [quickstart, setup, environment, testing, cli]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T22:25:50.811Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
  - id: openwiki-source-748d6806e86495e1cb036718
    resource: repo://apps/cli/src/index.ts
  - id: openwiki-source-f317ee207e1653d2033c81a4
    resource: repo://CONTRIBUTING.md
  - id: openwiki-source-7e9091de2d6558ec69b77d2a
    resource: repo://docker/postgres/init-roles.sql
  - id: openwiki-source-851a24a3325287ce3fe44e86
    resource: repo://packages/db/src/seed.ts
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "hermes", at: "2027-01-01T22:25:50.811Z" }
---

# Quickstart

ZeroERP is an open-source, modular, AI-native ERP (Bun monorepo, PostgreSQL 19, Apache 2.0). **Three hard guardrails before changing anything**: never use float math for money, never cross a package boundary the DAG forbids, and never edit a shipped migration.

## Prerequisites

Bun `1.4.5+`; Docker & Docker Compose (PostgreSQL 19); Typst `0.15.1+` — a runtime dependency for statutory PDF generation (PP30 / PND3 / PND53 / 50 Tawi), not just tests: the API and worker shell out to the `typst` binary. Without it the stack still starts, but uncached statutory PDF renders return `503 PDF_RENDERER_UNAVAILABLE` with install instructions; if `typst` is not on `PATH`, set `TYPST_BIN` in `.env`.

## 2-minute local setup

**Recommended — one command.** The `zeroerp` CLI in this checkout bootstraps the whole stack:

```bash
cp .env.example .env          # kysely-codegen requires .env to exist
bun install
bun apps/cli/src/index.ts dev
```

`zeroerp dev` probes PostgreSQL reachability first: when the database is not reachable and the host is local, it starts it with `docker compose up -d postgres` (when Docker is available) and waits for readiness, then runs the forward-only migrations, idempotently seeds the demo workspace (including the default chart of accounts), and launches the API, the background worker, and the SPA together in one process tree (Ctrl-C stops all three). If PostgreSQL still cannot be reached, it exits non-zero with a single line telling you how to start it.

Once the processes spawn, `zeroerp dev` prints a ready summary: the SPA URL (`http://localhost:5173`, noting that Vite shifts the port if 5173 is busy), the API URL (`http://localhost:${ZEROERP_PORT:-3000}`), and the dev-only demo login — credentials single-sourced from the `@zeroerp/db` seed constants (`DEMO_OWNER_EMAIL`/`DEMO_OWNER_PASSWORD`), never hardcoded.

Invoke the repo's CLI as `bun apps/cli/src/index.ts <command>`: `bunx zeroerp` resolves to the npm-published `zeroerp` package, not this checkout.

Post-setup health check — `bun apps/cli/src/index.ts doctor` machine-verifies the environment: the five least-privilege PostgreSQL roles, non-migrator `BYPASSRLS=0`, FORCE RLS on the `sys`/`ledger`/`ops` tables, the ledger triggers, and the Typst binary — resolved exactly as the PDF renderer does (`TYPST_BIN` → `~/.local/bin/typst` → PATH). The Typst check is non-fatal: it always passes; the check's detail carries the install hint and the note that uncached statutory PDF renders return `503 PDF_RENDERER_UNAVAILABLE`. It exits non-zero on any other failure.

**Fallback — manual two-terminal flow.** The API only enqueues `pg-boss` jobs (receipt OCR extraction, statutory PDF rendering, channel notifications), and the worker is their sole consumer:

```bash
cp .env.example .env
docker compose up -d postgres # init-roles.sql auto-applies at the entrypoint
bun install
bun run db:migrate
bun run db:seed
bun run dev                   # terminal 1: API + web app
bun run dev:worker            # terminal 2: background worker (job consumer)
```

Without the worker, uploaded receipts are never extracted and statutory PDFs never render.

Default local demo credentials (development only): `founder@zeroerp.local` / `zeroerp-demo-password` — unchanged for both paths.

## Env handling

`.env.example` is the single source of local configuration:

- Four role-scoped DB URLs — `DATABASE_MIGRATOR_URL`, `DATABASE_URL` (app), `DATABASE_MCP_URL`, `DATABASE_WORKER_URL` — each bound to a different PostgreSQL role (see [Ledger core](ledger-and-database.md#five-least-privilege-postgresql-roles)).
- **Zero-API-key defaults**: `ZEROERP_AI_MODE=mock` and `ZEROERP_BOT_FX_MODE=mock` run the AI extractor, the built-in assistant's mock provider (deterministic keyword→tool grounding), and BOT FX rates without external keys; `ZEROERP_MONTHLY_ASSISTANT_CAP` (default 500) caps per-org monthly assistant chat turns, read from process env at runtime.
- kysely-codegen reads `.env` (`envFile`); CI creates an empty `.env` because DB URLs come from job environment variables.

## Verification (match CI before opening a PR)

```bash
bun run lint && bun run lint:deps && bun run typecheck && bun run build
bun run test      # unit + conformance (needs PostgreSQL)
bun run test:app  # component tests
bun run test:db   # DB security tests (needs PostgreSQL)
```

Full CI/e2e/production picture: [Operations and testing](operations-and-testing.md).

## Local-environment gotchas

- **`init-roles.sql` grants `WITH INHERIT FALSE, SET TRUE`**, which requires PostgreSQL 16+; on older clusters (e.g. PG15) use a plain `GRANT zeroerp_ledger_writer TO zeroerp_app;` for local dev.
- **`pg_dump`/client must match the server major version** (CI installs `postgresql-client-19` alongside the PG19 server).
- **Migrations are forward-only with SHA-256 checksums** — editing a shipped migration hard-fails `db:migrate`; write a new forward file instead.
- **After changing migrations or API routes**, regenerate and commit the generated types (`bun run db:codegen`, `bun run openapi:generate`) or the drift check fails CI.
- DB-backed tests (`test`, `test:db`, conformance) need a migrated database with the five roles bootstrapped.

## Routing table

| If you are… | Read |
| --- | --- |
| Changing package boundaries, adding a workspace, or wiring the runtime | [Monorepo architecture](architecture.md) |
| Touching the ledger, migrations, RLS, PG roles, or fiscal periods | [Ledger core and database security](ledger-and-database.md) |
| Deploying, running OTA releases, or debugging CI/pre-commit gates | [Operations and testing](operations-and-testing.md) |
