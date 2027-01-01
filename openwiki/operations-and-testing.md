---
type: "Reference"
title: "Operations and testing"
description: "ZeroERP verification gates, CI workflows, layered test strategy, production self-hosting with fail-fast secret validation, and signed mobile OTA updates."
tags: [operations, testing, ci, docker, ota, security]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T22:25:50.811Z
sources:
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-ca04911f6e4b45f5834a6f2e
    resource: repo://.github/workflows/e2e.yml
  - id: openwiki-source-9ab161c6e9774cf771b19ced
    resource: repo://.zerofactory/precommit.sh
  - id: openwiki-source-7ba85d03e60e21fb511c12b7
    resource: repo://.zerofactory/prestart.sh
  - id: openwiki-source-4ebb5fa53b02dceeada37550
    resource: repo://apps/api/src/middleware/security.ts
  - id: openwiki-source-748d6806e86495e1cb036718
    resource: repo://apps/cli/src/index.ts
  - id: openwiki-source-f317ee207e1653d2033c81a4
    resource: repo://CONTRIBUTING.md
  - id: openwiki-source-11ef2d56dffda152beeb9f84
    resource: repo://docker-compose.prod.yml
  - id: openwiki-source-12b71eb1602cd5a2dd34b2b8
    resource: repo://docs/runbooks/self-hosting.md
  - id: openwiki-source-c2b10ae963ebff12c446eba2
    resource: repo://packages/db/src/bootstrap.ts
  - id: openwiki-source-23fc9e09c7b018900c923c9d
    resource: repo://packages/db/src/coa-seed.ts
  - id: openwiki-source-383bdcb41a38b6ba082bd23b
    resource: repo://packages/ota/src/signing.ts
  - id: openwiki-source-5e753d9d77984cb67aae1517
    resource: repo://playwright.config.ts
  - id: openwiki-source-8c0cd3157b3e60c409997b7f
    resource: repo://tests/conformance/dependency-declarations.test.ts
generated: { by: "hermes", at: "2027-01-01T22:25:50.811Z" }
---

# Operations and testing

How ZeroERP is verified before merge and how it runs in production. Local setup: [Quickstart](quickstart.md); the security model enforced here: [Ledger core](ledger-and-database.md).

## Verification gates (what "green" means)

The canonical local suite (matches CI, per `CONTRIBUTING.md`):

```bash
bun run lint        # biome check + SPA purity + financial-math guardrails
bun run lint:deps   # dependency-cruiser DAG
bun run typecheck   # all workspaces
bun run build       # static SPA build (apps/app/build)
bun run test        # unit + conformance across packages (bun test)
bun run test:app    # app component tests (vitest)
bun run test:db     # PostgreSQL security & DB tests (needs a migrated DB)
```

**CI** runs two workflows on push to `main` and PRs, both against a `postgres:19-alpine` service with Bun, Typst, poppler-utils, and the PG19 client:

- **`ci.yml` (verify)**: bootstrap the five roles via `docker/postgres/init-roles.sql`, run `db:migrate`, then assert **zero codegen drift** (`db:codegen` + `openapi:generate` followed by `git diff --exit-code` on `packages/db/src/generated/db.d.ts` and `apps/app/src/lib/api/schema.d.ts`), then lint/lint:deps/typecheck/build, then `test` + `test:app` + `test:db`.
- **`e2e.yml`**: install Playwright Chromium, migrate, build the SPA, run `test:e2e` (Playwright + axe-core WCAG 2.1 AA), then `qa:visual` (ZeroVisual design QA, `if: always()`), uploading reports as artifacts.

**Pre-commit** (`bun run hooks:install`, all with `bun run ci:local`) mirrors CI locally and adds a staged Gitleaks secret scan, a dependency audit when `package.json`/`bun.lock` change, the codegen-drift check, and the e2e/visual suites.

A second deterministic gate — `.zerofactory/precommit.sh` (the Zero Factory precommit script) — runs four phases: **fast** (Biome check + typecheck only — no DB, no test suites, ~85-120s), **format** (`biome check --write` in place), **build** (lint + lint:deps + typecheck + static SPA build), and **test** (`db:migrate` plus the unit, component, and DB suites against a reachable PostgreSQL; it auto-creates `.env` from `.env.example` when missing). The default `all` phase is format+build+test — coverage is unchanged by `fast`; on slow hosts `all` takes several minutes (run it with a ≥600s timeout or background it), while `fast` fits ≥180s terminal timeouts. Its `install-hook` phase symlinks `.git/hooks/pre-commit` to the script — overwriting the pre-commit framework's hook — so pick one hook owner per checkout (`bun run ci:local` runs the framework hooks either way). The companion `.zerofactory/prestart.sh` is a fast, token-free worktree bootstrap run by the Zero Factory dispatcher before agent work starts: it resolves `bun` (hard-blocks with exit 78 when absent), hydrates gitignored deps from the frozen lockfile, seeds the SvelteKit artifacts (`bun x svelte-kit sync` in `apps/app`, so the first test run cannot fail with `TSCONFIG_ERROR` on the gitignored `$app/tsconfig`), seeds the gitignored `.env`, and runs a no-write Biome baseline, staying git-clean.

## Layered test strategy

| Layer | Command | Scope |
| --- | --- | --- |
| Unit + conformance | `bun run test` | All `packages/*` test dirs plus `tests/conformance` (dual-pack contract, Thai CPA golden fixtures, close benchmark, dev-stack workers, dependency-declaration, CoA/statement/enum/field single-source and dedupe guards, OTA dead-seam, and procurement approval-rank guards, and the pre-commit + prestart gate self-tests) |
| App components | `bun run test:app` | SvelteKit component tests (vitest) |
| DB security | `bun run test:db` | PostgreSQL role/RLS/immutability behavior against a live database |
| E2E flows | `bun run test:e2e` (+ `:flows`, `:modules`, `:mobile`, `:a11y`) | Playwright, `apps/app/e2e` |
| Visual QA | `bun run qa:visual` | ZeroVisual design regression triage |

Playwright (`playwright.config.ts`) runs **serially** (`workers: 1`, `fullyParallel: false`, 1 retry on CI) against a seeded, health-gated server. Projects are per-flow (`flow:auth`, `flow:dashboard`, `flow:parties`, `flow:documents`, …), plus module projects, a desktop `visual-a11y` project (axe-core WCAG 2.1 AA), and a `mobile-chromium` project (390×844, touch).

## Production self-hosting

The hardened stack is `docker-compose.prod.yml` (images from `ghcr.io/hotcode-dev/zeroerp`, multi-arch; guide in `docs/runbooks/self-hosting.md`):

- **Startup order**: `postgres:19-alpine` (never exposed to the host) → one-shot **`migrate`** init container (`bun packages/db/src/migrator.ts`, `restart: "no"`) → `api` and `worker` start only on `service_completed_successfully`. Upgrades are pull + recreate; migrations re-apply automatically.
- **Fail-fast secret validation**: `assertProductionSecurityConfig` (`apps/api/src/middleware/security.ts`) refuses to boot in production when `ZEROERP_JWT_SECRET`/`ZEROERP_PAIRING_SECRET` are missing, `dev-only-*` prefixed, or shorter than 32 characters; when `ZEROERP_PUBLIC_ORIGIN` is https but `ZEROERP_COOKIE_SECURE` is not `true`; or when any DB URL uses a known development password. Compose additionally enforces required vars with `${VAR:?}` interpolation.
- **Container hardening**: non-root `zeroerp` user (uid 10001), `no-new-privileges`, `/api/v1/health` healthchecks, API port bound to `127.0.0.1` by default (`ZEROERP_BIND_ADDR`), worker capped at 512 MB. Optional Caddy profile (`--profile caddy`) for automatic HTTPS.
- **Bootstrap, not seed**: production never runs `db:seed` (it creates hardcoded demo credentials). Run the idempotent `bun run db:bootstrap` / `zeroerp bootstrap` once; it exits cleanly if an organization already exists. It also seeds the default chart of accounts for the selected pack, so a fresh production org starts with a usable CoA (see [Ledger core](ledger-and-database.md#default-chart-of-accounts-seeding)).
- **Backups & restore**: the shipped `zeroerp backup` captures PostgreSQL (`pg_dump -Fc`) **and** the attachment blobs in one command (a sibling `<dump>.blobs` directory when `ZEROERP_BLOB_LOCAL_DIR` is set); `zeroerp backup verify` mechanically proves a restore in an isolated scratch database — BYPASSRLS check, row-count parity, per-entity Trial-Balance SHA-256 digests, IntegrityWatchdog, and blob checks when a `.blobs` sibling is present. Runbook §4 documents the one-command backup, the verified restore drill, blob restore, and the manual `pg_dump`/`pg_restore` fallback.

The dev stack (`docker-compose.yml`) is simpler: postgres with `init-roles.sql` auto-applied at entrypoint, plus `api` and `worker` services building from the local Dockerfile.

## OTA updates for mobile

`apps/mobile` is a Capacitor 9 shell updated over Apache 2.0 via `@zeroerp/ota` (runbook: `docs/runbooks/mobile-release-and-ota.md`):

- **Signing**: release manifests are **Ed25519-signed** (`packages/ota/src/signing.ts`: `generateOtaKeyPair`, `signOtaManifest` over a canonicalized payload, `verifyOtaManifestSignature`). Private keys live exclusively in CI secrets/KMS — the deployed server only holds the public keyset (`ZEROERP_OTA_PUBLIC_KEYS`).
- **Zero-downtime key rotation**: ship a store binary containing both old and new kids, switch CI signing to the new kid, drop the old kid later.
- **Storage & serving**: `OtaObjectStore` (`LocalFsOtaStore`/`S3OtaStore`) confines every key under `ota/` with path-traversal rejection; `createOtaRoutes` serves signed manifests at `/api/ota/latest` and clients apply updates via `@capgo/capacitor-updater`.
