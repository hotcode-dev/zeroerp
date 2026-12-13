# ZeroERP Phase 2E Design Specification: SSO (OAuth/OIDC/SAML), Thai Payroll (`ext.payroll`), Optional Email Delivery & v0.2.0 Playwright E2E/Visual QA

*   **Author:** ZeroERP Engineering
*   **Status:** Proposed (Ready for EGM Review)
*   **Date:** 2026-12-13
*   **Baseline:** [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) (Phase 1A/1B) + [zeroerp_v2_operational_close.md](./zeroerp_v2_operational_close.md) (Phase 2.0–2.3) + [zeroerp_v2a_global_launch_and_plugins.md](./zeroerp_v2a_global_launch_and_plugins.md) (Phase 2A) + [zeroerp_v2b_native_mobile_and_ota.md](./zeroerp_v2b_native_mobile_and_ota.md) (Phase 2B) + [zeroerp_v2c_einvoicing_and_tier2_plugins.md](./zeroerp_v2c_einvoicing_and_tier2_plugins.md) (Phase 2C) + [zeroerp_v2d_rbac_and_employee_portal.md](./zeroerp_v2d_rbac_and_employee_portal.md) (Phase 2D)

---

## Overview

Phase 2D delivered granular multi-role RBAC, per-entity role scoping, copyable invite/reset links, the Employee Portal shell, and the first-party `ext.people` and `ext.reimbursements` modules.

Before tagging **`v0.2.0`** (and prior to any out-of-tree Phase 3 Commercial Cloud work), **Phase 2E** completes four self-hosted OSS follow-ups deferred from Phase 2D across four sequential milestones:

1.  **Milestone 2E.1 — Optional `EmailDeliveryPort` (Zero-Config Fallback + SMTP / Resend Adapters):**
    *   Adds a clean `EmailDeliveryPort` contract (`packages/contracts/src/ports.ts`) with three adapters: `NoopEmailAdapter` (default, zero-config — invite/reset links remain admin-copyable), `ResendEmailAdapter` (zero-dependency `fetch` against Resend HTTP API), and `SmtpEmailAdapter` (SMTP/STARTTLS).
    *   Hooks into `UserRoleService` (`POST /api/v1/users/invites`, `POST /api/v1/users/:userId/reset-password`) so invites and password-reset links are automatically emailed when configured, while always returning the copyable URL and never failing invite creation if an email provider has a transient error (reporting `deliveryStatus: "sent" | "skipped" | "failed"`).
2.  **Milestone 2E.2 — OAuth / OIDC / SAML Provider Modules (`auth.google`, `auth.microsoft`, `auth.oidc`, `auth.saml` + `sys.user_identities`):**
    *   Adds forward-only migration `0010_phase2e_sso_identities.sql` creating `sys.user_identities` and `sys.org_sso_providers` (with `FORCE ROW LEVEL SECURITY` and least-privilege `GRANT`s), making `sys.users.password_hash` nullable for SSO-only accounts, and adding `SECURITY DEFINER` pre-auth resolvers.
    *   Ships opt-in `auth.google` (Google Workspace OIDC), `auth.microsoft` (Microsoft Entra ID OIDC), and configurable OIDC/SAML 2.0 support with PKCE (`S256`), nonce/state CSRF binding, verified-email linking rules, and optional per-org JIT provisioning or invite-only enforcement.
    *   Updates `/login` and `/invite/[token]` in `apps/app` (and Capacitor deep-link callback in `apps/mobile`) to display configured SSO buttons dynamically.
3.  **Milestone 2E.3 — Built-In `ext.payroll` Module (`requires: { "ext.people": "^0.1.0" }`):**
    *   Ships `packages/core/src/modules/payroll-module.ts` (`id: "ext.payroll"`, `kind: "feature"`, `builtin: false`) extending employee compensation profiles, monthly payroll runs, **Thai Social Security (SSO / สปส. Section 33)** calculations (5% employee + 5% employer, configurable wage floor/ceiling — default ฿1,650–฿15,000, max ฿750/month, and ready for statutory ceiling updates), and **Thai PND.1 (ภ.ง.ด.1)** progressive personal income tax withholding (Section 40(1) annualized method with statutory deductions & allowances).
    *   Stages approved payroll runs as a balanced **`core.journal`** draft via `ctx.drafts.stageDraft` (DR Salary Expense, DR Employer SSO Expense, CR Accrued Net Payroll Payable, CR SSO Payable, CR PND.1 WHT Payable), exports **RD Prep PND.1** pipe-delimited text + **SSO สปส. 1-10** CSV, and provides an Employee Portal **"My Payslips"** (`surface: "employee"`) screen with Typst PDF payslip download.
4.  **Milestone 2E.4 — Playwright E2E & ZeroVisual QA Pass for `v0.2.0`:**
    *   Adds a deterministic Playwright E2E suite (`apps/app/e2e/`) running against a live ephemeral `apps/api` + PostgreSQL instance covering all Phase 2D & 2E critical user journeys across desktop (`1440×900`) and mobile (`390×844`) viewports: Role Builder, `/invite/[token]`, `/portal` Employee Portal isolation & dual-mode switcher, `ext.people` My Profile form, `ext.reimbursements` receipt upload + approval queue, SSO login flow (mock OIDC), and `ext.payroll` run + payslip view.
    *   Integrates **`zerovisual`** (`hotcode-dev/zerovisual`) alongside Playwright `toHaveScreenshot()` and `@axe-core/playwright` as the `v0.2.0` release gate: `zerovisual design-qa` checks objective rendered heuristics (`COLUMN_OVERFLOW`, `TEXT_OCCLUSION`, `CLIPPED_OVERFLOW`, `TAP_TARGET >= 44×44px`, WCAG 2.1 contrast, 8pt spatial grid, `DESIGN.md` token drift, anti-slop rules), and `zerovisual regression` produces model-tile-aligned `.webp` diffs and scoped AOM (`ariaSnapshot`) triage output (`./test-results/`) on screenshot mismatches.

---

## The Problem

1.  **Manual link copy-paste friction on teams > 5 users:** Self-hosted admins who already have SMTP or Resend configured still have to manually copy invite and password-reset URLs out of Settings and paste them into chat/email.
2.  **Password-only authentication blocks SME adoption:** Companies standardized on Google Workspace or Microsoft 365 expect "Sign in with Google / Microsoft" (and enterprise self-hosters expect OIDC/SAML 2.0) rather than managing separate ZeroERP passwords.
3.  **No native payroll bridge from `ext.people` to the ledger:** `ext.people` stores employee profiles and payout accounts, and `@zeroerp/pack-th` handles PND.3/PND.53/PND.54 vendor WHT, but Thai SMEs still calculate monthly salaries, Social Security (สปส.), and PND.1 employee withholding in external spreadsheets and manually key monthly payroll journals.
4.  **No browser-level E2E or visual regression coverage for Phase 2D/2E UI:** Existing `bun run test:app` tests run headless unit/state tests, leaving real browser routing, SvelteKit hydration, multipart file uploads, and responsive Employee Portal layouts unverified before `v0.2.0`.

---

## Goals

### Milestone 2E.1 — Optional `EmailDeliveryPort`
*   **G2E.1.1 (Contract & Adapters):** Define `EmailDeliveryPort` (`send({ to, subject, text, html, locale? })`) in `packages/contracts/src/ports.ts`. Implement `NoopEmailAdapter`, `ResendEmailAdapter`, and `SmtpEmailAdapter` in `packages/runtime/src/email.service.ts`, selected via `ZEROERP_EMAIL_PROVIDER=none|resend|smtp` (default `none`).
*   **G2E.1.2 (Non-Blocking Invite & Reset Delivery):** Wire `EmailDeliveryPort` into `apps/api/src/routes/users.ts`. When an admin creates an invite or password-reset link, dispatch a clean bilingual (EN/TH) email with the one-time link and expiry TTL. Always return `{ inviteUrl, deliveryStatus: "sent" | "skipped" | "failed", deliveryError? }` so invite creation never fails if SMTP is down.
*   **G2E.1.3 (Admin Test Email):** Add `POST /api/v1/users/email-test` (`users:manage`, org-wide) so admins can verify SMTP/Resend configuration from Settings.

### Milestone 2E.2 — OAuth / OIDC / SAML Provider Modules & `sys.user_identities`
*   **G2E.2.1 (Forward-Only Migration `0010_phase2e_sso_identities.sql`):**
    *   `ALTER TABLE sys.users ALTER COLUMN password_hash DROP NOT NULL;`
    *   Create `sys.user_identities` (`id`, `user_id`, `provider_id`, `provider_subject`, `email`, `email_verified`, `profile_jsonb`, `created_at`, `last_login_at`, `UNIQUE (provider_id, provider_subject)`).
    *   Create `sys.org_sso_providers` (`id`, `org_id`, `provider_id`, `protocol` (`oidc` | `saml`), `display_name`, `enabled`, `config_jsonb`, `secrets_encrypted`, `allowed_domains TEXT[]`, `jit_provisioning BOOLEAN`, `default_role_id UUID NULL`, `created_at`, `updated_at`, `UNIQUE (org_id, provider_id)`) with `ENABLE/FORCE ROW LEVEL SECURITY`.
    *   Create `sys.sso_auth_states` (ephemeral PKCE verifier, nonce, `org_id`, `provider_id`, `surface`, `redirect_to`, `invite_token_hash?`, `expires_at` 10-minute TTL) for stateless multi-instance callback verification.
    *   Add least-privilege `GRANT`s for `zeroerp_app` (zero privileges for `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`, `zeroerp_ledger_writer`) and `SECURITY DEFINER` pre-auth resolvers (`sys.resolve_sso_provider`, `sys.resolve_user_identity`, `sys.link_user_identity`).
*   **G2E.2.2 (Provider Implementations):**
    *   Implement `OidcAuthProvider` (Authorization Code + PKCE `S256` + JWKS ID-token signature/nonce/aud/iss verification using `jose`), with zero-boilerplate presets `auth.google` (`accounts.google.com`) and `auth.microsoft` (`login.microsoftonline.com/{tenant}/v2.0`) plus generic `auth.oidc`.
    *   Implement `SamlAuthProvider` (`auth.saml`, SAML 2.0 HTTP-Redirect AuthnRequest + HTTP-POST Assertion Consumer Service with XML signature verification against IdP X.509 cert, `InResponseTo` check, `NotBefore`/`NotOnOrAfter` clock-skew check, and strict XXE-disabled XML parsing).
    *   Encrypt client secrets / SAML private keys at rest using the existing `ZEROERP_SECRETS_KEY` AES-256-GCM envelope used by external connectors.
*   **G2E.2.3 (Safe Account Linking & Session Issuance):**
    *   **No automatic unverified email takeover:** Linking an SSO identity to an existing password account requires `email_verified === true` from the IdP AND either (a) an already-linked `(provider_id, provider_subject)` row, (b) an explicit invite token, or (c) an authenticated "Link SSO Account" action in profile settings. On first SSO login matching an existing verified email where `org_sso_providers.allowed_domains` includes the email domain, link atomically; otherwise require invite/manual link.
    *   Reuses existing `AuthService.issueSession` (`web_cookie` or `jwt_bearer` mobile deep link `zeroerp://auth/callback?code=...` via single-use exchange code — never placing JWTs in URL query params).
    *   `AuthService.loginWithPassword` cleanly returns `401 INVALID_CREDENTIALS` when `password_hash IS NULL`.
*   **G2E.2.4 (Frontend Login & Settings UI):**
    *   `GET /api/v1/auth/sso/providers?orgSlug=...` returns enabled public provider buttons (`providerId`, `displayName`, `protocol`).
    *   `/login` renders configured SSO buttons above/below the email+password form; **Settings → Security / SSO** lets org-wide `admin`/`owner` configure Google/Microsoft/OIDC/SAML providers and allowed email domains.

### Milestone 2E.3 — Built-In `ext.payroll` Module (Thai SSO/สปส. & PND.1)
*   **G2E.3.1 (Module Contract & Permissions):**
    *   Implement `packages/core/src/modules/payroll-module.ts` (`id: "ext.payroll"`, `kind: "feature"`, `builtin: false`, `requires: { "ext.people": "^0.1.0" }`).
    *   Declare permissions: `ext.payroll:read:own` (own payslips), `ext.payroll:read:all`, `ext.payroll:manage:all`, `ext.payroll:approve:all`.
    *   `defaultRoleGrants`: `employee: ["ext.payroll:read:own"]`, `accountant: ["ext.payroll:read:all", "ext.payroll:manage:all"]`, `admin: ["ext.payroll:read:all", "ext.payroll:manage:all", "ext.payroll:approve:all"]`.
*   **G2E.3.2 (Compensation Profiles & Thai Statutory Calculator — 100% `Decimal.js`):**
    *   `payroll_compensation` record (`uniqueKey: userId`): `baseSalaryMonthly`, `currency` (default `THB`), `taxId13` (Thai 13-digit national ID validated with Mod-11 from `@zeroerp/pack-th`), `ssoEnrolled: boolean`, `ssoSection: "33" | "none"`, `pvdEmployeeRate` (provident fund 0–15%), `pvdEmployerRate`, `annualAllowances` (`personal: 60000`, `spouse`, `children`, `parents`, `lifeInsurance`, `other` — all `DecimalString`).
    *   **Thai SSO (สปส. Section 33):** `assessableWage = clamp(grossWage, ssoFloor, ssoCeiling)` (configurable per entity/effective year; default `1650.00`–`15000.00` at `5%` = max `750.00` employee + `750.00` employer, rounded `ROUND_HALF_UP` to nearest baht per SSO rule).
    *   **Thai PND.1 (ภ.ง.ด.1 Section 40(1) Annualized Method):**
        1.  `annualGross = monthlyTaxableIncome × 12` (plus YTD/bonus adjustment when `bonusAmount > 0`).
        2.  `expenseDeduction = min(annualGross × 0.50, 100000.00)`.
        3.  `totalAllowances = personal (60000) + annualSsoEmployee (min(ssoMonthly × 12, 9000)) + annualPvdEmployee + configuredAllowances`.
        4.  `netTaxableAnnual = max(0, annualGross - expenseDeduction - totalAllowances)`.
        5.  Apply Thai Revenue Department progressive PIT brackets (`0–150k: 0%`, `150k–300k: 5%`, `300k–500k: 10%`, `500k–750k: 15%`, `750k–1M: 20%`, `1M–2M: 25%`, `2M–5M: 30%`, `>5M: 35%`).
        6.  `monthlyPnd1Wht = (annualTax / 12)` rounded to 2 decimal places (`ROUND_HALF_UP`).
    *   All statutory rates/brackets live in a pure, versioned table (`THAI_PAYROLL_TAX_TABLES[taxYear]`) with zero floating-point math.
*   **G2E.3.3 (Monthly Payroll Run Lifecycle, Ledger Draft Staging & Statutory Exports):**
    *   `payroll_run` record (`uniqueKey: periodMonth`, e.g. `"2026-12"`): statuses `draft` → `calculated` → `staged` (cannot modify once `staged`).
    *   `POST /runs/:id/calculate` computes per-employee lines (`grossPay`, `allowances`, `overtime`, `bonus`, `ssoEmployee`, `ssoEmployer`, `pvdEmployee`, `pvdEmployer`, `pnd1Wht`, `netPay`) and totals.
    *   `POST /runs/:id/approve` (`ext.payroll:approve:all`): stages a balanced `core.journal` draft via `ctx.drafts.stageDraft` (`idempotencyKey: "payroll:${periodMonth}"`) with:
        *   DR `5210` Salaries & Wages Expense (`totalGross`)
        *   DR `5220` Employer Social Security Expense (`totalSsoEmployer`)
        *   CR `2155` WHT Payable — PND.1 (`totalPnd1Wht`)
        *   CR `2160` Social Security Payable (`totalSsoEmployee + totalSsoEmployer`)
        *   CR `2165` Accrued Net Payroll Payable (`totalNetPay`)
        *   (plus PVD expense/payable lines when `totalPvd > 0`; verifies `totalDR === totalCR` with `Decimal.js` before staging).
    *   Exports:
        *   `GET /runs/:id/export/pnd1-rdprep` (`ext.payroll:read:all`): pipe-delimited Thai RD Prep PND.1 `.txt` with Buddhist Era dates (`DDMMYYYY`) and sanitized pipe-free fields.
        *   `GET /runs/:id/export/sso-110` (`ext.payroll:read:all`): UTF-8 BOM CSV formatted for สปส. 1-10 e-Service upload.
        *   `GET /my-payslips` (`ext.payroll:read:own`) & `GET /my-payslips/:runId/pdf` (`ext.payroll:read:own`, strictly scoped to `ctx.principal.userId`): Employee Portal Tier-1 screen + Typst PDF payslip download.
    *   Read-only MCP tools (`list_payroll_runs`, `get_payroll_summary`) masking individual employee salaries/bank details (returning aggregate run totals only).

### Milestone 2E.4 — Playwright E2E & Visual QA Pass (`v0.2.0` Release Gate)
*   **G2E.4.1 (Playwright Harness):** Add `playwright.config.ts` and `apps/app/e2e/` with a `webServer` bootstrap script that starts an isolated `apps/api` + built `apps/app` SPA against a fresh migrated PostgreSQL database (`bun run test:e2e`).
*   **G2E.4.2 (End-to-End Browser Specs):**
    *   `rbac-and-invites.spec.ts`: Owner creates custom role in Role Builder, invites Alice scoped to Entity A, Alice accepts `/invite/[token]` (verifying no `/login` redirect), lands on `/portal` with zero ERP sidebar items, and sees `403` isolation.
    *   `portal-and-modules.spec.ts`: Dual-mode Carol switches ERP ↔ My Workspace; Alice edits `ext.people` **My Profile** (verifying read-only fields cannot be mutated); Alice uploads a receipt image and submits a claim in `ext.reimbursements`; Carol approves the claim via Tier-1 `rowActions` and sees the pending `core.expense` draft in Drafts Inbox.
    *   `payroll-and-sso.spec.ts`: Mock OIDC login round-trip; HR creates compensation profile, calculates & approves a `2026-12` payroll run, verifies balanced `core.journal` draft, and Alice views her payslip on `/portal`.
*   **G2E.4.3 (ZeroVisual Design QA & Regression Gate):**
    *   Run `zerovisual design-qa --url <route> --json` across all Phase 2D/2E routes (`/login`, `/invite/[token]`, `/portal`, `/settings`, `/modules/ext.people/*`, `/modules/ext.reimbursements/*`, `/modules/ext.payroll/*`) on desktop (`1440×900`) and mobile (`390×844`) to enforce zero `LAYOUT_OVERFLOW`, `COLUMN_OVERFLOW`, `TEXT_OCCLUSION`, `CLIPPED_OVERFLOW`, `TAP_TARGET` (`>= 44×44px`), `CONTRAST`, `FOCUS_VISIBLE`, and `DESIGN_SYSTEM_DRIFT` violations.
    *   Pair Playwright `toHaveScreenshot()` baselines with `zerovisual regression --input ./test-results --json` on failure to emit model-tile-aligned `.webp` diffs, clustered 1-tile violation crops, and scoped AOM (`ariaSnapshot`) triage reports (`bug` | `intentional_change` | `flaky_subpixel_noise`).
    *   Combine with `@axe-core/playwright` (zero critical/serious WCAG 2.1 AA violations) and zero `console.error` / `pageerror` assertions in `.github/workflows/e2e.yml`.

---

## Non-Goals

*   **Managed Multi-Tenant SaaS Email / Shared Sender Reputation:** Self-hosters bring their own SMTP or Resend API key; ZeroERP does not operate a relay.
*   **Automated Bank Disbursement Files (K-Cash / SCB Business Net Bulk Transfer) or Direct RD/SSO e-Filing API Push:** Phase 2E exports standard RD Prep `.txt` and สปส. 1-10 CSV files for manual upload; bank H2H and live government API relays are deferred.
*   **Leave Management, Time Attendance, Shift Scheduling, or Non-Thai Payroll Tax Engines:** `ext.payroll` focuses on salaried monthly payroll + Thai SSO/PND.1 (and gross-to-net without statutory deductions for `@zeroerp/pack-global` entities).
*   **SCIM 2.0 Automated Directory Deprovisioning:** Deferred; admins continue to deactivate departed users via `PATCH /api/v1/users/:userId/status` (which immediately revokes all sessions including SSO sessions).

---

## Critical User Journeys (CUJs)

### CUJ 1: Admin Invites an Employee with Auto-Emailed Link
*   **Given:** The self-hosted instance has `ZEROERP_EMAIL_PROVIDER=resend` and `ZEROERP_RESEND_API_KEY` configured.
*   **When:** An admin invites `alice@acme.co` in **Settings → Team & Roles**.
*   **Then:** `POST /api/v1/users/invites` creates the hashed invite token, sends a bilingual invite email containing `/invite/<token>`, and returns `deliveryStatus: "sent"` along with the copyable URL fallback. If the email provider is temporarily unreachable, the invite is still created (`201`) and the UI displays `deliveryStatus: "failed"` with the copy button highlighted.

### CUJ 2: Employee Signs In via Google Workspace / Microsoft Entra SSO
*   **Given:** `Acme TH` enabled `auth.google` with `allowed_domains: ["acme.co"]` and invited `alice@acme.co`.
*   **When:** Alice clicks **Continue with Google** on `/login` (or on `/invite/<token>`).
*   **Then:** Browser redirects to Google with PKCE `S256` challenge + `state` + `nonce`. On callback `GET /api/v1/auth/sso/auth.google/callback`, ZeroERP verifies the ID token signature via Google's JWKS, checks `email_verified === true`, links `sys.user_identities`, issues a `web_cookie` session (or single-use mobile exchange code), and redirects Alice directly to `/portal`.

### CUJ 3: Accountant Runs Monthly Thai Payroll & Employee Views Payslip
*   **Given:** `ext.people` and `ext.payroll` are enabled on `Acme TH Co., Ltd.`. Alice has a monthly salary of ฿45,000.00 (SSO Section 33 enrolled, standard personal allowance ฿60,000).
*   **When:** Carol creates and calculates the `2026-12` payroll run and clicks **Approve & Stage Journal**.
*   **Then:** `ext.payroll` computes Alice's SSO (`฿750.00` employee + `฿750.00` employer), PND.1 WHT (`฿1,141.67` via annualized Section 40(1) brackets), and Net Pay (`฿43,108.33`), stages a balanced `core.journal` draft (`DR 45,750.00 = CR 45,750.00`) in `sys.drafts`, exports RD Prep PND.1 `.txt` and สปส. 1-10 CSV, and makes Alice's `2026-12` payslip immediately viewable/downloadable in `/portal` → **My Payslips**.

### CUJ 4: Pre-Release Playwright E2E & ZeroVisual QA Gate
*   **Given:** A candidate commit for `v0.2.0`.
*   **When:** `bun run test:e2e` and `bun run qa:visual` execute against an ephemeral PostgreSQL + API + built SPA.
*   **Then:** Every Phase 2D & 2E browser flow passes end-to-end on desktop and mobile viewports with zero console errors, zero serious/critical axe-core WCAG 2.1 AA violations, zero `zerovisual design-qa` render-integrity/contrast/overflow/tap-target violations, and clean `toHaveScreenshot()` baselines (with `zerovisual regression` `.webp` + AOM triage artifacts uploaded on any CI failure).

---

## Architecture & Technical Design

### 1. Optional `EmailDeliveryPort` (`packages/contracts/src/ports.ts` & `packages/runtime/src/email.service.ts`)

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
  readonly error?: string;
}

export interface EmailDeliveryPort {
  readonly provider: "none" | "resend" | "smtp";
  send(message: EmailMessage): Promise<EmailDeliveryResult>;
}
```

*   **Environment Configuration:**
    *   `ZEROERP_EMAIL_PROVIDER`: `"none"` (default) | `"resend"` | `"smtp"`
    *   `ZEROERP_EMAIL_FROM`: e.g. `"ZeroERP <noreply@acme.co>"`
    *   Resend: `ZEROERP_RESEND_API_KEY` (calls `POST https://api.resend.com/emails` with 8-second `AbortSignal.timeout`)
    *   SMTP: `ZEROERP_SMTP_HOST`, `ZEROERP_SMTP_PORT` (default `587`), `ZEROERP_SMTP_USER`, `ZEROERP_SMTP_PASS`, `ZEROERP_SMTP_SECURE` (`true` for 465 / STARTTLS otherwise)
*   **Templates (`packages/runtime/src/email-templates.ts`):** Pure functions `renderInviteEmail({ orgName, displayName, inviteUrl, expiresHours, locale })` and `renderPasswordResetEmail(...)` with HTML-escaped dynamic strings (preventing HTML injection in display names/org names).

### 2. Forward-Only Database Migration (`packages/db/migrations/0010_phase2e_sso_identities.sql`)

```sql
-- 1. Allow SSO-only users without a local password
ALTER TABLE sys.users
  ALTER COLUMN password_hash DROP NOT NULL;

-- 2. External SSO identities linked to sys.users
CREATE TABLE sys.user_identities (
  id               UUID PRIMARY KEY,
  user_id          UUID NOT NULL REFERENCES sys.users(id) ON DELETE CASCADE,
  provider_id      TEXT NOT NULL,
  provider_subject TEXT NOT NULL,
  email            TEXT NOT NULL,
  email_verified   BOOLEAN NOT NULL DEFAULT false,
  profile_jsonb    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_id, provider_subject)
);

CREATE INDEX idx_sys_user_identities_user_id ON sys.user_identities (user_id);

-- 3. Per-org SSO provider configurations (OIDC & SAML 2.0)
CREATE TABLE sys.org_sso_providers (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL REFERENCES sys.orgs(id),
  provider_id       TEXT NOT NULL,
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
  FOREIGN KEY (org_id, default_role_id) REFERENCES sys.roles (org_id, id) ON DELETE SET NULL
);

-- 4. Short-lived PKCE / SAML auth state (10-minute TTL)
CREATE TABLE sys.sso_auth_states (
  state_hash        TEXT PRIMARY KEY,
  org_id            UUID NOT NULL REFERENCES sys.orgs(id),
  provider_id       TEXT NOT NULL,
  code_verifier     TEXT NOT NULL,
  nonce             TEXT NOT NULL,
  auth_surface      TEXT NOT NULL CHECK (auth_surface IN ('web_cookie', 'jwt_bearer')),
  invite_token_hash TEXT NULL,
  redirect_to       TEXT NOT NULL DEFAULT '/',
  expires_at        TIMESTAMPTZ NOT NULL,
  consumed_at       TIMESTAMPTZ NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

*   **RLS & Grants:** `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on `sys.org_sso_providers` using `org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`. Explicit least-privilege `GRANT`s to `zeroerp_app` only; **zero privileges** for `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`, `zeroerp_ledger_writer`.
*   **Pre-Auth `SECURITY DEFINER` Resolvers:**
    *   `sys.list_public_sso_providers(p_org_slug TEXT)` — returns `{ org_id, provider_id, protocol, display_name }` for enabled providers (no secrets).
    *   `sys.resolve_sso_provider(p_org_id UUID, p_provider_id TEXT)` — returns full config + encrypted secrets for callback verification.
    *   `sys.resolve_user_identity(p_provider_id TEXT, p_provider_subject TEXT)` — returns linked `user_id`, active org memberships, and live `role_assignments_jsonb`.
    *   `sys.consume_sso_auth_state(p_state_hash TEXT)` — atomically sets `consumed_at = now()` where `consumed_at IS NULL AND expires_at > now()`.

### 3. SSO API Routes (`apps/api/src/routes/sso.ts`)

*   **Public Pre-Auth Routes (under `/api/v1/auth/sso/*`, protected by `authRateLimitMiddleware`):**
    *   `GET /api/v1/auth/sso/providers` (optional `?orgSlug=`) — lists enabled SSO buttons for `/login`.
    *   `GET /api/v1/auth/sso/:providerId/start` (`?orgSlug=&surface=web_cookie|jwt_bearer&inviteToken=`) — generates 32-byte `state`, PKCE `code_verifier`/`code_challenge` (`S256`), and `nonce`, persists SHA-256 `state_hash` in `sys.sso_auth_states`, redirects to IdP authorization endpoint.
    *   `GET /api/v1/auth/sso/:providerId/callback` (OIDC) & `POST /api/v1/auth/sso/:providerId/acs` (SAML 2.0) — atomically consumes state, verifies token/assertion, enforces `allowed_domains` & verified email, issues session cookie or redirects mobile to `zeroerp://auth/callback?exchangeCode=...` (single-use 60-second exchange code redeemed via `POST /api/v1/auth/sso/exchange`).
*   **Admin Management Routes (mounted at `/api/v1/sso/providers` inheriting `csrfOriginGuard`, requiring org-wide `users:manage`):**
    *   `GET /api/v1/sso/providers`, `PUT /api/v1/sso/providers/:providerId`, `DELETE /api/v1/sso/providers/:providerId`.

### 4. `ext.payroll` Module (`packages/core/src/modules/payroll-module.ts`)

*   **Scoped `ops.module_records` Record Types:**
    *   `payroll_compensation` (`v1`, `uniqueKey: userId`): monthly base salary, Thai 13-digit national ID, SSO Section 33 enrollment, PVD rates, annual allowances.
    *   `payroll_run` (`v1`, `uniqueKey: periodMonth`): period (`YYYY-MM`), pay date (`FiscalDate`), status (`draft` | `calculated` | `staged`), summary totals (`totalGross`, `totalSsoEmployee`, `totalSsoEmployer`, `totalPvdEmployee`, `totalPvdEmployer`, `totalPnd1Wht`, `totalNetPay`), `draftId`, and immutable `lines[]` array snapshot.
*   **Routes (`/api/v1/m/ext.payroll/*`):**
    *   `GET /compensation` (`ext.payroll:read:all`), `POST /compensation` & `PATCH /compensation/:id` (`ext.payroll:manage:all`).
    *   `GET /summary` & `GET /runs` (`ext.payroll:read:all`), `POST /runs` (`ext.payroll:manage:all`), `POST /runs/:id/calculate` (`ext.payroll:manage:all`), `POST /runs/:id/approve` (`ext.payroll:approve:all` — stages balanced `core.journal` draft via `ctx.drafts.stageDraft`).
    *   `GET /runs/:id/export/pnd1-rdprep` & `GET /runs/:id/export/sso-110` (`ext.payroll:read:all`).
    *   `GET /my-payslips` (`ext.payroll:read:own` — strictly filters `line.userId === ctx.principal.userId` across `staged` runs) & `GET /my-payslips/:runId/pdf` (`ext.payroll:read:own`).
*   **COA Additions (`packages/pack-th/src/coa.ts`):** Ensure accounts `5220` (Employer Social Security Expense), `2160` (Social Security Payable), `2165` (Accrued Net Payroll Payable), and `2166` (Provident Fund Payable) exist in the Thai COA seed (with configurable account code overrides in `ext.payroll` module `configSchema` for existing entities).
*   **Tier-1 UI Screens:**
    *   **My Payslips** (`surface: "employee"`, `permission: "ext.payroll:read:own"`): summary cards + table of personal monthly payslips.
    *   **Payroll Runs** (`surface: "erp"`, `permission: "ext.payroll:read:all"`): summary cards + runs table with `Calculate` and `Approve & Stage Journal` conditional `rowActions` (`visibleWhen: { field: "status", equals: "draft" | "calculated" }`).
    *   **Compensation** (`surface: "erp"`, `permission: "ext.payroll:read:all"`): employee compensation profiles table with `createForm`.

### 5. Playwright E2E & ZeroVisual QA (`apps/app/e2e/`)

*   **Dependencies:** `@playwright/test`, `@axe-core/playwright`, and `zerovisual` (`hotcode-dev/zerovisual`, dev-only CLI/pre-processor — zero runtime impact on `apps/app`).
*   **Structure:**
    *   `playwright.config.ts` (projects: `desktop-chromium` `1440×900`, `mobile-chromium` `390×844`; `retries: process.env.CI ? 1 : 0`; `trace: "on-first-retry"`; `outputDir: "./test-results"`).
    *   `apps/app/e2e/helpers/seed-e2e.ts` (creates isolated org + entities + owner + mock OIDC server).
    *   `apps/app/e2e/rbac-and-invites.spec.ts`
    *   `apps/app/e2e/portal-and-modules.spec.ts`
    *   `apps/app/e2e/payroll-and-sso.spec.ts`
    *   `apps/app/e2e/visual-a11y.spec.ts` (Playwright `toHaveScreenshot()` + `@axe-core/playwright` WCAG 2.1 AA + console/pageerror gate).
    *   `scripts/run-zerovisual-qa.ts` (root script `bun run qa:visual`): runs `zerovisual design-qa --json` against seeded Phase 2D/2E routes (saving `./test-results/design-qa-ready.json` + `.webp` violation crops) and runs `zerovisual regression --input ./test-results --json` automatically when Playwright visual assertions fail.

---

## Non-Functional Requirements & Risks

| Risk | Severity | Mitigation |
| :--- | :--- | :--- |
| **SSO Pre-Account Takeover (Unverified Email)** | Critical | Require `email_verified === true` from IdP; never auto-link to an existing password user unless `allowed_domains` explicitly matches the org's configured domain or the user presents a valid invite token / links while authenticated. |
| **OIDC / SAML Replay, CSRF, or XXE Attacks** | Critical | Enforce PKCE (`S256`), single-use `state_hash` (`consumed_at` atomic update, 10-min TTL), `nonce` verification in ID token, strict `aud`/`iss`/`exp` validation via `jose`, and XML signature verification with external entity expansion disabled for SAML. |
| **Mobile Deep-Link Token Leakage** | High | Never pass access/refresh JWTs in `zeroerp://` callback URLs; pass a 60-second single-use opaque `exchangeCode` redeemed over HTTPS `POST /api/v1/auth/sso/exchange`. |
| **SSO-Only User Password Login Crash / Bypass** | High | `AuthService.loginWithPassword` checks `password_hash IS NOT NULL` before Argon2id verification and returns generic `401 INVALID_CREDENTIALS` (no user enumeration). |
| **SMTP / Resend Outage Blocking Onboarding** | Medium | Email send runs with an 8-second timeout and catches delivery errors gracefully; invite/reset creation always succeeds and returns the admin-copyable URL plus `deliveryStatus`. |
| **Payroll Rounding & Unbalanced Journal Drafts** | High | All salary, SSO, PVD, and PND.1 calculations use `Decimal.js` (`ROUND_HALF_UP`); `approve` asserts `totalDR.equals(totalCR)` before calling `ctx.drafts.stageDraft`, with idempotent `idempotencyKey: "payroll:${periodMonth}"`. |
| **Payroll PII Leakage via MCP or Employee Portal** | High | `GET /my-payslips` filters strictly to `ctx.principal.userId`; MCP tools expose only aggregate run totals (zero individual salary or national ID fields). |
| **Flaky E2E Tests in CI** | Medium | Isolate each Playwright spec with a unique org/entity seeded via `seed-e2e.ts`, wait on deterministic API responses/locators (no arbitrary `waitForTimeout`), and run against a local mock OIDC server. |

---

## Detailed Implementation Plan

### Milestone 2E.1 — Optional `EmailDeliveryPort`
1.  Add `EmailMessage`, `EmailDeliveryResult`, and `EmailDeliveryPort` to `packages/contracts/src/ports.ts`.
2.  Implement `NoopEmailAdapter`, `ResendEmailAdapter`, `SmtpEmailAdapter`, `createEmailDeliveryFromEnv()`, and bilingual EN/TH HTML/text templates in `packages/runtime/src/email.service.ts`.
3.  Wire `emailDelivery` into `apps/api/src/app.ts`, `apps/api/src/routes/users.ts` (`POST /invites`, `POST /:userId/reset-password`, `POST /email-test`), and `apps/app/src/lib/components/TeamRolesSettings.svelte` (display delivery badge + copy link button).
4.  Add unit tests (`packages/runtime/test/email.service.test.ts`) and API tests verifying graceful fallback on provider failure.

### Milestone 2E.2 — OAuth / OIDC / SAML Provider Modules & `sys.user_identities`
1.  Add `packages/db/migrations/0010_phase2e_sso_identities.sql`, regenerate `packages/db/src/generated/db.d.ts`, and update `AuthService.loginWithPassword` for nullable `password_hash`.
2.  Implement `packages/runtime/src/sso.service.ts` (PKCE `S256`, `jose` JWKS OIDC verifier, `auth.google` & `auth.microsoft` presets, SAML 2.0 verifier, encrypted secret storage).
3.  Mount `apps/api/src/routes/sso.ts` at `/api/v1/auth/sso/*` (rate-limited public auth flow) and `/api/v1/sso/providers` (CSRF-protected `users:manage`).
4.  Update `apps/app/src/routes/login/+page.svelte`, `/invite/[token]/+page.svelte`, Settings → SSO tab, and `apps/mobile` deep-link exchange handler.
5.  Add unit & DB integration tests with a local ephemeral mock OIDC IdP (`apps/api/test/phase2e-sso.test.ts`).

### Milestone 2E.3 — Built-In `ext.payroll` Module
1.  Add pure Thai payroll statutory calculator (`packages/core/src/modules/thai-payroll-calc.ts`) covering SSO Section 33 and PND.1 Section 40(1) progressive PIT brackets + RD Prep PND.1 & สปส. 1-10 formatters.
2.  Implement `packages/core/src/modules/payroll-module.ts` (`ext.payroll`, `requires: { "ext.people": "^0.1.0" }`), export from `packages/core/src/index.ts`, and register in `apps/api/src/index.ts` and `apps/cli/src/index.ts`.
3.  Add default payroll liability/expense accounts to `packages/pack-th/src/coa.ts` and Typst payslip template.
4.  Add zero-DB unit tests (`packages/core/test/payroll.test.ts` verifying exact Thai SSO cap & PND.1 bracket edge cases) and DB integration tests (`apps/api/test/phase2e-payroll.test.ts`).

### Milestone 2E.4 — Playwright E2E & ZeroVisual QA Pass (`v0.2.0`)
1.  Add `@playwright/test`, `@axe-core/playwright`, and `zerovisual` (dev-only), `playwright.config.ts`, and `"test:e2e"` + `"qa:visual"` root scripts.
2.  Implement `apps/app/e2e/{helpers/seed-e2e.ts,rbac-and-invites.spec.ts,portal-and-modules.spec.ts,payroll-and-sso.spec.ts,visual-a11y.spec.ts}` with `toHaveScreenshot()` baselines across desktop (`1440×900`) and mobile (`390×844`).
3.  Add `scripts/run-zerovisual-qa.ts` (`zerovisual design-qa` audit + `zerovisual regression` failure triage emitting model-tile-aligned `.webp` diffs and AOM snapshots).
4.  Add CI job in `.github/workflows/e2e.yml` (uploading `./test-results/` `.webp` crops + JSON triage artifacts on failure), resolve any visual/accessibility/heuristic findings, and tag `v0.2.0`.

---

## Verification Plan

1.  **Static & Architectural Checks:** `bun run lint`, `bun run lint:deps`, `bun run typecheck`, `bun run build`.
2.  **Unit Tests (`bun run test`):**
    *   `packages/runtime`: `EmailDeliveryPort` adapters (Resend mock, SMTP mock, Noop fallback, HTML escaping); OIDC PKCE/JWKS/nonce verification; SAML signature & clock-skew checks.
    *   `packages/core`: `ext.payroll` Thai SSO floor/ceiling (`฿1,650`, `฿15,000`, `฿45,000` → `฿750`), all 8 Thai PIT progressive brackets, PVD deductions, balanced `core.journal` draft staging, RD Prep PND.1 pipe sanitization, `:own` payslip isolation.
3.  **DB & API Integration Tests (`bun run test:db`):**
    *   Fresh migration `0001`–`0010` + RLS/GRANT enforcement (`zeroerp_mcp_ro_draft` denied on `sys.user_identities`, `sys.org_sso_providers`, `sys.sso_auth_states`).
    *   End-to-end mock OIDC login, domain allowlist enforcement, unverified email rejection, invite-linked SSO onboarding, mobile single-use `exchangeCode`.
    *   End-to-end `ext.payroll` run calculation → `core.journal` draft staging → accountant ledger posting → employee payslip access.
4.  **Playwright E2E & ZeroVisual QA (`bun run test:e2e` + `bun run qa:visual`):**
    *   All 4 E2E specs green on desktop (`1440×900`) and mobile (`390×844`) with zero console errors, zero serious/critical axe-core WCAG 2.1 AA violations, clean `toHaveScreenshot()` baselines, and zero blocking `zerovisual design-qa` findings (`LAYOUT_OVERFLOW`, `COLUMN_OVERFLOW`, `TEXT_OCCLUSION`, `TAP_TARGET`, `CONTRAST`, `DESIGN_SYSTEM_DRIFT`).
    *   Any screenshot diff triggers `zerovisual regression` to produce `.webp` diff/crop tiles + scoped AOM triage output in `./test-results/`.
