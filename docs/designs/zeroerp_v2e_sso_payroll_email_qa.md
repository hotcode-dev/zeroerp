# ZeroERP Phase 2E Design Specification: Optional Email Delivery, OIDC SSO, Thai Payroll (`ext.payroll`) & v0.2.0 Playwright E2E/Visual QA

*   **Author:** ZeroERP Engineering
*   **Status:** Hardened (Post-EGM Review — Ready for Implementation)
*   **Date:** 2026-12-13
*   **Baseline:** [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) (Phase 1A/1B) + [zeroerp_v2_operational_close.md](./zeroerp_v2_operational_close.md) (Phase 2.0–2.3) + [zeroerp_v2a_global_launch_and_plugins.md](./zeroerp_v2a_global_launch_and_plugins.md) (Phase 2A) + [zeroerp_v2b_native_mobile_and_ota.md](./zeroerp_v2b_native_mobile_and_ota.md) (Phase 2B) + [zeroerp_v2c_einvoicing_and_tier2_plugins.md](./zeroerp_v2c_einvoicing_and_tier2_plugins.md) (Phase 2C) + [zeroerp_v2d_rbac_and_employee_portal.md](./zeroerp_v2d_rbac_and_employee_portal.md) (Phase 2D)

---

## Overview

Phase 2D delivered granular multi-role RBAC, per-entity role scoping, copyable invite/reset links, the isolated Employee Portal shell (`/portal`), and the first-party `ext.people` and `ext.reimbursements` modules.

Before tagging **`v0.2.0`** (and prior to out-of-tree commercial cloud work), **Phase 2E** completes four self-hosted OSS follow-ups deferred from Phase 2D across four sequential milestones:

> **Terminology Note:** In this specification, **`SSO`** refers exclusively to **Single Sign-On** (authentication via OAuth 2.0 / OIDC). **`SSF`** refers to the **Thai Social Security Fund (สปส. / Social Security Office Section 33)** in payroll prose, while preserving existing API/record field names (`ssoEmployee`, `sso-110`) in backticks.

1.  **Milestone 2E.1 — Optional `EmailDeliveryPort` (Zero-Config Fallback + Resend / SMTP Adapters):**
    *   Adds an `EmailDeliveryPort` contract (`packages/contracts/src/ports.ts`) with three adapters in `packages/runtime/src/email.service.ts`: `NoopEmailAdapter` (default, zero-config — invite/reset links remain admin-copyable), `ResendEmailAdapter` (zero-dependency `fetch` against Resend HTTP API), and `SmtpEmailAdapter` (`nodemailer` SMTP/STARTTLS).
    *   Wires `emailDelivery` into `apps/api/src/routes/users.ts` (`POST /api/v1/users/invites`, `POST /api/v1/users/:id/reset-password`, `POST /api/v1/users/email-test`) so invites and password-reset links are emailed when configured, while always returning the copyable URL and never failing link creation on transient transport errors (reporting `deliveryStatus: "sent" | "skipped" | "failed"`).
2.  **Milestone 2E.2 — Built-In OIDC SSO Providers (`auth.google`, `auth.microsoft`, `auth.oidc`) & `sys.user_identities`:**
    *   Adds forward-only migration `0010_phase2e_sso_identities.sql` creating `sys.user_identities`, `sys.org_sso_providers`, `sys.sso_auth_states`, and `sys.sso_exchange_codes` (all with `ENABLE/FORCE ROW LEVEL SECURITY` and least-privilege `GRANT`s), making `sys.users.password_hash` nullable for SSO-only accounts, and adding `SECURITY DEFINER` pre-auth resolvers.
    *   Ships opt-in OIDC providers (`auth.google` for Google Workspace, `auth.microsoft` for Microsoft Entra ID, and generic `auth.oidc`) in `apps/api/src/services/sso.service.ts` using `jose` with PKCE (`S256`), `HttpOnly`-cookie-bound CSRF state, nonce verification, provider-specific email verification, and single-use mobile exchange codes. (SAML 2.0 execution is deferred to post-`v0.2.0`; the schema retains `protocol IN ('oidc', 'saml')` for forward compatibility.)
    *   Updates `/login`, `/invite/[token]`, **Settings → Security / SSO** in `apps/app`, and Capacitor deep-link callback handling in `apps/app/src/lib/platform/bridge.ts` + `apps/mobile`.
3.  **Milestone 2E.3 — Built-In `ext.payroll` Module (`requires: { "ext.people": "^0.1.0" }`):**
    *   Ships `packages/core/src/modules/payroll-module.ts` (`id: "ext.payroll"`, `kind: "feature"`, `builtin: false`) managing employee compensation profiles, monthly payroll runs, **Thai SSF (สปส. Section 33)** deductions, and **Thai PND.1 (ภ.ง.ด.1)** progressive personal income tax (PIT) withholding using `Decimal.js` and year-versioned tax tables (`THAI_PAYROLL_TAX_TABLES[taxYear]`).
    *   Adds `core.journal` posting support to `PostingOrchestrator.approveAndPostDraft`, extends `ModuleRouteContext` with `pdfRenderer` and `config`, extends `Tier1RowActionSchema` with `GET` file download support, exports **RD Prep PND.1** pipe-delimited `.txt` + **สปส. 1-10** CSV, and provides an Employee Portal **"My Payslips"** (`surface: "employee"`) screen with Typst PDF payslip download.
4.  **Milestone 2E.4 — Playwright E2E & ZeroVisual QA Pass for `v0.2.0`:**
    *   Adds a deterministic Playwright E2E suite (`apps/app/e2e/`) running against an ephemeral `apps/api` + PostgreSQL instance covering Phase 2D & 2E critical user journeys across desktop (`1440×900`) and mobile (`390×844`) viewports, gated in CI by functional assertions, `@axe-core/playwright` (zero critical/serious WCAG 2.1 AA violations), and zero `console.error` / `pageerror` events.
    *   Integrates **`zerovisual`** ([hotcode-dev/zerovisual](https://github.com/hotcode-dev/zerovisual)) alongside Linux-baselined Playwright `toHaveScreenshot()` for pre-release visual QA and CI failure triage (`zerovisual design-qa` objective render checks + `zerovisual regression` `.webp` diffs and scoped Accessibility Object Model snapshots in `./test-results/`).

---

## The Problem

1.  **Manual link copy-paste friction on teams > 5 users:** Self-hosted admins who already have SMTP or Resend configured still have to copy invite and password-reset URLs out of Settings and paste them into chat/email.
2.  **Password-only authentication blocks SME adoption:** Companies standardized on Google Workspace or Microsoft 365 expect "Sign in with Google / Microsoft" (or generic OIDC) rather than managing separate ZeroERP passwords.
3.  **No native payroll bridge from `ext.people` to the ledger:** `ext.people` stores employee profiles and payout accounts, and `@zeroerp/pack-th` handles vendor withholding tax (WHT: PND.3, PND.53, PND.54), but Thai SMEs still calculate monthly salaries, SSF (สปส.), and PND.1 employee withholding in external spreadsheets and manually key monthly payroll journals.
4.  **No browser-level E2E or visual regression coverage for Phase 2D/2E UI:** Existing `bun run test:app` tests run headless unit/state tests, leaving real browser routing, SvelteKit hydration, multipart file uploads, and responsive Employee Portal layouts unverified before `v0.2.0`.

---

## Goals

### Milestone 2E.1 — Optional `EmailDeliveryPort`
*   **G2E.1.1 (Contract & Adapters):** Define `EmailMessage`, `EmailDeliveryResult`, and `EmailDeliveryPort` (`send(message: EmailMessage)`) in `packages/contracts/src/ports.ts`. Implement `NoopEmailAdapter`, `ResendEmailAdapter`, and `SmtpEmailAdapter` (`nodemailer`) in `packages/runtime/src/email.service.ts` and bilingual (EN/TH) HTML/text templates in `packages/runtime/src/email-templates.ts`, selected via `ZEROERP_EMAIL_PROVIDER=none|resend|smtp` (default `none`).
*   **G2E.1.2 (Non-Blocking Invite & Reset Delivery):** Wire `emailDelivery` into `apps/api/src/routes/users.ts` (`POST /api/v1/users/invites`, `POST /api/v1/users/:id/reset-password`). Dispatch a bilingual (EN/TH) HTML and plain-text email containing the one-time link and expiry TTL. Always return `{ invite, inviteUrl, token, deliveryStatus, deliveryError? }` (for invites) or `{ invite, resetUrl, token, deliveryStatus, deliveryError? }` (for resets) so link creation never fails if the mail provider is down.
*   **G2E.1.3 (Admin Test Email):** Add rate-limited `POST /api/v1/users/email-test` (`users:manage`, org-wide) so admins can verify SMTP/Resend configuration from Settings.

### Milestone 2E.2 — Built-In OIDC SSO Providers & `sys.user_identities`
*   **G2E.2.1 (Forward-Only Migration `0010_phase2e_sso_identities.sql`):**
    *   `ALTER TABLE sys.users ALTER COLUMN password_hash DROP NOT NULL;`
    *   Create `sys.org_sso_providers`, `sys.user_identities` (scoped by `org_id` and `org_sso_provider_id` to prevent cross-tenant collisions), `sys.sso_auth_states` (10-minute TTL, browser-cookie-bound PKCE/nonce state), and `sys.sso_exchange_codes` (60-second single-use mobile exchange codes).
    *   Apply `ENABLE/FORCE ROW LEVEL SECURITY` and `zeroerp_app`-only least-privilege `GRANT`s across all four tables (zero privileges for `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`, `zeroerp_ledger_writer`).
    *   Add six `SECURITY DEFINER` pre-auth resolvers (`SET search_path = pg_catalog, sys`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO zeroerp_app`): `sys.list_public_sso_providers`, `sys.resolve_sso_provider`, `sys.resolve_user_identity`, `sys.link_user_identity`, `sys.consume_sso_auth_state`, and `sys.consume_sso_exchange_code`.
*   **G2E.2.2 (OIDC Provider Service & Secret Encryption):**
    *   Create `packages/runtime/src/secrets-crypto.ts` (AES-256-GCM envelope keyed by `ZEROERP_SECRETS_KEY`) to encrypt OIDC client secrets at rest in `sys.org_sso_providers.secrets_encrypted`.
    *   Implement `SsoService` in `apps/api/src/services/sso.service.ts` using `jose` (already installed in `apps/api`) with Authorization Code + PKCE (`S256`), JWKS ID-token signature/nonce/aud/iss/exp verification, and preconfigured OIDC discovery presets `auth.google` (`accounts.google.com`) and `auth.microsoft` (`login.microsoftonline.com/{tenantId}/v2.0`) plus generic `auth.oidc`.
*   **G2E.2.3 (Safe Account Linking, JIT Guardrails & Session Issuance):**
    *   Enforce provider-specific email verification (Google `email_verified === true` + `hd` claim check; Entra ID pinned `tid` tenant match; reject public consumer domains such as `gmail.com`/`outlook.com` in `allowed_domains`).
    *   Never auto-link to an existing password account unless either (a) the verified email domain matches `allowed_domains`, (b) the user completes an invite-linked SSO flow (matching `invite.email_normalized`), or (c) the user initiates an authenticated "Link SSO Account" action from profile settings.
    *   Reuse `AuthService.createSessionForUser` (strictly scoped to the SSO provider's `org_id`) and update `AuthService.login` to return `401 INVALID_CREDENTIALS` when `password_hash IS NULL`.
    *   Use a 60-second single-use opaque `exchangeCode` for mobile deep-link callbacks (`zeroerp://auth/callback?exchangeCode=...`), redeemed via `POST /api/v1/auth/sso/exchange`.
*   **G2E.2.4 (Frontend Login, Settings & Mobile UI):**
    *   `/login` fetches enabled SSO providers (`GET /api/v1/auth/sso/providers`, auto-resolving single-org instances or accepting `?orgSlug=`), rendering configured SSO buttons alongside the password form.
    *   `/invite/[token]` offers SSO acceptance via `POST` initiation (keeping `inviteToken` out of `GET` query strings).
    *   **Settings → Security / SSO** lets org-wide `users:manage` admins configure `auth.google`, `auth.microsoft`, and `auth.oidc` providers, allowed domains, and JIT defaults (enforcing Phase 2D's privilege-escalation guard on `default_role_id`).
    *   `apps/app/src/lib/platform/bridge.ts` and `apps/mobile` handle `zeroerp://auth/callback?exchangeCode=...` via `@capacitor/browser` + `@capacitor/app` `appUrlOpen`.

### Milestone 2E.3 — Built-In `ext.payroll` Module (Thai SSF/สปส. & PND.1)
*   **G2E.3.1 (Module Contract, Dependency Boundaries & Permissions):**
    *   Move `isValidThaiTaxId` (Mod-11) to `packages/contracts/src/primitives.ts` (re-exported by `@zeroerp/pack-th`) so `packages/core` never imports `@zeroerp/pack-th` (preserving `.dependency-cruiser.cjs` `core-no-ledger-or-layer3`).
    *   Implement `packages/core/src/modules/payroll-module.ts` (`id: "ext.payroll"`, `kind: "feature"`, `builtin: false`, `requires: { "ext.people": "^0.1.0" }`) with permissions `ext.payroll:read:own`, `ext.payroll:read:all`, `ext.payroll:manage:all`, `ext.payroll:approve:all` and default role grants (`employee: ["ext.payroll:read:own"]`, `accountant: ["ext.payroll:read:all", "ext.payroll:manage:all"]`, `admin: ["ext.payroll:read:all", "ext.payroll:manage:all", "ext.payroll:approve:all"]`).
*   **G2E.3.2 (Compensation Profiles & Pure `Decimal.js` Statutory Calculator):**
    *   Store `payroll_compensation` (`uniqueKey: userId`) and `payroll_run` (`uniqueKey: periodMonth`) in `ops.module_records`.
    *   Compute Thai SSF (Section 33) and Thai PND.1 (Section 40(1) annualized progressive PIT with marginal bonus delta) in `packages/core/src/modules/thai-payroll-calc.ts` using 100% `Decimal.js` (`ROUND_HALF_UP`) and year-versioned statutory tables (`THAI_PAYROLL_TAX_TABLES[taxYear]`). Non-Thai entities (`entity.countryCode !== "TH"`) compute gross-to-net with zero Thai statutory deductions.
*   **G2E.3.3 (Payroll Run Lifecycle, `core.journal` Posting, Exports & Employee Portal Payslips):**
    *   Support `draft` → `calculated` → `staged` run transitions (with reopen back to `draft` if the linked `core.journal` draft is rejected in Drafts Inbox, incrementing `revision` for idempotent re-staging).
    *   Add unused Thai COA payroll accounts (`5240`, `5245`, `5246`, `2160`, `2165`, `2166`) to `packages/pack-th/src/coa.ts`, validate account existence on entity before staging, and implement `core.journal` posting in `PostingOrchestrator.approveAndPostDraft`.
    *   Extend `ModuleRouteContext` (`pdfRenderer`, `config`) and `Tier1RowActionSchema` (`GET` download actions) to serve RD Prep PND.1 `.txt`, สปส. 1-10 CSV, and Employee Portal **My Payslips** Typst PDF downloads (`GET /my-payslips/:runId/pdf`, strictly scoped to `ctx.principal.userId`).
    *   Expose read-only MCP tools (`list_payroll_runs`, `get_payroll_summary`) returning aggregate run totals only (zero individual salaries or national IDs).

### Milestone 2E.4 — Playwright E2E & ZeroVisual QA Pass (`v0.2.0` Release Gate)
*   **G2E.4.1 (Playwright Harness & CI Gate):** Add `playwright.config.ts`, `apps/app/e2e/`, and `.github/workflows/e2e.yml` running against an ephemeral migrated PostgreSQL + `apps/api` + built `apps/app` SPA (`bun run test:e2e`). Functional E2E assertions, `@axe-core/playwright` (zero critical/serious WCAG 2.1 AA violations), and zero `console.error`/`pageerror` events are blocking CI gates.
*   **G2E.4.2 (End-to-End Browser Specs):** Cover Role Builder, `/invite/[token]`, `/portal` isolation & dual-mode switcher, `ext.people` My Profile, `ext.reimbursements` receipt upload + approval queue, mock OIDC SSO login, and `ext.payroll` run calculation + journal staging + employee payslip view across desktop (`1440×900`) and mobile (`390×844`).
*   **G2E.4.3 (ZeroVisual Pre-Release & Regression Triage):** Add `scripts/run-zerovisual-qa.ts` (`bun run qa:visual`) using Playwright `storageState` auth cookies and seeded route URLs to run `zerovisual design-qa --json` (checking `LAYOUT_OVERFLOW`, `COLUMN_OVERFLOW`, `TEXT_OCCLUSION`, `CLIPPED_OVERFLOW`, `TAP_TARGET >= 44×44px`, `CONTRAST`, `FOCUS_VISIBLE`, and `DESIGN_SYSTEM_DRIFT`) and `zerovisual regression --input ./test-results --json` on Playwright `toHaveScreenshot()` mismatches (Linux Docker baselines), uploading `.webp` diff/crop tiles and scoped Accessibility Object Model (AOM) triage reports as CI artifacts.

---

## Non-Goals

*   **SAML 2.0 Execution in `v0.2.0`:** Deferred to a post-`v0.2.0` enterprise milestone to avoid introducing XML-DSig / XML Signature Wrapping (XSW) attack surface before `v0.2.0`. Google Workspace, Microsoft Entra ID, Okta, Keycloak, and Authentik all support OIDC natively. `sys.org_sso_providers.protocol` retains `CHECK (protocol IN ('oidc', 'saml'))` so no schema migration is required later.
*   **Managed Multi-Tenant SaaS Email / Shared Sender Reputation:** Self-hosters bring their own SMTP or Resend API key; ZeroERP does not operate a mail relay.
*   **Automated Bank Disbursement Files (K-Cash / SCB Business Net Bulk Transfer) or Direct RD/SSO e-Filing API Push (Host-to-Host / H2H):** Phase 2E exports standard RD Prep `.txt` and สปส. 1-10 CSV files for manual upload.
*   **Leave Management, Time Attendance, Shift Scheduling, or Non-Thai Payroll Tax Engines:** `ext.payroll` focuses on salaried monthly payroll + Thai SSF/PND.1 (and gross-to-net without statutory deductions for non-Thai entities).
*   **SCIM 2.0 Automated Directory Deprovisioning:** Deferred; admins deactivate departed users via `PATCH /api/v1/users/:id/status`, which immediately revokes all active sessions (including SSO sessions) and blocks JIT reactivation.

---

## Critical User Journeys (CUJs)

### CUJ 1: Admin Invites an Employee with Auto-Emailed Link
*   **Given:** The self-hosted instance has `ZEROERP_EMAIL_PROVIDER=resend`, `ZEROERP_RESEND_API_KEY`, and `ZEROERP_EMAIL_FROM` configured.
*   **When:** An admin invites `alice@acme.co` in **Settings → Team & Roles**.
*   **Then:** `POST /api/v1/users/invites` creates the hashed invite token, sends a bilingual invite email containing `/invite/<token>`, and returns `201` with `{ invite, inviteUrl, token, deliveryStatus: "sent" }`. If Resend times out (8s) or returns an error, the invite is still created (`201`) and returns `{ ..., deliveryStatus: "failed", deliveryError: "EMAIL_PROVIDER_ERROR" }` with the copy-link button highlighted in the UI.

### CUJ 2: Employee Signs In via Google Workspace / Microsoft Entra OIDC SSO
*   **Given:** `Acme TH` enabled `auth.google` with `allowed_domains: ["acme.co"]` and invited `alice@acme.co`.
*   **When:** Alice clicks **Continue with Google** on `/login` (or accepts via SSO on `/invite/<token>`).
*   **Then:** ZeroERP generates 32-byte `state`, PKCE `S256` challenge, `nonce`, and an `HttpOnly; Secure; SameSite=Lax` browser nonce cookie, persists `sys.sso_auth_states`, and redirects to Google. On `GET /api/v1/auth/sso/auth.google/callback`, ZeroERP atomically consumes state, verifies the browser cookie + Google JWKS ID token signature + `nonce` + `email_verified === true` + `hd === "acme.co"`, links `sys.user_identities`, issues an org-scoped `web_cookie` session via `AuthService.createSessionForUser` (or 60-second `exchangeCode` for mobile), and redirects Alice directly to `/portal`.

### CUJ 3: Accountant Runs Monthly Thai Payroll & Employee Views Payslip
*   **Given:** `ext.people` and `ext.payroll` are enabled on `Acme TH Co., Ltd.` (`countryCode = "TH"`). Alice has a monthly salary of `฿45,000.00` (SSF Section 33 enrolled, standard personal allowance `฿60,000.00`, no PVD or bonus).
*   **When:** Carol creates and calculates the `2026-12` payroll run and clicks **Approve & Stage Journal**.
*   **Then:** `ext.payroll` computes Alice's deductions using `THAI_PAYROLL_TAX_TABLES[2026]`:
    *   **SSF (Section 33):** `clamp(45,000, 1,650, 15,000) × 5%` = **`฿750.00`** employee + **`฿750.00`** employer (`annualSsf = ฿9,000.00`).
    *   **PND.1 WHT (Section 40(1)):** `annualGross = 540,000.00`; `expenseDeduction = min(270,000, 100,000) = 100,000.00`; `totalAllowances = 60,000 + 9,000 = 69,000.00`; `netTaxableAnnual = 371,000.00`; `annualTax = (150,000 × 0%) + (150,000 × 5%) + (71,000 × 10%) = 14,600.00`; `monthlyPnd1Wht = 14,600 / 12` = **`฿1,216.67`**.
    *   **Net Pay:** `45,000.00 - 750.00 - 1,216.67` = **`฿43,033.33`**.
    *   `ext.payroll` stages a balanced `core.journal` draft (`DR 5240: 45,000.00`, `DR 5245: 750.00`, `CR 2155: 1,216.67`, `CR 2160: 1,500.00`, `CR 2165: 43,033.33`; `totalDR 45,750.00 = totalCR 45,750.00`), Carol approves & posts it via `PostingOrchestrator`, exports RD Prep PND.1 `.txt` and สปส. 1-10 CSV, and Alice views/downloads her `2026-12` PDF payslip in `/portal` → **My Payslips**.

### CUJ 4: Pre-Release Playwright E2E & ZeroVisual QA Gate
*   **Given:** A candidate commit for `v0.2.0`.
*   **When:** `bun run test:e2e` and `bun run qa:visual` execute against an ephemeral PostgreSQL + API + built SPA.
*   **Then:** Every Phase 2D & 2E browser flow passes end-to-end on desktop and mobile viewports with zero console/page errors, zero serious/critical axe-core WCAG 2.1 AA violations, zero blocking `zerovisual design-qa` violations, and matching Linux `toHaveScreenshot()` baselines (with `zerovisual regression` `.webp` + AOM triage artifacts uploaded on any CI visual diff).

---

## Architecture & Technical Design

### 1. Milestone 2E.1 — Optional `EmailDeliveryPort`

**Contract (`packages/contracts/src/ports.ts`):**
```ts
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface EmailDeliveryResult {
  readonly status: "sent" | "skipped" | "failed";
  readonly messageId?: string;
  readonly error?: string; // Sanitized error code/message; never exposes credentials or internal hosts
}

export interface EmailDeliveryPort {
  readonly provider: "none" | "resend" | "smtp";
  send(message: EmailMessage): Promise<EmailDeliveryResult>;
}
```

*   **Adapters (`packages/runtime/src/email.service.ts`):**
    *   `NoopEmailAdapter`: returns `{ status: "skipped" }`.
    *   `ResendEmailAdapter`: calls `POST https://api.resend.com/emails` with `AbortSignal.timeout(8_000)`.
    *   `SmtpEmailAdapter`: uses `nodemailer` (`^6.9.16`, added to `packages/runtime/package.json`) with `connectionTimeout: 8_000`, `socketTimeout: 8_000`, UTF-8 MIME support for Thai text, and STARTTLS/TLS based on `ZEROERP_SMTP_SECURE`.
    *   **Header Injection Defense:** Strip all `\r` and `\n` characters from `to`, `subject`, and `ZEROERP_EMAIL_FROM` before sending; reject invalid email addresses with `{ status: "failed", error: "INVALID_RECIPIENT" }`.
    *   **Fail-Fast Env Validation:** `createEmailDeliveryFromEnv()` throws at API boot if `ZEROERP_EMAIL_PROVIDER=resend` without `ZEROERP_RESEND_API_KEY`/`ZEROERP_EMAIL_FROM`, or `smtp` without `ZEROERP_SMTP_HOST`/`ZEROERP_EMAIL_FROM`.
*   **Templates (`packages/runtime/src/email-templates.ts`):** Pure functions `renderInviteEmail({ orgName, displayName, inviteUrl, expiresHours, locale })` and `renderPasswordResetEmail({ orgName, displayName, resetUrl, expiresHours, locale })` with HTML-entity escaping on all dynamic strings. Locale resolves from request body `locale` (`"en" | "th"`) → org default → `"en"`.
*   **Route Wiring (`apps/api/src/routes/users.ts`):**
    *   `POST /api/v1/users/invites`: after `UserRoleService.createInvite`, calls `emailDelivery.send(...)` inside `try/catch` and returns `201 { invite, inviteUrl, token, deliveryStatus, deliveryError? }`.
    *   `POST /api/v1/users/:id/reset-password`: after `UserRoleService.createPasswordResetInvite`, calls `emailDelivery.send(...)` and returns `201 { invite, resetUrl, token, deliveryStatus, deliveryError? }`.
    *   `POST /api/v1/users/email-test` (`users:manage`, org-wide, rate-limited 5 req/15 min per user): accepts optional `{ to?: string }` (defaults to authenticated caller's email), sends a bilingual test message, and returns `200 { provider, status, messageId?, error? }`.

---

### 2. Milestone 2E.2 — Built-In OIDC SSO Providers & `sys.user_identities`

#### 2.1 Forward-Only Database Migration (`packages/db/migrations/0010_phase2e_sso_identities.sql`)

```sql
-- 1. Allow SSO-only users without a local password
ALTER TABLE sys.users
  ALTER COLUMN password_hash DROP NOT NULL;

-- 2. Per-org SSO provider configurations (OIDC shipped in v0.2.0; 'saml' reserved for post-v0.2.0)
CREATE TABLE sys.org_sso_providers (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL REFERENCES sys.orgs(id),
  provider_id       TEXT NOT NULL CHECK (provider_id IN ('auth.google', 'auth.microsoft', 'auth.oidc', 'auth.saml')),
  protocol          TEXT NOT NULL CHECK (protocol IN ('oidc', 'saml')),
  display_name      TEXT NOT NULL,
  enabled           BOOLEAN NOT NULL DEFAULT false,
  config_jsonb      JSONB NOT NULL DEFAULT '{}'::jsonb,
  secrets_encrypted TEXT NULL,
  allowed_domains   TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  jit_provisioning  BOOLEAN NOT NULL DEFAULT false,
  default_role_id   UUID NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, provider_id),
  FOREIGN KEY (org_id, default_role_id) REFERENCES sys.roles (org_id, id) ON DELETE SET NULL (default_role_id),
  CHECK (NOT jit_provisioning OR default_role_id IS NOT NULL)
);

-- 3. External SSO identities scoped to an org's configured provider (prevents cross-tenant subject collisions)
CREATE TABLE sys.user_identities (
  id                  UUID PRIMARY KEY,
  org_id              UUID NOT NULL REFERENCES sys.orgs(id),
  org_sso_provider_id UUID NOT NULL REFERENCES sys.org_sso_providers(id) ON DELETE CASCADE,
  user_id             UUID NOT NULL REFERENCES sys.users(id) ON DELETE CASCADE,
  provider_id         TEXT NOT NULL,
  provider_subject    TEXT NOT NULL,
  email               TEXT NOT NULL,
  email_verified      BOOLEAN NOT NULL DEFAULT false,
  profile_jsonb       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_sso_provider_id, provider_subject)
);

CREATE INDEX idx_sys_user_identities_user_id ON sys.user_identities (user_id);
CREATE INDEX idx_sys_user_identities_org_id ON sys.user_identities (org_id);

-- 4. Short-lived PKCE / CSRF browser-bound auth state (10-minute TTL)
CREATE TABLE sys.sso_auth_states (
  state_hash         TEXT PRIMARY KEY,
  org_id             UUID NOT NULL REFERENCES sys.orgs(id),
  provider_id        TEXT NOT NULL,
  code_verifier      TEXT NOT NULL,
  nonce              TEXT NOT NULL,
  browser_nonce_hash TEXT NOT NULL,
  auth_surface       TEXT NOT NULL CHECK (auth_surface IN ('web_cookie', 'jwt_bearer')),
  link_user_id       UUID NULL REFERENCES sys.users(id) ON DELETE CASCADE,
  invite_token_hash  TEXT NULL,
  redirect_to        TEXT NOT NULL DEFAULT '/',
  expires_at         TIMESTAMPTZ NOT NULL,
  consumed_at        TIMESTAMPTZ NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sys_sso_auth_states_expires_at ON sys.sso_auth_states (expires_at);

-- 5. Single-use 60-second mobile deep-link exchange codes
CREATE TABLE sys.sso_exchange_codes (
  code_hash   TEXT PRIMARY KEY,
  org_id      UUID NOT NULL REFERENCES sys.orgs(id),
  user_id     UUID NOT NULL REFERENCES sys.users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sys_sso_exchange_codes_expires_at ON sys.sso_exchange_codes (expires_at);
```

*   **PostgreSQL Minimum Version:** Uses PostgreSQL 15+ column-scoped `ON DELETE SET NULL (default_role_id)` (matching ZeroERP's PG 16 runtime). `updated_at` on `sys.org_sso_providers` is updated in application SQL (`SET updated_at = now()`).
*   **RLS & Least-Privilege `GRANT`s:** All four tables (`sys.org_sso_providers`, `sys.user_identities`, `sys.sso_auth_states`, `sys.sso_exchange_codes`) receive `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` with `USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid) WITH CHECK (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)`. Explicit `SELECT, INSERT, UPDATE, DELETE` `GRANT`s to `zeroerp_app` only; **zero privileges** for `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`, `zeroerp_ledger_writer`.
*   **Pre-Auth `SECURITY DEFINER` Resolvers (all defined with `SET search_path = pg_catalog, sys`, `REVOKE ALL ON FUNCTION ... FROM PUBLIC`, `GRANT EXECUTE ... TO zeroerp_app`):**
    1.  `sys.list_public_sso_providers(p_org_slug TEXT DEFAULT NULL)` → returns `(org_id UUID, org_slug TEXT, provider_id TEXT, protocol TEXT, display_name TEXT)` for enabled providers. When `p_org_slug IS NULL`, returns rows **only** if `COUNT(*) = 1` in `sys.orgs` (single-org self-hosted default); returns empty set on multi-org instances to avoid leaking tenant lists.
    2.  `sys.resolve_sso_provider(p_org_id UUID, p_provider_id TEXT)` → returns enabled provider row (`id`, `org_id`, `provider_id`, `protocol`, `config_jsonb`, `secrets_encrypted`, `allowed_domains`, `jit_provisioning`, `default_role_id`).
    3.  `sys.resolve_user_identity(p_org_sso_provider_id UUID, p_provider_subject TEXT)` → returns `(identity_id UUID, user_id UUID, org_id UUID, is_active BOOLEAN)` strictly scoped to `p_org_sso_provider_id` (never returns cross-org memberships).
    4.  `sys.link_user_identity(p_id UUID, p_org_id UUID, p_org_sso_provider_id UUID, p_user_id UUID, p_provider_id TEXT, p_provider_subject TEXT, p_email TEXT, p_email_verified BOOLEAN, p_profile_jsonb JSONB)` → inserts or updates `last_login_at` atomically.
    5.  `sys.consume_sso_auth_state(p_state_hash TEXT)` → atomically executes `UPDATE sys.sso_auth_states SET consumed_at = now() WHERE state_hash = p_state_hash AND consumed_at IS NULL AND expires_at > now() RETURNING *`.
    6.  `sys.consume_sso_exchange_code(p_code_hash TEXT)` → atomically executes `UPDATE sys.sso_exchange_codes SET consumed_at = now() WHERE code_hash = p_code_hash AND consumed_at IS NULL AND expires_at > now() RETURNING org_id, user_id`.

#### 2.2 Secret Encryption, OIDC Service & API Routes

*   **Secret Encryption (`packages/runtime/src/secrets-crypto.ts`):** New AES-256-GCM helper (`encryptSecret(plaintext, keyHex)`, `decryptSecret(ciphertext, keyHex)`) using Node/Bun `crypto` with random 12-byte IV and 16-byte auth tag encoded as `v1:<ivHex>:<tagHex>:<ctHex>`, keyed by 32-byte hex `ZEROERP_SECRETS_KEY`. If `ZEROERP_SECRETS_KEY` is unset, `PUT /api/v1/sso/providers/:providerId` returns `503 { error: { code: "SECRETS_KEY_NOT_CONFIGURED" } }` rather than crashing or storing plaintext.
*   **Provider `config_jsonb` Schemas (`apps/api/src/services/sso.service.ts`):**
    *   `auth.google`: `{ clientId: string }` (discovery fixed to `https://accounts.google.com/.well-known/openid-configuration`; verifies `email_verified === true` and `hd` claim matches `allowed_domains` when configured).
    *   `auth.microsoft`: `{ clientId: string, tenantId: string }` (must be a specific Entra tenant UUID or verified domain — rejects `"common"`/`"consumers"`; verifies `tid === config.tenantId` and `email`/`preferred_username`).
    *   `auth.oidc`: `{ clientId: string, issuerUrl: string, scopes?: string[] }` (HTTPS issuer URL, `email_verified === true`).
    *   `secrets_encrypted`: encrypted JSON `{ clientSecret: string }`. `GET /api/v1/sso/providers` never returns secrets; it returns `hasSecret: boolean`.
    *   Public consumer domains (`gmail.com`, `googlemail.com`, `outlook.com`, `hotmail.com`, `live.com`, `yahoo.com`, `icloud.com`) are rejected in `allowed_domains` validation.
*   **Public Pre-Auth Routes (`apps/api/src/routes/sso.ts`, mounted at `/api/v1/auth/sso/*` with dedicated `authRateLimitMiddleware` buckets in `apps/api/src/middleware/security.ts`):**
    *   `GET /api/v1/auth/sso/providers?orgSlug=` — returns `{ providers: [{ orgId, orgSlug, providerId, protocol, displayName }] }`.
    *   `GET /api/v1/auth/sso/:providerId/start?orgSlug=&surface=web_cookie|jwt_bearer&redirectTo=` — validates `redirectTo` (must start with `/` and not `//`, no protocol/backslash), sets `HttpOnly; Secure; SameSite=Lax` cookie `zeroerp_sso_nonce`, inserts `sys.sso_auth_states` (opportunistically pruning `expires_at < now() - interval '1 hour'`), and redirects `302` to the IdP with `code_challenge` (`S256`), `state`, and `nonce`.
    *   `POST /api/v1/auth/sso/:providerId/invite-start` (`{ inviteToken, surface?, redirectTo? }`) — hashes `inviteToken`, stores `invite_token_hash` in `sys.sso_auth_states` (never exposing bearer tokens in `GET` URLs), sets the browser nonce cookie, and returns `200 { authorizeUrl }` for the browser to navigate to.
    *   `GET /api/v1/auth/sso/:providerId/callback` — atomically consumes `state_hash`, verifies `zeroerp_sso_nonce` cookie in constant time, exchanges code + `code_verifier`, verifies ID token via `jose` JWKS (`aud`, `iss`, `exp`, `nonce`), and resolves the user in strict priority order:
        1.  If `state.link_user_id IS NOT NULL` (authenticated link flow): link identity to `state.link_user_id` and redirect to `/settings?sso=linked`.
        2.  If `sys.resolve_user_identity` finds a linked row: verify `m.is_active = true` (reject deactivated users with `403 USER_DEACTIVATED`), issue session.
        3.  If `state.invite_token_hash IS NOT NULL`: verify invite is unexpired/unused AND `idpEmail.toLowerCase() === invite.email_normalized`; create user (`password_hash = NULL`) + org membership + role assignments, mark invite accepted, link identity, issue session.
        4.  If existing `sys.users` row in `org_id` matches verified `idpEmail` AND email domain is in `allowed_domains` AND `m.is_active = true`: link identity and issue session.
        5.  If `jit_provisioning === true` AND email domain is in `allowed_domains` AND no deactivated membership exists for `idpEmail`: create user (`password_hash = NULL`, `display_name` from IdP `name` or email local-part) + active org membership + org-wide role assignment for `default_role_id` (`entity_id = NULL`), link identity, issue session.
        6.  Otherwise: redirect to `/login?ssoError=account_not_linked` (no silent account creation or unverified takeover).
        *   Session output: for `web_cookie`, calls `AuthService.createSessionForUser(userId, orgId, "web_cookie")` and redirects to `state.redirect_to` (or `/portal` for portal-only users); for `jwt_bearer`, inserts a 60-second `sys.sso_exchange_codes` row and redirects to `zeroerp://auth/callback?exchangeCode=<rawCode>`.
    *   `POST /api/v1/auth/sso/exchange` (`{ exchangeCode: string }`) — atomically consumes `sys.sso_exchange_codes`, calls `AuthService.createSessionForUser(userId, orgId, "jwt_bearer")`, and returns the standard `200 { accessToken, refreshToken, expiresIn, user }` payload (or `401 INVALID_EXCHANGE_CODE`).
*   **Authenticated Account-Linking & Admin Routes (`apps/api/src/routes/sso.ts`, inheriting `csrfOriginGuard`):**
    *   `GET /api/v1/sso/identities` (authenticated self): lists caller's linked SSO identities.
    *   `POST /api/v1/sso/:providerId/link/start` (authenticated self): starts an OIDC flow with `link_user_id = principal.userId`, returns `{ authorizeUrl }`.
    *   `DELETE /api/v1/sso/identities/:identityId` (authenticated self): unlinks an identity; returns `409 LAST_AUTH_METHOD` if `password_hash IS NULL` and this is the user's sole linked identity.
    *   `GET /api/v1/sso/providers`, `PUT /api/v1/sso/providers/:providerId`, `DELETE /api/v1/sso/providers/:providerId` (org-wide `users:manage`): manages org SSO config; `PUT` enforces Phase 2D's privilege-escalation guard on `default_role_id` (caller cannot assign `owner` or any permission the caller does not hold).
*   **Mobile Deep-Link Integration:** `apps/app/src/lib/platform/bridge.ts` opens `authorizeUrl` via `@capacitor/browser` (`Browser.open`) and listens on `@capacitor/app` `appUrlOpen` for `zeroerp://auth/callback?exchangeCode=...`, calling `POST /api/v1/auth/sso/exchange` and storing the returned tokens via the existing mobile auth store (closing the browser sheet and surfacing an inline error banner if cancelled or exchange fails). Register `zeroerp` custom URL scheme in `apps/mobile/capacitor.config.ts` and native platform manifests.

---

### 3. Milestone 2E.3 — Built-In `ext.payroll` Module

#### 3.1 Dependency-Clean Structure & Module-SDK Extensions
*   Move pure Mod-11 `isValidThaiTaxId(id: string): boolean` to `packages/contracts/src/primitives.ts` and re-export it from `packages/pack-th/src/schemas.ts`. `packages/core` imports only `@zeroerp/contracts` and `@zeroerp/module-sdk` (`bun run lint:deps` passes cleanly).
*   Extend `ModuleRouteContext` (`packages/contracts/src/module.ts`) with optional `pdfRenderer?: PdfRendererPort` and `config?: Record<string, unknown>`, expose `pdfRenderer` on `ZeroErpRuntime` (`packages/runtime/src/index.ts`), and pass both in `apps/api/src/app.ts` module route mounting.
*   Extend `Tier1RowActionSchema` (`packages/contracts/src/ui-schema.ts`) to support `method: z.enum(["POST", "PATCH", "GET"])` and `download?: boolean`, and update `Tier1ScreenRenderer.svelte` to trigger authenticated blob downloads when `method === "GET" && download === true`.

#### 3.2 Thai Statutory Calculation Rules (`packages/core/src/modules/thai-payroll-calc.ts`)
All monetary arithmetic uses `Decimal.js` (`ROUND_HALF_UP`, zero native `number` floats). Statutory parameters live in `THAI_PAYROLL_TAX_TABLES[taxYear]` (default `2026`):
*   **Non-Thai Entities:** When `entity.countryCode !== "TH"` (resolved via `ctx.config?.countryCode` or entity lookup), `ssoEmployee`, `ssoEmployer`, and `pnd1Wht` are `0.00`; `netPay = grossPay - pvdEmployee`.
*   **Thai SSF (Section 33):**
    *   If `!comp.ssoEnrolled || comp.ssoSection === "none" || grossPay <= 0`: `ssoEmployee = 0.00`, `ssoEmployer = 0.00`.
    *   Otherwise: `assessableWage = clamp(grossPay, table.ssoFloor, table.ssoCeiling)` (2026 default: `1650.00`–`15000.00`); `ssoEmployee = round(assessableWage × 0.05, 0)` (nearest baht `ROUND_HALF_UP`, max `750.00`); `ssoEmployer = ssoEmployee`.
*   **Provident Fund (PVD):**
    *   `pvdEmployee = round(baseSalary × comp.pvdEmployeeRate, 2)`; `pvdEmployer = round(baseSalary × comp.pvdEmployerRate, 2)`.
    *   Annual PIT allowance cap: `min(pvdEmployee × 12, table.pvdAnnualAllowanceCap, annualRegularGross × 0.15)` (`table.pvdAnnualAllowanceCap = 500000.00`).
*   **Thai PND.1 (Section 40(1) Annualized Method + Marginal Bonus Delta):**
    1.  `monthlyRegularTaxable = baseSalary + allowances + overtime`.
    2.  `annualRegularGross = monthlyRegularTaxable × 12`.
    3.  `expenseDeduction(gross) = min(gross × 0.50, table.maxExpenseDeduction)` (`100000.00`).
    4.  `totalAllowances = personal (60000) + min(ssoEmployee × 12, table.ssoAnnualAllowanceCap) + cappedAnnualPvd + configuredAllowances` (where `table.ssoAnnualAllowanceCap = table.ssoCeiling × table.ssoRate × 12`, i.e., `9000.00` for 2026; statutory caps applied to spouse `60000`, children, parents, life insurance `<= 100000`).
    5.  `annualTax(gross) = applyProgressivePitBrackets(max(0, gross - expenseDeduction(gross) - totalAllowances), table.pitBrackets)` (`0–150k: 0%`, `150k–300k: 5%`, `300k–500k: 10%`, `500k–750k: 15%`, `750k–1M: 20%`, `1M–2M: 25%`, `2M–5M: 30%`, `>5M: 35%`).
    6.  `regularMonthlyWht = annualTax(annualRegularGross) / 12`.
    7.  If `bonus > 0`: `bonusWht = annualTax(annualRegularGross + bonus) - annualTax(annualRegularGross)`; else `0`.
    8.  `pnd1Wht = round(regularMonthlyWht + bonusWht, 2)`.
    9.  `netPay = grossPay - ssoEmployee - pvdEmployee - pnd1Wht` (assert `netPay >= 0`; reject line with `422 NEGATIVE_NET_PAY` otherwise).

#### 3.3 Records, Routes, COA, `core.journal` Posting & Exports
*   **Scoped `ops.module_records` Types:**
    *   `payroll_compensation` (`v1`, `uniqueKey: userId`): `baseSalaryMonthly`, `currency` (`"THB"`), `taxId13` (Mod-11 validated), `ssoEnrolled`, `ssoSection`, `pvdEmployeeRate` (`0`–`0.15`), `pvdEmployerRate` (`0`–`0.15`), `annualAllowances`. Employee display name and bank account are read live from `ext.people` via `ctx.modules.getService("ext.people")` (not duplicated).
    *   `payroll_run` (`v1`, `uniqueKey: periodMonth`): `periodMonth` (`YYYY-MM`), `payDate` (`FiscalDate`), `revision` (starts at `1`), `status` (`"draft" | "calculated" | "staged"`), `draftId`, aggregate totals, and immutable `lines[]` snapshot (SME target ceiling: `<= 200` employees per run).
*   **Routes (`/api/v1/m/ext.payroll/*`):**
    *   `GET /compensation` (`ext.payroll:read:all`), `POST /compensation` & `PATCH /compensation/:id` (`ext.payroll:manage:all`).
    *   `GET /summary`, `GET /runs` (`ext.payroll:read:all`), `POST /runs` (`{ periodMonth, payDate }`, `ext.payroll:manage:all`).
    *   `POST /runs/:id/calculate` (`ext.payroll:manage:all`, allowed when `status` is `"draft"` or `"calculated"`): accepts optional `{ adjustments?: Array<{ userId, allowances?, overtime?, bonus? }> }`, computes all lines, sets `status = "calculated"`.
    *   `POST /runs/:id/reopen` (`ext.payroll:manage:all`): allowed only when `status === "staged"` AND linked `draftId` is `rejected` in `sys.drafts`; increments `revision` and resets `status = "draft"`.
    *   `POST /runs/:id/approve` (`ext.payroll:approve:all`, requires `status === "calculated"`): verifies all configured COA codes exist on the entity (`422 MISSING_PAYROLL_ACCOUNTS` if not), asserts `totalDR.equals(totalCR)`, and stages a `core.journal` draft via `ctx.drafts.stageDraft` (`idempotencyKey: "payroll:${periodMonth}:rev${revision}"`):
        *   `DR 5240` Salaries & Wages Expense (`totalGross`)
        *   `DR 5245` Employer Social Security Expense (`totalSsoEmployer`)
        *   `DR 5246` Employer Provident Fund Expense (`totalPvdEmployer`, when `> 0`)
        *   `CR 2155` Withholding Tax Payable (`totalPnd1Wht`, existing `WHT_PAYABLE` account)
        *   `CR 2160` Social Security Payable (`totalSsoEmployee + totalSsoEmployer`)
        *   `CR 2165` Accrued Net Payroll Payable (`totalNetPay`)
        *   `CR 2166` Provident Fund Payable (`totalPvdEmployee + totalPvdEmployer`, when `> 0`)
    *   `GET /runs/:id/export/pnd1-rdprep` (`ext.payroll:read:all`): UTF-8 CRLF pipe-delimited `.txt` (`Content-Disposition: attachment; filename="pnd1-${periodMonth}.txt"`), no header row, columns `seq|taxId13|prefix|firstName|lastName|payDateBE(DDMMYYYY)|grossPay|pnd1Wht|taxCondition(1)` with `|` stripped from text fields.
    *   `GET /runs/:id/export/sso-110` (`ext.payroll:read:all`): UTF-8 BOM CSV (`Content-Disposition: attachment; filename="sso-110-${periodMonth}.csv"`), columns `taxId13,prefix,firstName,lastName,assessableWage,ssoEmployee,ssoEmployer`.
    *   `GET /my-payslips` (`ext.payroll:read:own`): filters `staged` runs to `line.userId === ctx.principal.userId` (returns only the caller's line, never sibling lines).
    *   `GET /my-payslips/:runId/pdf` (`ext.payroll:read:own`): renders caller's payslip via `ctx.pdfRenderer` using `packages/runtime/templates/payslip.typ` (`404` if run is not `staged` or caller is absent).
*   **COA Additions (`packages/pack-th/src/coa.ts`):** Add unused accounts `5240` (Salaries & Wages Expense), `5245` (Employer Social Security Expense), `5246` (Employer Provident Fund Expense), `2160` (Social Security Payable), `2165` (Accrued Net Payroll Payable), and `2166` (Provident Fund Payable). (`5210` Operating Expenses, `5220` Bank & Transfer Fees, and `2155` WHT Payable remain untouched.) All codes are overridable via `ext.payroll` `configSchema`.
*   **`core.journal` Posting (`packages/runtime/src/posting.orchestrator.ts`):** Add `if (draft.kind === "core.journal")` branch in `approveAndPostDraft` that validates `lines.length >= 2`, asserts `sum(debits).equals(sum(credits))`, resolves account codes to `ledger.accounts.id`, posts via `this.ledgerPosting.postEntry(...)`, and marks `sys.drafts.status = 'posted'`.
*   **Tier-1 UI Screens:**
    *   **My Payslips** (`surface: "employee"`, `permission: "ext.payroll:read:own"`): summary cards + table with `Download PDF` `rowAction` (`method: "GET"`, `download: true`, `pathTemplate: "/my-payslips/:runId/pdf"`).
    *   **Payroll Runs** (`surface: "erp"`, `permission: "ext.payroll:read:all"`): summary cards + runs table with separate `rowActions`: `Calculate` (`method: "POST"`, `visibleWhen: { field: "status", equals: "draft" }`), `Approve & Stage Journal` (`method: "POST"`, `visibleWhen: { field: "status", equals: "calculated" }`), `Export PND.1` & `Export SSF 1-10` (`method: "GET"`, `download: true`, `visibleWhen: { field: "status", equals: "staged" }`).
    *   **Compensation** (`surface: "erp"`, `permission: "ext.payroll:read:all"`): compensation profiles table with `createForm`.

---

### 4. Milestone 2E.4 — Playwright E2E & ZeroVisual QA

*   **Dev-Only Dependencies (root `package.json`):** `@playwright/test`, `@axe-core/playwright`, and `zerovisual` (pinned from `github:hotcode-dev/zerovisual` or published npm version). Zero runtime impact on `apps/app`.
*   **Harness (`playwright.config.ts` & `apps/app/e2e/helpers/seed-e2e.ts`):**
    *   Projects: `desktop-chromium` (`1440×900`) and `mobile-chromium` (`390×844`); `retries: process.env.CI ? 1 : 0`; `trace: "on-first-retry"`; `outputDir: "./test-results"`.
    *   `webServer` boots ephemeral `apps/api` + built `apps/app` SPA against a fresh migrated PostgreSQL database (CI uses a `postgres:16` service container; local uses `DATABASE_URL` or test DB).
    *   `seed-e2e.ts` creates an isolated org, entities, owner account, and an in-process mock OIDC server (serving `.well-known/openid-configuration`, JWKS, `/authorize`, `/token`) and writes Playwright `storageState` auth cookies + seeded route URLs to `./test-results/e2e-session.json` for `zerovisual`.
*   **Visual Baseline & CI Strategy:**
    *   **Blocking CI Gate (`.github/workflows/e2e.yml`):** Functional E2E specs (`rbac-and-invites.spec.ts`, `portal-and-modules.spec.ts`, `payroll-and-sso.spec.ts`), `@axe-core/playwright` (zero critical/serious WCAG 2.1 AA violations), and zero `console.error` / `pageerror` events.
    *   **Visual Regression & ZeroVisual Triage (`visual-a11y.spec.ts` + `scripts/run-zerovisual-qa.ts`):** `toHaveScreenshot()` baselines are generated on Linux (official Playwright Docker image) with `animations: "disabled"` and dynamic timestamp/UUID locators masked. `bun run qa:visual` runs `zerovisual design-qa --json` using the seeded `storageState` cookies and runs `zerovisual regression --input ./test-results --json` on screenshot failure, uploading `.webp` diff/crop tiles and AOM triage JSON (`./test-results/`) as CI artifacts.

---

## Alternatives Considered

| Milestone | Chosen Design | Rejected Alternative | Reason for Rejection |
| :--- | :--- | :--- | :--- |
| **2E.1 Email** | Synchronous `EmailDeliveryPort` (8s timeout, non-blocking fallback) + `nodemailer` for SMTP + `fetch` for Resend | Async PostgreSQL email outbox table + background worker; or hand-rolled raw TCP/STARTTLS SMTP | Outbox adds a new table, migration, and polling worker for low-volume invite/reset events when the UI already returns the copyable URL fallback. Hand-rolling STARTTLS/AUTH/UTF-8 Thai MIME is error-prone compared to `nodemailer`. |
| **2E.2 SSO** | Built-in OIDC (`auth.google`, `auth.microsoft`, `auth.oidc`) in `apps/api/src/services/sso.service.ts` using `jose`; defer SAML 2.0 to post-`v0.2.0` | Shipping custom SAML 2.0 XML-DSig alongside OIDC in `v0.2.0`, or mandating an external IdP broker (Keycloak/Authentik) | Custom SAML XML-DSig carries high XML Signature Wrapping (XSW) risk and requires extra native/XML libraries; all target SME IdPs support OIDC natively. Mandating Keycloak breaks ZeroERP's single-binary + Postgres self-hosted simplicity. |
| **2E.2 Secrets** | AES-256-GCM envelope (`packages/runtime/src/secrets-crypto.ts`) keyed by `ZEROERP_SECRETS_KEY` | Environment-variable-only secrets (`ZEROERP_SSO_*`) like external connectors | Admins expect to configure Google/Microsoft OIDC client credentials in **Settings → Security / SSO** without editing `.env` and restarting the server container. |
| **2E.3 Payroll** | Scoped `ops.module_records` (`payroll_compensation`, `payroll_run`) + `core.journal` draft staging | Dedicated SQL tables in a new `ops.payroll_*` migration | Using `ops.module_records` keeps `ext.payroll` 100% compliant with `@zeroerp/module-sdk` and proves the module architecture for third-party developers, while `<= 200` employees/run keeps JSONB sizes small (`< 100 KB`). |
| **2E.4 QA Gate** | Playwright E2E + `@axe-core/playwright` blocking in CI + `zerovisual` CLI local/CI artifact triage | Paid hosted visual SaaS (Chromatic / Percy) or Cypress | Hosted SaaS requires external tokens and breaks self-hosted OSS contributor workflows; Playwright natively supports mobile viewports, `storageState`, and `@axe-core/playwright` in one runner. |

---

## Non-Functional Requirements & Risks

### Operational Limits & Non-Functional Requirements
*   **Email Latency & Failure Isolation:** 8-second hard timeout on Resend/SMTP; invite/reset HTTP response time must never fail due to mail transport errors. `/api/v1/users/email-test` rate-limited to 5 requests per 15 minutes per user.
*   **SSO State & Exchange Code Hygiene:** `sys.sso_auth_states` TTL = 10 minutes; `sys.sso_exchange_codes` TTL = 60 seconds; expired rows older than 1 hour are pruned opportunistically on every `/start` or exchange insert.
*   **Payroll Scale Ceiling:** `ext.payroll` targets SMEs up to **200 employees per entity** (`payroll_run.lines[]` JSONB `< 150 KB` per monthly run). `GET /my-payslips` paginates `payroll_run` queries (default last 24 months) and strips all non-caller lines before serialization.
*   **Zero Runtime Bloat:** Playwright, `@axe-core/playwright`, and `zerovisual` are strictly `devDependencies`.

### Risk Register

| Risk | Severity | Mitigation |
| :--- | :--- | :--- |
| **Cross-Org SSO Account Takeover** | Critical | `sys.user_identities` is scoped to `UNIQUE (org_sso_provider_id, provider_subject)` with `FORCE ROW LEVEL SECURITY`; `resolve_user_identity` and `createSessionForUser` are strictly scoped to the provider's `org_id`. |
| **SSO Pre-Account Takeover (Unverified Email)** | Critical | Enforce Google `email_verified === true` + `hd`, Entra ID pinned `tid`, and reject public consumer domains (`gmail.com`, `outlook.com`) in `allowed_domains`. Never auto-link outside `allowed_domains`, matching invite email, or authenticated self-link. |
| **OIDC Replay, Login CSRF, or Open Redirect** | Critical | Enforce PKCE (`S256`), single-use `state_hash` (`consumed_at` atomic update), `HttpOnly` browser nonce cookie (`browser_nonce_hash`), ID token `nonce`/`aud`/`iss`/`exp` verification via `jose`, and relative-only `redirect_to`. |
| **Mobile Deep-Link Token Leakage** | High | Never pass JWTs in `zeroerp://` URLs; pass a 60-second single-use opaque `exchangeCode` persisted in `sys.sso_exchange_codes` and redeemed over HTTPS `POST /api/v1/auth/sso/exchange`. |
| **SSO-Only User Password Login Crash / Lockout** | High | `AuthService.login` checks `password_hash !== null` before `Bun.password.verify` and returns `401 INVALID_CREDENTIALS`; `DELETE /api/v1/sso/identities/:identityId` returns `409 LAST_AUTH_METHOD` if `password_hash IS NULL` and sole identity. |
| **SMTP / Resend Outage or Header Injection** | Medium | 8-second timeout, caught errors return `201` with `deliveryStatus: "failed"` + sanitized `deliveryError`; strip `\r\n` on all email headers. |
| **Payroll Rounding, Unbalanced Journals, or Rejected-Draft Lockout** | High | 100% `Decimal.js` (`ROUND_HALF_UP`); `approve` validates COA account existence and `totalDR.equals(totalCR)`; `POST /runs/:id/reopen` allows revising a run whose `core.journal` draft was rejected (`rev${revision}`). |
| **Payroll PII Leakage via MCP or Employee Portal** | High | `GET /my-payslips` filters strictly to `ctx.principal.userId`; MCP tools expose only aggregate run totals (zero individual salary or `taxId13` fields). |
| **Cross-OS Playwright Visual Diff Flakiness** | Medium | Functional E2E + axe-core + console checks are blocking in CI; `toHaveScreenshot()` baselines are pinned to Linux Docker with `animations: "disabled"` and dynamic fields masked. |

---

## Detailed Implementation Plan

### Milestone 2E.1 — Optional `EmailDeliveryPort`

**Target Scope & File Boundary:**
*   **Modify:** `packages/contracts/src/ports.ts`, `packages/runtime/package.json` (add `nodemailer`, `@types/nodemailer`), `packages/runtime/src/index.ts`, `apps/api/src/app.ts`, `apps/api/src/routes/users.ts`, `apps/app/src/lib/components/TeamRolesSettings.svelte`, `.env.example`
*   **Create:** `packages/runtime/src/email-templates.ts`, `packages/runtime/src/email.service.ts`, `packages/runtime/test/email.service.test.ts`

**Steps:**
1.  Add `EmailMessage`, `EmailDeliveryResult`, and `EmailDeliveryPort` to `packages/contracts/src/ports.ts`.
2.  Implement HTML-escaped bilingual EN/TH invite and password-reset templates in `packages/runtime/src/email-templates.ts`.
3.  Implement `NoopEmailAdapter`, `ResendEmailAdapter`, `SmtpEmailAdapter` (`nodemailer`, 8s timeout, CRLF header stripping), and fail-fast `createEmailDeliveryFromEnv()` in `packages/runtime/src/email.service.ts`, and export from `packages/runtime/src/index.ts`.
4.  Wire `emailDelivery` into `apps/api/src/app.ts` and `apps/api/src/routes/users.ts` (`POST /invites`, `POST /:id/reset-password`, rate-limited `POST /email-test`) and update `apps/app/src/lib/components/TeamRolesSettings.svelte` to show `deliveryStatus` badge + copy-link button + Test Email button.
5.  Add unit & route tests in `packages/runtime/test/email.service.test.ts` verifying Resend mock, SMTP mock, Noop fallback, HTML escaping, CRLF stripping, and non-blocking `201` fallback (`deliveryStatus: "failed"`).
*   **Checkpoint 2E.1:** `bun run typecheck && bun run lint:deps && bun run test`

---

### Milestone 2E.2 — Built-In OIDC SSO Providers & `sys.user_identities`

**Target Scope & File Boundary:**
*   **Modify:** `packages/runtime/src/index.ts`, `apps/api/src/app.ts`, `apps/api/src/middleware/security.ts`, `apps/api/src/services/auth.service.ts`, `apps/app/src/routes/login/+page.svelte`, `apps/app/src/routes/invite/[token]/+page.svelte`, `apps/app/src/routes/settings/+page.svelte`, `apps/app/src/lib/platform/bridge.ts`, `apps/mobile/capacitor.config.ts`, `.env.example`, `packages/db/src/generated/db.d.ts` (regenerated via `bun run db:codegen`)
*   **Create:** `packages/db/migrations/0010_phase2e_sso_identities.sql`, `packages/runtime/src/secrets-crypto.ts`, `apps/api/src/services/sso.service.ts`, `apps/api/src/routes/sso.ts`, `apps/app/src/lib/components/SsoSettings.svelte`, `apps/api/test/phase2e-sso.test.ts`, `packages/db/test/phase2e-sso-rls.test.ts`

**Steps:**
1.  Create `packages/db/migrations/0010_phase2e_sso_identities.sql` (nullable `password_hash`, all 4 tables, PG 15+ `ON DELETE SET NULL (default_role_id)`, `FORCE RLS`, `zeroerp_app`-only `GRANT`s, and all 6 `SECURITY DEFINER` resolvers), then run `bun run db:codegen`.
2.  Implement AES-256-GCM helper in `packages/runtime/src/secrets-crypto.ts`; add `ZEROERP_SECRETS_KEY` to `.env.example`, `loadApiConfigFromEnv()` (`apps/api/src/app.ts`), and `assertProductionSecurityConfig()` (`apps/api/src/middleware/security.ts`).
3.  Update `AuthService.login` (`apps/api/src/services/auth.service.ts`) to guard `primary.password_hash !== null` before `Bun.password.verify`.
4.  Implement `SsoService` in `apps/api/src/services/sso.service.ts` (PKCE `S256`, `jose` JWKS verification, `auth.google`, `auth.microsoft`, `auth.oidc`, `HttpOnly` browser nonce cookie verification, domain/JIT/invite/self-link rules, `exchangeCode` generation/consumption).
5.  Add `/api/v1/auth/sso/*` rate-limit buckets to `authRateLimitMiddleware` (`apps/api/src/middleware/security.ts`), implement `apps/api/src/routes/sso.ts` (public `/api/v1/auth/sso/*` + CSRF-protected `/api/v1/sso/*`), and mount in `apps/api/src/app.ts`.
6.  Update `/login`, `/invite/[token]`, **Settings → Security / SSO** (`SsoSettings.svelte`), `apps/app/src/lib/platform/bridge.ts` (`@capacitor/browser` + `@capacitor/app` `appUrlOpen`), and `apps/mobile/capacitor.config.ts`.
7.  Add DB RLS/GRANT tests (`packages/db/test/phase2e-sso-rls.test.ts`) and API integration tests with a local ephemeral mock OIDC IdP (`apps/api/test/phase2e-sso.test.ts`).
*   **Checkpoint 2E.2:** `bun run db:codegen && bun run openapi:generate && bun run typecheck && bun run test:db && bun run test`

---

### Milestone 2E.3 — Built-In `ext.payroll` Module

**Target Scope & File Boundary:**
*   **Modify:** `packages/contracts/src/primitives.ts`, `packages/contracts/src/module.ts`, `packages/contracts/src/ui-schema.ts`, `packages/pack-th/src/schemas.ts`, `packages/pack-th/src/coa.ts`, `packages/runtime/src/index.ts`, `packages/runtime/src/posting.orchestrator.ts`, `packages/core/src/index.ts`, `apps/api/src/app.ts`, `apps/api/src/index.ts`, `apps/cli/src/index.ts`, `apps/app/src/lib/components/Tier1ScreenRenderer.svelte`
*   **Create:** `packages/core/src/modules/thai-payroll-calc.ts`, `packages/core/src/modules/payroll-module.ts`, `packages/runtime/templates/payslip.typ`, `packages/core/test/payroll.test.ts`, `apps/api/test/phase2e-payroll.test.ts`

**Steps:**
1.  Move `isValidThaiTaxId` (Mod-11) into `packages/contracts/src/primitives.ts` and re-export from `packages/pack-th/src/schemas.ts`.
2.  Add `pdfRenderer?: PdfRendererPort` and `config?: Record<string, unknown>` to `ModuleRouteContext` (`packages/contracts/src/module.ts`), expose `pdfRenderer` from `ZeroErpRuntime` (`packages/runtime/src/index.ts`), inject both in `apps/api/src/app.ts`, and extend `Tier1RowActionSchema` + `Tier1ScreenRenderer.svelte` for `GET` file downloads.
3.  Add unused payroll accounts (`5240`, `5245`, `5246`, `2160`, `2165`, `2166`) to `packages/pack-th/src/coa.ts` and implement the `core.journal` posting branch in `packages/runtime/src/posting.orchestrator.ts`.
4.  Implement `packages/core/src/modules/thai-payroll-calc.ts` (`THAI_PAYROLL_TAX_TABLES`, SSF Section 33, PND.1 Section 40(1) + marginal bonus delta, RD Prep PND.1 `.txt` & สปส. 1-10 CSV formatters) and `packages/core/src/modules/payroll-module.ts` (`ext.payroll`, `requires: { "ext.people": "^0.1.0" }`).
5.  Create `packages/runtime/templates/payslip.typ`, export `payrollModule` from `packages/core/src/index.ts`, and register it in `apps/api/src/index.ts` and `apps/cli/src/index.ts`.
6.  Add zero-DB unit tests (`packages/core/test/payroll.test.ts`, including CUJ 3 exact arithmetic `฿1,216.67` WHT / `฿43,033.33` Net Pay and all 8 PIT brackets) and API/DB integration tests (`apps/api/test/phase2e-payroll.test.ts`).
*   **Checkpoint 2E.3:** `bun run lint:deps && bun run typecheck && bun run openapi:generate && bun run test`

---

### Milestone 2E.4 — Playwright E2E & ZeroVisual QA Pass (`v0.2.0`)

**Target Scope & File Boundary:**
*   **Modify:** `package.json` (devDependencies + `"test:e2e"` & `"qa:visual"` scripts)
*   **Create:** `playwright.config.ts`, `apps/app/e2e/helpers/seed-e2e.ts`, `apps/app/e2e/rbac-and-invites.spec.ts`, `apps/app/e2e/portal-and-modules.spec.ts`, `apps/app/e2e/payroll-and-sso.spec.ts`, `apps/app/e2e/visual-a11y.spec.ts`, `scripts/run-zerovisual-qa.ts`, `.github/workflows/e2e.yml`

**Steps:**
1.  Add `@playwright/test`, `@axe-core/playwright`, and `zerovisual` as root `devDependencies`, configure `playwright.config.ts` (`desktop-chromium` `1440×900`, `mobile-chromium` `390×844`, `outputDir: "./test-results"`), and add `"test:e2e"` + `"qa:visual"` scripts to `package.json`.
2.  Implement `apps/app/e2e/helpers/seed-e2e.ts` (isolated org/entities, in-process mock OIDC server, `storageState` auth cookie export) and the 4 E2E/visual/a11y spec files.
3.  Implement `scripts/run-zerovisual-qa.ts` (`zerovisual design-qa --json` with seeded `storageState` cookies + `zerovisual regression --input ./test-results --json` on Playwright visual failures).
4.  Add `.github/workflows/e2e.yml` (blocking functional E2E + axe-core + console gate; Linux Docker visual baselines + `./test-results/` `.webp` & JSON artifact upload), resolve any visual/accessibility findings, and tag `v0.2.0`.
*   **Checkpoint 2E.4:** `bun run test:e2e && bun run qa:visual`

---

## Verification Plan

1.  **Static, Schema & Architectural Checks:**
    *   `bun run lint`, `bun run lint:deps`, `bun run typecheck`, `bun run build`.
    *   `bun run db:codegen` and `bun run openapi:generate && git diff --exit-code apps/app/src/lib/api/schema.d.ts` (matching `.github/workflows/ci.yml`).
2.  **Unit & API Integration Tests (`bun run test`):**
    *   `packages/runtime`: `EmailDeliveryPort` adapters (Resend mock, SMTP mock, Noop fallback, HTML escaping, CRLF stripping, fail-fast env validation); AES-256-GCM `secrets-crypto` round-trip; `PostingOrchestrator` `core.journal` posting.
    *   `packages/core`: `ext.payroll` Thai SSF floor/ceiling (`฿0` → `฿0`, `฿1,650`, `฿15,000`, `฿45,000` → `฿750`), all 8 Thai PIT progressive brackets, CUJ 3 exact arithmetic (`฿1,216.67` WHT, `฿43,033.33` Net Pay), marginal bonus delta, PVD caps, non-Thai gross-to-net, balanced `core.journal` draft staging, rejected-draft reopen (`rev2`), RD Prep PND.1 pipe sanitization, `:own` payslip isolation.
    *   `apps/api`: Mock OIDC login round-trip, `HttpOnly` browser nonce CSRF check, cross-org identity isolation, domain allowlist & consumer-domain rejection, Google `hd` & Entra `tid` verification, `POST` invite-linked SSO with email match, JIT privilege-escalation & deactivated-user blocks, mobile single-use `exchangeCode`, self-link/unlink `409 LAST_AUTH_METHOD`; end-to-end `ext.payroll` calculate → stage → post → PDF payslip download.
3.  **Database Migration & RLS Tests (`bun run test:db`):**
    *   Fresh migration `0001`–`0010` + PG 15+ `ON DELETE SET NULL (default_role_id)` verification.
    *   `FORCE ROW LEVEL SECURITY` and least-privilege `GRANT` enforcement (`zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`, `zeroerp_ledger_writer` denied on `sys.user_identities`, `sys.org_sso_providers`, `sys.sso_auth_states`, `sys.sso_exchange_codes`).
4.  **Playwright E2E & ZeroVisual QA (`bun run test:e2e` + `bun run qa:visual`):**
    *   All 4 E2E specs green on desktop (`1440×900`) and mobile (`390×844`) with zero console/page errors and zero serious/critical axe-core WCAG 2.1 AA violations.
    *   Zero blocking `zerovisual design-qa` findings (`LAYOUT_OVERFLOW`, `COLUMN_OVERFLOW`, `TEXT_OCCLUSION`, `CLIPPED_OVERFLOW`, `TAP_TARGET`, `CONTRAST`, `FOCUS_VISIBLE`, `DESIGN_SYSTEM_DRIFT`) and matching Linux `toHaveScreenshot()` baselines (with `zerovisual regression` `.webp` + AOM triage output in `./test-results/` on any diff).
