# Changelog

All notable changes to ZeroERP will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- **Statutory PDF dependency UX**: Typst is now documented as a runtime dependency (not test-only) and the missing-binary failure is actionable. `TypstPdfRenderer` probes binary availability (`TYPST_BIN` -> `~/.local/bin/typst` -> PATH) and raises a typed `TypstBinUnavailableError`; the API maps it to `503 { code: "PDF_RENDERER_UNAVAILABLE" }` (was a bare 500 ENOENT) on `GET /api/v1/tax-documents/:id/pdf`, its `/api/v1/reports` alias, and module PDF routes, while the worker logs the install hint on `pdf.render` failures. Previously cached PDF downloads are unaffected. The `TYPST_BIN` override is documented in `.env.example`; Typst/poppler-dependent tests skip with a printed reason when the binaries are missing.

### Added
- **Local Dev Stack**: root `bun run dev:worker` script that runs the `pg-boss` background worker (receipt OCR extraction, statutory PDF rendering, channel notifications) alongside `bun run dev`, so the documented local setup consumes jobs end to end. Documented in README, CONTRIBUTING, and the OpenWiki quickstart.
- **OSS Launch Hardening**:
  - Production startup security guards failing fast on default/weak JWT and pairing secrets, insecure HTTPS cookies, and development database passwords.
  - Global HTTP security headers middleware (`CSP`, `HSTS`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).
  - Sliding-window rate limiting on `/api/v1/auth/login`, `/api/v1/auth/refresh`, and `/api/v1/auth/pair*` with opt-in `ZEROERP_TRUST_PROXY`.
  - Idempotent production workspace bootstrap CLI (`bun run db:bootstrap` / `zeroerp bootstrap`).
  - Hardened non-root `Dockerfile` with frozen lockfile and `HEALTHCHECK`, plus `docker-compose.prod.yml` with one-shot migration init container and optional Caddy HTTPS profile.
  - Multi-arch GHCR release workflow (`.github/workflows/release.yml`), security scanning workflow (CodeQL, Trivy, Gitleaks, `bun audit`), and `.github/dependabot.yml`.
  - Community governance documentation (`SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, issue/PR templates, and `docs/runbooks/self-hosting.md`).

## [0.1.0] - 2026-12-13

### Added
- **Core ERP & Ledger**: PostgreSQL 19 enforced double-entry accounting ledger with strict RLS, least-privilege DB roles, integer minor-unit math, fiscal periods, multi-currency FX, invoicing, expenses, settlements, and bank reconciliation.
- **Localization Packs**:
  - `pack.th` — Thai statutory accounting, VAT (PP30), WHT (PND3/53/50 Tawi), Bank of Thailand FX integration, and Typst-rendered statutory PDFs.
  - `pack.global` — Multi-currency international accounting pack with OFX / ISO 20022 `camt.053` bank statement parsers and Stripe / Wise connectors.
- **Extensibility & Modules**: `@zeroerp/module-sdk` with scoped `ops.module_records`, RBAC routes, Tier-1 declarative UI, MCP tools, CLI commands, and opt-in Tier-2 sandboxed module host.
- **E-Invoicing**: ETDA PDF/A-3 embedded XML and UBL / PEPPOL e-invoicing pipelines.
- **Clients & AI Interfaces**: SvelteKit 5 static SPA (`apps/app`), Capacitor 9 native mobile (`apps/mobile`) with clean-room Apache 2.0 OTA (`@zeroerp/ota`), CLI (`apps/cli`), and read+draft-only Streamable HTTP & stdio MCP server (`@zeroerp/mcp`).
