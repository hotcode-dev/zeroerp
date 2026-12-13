# ZeroERP Phase 2D Design Specification: Granular RBAC, User Management, Employee Portal & Built-In People/Reimbursements Modules

*   **Author:** ZeroERP Engineering
*   **Status:** EGM Reviewed & Hardened (Ready for Implementation)
*   **Date:** 2026-12-13
*   **Baseline:** [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) (Phase 1A/1B) + [zeroerp_v2_operational_close.md](./zeroerp_v2_operational_close.md) (Phase 2.0–2.3) + [zeroerp_v2a_global_launch_and_plugins.md](./zeroerp_v2a_global_launch_and_plugins.md) (Phase 2A) + [zeroerp_v2b_native_mobile_and_ota.md](./zeroerp_v2b_native_mobile_and_ota.md) (Phase 2B) + [zeroerp_v2c_einvoicing_and_tier2_plugins.md](./zeroerp_v2c_einvoicing_and_tier2_plugins.md) (Phase 2C)

---

## Overview

Phases 1 through 2C delivered ZeroERP's PostgreSQL-enforced double-entry ledger, Thailand (`@zeroerp/pack-th`) and Global (`@zeroerp/pack-global`) packs, operational close, external connectors, `@zeroerp/module-sdk` (Tier-1 declarative UI + opt-in Tier-2 Shadow DOM host), Capacitor native mobile shells with Apache 2.0 OTA updates, and ETDA/UBL e-invoicing.

Before advancing to Phase 3 (Out-of-Tree Commercial Cloud), **Phase 2D** closes three foundational self-hosted gaps across two sequential milestones:

1.  **Milestone 2D.1 — Granular Multi-Role RBAC, User Lifecycle, Module SDK Permission/Surface Upgrade & Employee Portal Shell:**
    *   Replaces the rigid 4-tier `RbacRole` enum (`owner`, `admin`, `accountant`, `member`) via forward-only migration `0009_phase2d_granular_rbac.sql` with a **granular permission + multi-role RBAC system** (`sys.roles`, `sys.role_permissions`, `sys.org_membership_roles`, `sys.user_invites`) with optional per-entity role scoping (`entity_id UUID NULL`) and per-org membership activation (`sys.org_memberships.is_active`).
    *   Ships built-in preset roles (`owner` [locked], `admin`, `accountant`, `member`) plus a custom **Role Builder** UI, and allows `ZeroErpModule` definitions to declare their own `permissions`, `contributedRoles`, and `defaultRoleGrants`.
    *   Adds **User Management & Onboarding** (copyable one-time invite links and password-reset links with zero SMTP requirement, optional SMTP hook, per-org user deactivation with immediate session revocation).
    *   Upgrades `@zeroerp/module-sdk`, `apps/api`, and `packages/channels` (Telegram/LINE chat binding RBAC) to enforce `permission` strings (replacing `minRole` and `allowAccountantApprove`), and adds `surface: "erp" | "employee" | "both"` to `ModuleNavSlot`.
    *   Adds a unified **Employee Portal** shell inside `apps/app` (and `apps/mobile`): employee-only users land directly in a clean self-service workspace with zero accounting sidebar clutter; multi-role users (e.g., `[Accountant, Employee]`) switch seamlessly between ERP and **My Workspace**.
2.  **Milestone 2D.2 — Built-In `ext.people` & `ext.reimbursements` Feature Modules + Tier-1 Form/Action Extensions:**
    *   Extends Tier-1 declarative UI (`ui-schema.ts` + `Tier1ScreenRenderer.svelte`) with a singleton `form` block (`PUT`/`PATCH`), `file_attachment` field type, and conditional `rowActions`, and adds `drafts` + `attachments` ports to `ModuleRouteContext`.
    *   Ships **`ext.people`** (`kind: "feature"`, `builtin: false`, opt-in per org): contributes the `employee` role, manages employee directory records in `ops.module_records` (linked `userId`, employee code, department, job title, manager `userId`, payout bank/PromptPay details, optional `contactId` for AP settlements), and provides a **"My Profile"** self-service screen on the Employee Portal.
    *   Ships **`ext.reimbursements`** (`kind: "feature"`, `builtin: false`, `requires: { "ext.people": "^0.1.0" }`): lets employees submit out-of-pocket expense claims with receipt attachments (`surface: "employee"`), routes claims for manager/accountant review (`surface: "erp"`), and stages approved claims as pending **draft** expenses via `ctx.drafts.stageDraft` (preserving ZeroERP's human-in-the-loop ledger posting boundary).

---

## The Problem

1.  **No multi-user onboarding or lifecycle management:** `sys.users` and `sys.org_memberships` exist, but there are no API endpoints or UI screens to invite users, assign/revoke roles, deactivate departed staff, or reset forgotten passwords. Today, only the initial founder can be created via `zeroerp bootstrap` or `db:seed`.
2.  **Coarse role hierarchy cannot isolate regular employees from company financials:** The lowest current role (`member`) has read access to `/api/v1/dashboard`, `/api/v1/ledger`, `/api/v1/documents`, `/api/v1/settlements`, and `/api/v1/contacts`. Giving a non-finance employee a login exposes company revenue, bank balances, and the general ledger.
3.  **Single-role, org-wide-only memberships cannot model real SMEs:** In practice, an accountant is also an employee who submits expense claims (`[Accountant, Employee]`), and multi-entity organizations have staff or external CPAs who belong to only one subsidiary (`sys.entities`).
4.  **No Employee UI or self-service modules:** `apps/app` renders the full accounting sidebar for every logged-in user, and `@zeroerp/module-sdk` has no way for a module to declare custom permissions/roles, target an employee surface, render singleton edit forms or approval row actions, or stage drafts from HTTP routes.

---

## Goals

### Milestone 2D.1 — Granular Multi-Role RBAC, User Management & Employee Portal Shell
*   **G2D.1.1 (Forward-Only Migration `0009_phase2d_granular_rbac.sql`):** Preserves `0001`–`0008` SHA-256 migration checksums (`packages/db/src/migrator.ts`) and updates `sys.*` cleanly:
    *   Update `sys.users.default_view` check constraint to `('founder', 'cpa', 'employee')`.
    *   Update `sys.org_memberships`: add `is_active BOOLEAN NOT NULL DEFAULT true`, add `UNIQUE (org_id, id)`, drop legacy `role` and `allow_accountant_approve` columns (migrating existing seed/dev rows if present before drop).
    *   Add `roles_synced_at TIMESTAMPTZ` to `sys.org_modules` so module-contributed `defaultRoleGrants` sync idempotently once on first enable.
    *   Create `sys.roles`, `sys.role_permissions`, `sys.org_membership_roles` (with `UNIQUE NULLS NOT DISTINCT (org_id, membership_id, role_id, entity_id)`), and `sys.user_invites`, all with `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` using `org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`.
    *   `CREATE OR REPLACE` pre-auth `SECURITY DEFINER` resolvers (`sys.resolve_login`, `sys.resolve_session`, `sys.resolve_refresh_session`, `sys.resolve_chat_binding`) to enforce `m.is_active = true` and return live role/permission assignments, plus new `sys.resolve_invite_token` and `sys.consume_invite_token`.
    *   Configure explicit least-privilege SQL `GRANT`s (including `DELETE` for `zeroerp_app` on `sys.roles`, `sys.role_permissions`, `sys.org_membership_roles`, and zero privileges for `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`, `zeroerp_ledger_writer`).
    *   Regenerate `packages/db/src/generated/db.d.ts` and update `bootstrap.ts` / `seed.ts` to call `seedDefaultOrgRoles`.
*   **G2D.1.2 (Permission Taxonomy, Live Multi-Role Resolution & Chat-Channel Parity):**
    *   Define canonical `PermissionStringSchema` (`^[a-z0-9._-]+:[a-z0-9._-]+(?::(own|all))?$`) and `CORE_PERMISSIONS` in `packages/contracts/src/primitives.ts`.
    *   Keep mobile access JWT claims minimal (`sub`, `orgId`, `sid`); resolve live `roleAssignments` and `m.is_active = true` from PostgreSQL on both `resolveCookieSession` and `resolveBearerToken` so role revocations and deactivations take effect immediately.
    *   Replace `requireHuman(minRole)` and `requireApprover()` in `apps/api/src/middleware/auth.ts` with `requireHuman()` (human-only check) and `requirePermission(permission, opts?)` (checking effective permission for the active entity, or requiring `entity_id IS NULL` org-wide role for org-level permissions like `users:manage`, `roles:manage`, `entities:manage`, `modules:manage`).
    *   Update `requireEntity(db)` to verify the human principal holds at least one role assignment matching `entity_id IS NULL OR entity_id = requestedEntityId` (`403 FORBIDDEN_ENTITY` otherwise).
    *   Update `ChatBindingRbacPort` (`packages/contracts/src/ports.ts`), `packages/runtime/src/index.ts`, and `packages/channels/src/{telegram,line}.ts` to evaluate `permissionsSatisfy(permissions, "drafts:approve")` instead of `canChatSenderApprove(role, allowAccountantApprove)`.
    *   Return `orgPermissions: string[]`, `entityPermissions: Record<UUIDv7, string[]>`, `entities` (filtered to accessible entities), and `surfaces` from `GET /api/v1/auth/me`.
*   **G2D.1.3 (Module-Contributed Permissions, Roles & Surface Routing in `@zeroerp/module-sdk`):**
    *   Replace `minRole?: RbacRole` with `permission?: PermissionString` across `ModuleRouteDefinition`, `ModuleNavSlotSchema`, `Tier1UiSchemaValidator`, `Tier1CreateFormSchema`, `Tier1DeleteActionSchema`, and `Tier2HtmlJsPageSchema`.
    *   Extend `ZeroErpModule` with `permissions?: readonly ModulePermissionDefinition[]`, `contributedRoles?: readonly ModuleContributedRoleDefinition[]`, and `defaultRoleGrants?: Readonly<Record<string, readonly PermissionString[]>>`.
    *   Add `surface: z.enum(["erp", "employee", "both"]).default("erp")` to `ModuleNavSlotSchema`.
    *   Standardize `ModuleRouteContext` to pass `principal: { userId, permissions, hasPermission }` (replacing flat `userId` and `role`).
    *   Update `ModuleRegistry.setModuleEnabled` (`packages/runtime/src/module-registry.ts`) to idempotently create `contributedRoles` and apply `defaultRoleGrants` once (when `sys.org_modules.roles_synced_at IS NULL`), never overwriting admin-customized permissions on re-enable and never deleting roles still assigned to users on disable.
    *   Update `ModuleRegistry.listOrgModules` to filter `navItems`, `tier1Schemas`, `tier2Pages`, and inner `createForm` / `deleteAction` / `rowActions` using `permissionsSatisfy`.
*   **G2D.1.4 (User Management, Invite/Reset Links & Role Builder API + UI):**
    *   Mount `/api/v1/users` (`users:manage`) and `/api/v1/roles` + `/api/v1/permissions` (`roles:manage`) at top-level in `apps/api/src/app.ts` (inheriting `csrfOriginGuard`, NOT under CSRF-exempt `/api/v1/auth/`).
    *   Add public pre-auth routes `GET /api/v1/auth/invites/:token` and `POST /api/v1/auth/invites/:token/accept` protected by `authRateLimitMiddleware` (`apps/api/src/middleware/security.ts`).
    *   Enforce strict privilege-escalation and owner-lockout guards: non-owners cannot grant `"*"`, assign `owner`, or grant permissions they do not themselves hold; cannot remove/deactivate the last active org-wide `owner`; invite acceptance checks for deleted roles/entities (`409 INVITE_ROLES_STALE`) and never overwrites an existing user's password on `kind = 'invite'`.
    *   Add **Settings → Team & Roles** UI in `apps/app/src/routes/settings/+page.svelte` and public `/invite/[token]/+page.svelte` (exempting `pathname.startsWith("/invite/")` from the unauthenticated `/login` redirect in `+layout.svelte`).
*   **G2D.1.5 (Unified Employee Portal Shell in `apps/app` & `apps/mobile`):**
    *   Add `/portal/+page.svelte` (Employee Portal home) and permission-driven navigation in `apps/app/src/routes/+layout.svelte`.
    *   Employee-only users (`surfaces` = `["employee"]`) land on `/portal` with a minimal self-service shell; dual-mode users (`["erp", "employee"]`) get an **ERP / My Workspace** switcher in the sidebar; zero-surface users (`[]`) see a dedicated *"No workspace access assigned — contact your administrator"* state without a redirect loop.
    *   Update `PATCH /api/v1/auth/preferences` (`apps/api/src/routes/auth.ts`) to accept `defaultView: "founder" | "cpa" | "employee"`.

### Milestone 2D.2 — Built-In `ext.people` & `ext.reimbursements` Modules + Tier-1 Form/Action Extensions
*   **G2D.2.1 (Tier-1 Declarative UI Extensions & Module Route Ports):**
    *   Extend `packages/contracts/src/ui-schema.ts` and `apps/app/src/lib/components/Tier1ScreenRenderer.svelte` with:
        *   `Tier1FormBlockSchema` (`type: "form"`, `sourcePath`, `submitPath`, `method: "PUT" | "PATCH"`, `permission?`, `fields`) for singleton edit screens like **My Profile**.
        *   `"file_attachment"` field type in `Tier1FieldSchema` (uploads via a module-relative `uploadPath` and binds the returned `attachmentSha256`).
        *   `Tier1RowActionSchema` (`id`, `labelEn`, `labelLocal?`, `method: "POST" | "PATCH"`, `pathTemplate`, `permission?`, `variant?`, `promptField?`, `visibleWhen?: { field, equals }`) on `Tier1TableBlockSchema` for Approve/Reject actions.
    *   Add optional `drafts?: ModuleDraftStagingPort` (`stageDraft`) and `attachments?: ModuleAttachmentPort` (`upload`, `download`) to `ModuleRouteContext`, wired in `apps/api/src/app.ts` to `runtime.drafts.createDraft` and `runtime.attachments`.
*   **G2D.2.2 (`ext.people` — Employee Directory & Self-Service Profile):**
    *   Implement `packages/core/src/modules/people-module.ts` (`id: "ext.people"`, `kind: "feature"`, `builtin: false`, opt-in per org).
    *   Declares `permissions`: `ext.people:read:own`, `ext.people:write:own`, `ext.people:read:all`, `ext.people:manage:all`.
    *   Declares `contributedRoles`: `employee` (`name: "Employee"`, grants `ext.people:read:own`, `ext.people:write:own`).
    *   Stores `employee_profile` records in `ops.module_records` (`uniqueKey: userId`), exposes `provideServices` (`getProfileByUserId`, `listDirectReports`), registers Tier-1 screens (**My Profile** on `surface: "employee"` using `type: "form"`, **People Directory** on `surface: "erp"`), and read-only MCP tools (`list_employees`, `get_employee_profile`).
*   **G2D.2.3 (`ext.reimbursements` — Employee Expense Claims & Approval):**
    *   Implement `packages/core/src/modules/reimbursements-module.ts` (`id: "ext.reimbursements"`, `kind: "feature"`, `builtin: false`, `requires: { "ext.people": "^0.1.0" }`).
    *   Declares `permissions`: `ext.reimbursements:read:own`, `ext.reimbursements:submit:own`, `ext.reimbursements:read:all`, `ext.reimbursements:approve:all`, and `defaultRoleGrants: { employee: ["ext.reimbursements:read:own", "ext.reimbursements:submit:own"], accountant: ["ext.reimbursements:read:all", "ext.reimbursements:approve:all"] }`.
    *   Handles receipt upload (`POST /receipts`, `ext.reimbursements:submit:own`) and ownership-checked receipt download (`GET /receipts/:sha256`) via `ctx.attachments` so `employee` never requires global `attachments:read`.
    *   Enforces `:own` ownership strictly server-side (`claimantUserId === ctx.principal.userId`), blocks self-approval unless `"*"` (`owner`), and on `POST /claims/:id/approve` stages a pending `expense_bill` draft via `ctx.drafts.stageDraft` with `idempotencyKey: "reimbursement:${claimId}"` and `initialWarnings: [{ code: "MISSING_CONTACT", ... }]` when `employee_profile.contactId` is unset.

---

## Non-Goals

*   **OAuth / OIDC / SAML Provider Modules (`auth.google`, `auth.microsoft`) & `sys.user_identities`:** Deferred to a dedicated OAuth phase (YAGNI — no dead identity tables in Phase 2D).
*   **Full Payroll, Thai Social Security (SSO/สปส.), or PND.1 Tax Withholding Calculations:** `ext.people` stores core employee profile and payout details only; payroll engines belong to a future `ext.payroll` module.
*   **Arbitrary Attribute-Based Policy DSL (ABAC / OPA):** Permission scoping is strictly `resource:action` + optional `:own` / `:all` suffix; PostgreSQL RLS continues to enforce tenant (`org_id`) isolation.
*   **SMTP Server Hosting or Transactional Email Templates:** Invite and password-reset flows work 100% via admin-copyable URLs; an optional `EmailDeliveryPort` may be wired later.
*   **Backward Compatibility with Legacy `RbacRole` / `minRole`:** ZeroERP is pre-launch (`v0.1.0` preview); we intentionally replace `RbacRole` and `minRole` cleanly without dual-path shims.

---

## Critical User Journeys (CUJs)

### CUJ 1: Admin Invites an Employee Scoped to One Entity
*   **Given:** An organization has two entities (`Acme TH Co., Ltd.` and `Acme SG Pte. Ltd.`) and `ext.people` enabled.
*   **When:** An org-wide `admin` opens **Settings → Team**, clicks **Invite User**, enters `alice@acme.co`, assigns the `Employee` role scoped to `Acme TH Co., Ltd.`, and generates an invite link.
*   **Then:** `POST /api/v1/users/invites` stores a SHA-256 hashed 32-byte random token in `sys.user_invites` (72-hour TTL) and returns `/invite/<token>`. Alice opens `/invite/<token>`, sets her Argon2id password (min 12 chars), logs in, and lands directly on `/portal` seeing only `Acme TH Co., Ltd.` and her Employee Portal screens (`My Profile`, `My Reimbursements`). Calling `GET /api/v1/ledger/trial-balance`, `GET /api/v1/dashboard/summary`, or passing `Acme SG`'s `X-ZeroERP-Entity-Id` returns `403`.

### CUJ 2: Admin Builds a Custom Role ("Sales Ops")
*   **Given:** An organization wants a salesperson who can draft customer invoices and view contacts/items, but cannot view expenses, bank accounts, or financial reports.
*   **When:** The `owner` opens **Settings → Roles**, creates `Sales Ops`, checks `contacts:read`, `contacts:write`, `items:read`, `documents:read`, `drafts:write`, and assigns it to Bob.
*   **Then:** Bob's ERP sidebar shows only Contacts, Items, Drafts, and Documents; `GET /api/v1/reports/*` and `POST /api/v1/drafts/:id/approve` return `403 FORBIDDEN_PERMISSION`.

### CUJ 3: Multi-Role User Switches Between ERP and Employee Portal
*   **Given:** Carol holds `[Accountant, Employee]` on `Acme TH Co., Ltd.`.
*   **When:** Carol logs in on Web or Capacitor Mobile.
*   **Then:** Carol sees the ERP accounting sidebar AND an **ERP / My Workspace** switcher. Switching to **My Workspace** opens `/portal` for her personal claims and profile; switching back returns to ERP.

### CUJ 4: Employee Submits a Reimbursement Claim → Draft Expense
*   **Given:** Alice (`Employee`) has an active `ext.people` profile and `ext.reimbursements` is enabled.
*   **When:** Alice uploads a receipt photo and submits a ฿1,250.00 claim on `/portal` → **My Reimbursements**.
*   **Then:** `POST /api/v1/m/ext.reimbursements/receipts` stores the receipt via `ctx.attachments.upload`, and `POST /api/v1/m/ext.reimbursements/my-claims` records the claim (`claimantUserId = alice.id`, `status = "submitted"`). Carol (`ext.reimbursements:approve:all`) clicks **Approve** in the ERP **Reimbursement Queue**; the module stages a pending `expense_bill` draft via `ctx.drafts.stageDraft` (`idempotencyKey: "reimbursement:${claimId}"`) and marks the claim `drafted` with `draftId`.

### CUJ 5: Departed Employee Deactivation & Password Reset
*   **Given:** Alice leaves `Acme TH` (or forgets her password).
*   **When:** An org-wide `admin` clicks **Deactivate** (or **Reset Password**) in **Settings → Team**.
*   **Then:** Deactivation sets `sys.org_memberships.is_active = false` (scoped to this org only) and immediately revokes all active `sys.sessions` for `(org_id, user_id)`, blocking both web cookies and mobile JWTs on the next request. Password reset issues a 1-hour single-use token in `sys.user_invites` (`kind = 'password_reset'`) that updates `password_hash`, revokes all active sessions for that user, and redirects to `/login`.

---

## Architecture & Technical Design

### 1. Forward-Only Database Migration (`packages/db/migrations/0009_phase2d_granular_rbac.sql`)

```sql
-- 1. sys.users default_view expansion
ALTER TABLE sys.users DROP CONSTRAINT IF EXISTS users_default_view_check;
ALTER TABLE sys.users
  ADD CONSTRAINT users_default_view_check CHECK (default_view IN ('founder', 'cpa', 'employee'));

-- 2. sys.org_memberships: per-org activation + composite unique key for composite FKs
ALTER TABLE sys.org_memberships
  ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT true,
  ADD CONSTRAINT org_memberships_org_id_id_key UNIQUE (org_id, id);

-- 3. sys.org_modules: track one-time module role/grant sync
ALTER TABLE sys.org_modules
  ADD COLUMN roles_synced_at TIMESTAMPTZ NULL;

-- 4. sys.roles
CREATE TABLE sys.roles (
  id               UUID PRIMARY KEY,
  org_id           UUID NOT NULL REFERENCES sys.orgs(id),
  slug             TEXT NOT NULL,
  name             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  source_module_id TEXT NULL,
  is_system        BOOLEAN NOT NULL DEFAULT false,
  is_locked        BOOLEAN NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug),
  UNIQUE (org_id, id)
);

-- 5. sys.role_permissions
CREATE TABLE sys.role_permissions (
  org_id     UUID NOT NULL,
  role_id    UUID NOT NULL,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission),
  FOREIGN KEY (org_id, role_id) REFERENCES sys.roles (org_id, id) ON DELETE CASCADE
);

-- 6. sys.org_membership_roles (multi-role + optional per-entity scoping)
CREATE TABLE sys.org_membership_roles (
  id            UUID PRIMARY KEY,
  org_id        UUID NOT NULL,
  membership_id UUID NOT NULL,
  role_id       UUID NOT NULL,
  entity_id     UUID NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, membership_id) REFERENCES sys.org_memberships (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, role_id)       REFERENCES sys.roles (org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, entity_id)     REFERENCES sys.entities (org_id, id) ON DELETE CASCADE,
  UNIQUE NULLS NOT DISTINCT (org_id, membership_id, role_id, entity_id)
);

-- 7. sys.user_invites (one-time invite & password-reset tokens)
CREATE TABLE sys.user_invites (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES sys.orgs(id),
  email                  TEXT NOT NULL,
  email_normalized       TEXT NOT NULL,
  display_name           TEXT NOT NULL DEFAULT '',
  kind                   TEXT NOT NULL CHECK (kind IN ('invite', 'password_reset')),
  token_hash             TEXT NOT NULL UNIQUE,
  target_user_id         UUID NULL REFERENCES sys.users(id),
  role_assignments_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_user_id     UUID NOT NULL REFERENCES sys.users(id),
  expires_at             TIMESTAMPTZ NOT NULL,
  consumed_at            TIMESTAMPTZ NULL,
  revoked_at             TIMESTAMPTZ NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Drop legacy role columns from sys.org_memberships
ALTER TABLE sys.org_memberships
  DROP COLUMN role,
  DROP COLUMN allow_accountant_approve;
```

**RLS Policies & Least-Privilege SQL Grants:**
*   Enable `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on `sys.roles`, `sys.role_permissions`, `sys.org_membership_roles`, and `sys.user_invites` using the codebase's standard tenant predicate:
    `org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`.
*   Explicit grants:
    *   `GRANT SELECT, INSERT, UPDATE, DELETE ON sys.roles, sys.role_permissions, sys.org_membership_roles TO zeroerp_app;`
    *   `GRANT SELECT, INSERT, UPDATE ON sys.user_invites TO zeroerp_app;` (revoke via `revoked_at`, no hard delete).
    *   `GRANT EXECUTE ON FUNCTION sys.resolve_invite_token(TEXT), sys.consume_invite_token(...) TO zeroerp_app;`
    *   **Zero privileges** on `sys.roles`, `sys.role_permissions`, `sys.org_membership_roles`, `sys.user_invites` for `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`, and `zeroerp_ledger_writer`.
*   **Pre-Auth `SECURITY DEFINER` Resolvers (updated in `0009`):**
    *   `sys.resolve_login(p_email_normalized)`, `sys.resolve_session(p_token_hash)`, and `sys.resolve_refresh_session(p_token_hash)` enforce `m.is_active = true` and return live `role_assignments_jsonb` (array of `{ roleId, roleSlug, roleName, entityId, permissions }`) joined from `sys.org_membership_roles` → `sys.roles` → `sys.role_permissions`.
    *   `sys.resolve_chat_binding(p_channel, p_external_user_id)` enforces `m.is_active = true` and returns the user's effective `permissions TEXT[]` for `(org_id, entity_id)` (union of org-wide + entity-matching roles).
    *   `sys.resolve_invite_token(p_token_hash)` returns non-sensitive preview (`id`, `org_id`, `org_name`, `email`, `display_name`, `kind`, `has_existing_user`, `expires_at`) when `consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()`.
    *   `sys.consume_invite_token(...)` atomically sets `consumed_at = now()` with `WHERE consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()`, preventing race-condition double acceptance.

### 2. Core Permission Catalog, Preset Roles & Route Mapping (`packages/contracts/src/primitives.ts`)

```ts
export const CORE_PERMISSIONS = [
  "dashboard:read",
  "contacts:read",
  "contacts:write",
  "items:read",
  "items:write",
  "attachments:read",
  "attachments:write",
  "drafts:read",
  "drafts:write",
  "drafts:approve",
  "documents:read",
  "documents:write",
  "documents:approve",
  "settlements:read",
  "settlements:write",
  "bank:read",
  "bank:reconcile",
  "ledger:read",
  "ledger:write",
  "reports:read",
  "entities:manage",
  "modules:manage",
  "connectors:read",
  "connectors:manage",
  "connectors:sync",
  "api_keys:manage",
  "users:manage",
  "roles:manage",
] as const;

export const ORG_SCOPED_PERMISSIONS = new Set<CorePermission>([
  "entities:manage",
  "modules:manage",
  "users:manage",
  "roles:manage",
]);
```

**Built-In Preset Roles Seeded Per Organization (`seedDefaultOrgRoles`):**
*   **`owner`** (`is_system: true`, `is_locked: true`): `["*"]`.
*   **`admin`** (`is_system: true`, `is_locked: false`): all 28 `CORE_PERMISSIONS` (exact strings, no `"*"`).
*   **`accountant`** (`is_system: true`, `is_locked: false`): `["dashboard:read", "contacts:read", "contacts:write", "items:read", "items:write", "attachments:read", "attachments:write", "drafts:read", "drafts:write", "documents:read", "documents:write", "settlements:read", "settlements:write", "bank:read", "bank:reconcile", "ledger:read", "ledger:write", "reports:read", "connectors:read", "connectors:sync"]` (`drafts:approve` / `documents:approve` can be toggled per-org in the Role Builder, replacing `allow_accountant_approve`).
*   **`member`** (`is_system: true`, `is_locked: false`): `["dashboard:read", "contacts:read", "items:read", "attachments:read", "attachments:write", "drafts:read", "drafts:write", "documents:read", "settlements:read"]`.

**API Route-to-Permission Mapping (`apps/api/src/routes/`):**

| Route Group | Read Permission | Write / Action Permission |
| :--- | :--- | :--- |
| `/api/v1/dashboard/*` | `dashboard:read` | — |
| `/api/v1/contacts/*` | `contacts:read` | `contacts:write` |
| `/api/v1/items/*` | `items:read` | `items:write` |
| `/api/v1/attachments/*` | `attachments:read` | `attachments:write` |
| `/api/v1/drafts/*` | `drafts:read` | `drafts:write` (create/patch/reject/restore), `drafts:approve` (approve) |
| `/api/v1/documents/*` | `documents:read` | `documents:write` (edit-correct/void/attach-tax-invoice/credit-note/einvoice), `documents:approve` |
| `/api/v1/settlements/*` | `settlements:read` | `settlements:write` |
| `/api/v1/bank-accounts/*`, `bank-imports`, `bank-reconciliation-links` | `bank:read` | `bank:reconcile` |
| `/api/v1/ledger/*` | `ledger:read` | `ledger:write` (accounts/manual-journals/periods/fx-rates) |
| `/api/v1/reports/*`, `/api/v1/tax-documents/*` | `reports:read` | — |
| `/api/v1/entities/*` | authenticated human (filtered) | `entities:manage` (org-wide) |
| `/api/v1/modules/*` | authenticated human (filtered) | `modules:manage` (org-wide) |
| `/api/v1/connectors/*` | `connectors:read` | `connectors:manage` (create/update/delete), `connectors:sync` |
| `/api/v1/auth/api-keys/*` | `api_keys:manage` | `api_keys:manage` |
| `/api/v1/auth/chat-pairing/*` | — | `drafts:write` |
| `/api/v1/users/*` | `users:manage` (org-wide) | `users:manage` (org-wide) |
| `/api/v1/roles/*`, `/api/v1/permissions` | `roles:manage` (org-wide) | `roles:manage` (org-wide) |
| `/api/v1/m/:moduleId/*` | `requireHuman()` (module router enforces its own `permission`) | module router enforces `permission` |

### 3. Principal Resolution & Invite Acceptance Rules (`apps/api`)

*   **Live resolution on every request:** Mobile access JWTs carry only `{ sub: userId, orgId, sid: sessionId }`. Both `resolveCookieSession` and `resolveBearerToken` query PostgreSQL via `sys.resolve_session` / session lookup so `m.is_active = false` or role edits take effect immediately.
*   **`principalHasPermission(principal, permission, entityId?)`:**
    1.  Returns `false` if `principal.actorType !== "human"`.
    2.  If `ORG_SCOPED_PERMISSIONS.has(permission)`, checks ONLY assignments where `a.entityId === null`.
    3.  Otherwise, checks assignments where `a.entityId === null || (entityId !== undefined && a.entityId === entityId)`.
    4.  Returns `true` if any matching assignment contains `"*"` or exact `permission`.
*   **`POST /api/v1/auth/invites/:token/accept` semantics:**
    *   `kind = 'invite'` + **new user** (`email_normalized` not in `sys.users`): requires `password` (min 12 chars, Argon2id) + `displayName`; validates every `roleId`/`entityId` in `role_assignments_jsonb` still exists (`409 INVITE_ROLES_STALE` if not); creates `sys.users`, `sys.org_memberships`, and `sys.org_membership_roles`; consumes token; logs user in.
    *   `kind = 'invite'` + **existing user**: **NEVER** overwrites `password_hash`; requires verifying existing `password` (returning `401` on mismatch, or `409 ALREADY_ORG_MEMBER` if already active in that org); attaches membership + roles; consumes token; logs user in.
    *   `kind = 'password_reset'`: requires `target_user_id IS NOT NULL` + new `password` (min 12 chars); updates `sys.users.password_hash`; revokes all active `sys.sessions` for `target_user_id`; consumes token; returns `{ ok: true, redirectTo: "/login" }`.

### 4. `@zeroerp/module-sdk` Contract Upgrades & Route Ports

*   **`packages/contracts/src/module.ts`:**
    *   `ZeroErpModule` gains `permissions?: readonly ModulePermissionDefinition[]`, `contributedRoles?: readonly ModuleContributedRoleDefinition[]`, and `defaultRoleGrants?: Readonly<Record<string, readonly PermissionString[]>>`.
    *   `ModuleRouteContext` standardizes on:
        ```ts
        export interface ModuleRouteContext {
          readonly orgId: UUIDv7;
          readonly entityId: UUIDv7;
          readonly principal: {
            readonly userId: UUIDv7;
            readonly permissions: readonly string[];
            hasPermission(permission: string): boolean;
          };
          readonly modules: ModuleServiceAccessor;
          readonly storage: ModuleStoragePort;
          readonly drafts?: ModuleDraftStagingPort;
          readonly attachments?: ModuleAttachmentPort;
        }
        ```
*   **`packages/contracts/src/ui-schema.ts`:**
    *   Replace `minRole` with `permission?: PermissionString`, replace `rbacRoleSatisfies` with `permissionsSatisfy(granted, required)`.
    *   Add `surface: z.enum(["erp", "employee", "both"]).default("erp")` to `ModuleNavSlotSchema`.
    *   In Milestone 2D.2, add `Tier1FormBlockSchema` (`type: "form"`), `"file_attachment"` to `Tier1FieldSchema.type`, and `rowActions?: Tier1RowAction[]` to `Tier1TableBlockSchema`.
*   **`packages/runtime/src/module-registry.ts`:**
    *   `setModuleEnabled`: when enabling a module whose `sys.org_modules.roles_synced_at IS NULL`, idempotently insert missing `contributedRoles` and `defaultRoleGrants` (resolving target role slugs in `sys.roles`) and set `roles_synced_at = now()`.
    *   `listOrgModules(db, orgId, effectivePermissions, opts)`: filters `navItems`, `tier1Schemas`, `tier2Pages`, AND strips unauthorized `createForm`, `deleteAction`, and `rowActions` from returned blocks.

### 5. Unified Employee Portal UI (`apps/app` & `apps/mobile`)

*   `GET /api/v1/auth/me` returns `orgPermissions: string[]`, `entityPermissions: Record<UUIDv7, string[]>`, and `entities` (filtered to accessible entities). `apps/app/src/lib/state/workspace.svelte.ts` computes `effectivePermissions` and `surfaces: ("erp" | "employee")[]` for the selected entity.
*   In `apps/app/src/routes/+layout.svelte`:
    *   Exempt `pathname === "/login" || pathname.startsWith("/invite/")` from the unauthenticated `/api/v1/auth/me` redirect.
    *   **Employee-only** (`surfaces` = `["employee"]`): redirect `/` and ERP paths to `/portal`; render minimal Employee Portal nav with only `surface: "employee" | "both"` items.
    *   **Dual-mode** (`["erp", "employee"]`): render ERP sidebar with an **ERP / My Workspace** switcher.
    *   **Zero-surface** (`[]`): render a clean *"No workspace access assigned — contact your administrator"* empty state (never redirect-looping).

### 6. Milestone 2D.2 Built-In Modules (`packages/core/src/modules/`)

*   **`ext.people` (`people-module.ts`, `builtin: false`):**
    *   `recordSchemas`: `employee_profile` (`v1`, `uniqueKey: userId`).
    *   Routes: `GET /me` (`ext.people:read:own`), `PUT /me` (`ext.people:write:own`, self-editable fields only), `GET /profiles` (`ext.people:read:all`), `POST /profiles` & `PATCH /profiles/:id` (`ext.people:manage:all`), `GET /summary` (`ext.people:read:all`).
    *   `provideServices`: `{ getProfileByUserId, listDirectReports }`.
*   **`ext.reimbursements` (`reimbursements-module.ts`, `builtin: false`, `requires: { "ext.people": "^0.1.0" }`):**
    *   `recordSchemas`: `reimbursement_claim` (`v1`).
    *   Routes: `POST /receipts` (`ext.reimbursements:submit:own`), `GET /receipts/:sha256` (ownership-checked `:own` or `:all` via `ctx.attachments`), `GET /my-claims` (`ext.reimbursements:read:own`), `POST /my-claims` (`ext.reimbursements:submit:own`, validates active `ext.people` profile, forces `claimantUserId = ctx.principal.userId`), `GET /claims` & `GET /summary` (`ext.reimbursements:read:all`), `POST /claims/:id/approve` (`ext.reimbursements:approve:all` — blocks self-approval unless `"*"`, calls `ctx.drafts.stageDraft({ kind: "expense_bill", idempotencyKey: "reimbursement:${claimId}", payload: { documentDate: claim.expenseDate, currency: claim.currency, totalAmount: claim.amountTx, memo: claim.description, contactId: profile.contactId ?? null, category: claim.category }, attachmentSha256: claim.attachmentSha256, initialWarnings: profile.contactId ? [] : [{ code: "MISSING_CONTACT", message: "Employee profile has no linked AP contact." }] })`, transitions claim to `drafted`), `POST /claims/:id/reject` (`ext.reimbursements:approve:all`).

---

## Non-Functional Requirements & Risks

| Risk | Severity | Mitigation |
| :--- | :--- | :--- |
| **Owner Lockout** | High | Lock `owner` role (`is_locked = true`); reject removing/deactivating the last active org-wide `owner` inside a locked org transaction. |
| **Privilege Escalation (Role Builder / Invite / Entity Admin)** | High | Non-owners cannot grant `"*"`, assign `owner`, or grant permissions they lack. Org-level permissions (`users:manage`, `roles:manage`, `entities:manage`, `modules:manage`) require an org-wide (`entity_id IS NULL`) role assignment. |
| **Cross-Org Account Takeover via Invite** | High | Existing-user `invite` acceptance NEVER overwrites `password_hash`; requires verifying existing password. Deactivation is per-org (`sys.org_memberships.is_active`), never locking users out of other orgs. |
| **Entity Boundary Bypass (`X-ZeroERP-Entity-Id`)** | High | `requireEntity(db)` verifies role assignment entity membership before any entity-scoped handler runs; `principalHasPermission` only unions roles matching `entity_id IS NULL OR entity_id = currentEntityId`. |
| **Invite / Reset Token Replay or Brute Force** | High | 32-byte random token stored as SHA-256 hash; atomic `consumed_at` update; 72h invite / 1h reset TTL; `authRateLimitMiddleware` applied to `GET`/`POST /api/v1/auth/invites/*`; password reset revokes all active sessions. |
| **Stale Mobile JWT After Revocation** | High | Access JWT carries only `{ sub, orgId, sid }`; `resolveBearerToken` resolves live `is_active` and `roleAssignments` from PostgreSQL on every request. |
| **Attachment Leakage to Employees** | Medium | `ext.reimbursements` uploads/downloads receipts via `ctx.attachments` with claim-ownership checks; `employee` role never receives global `attachments:read`. |
| **Duplicate Drafts / Self-Approval / Float Math** | Medium | Idempotent `idempotencyKey: "reimbursement:${claimId}"`; self-approval rejected unless `"*"`; all amounts validated via `DecimalStringSchema` and aggregated with `Decimal.js`. |

---

## Detailed Implementation Plan

### Milestone 2D.1 — Granular Multi-Role RBAC, User Management & Employee Portal Shell
1.  **Contracts (`packages/contracts`):**
    *   `src/primitives.ts`: Replace `RbacRoleSchema` with `PermissionStringSchema`, `CORE_PERMISSIONS`, `ORG_SCOPED_PERMISSIONS`, `CorePermission`, `RoleAssignmentSummarySchema`.
    *   `src/ui-schema.ts`: Replace `minRole` with `permission`, replace `rbacRoleSatisfies` with `permissionsSatisfy`, add `surface` to `ModuleNavSlotSchema`.
    *   `src/module.ts` & `src/ports.ts`: Add `permissions`, `contributedRoles`, `defaultRoleGrants` to `ZeroErpModule`; update `ModuleRouteContext.principal` and `ChatBindingRbacPort`.
2.  **Database (`packages/db`):**
    *   Add `migrations/0009_phase2d_granular_rbac.sql` with tables, RLS policies, explicit SQL `GRANT`s, and updated `SECURITY DEFINER` resolvers (`resolve_login`, `resolve_session`, `resolve_refresh_session`, `resolve_chat_binding`, `resolve_invite_token`, `consume_invite_token`).
    *   Add `seedDefaultOrgRoles` helper used by `bootstrap.ts` and `seed.ts`; regenerate `packages/db/src/generated/db.d.ts`.
3.  **Module SDK, Runtime & Channels (`packages/module-sdk`, `packages/runtime`, `packages/core`, `packages/channels`):**
    *   Update `packages/module-sdk/src/{router,builders,test-harness}.ts` for `permission` strings and `ctx.principal`.
    *   Update `packages/core/src/modules/budgets-module.ts` to declare module `permissions` and replace `minRole`.
    *   Update `packages/runtime/src/module-registry.ts` (`setModuleEnabled` role sync via `roles_synced_at`, `listOrgModules` permission filtering) and `packages/runtime/src/index.ts` (`ChatBindingRbacPort`).
    *   Update `packages/channels/src/{telegram,line}.ts` to check `permissionsSatisfy(permissions, "drafts:approve")`.
4.  **API (`apps/api`):**
    *   Update `services/auth.service.ts` (minimal JWTs, live DB role/active resolution, `UserManagementService`, `RoleService`), `middleware/auth.ts` (`requireHuman`, `requirePermission`, entity-role check in `requireEntity`), and `middleware/security.ts` (rate limit `/api/v1/auth/invites/*`).
    *   Migrate all route files (`app.ts` `/api/v1/m/:moduleId/*`, `auth.ts` + `PATCH /preferences` `"employee"`, `ledger.ts`, `documents.ts`, `drafts.ts`, `reports.ts` including `tax-documents`, `settlements.ts`, `bank-accounts.ts`, `contacts.ts`, `items.ts`, `attachments.ts`, `dashboard.ts`, `modules.ts`, `connectors.ts`, `entities.ts`, `webhooks.ts`).
    *   Mount `routes/users.ts` at `/api/v1/users`, `routes/roles.ts` at `/api/v1/roles` + `/api/v1/permissions`, and `/api/v1/auth/invites/:token*`; regenerate OpenAPI `schema.d.ts`.
5.  **Frontend (`apps/app`):**
    *   Update `apps/app/src/lib/state/workspace.svelte.ts` (`orgPermissions`, `entityPermissions`, `hasPermission()`, `surfaces`, active surface mode).
    *   Add `/invite/[token]/+page.svelte` and exempt `/invite/` in `+layout.svelte`.
    *   Add `/portal/+page.svelte`, Employee-only shell, ERP / My Workspace switcher, zero-surface empty state, and permission-filtered nav.
    *   Add **Settings → Team & Roles** UI (invite link modal, multi-role + entity assignment, deactivate/reset, Role Builder).

### Milestone 2D.2 — Tier-1 Extensions + Built-In `ext.people` & `ext.reimbursements` Modules
1.  Extend `packages/contracts/src/ui-schema.ts` (`form` block, `file_attachment` field, `rowActions`) + `apps/app/src/lib/components/Tier1ScreenRenderer.svelte`, and wire `ctx.drafts` + `ctx.attachments` in `apps/api/src/app.ts`.
2.  Implement `packages/core/src/modules/people-module.ts` (`ext.people`, `builtin: false`) and `packages/core/src/modules/reimbursements-module.ts` (`ext.reimbursements`, `builtin: false`), export from `packages/core/src/index.ts`, and register in `apps/api/src/index.ts` and `apps/cli/src/index.ts`.
3.  Add zero-DB unit tests (`createModuleTestHarness`) and DB integration tests covering `ext.people` + `ext.reimbursements` end-to-end.

---

## Verification Plan

1.  **Static & Architectural Checks:** `bun run lint`, `bun run lint:deps`, `bun run typecheck`, `bun run build`.
2.  **Unit & SDK Tests (`bun run test`):**
    *   `packages/module-sdk`: permission enforcement, `:own` isolation, `surface` schema validation, `form`/`rowActions` schema validation.
    *   `packages/core`: `ext.people` profile self-edit boundaries; `ext.reimbursements` `:own` isolation, self-approval block, idempotent draft staging, `Decimal.js` math.
    *   `packages/channels`: Telegram/LINE approval check via `drafts:approve`.
3.  **DB & API Integration Tests (`bun run test:db`):**
    *   Fresh migration `0001`–`0009` + RLS/GRANT enforcement (`zeroerp_mcp_ro_draft` denied on `sys.roles`/`sys.user_invites`).
    *   Multi-role permission union + per-entity isolation (Entity A employee gets `403` on Entity B and on all ERP routes).
    *   Invite & password-reset lifecycle (new vs existing user password protection, single-use atomic consumption, `409 INVITE_ROLES_STALE`, rate limiting, immediate session revocation on reset/per-org deactivation).
    *   Privilege-escalation guards (non-owner cannot assign `owner` or grant unheld permissions; entity-scoped admin blocked from org-level `users:manage`; cannot remove last active `owner`).
    *   Module enable/disable role sync (`ext.people` creates `employee` role once via `roles_synced_at`; `ext.reimbursements` grants default submit permissions without overwriting admin edits on re-enable).
4.  **Frontend Tests (`bun run test:app`):**
    *   Employee-only user redirects to `/portal` with zero ERP nav items; dual-mode user sees ERP / My Workspace switcher; zero-surface user sees empty state without redirect loop; `/invite/[token]` renders without `/login` redirect.
