# Contributing to ZeroERP

Thank you for your interest in contributing to ZeroERP! ZeroERP is licensed under the [Apache License 2.0](LICENSE).

## Prerequisites

- [Bun](https://bun.sh/) `1.4.5+`
- Docker & Docker Compose (for PostgreSQL 19)
- [Typst](https://typst.app/) `0.15.1+` — runtime dependency for statutory PDF generation (PP30 / PND3 / PND53 / 50 Tawi), not just tests; the API and worker shell out to the binary on PDF renders. If it is not on `PATH`, set `TYPST_BIN` in `.env`.

## Local Development Setup

**Recommended — one command.** After `cp .env.example .env` and `bun install`, run the CLI in this checkout to bootstrap the whole stack:

```bash
bun apps/cli/src/index.ts dev
```
Once up, open `http://localhost:5173` and sign in with the demo credentials (`founder@zeroerp.local` / `zeroerp-demo-password`).

`zeroerp dev` probes PostgreSQL first: when the database is not reachable it starts it with `docker compose up -d postgres` (when Docker is available) and waits for readiness, then runs the forward-only migrations, idempotently seeds the demo workspace, and launches the API, the background worker, and the SPA together in one process tree (Ctrl-C stops all three). If PostgreSQL still cannot be reached, it exits non-zero with a single line explaining how to start it.

Invoke the repo's CLI as `bun apps/cli/src/index.ts <command>`: `bunx zeroerp` resolves to the npm-published `zeroerp` package, not this checkout.

Post-setup health check — `bun apps/cli/src/index.ts doctor` machine-verifies the environment: the five least-privilege PostgreSQL roles, non-migrator `BYPASSRLS=0`, FORCE RLS on the `sys`/`ledger`/`ops` tables, and the ledger triggers. It exits non-zero on any failure:

```bash
bun apps/cli/src/index.ts doctor
```

**Fallback — manual setup.** For contributors who prefer running services in separate terminals (or need to bootstrap roles by hand on older clusters):

```bash
cp .env.example .env
docker compose up -d postgres
PGPASSWORD=zeroerp_postgres_dev psql -h localhost -U postgres -d zeroerp -v ON_ERROR_STOP=1 -f docker/postgres/init-roles.sql
bun install
bun run db:migrate
bun run db:seed
```

Start the API and web app in development mode (terminal 1), then start the background worker in a second terminal (terminal 2). The API only enqueues `pg-boss` jobs — receipt OCR extraction, statutory PDF rendering, channel notifications — and the worker is their sole consumer:

```bash
bun run dev          # terminal 1: API + web app
bun run dev:worker   # terminal 2: background worker (job consumer)
```

## Architecture & Invariants

Before making changes, please review:

- [docs/designs/zeroerp_v1_architecture.md](docs/designs/zeroerp_v1_architecture.md) — core architecture, database roles, RLS, and ledger invariants.
- **Financial math guardrail**: Never use floating-point arithmetic (`Number`) for monetary amounts, exchange rates, or tax calculations. Use integer minor units (`bigint`) or `decimal.js`. Enforced by `scripts/check-financial-math.ts`.
- **Module dependency DAG**: Package boundaries are enforced by `.dependency-cruiser.cjs` (`bun run lint:deps`).
- **SPA purity**: `apps/app` is a pure static SPA (`scripts/check-spa-purity.ts`).
- **Generated types**: If you change database migrations or OpenAPI routes, regenerate and commit updated types:
  ```bash
  bun run db:codegen
  bun run openapi:generate
  ```

## Git Hooks (Pre-Commit)

Install [pre-commit](https://pre-commit.com/) hooks once to mirror GitHub Actions checks locally on every commit:

```bash
bun run hooks:install
```

The `pre-commit` hook runs: Gitleaks secret scan (staged), `lint`, `lint:deps`, `typecheck`, `bun audit` (when `package.json`/`bun.lock` change), Kysely & OpenAPI drift check, static SPA `build`, `test`, `test:app`, `test:db`, `test:e2e` (Playwright + axe-core), and `qa:visual`.

To run all hooks on demand:

```bash
bun run ci:local
```

## Verification Before Opening a Pull Request

Run the full local verification suite (matching CI):

```bash
bun run lint
bun run lint:deps
bun run typecheck
bun run build
bun run test
bun run test:app
bun run test:db
```

Tests that render statutory PDFs with the real Typst binary — and the conformance milestone that extracts PDF text with poppler — skip with a printed reason when those binaries are missing; the suite still exits 0 without them.

## Pull Request Process

1. Open an issue first for non-trivial features or architectural changes so we can align on design.
2. Keep pull requests focused and atomic.
3. Add or update unit, API, or PostgreSQL security tests covering your changes.
4. Fill out the [pull request template](.github/PULL_REQUEST_TEMPLATE.md).

## Licensing

By contributing to ZeroERP, you agree that your contributions will be licensed under the [Apache License 2.0](LICENSE) and that you have the right to grant that license. See [TRADEMARK.md](TRADEMARK.md) for brand usage rules.

## Code of Conduct

All contributors and community members are expected to uphold our [Code of Conduct](CODE_OF_CONDUCT.md).

## Conformance needle tests

Dedupe refactors lock their outcome with literal-count conformance tests (src.split(needle).length - 1). Choose needles so a later, legitimate reuse of the same literal does not force a needle-tightening chore into an unrelated PR:

1. Prefer adjacent-pair context whenever a literal appears in more than one helper — count multi-line adjacent literals; a bare count is acceptable only when the literal is unambiguous.
2. Pin helper definitions and call sites as separate counts, so re-inlining one call site cannot silently drift the other.
3. When a later dedupe legitimately reuses a literal, tighten the needle in the same PR rather than weakening the test.

See tests/conformance/pr-line-insert-dedupe.test.ts for a worked example.
