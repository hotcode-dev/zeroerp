# ZeroERP Phase 2B Design Specification: Native Mobile (Capacitor) & Clean-Room Self-Hosted OTA

*   **Author:** ZeroERP Engineering
*   **Status:** EGM Reviewed & Hardened (Ready for Implementation)
*   **Date:** 2026-12-13
*   **Baseline:** [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) (Phase 1A/1B) + [zeroerp_v2_operational_close.md](./zeroerp_v2_operational_close.md) (Phase 2.0–2.3) + [zeroerp_v2a_global_launch_and_plugins.md](./zeroerp_v2a_global_launch_and_plugins.md) (Phase 2A)

---

## Overview

Phases 1 through 2A delivered ZeroERP's immutable double-entry ledger, Thailand (`@zeroerp/pack-th`) and Global (`@zeroerp/pack-global`) localization packs, operational monthly close, external connectors, public Plugin Software Development Kit (SDK) with Tier-1 declarative User Interface (UI), and SvelteKit Single-Page Application (SPA) served by `apps/api`.

**Phase 2B** brings ZeroERP to native iOS and Android devices via **Capacitor** with a **server-URL-first onboarding flow** and a **clean-room Apache 2.0 Over-The-Air (OTA) update server (`@zeroerp/ota`)**, delivered across four incremental milestones:

1.  **Milestone 2B.1 — API Mobile Readiness (CORS, Dual Client-Version Guard & Refresh-Token Family Revocation):** Hardens `apps/api` and `packages/db` (migration `0007`) so cross-origin Capacitor WebViews authenticate via short-lived JSON Web Token (JWT) Bearer tokens with 30-day rotating refresh-token families, replay detection, Cross-Origin Resource Sharing (CORS) allowlisting, and separate web-bundle vs. native-binary `426 Upgrade Required` enforcement.
2.  **Milestone 2B.2 — Dual-Surface SPA Runtime (`apps/app` Web + Native Bridge):** Updates `apps/app` to run identically on same-origin Web (HttpOnly cookie) and bundled Capacitor Native (`jwt_bearer` + OS Keychain/Keystore), adding a Server-URL-First connection screen, a unified `authorizedFetch()` with single-flight `401` refresh, native file-share export, and native camera receipt capture.
3.  **Milestone 2B.3 — Capacitor Native Shells (`apps/mobile`):** Adds an isolated `apps/mobile` workspace wrapping `apps/app/build` into signed iOS and Android binaries with safe-area insets, status-bar theme synchronization, Android SDK 35 edge-to-edge support, App Store Guideline 2.5.2 and Privacy Manifest compliance, and environment-driven white-label builds.
4.  **Milestone 2B.4 — Clean-Room Apache 2.0 `@zeroerp/ota` Server & Health-Gated Rollout:** Ships a zero-database `@zeroerp/ota` package implementing the `@capgo/capacitor-updater` update protocol over a dedicated `OtaObjectStore` (local filesystem / S3 / Cloudflare R2), offline Ed25519 manifest signing in Continuous Integration (CI) with key rotation, client-side `@noble/ed25519` + Capgo native SHA-256 checksum verification, and local-hydration-gated `notifyAppReady()` with automatic rollback.

---

## The Problem

Four concrete gaps prevent founders and Certified Public Accountants (CPAs) from using ZeroERP as a native mobile app today:

1.  **`apps/api` blocks Capacitor WebView origins and conflates web vs. native versions:** `apps/api/src/app.ts` has no CORS middleware, so cross-origin requests from `capacitor://localhost` (iOS) or `https://localhost` (Android) to a remote ZeroERP server fail preflight checks. Additionally, `clientVersionGuard` in `apps/api/src/middleware/auth.ts` only reads a single `X-ZeroERP-Client-Version: <web|native>:<semver>` header, so a mobile client cannot report both its native store binary version and its OTA web bundle version on the same request.
2.  **Refresh-token rotation lacks replay detection and mobile TTL separation:** `AuthService.rotateRefreshToken` in `apps/api/src/services/auth.service.ts` revokes only the single presented session row using `sys.resolve_session` (which filters `revoked_at IS NULL`) and uses one shared 14-day `sessionTtlSec` for both `web_cookie` and `jwt_bearer`. If an attacker replays an already-rotated refresh token, the server returns `401` without revoking active descendant sessions, and mobile users must re-authenticate every 14 days instead of 30 days.
3.  **`apps/app` assumes same-origin cookies and desktop browser downloads:** `apps/app/src/lib/api/client.ts` calls relative paths (`/api/v1/...`) with `credentials: "include"`, hardcodes `WEB_CLIENT_VERSION = "web:0.1.0"`, has no `serverUrl` configuration or `Authorization: Bearer` refresh flow, and downloads files via `URL.createObjectURL` + `<a download>` (which fails or silently drops files inside iOS WKWebView and Android WebView).
4.  **No native shell or license-clean OTA update path exists:** Shipping UI bugfixes or new Tier-1 plugin screens to mobile users through Apple App Store and Google Play review queues takes days per release. Existing third-party self-hosted Capgo server implementations carry AGPL or proprietary restrictions incompatible with ZeroERP's Apache 2.0 license.

---

## Goals

### Milestone 2B.1 — API Mobile Readiness & Migration `0007`
*   **G2B.1.1 (Explicit Capacitor CORS):** Mount Hono `cors()` middleware on `/api/*` (excluding `/api/v1/webhooks/*`) and `/runtime-config.json` in `apps/api/src/app.ts`. Allow configurable `ZEROERP_CORS_ALLOWED_ORIGINS` (defaulting to `[publicOrigin, "capacitor://localhost", "https://localhost"]`, adding `"http://localhost"` only when `NODE_ENV !== "production"`). Emit `Access-Control-Allow-Credentials: true` only for `publicOrigin` (and explicit web origins), `credentials: false` for Capacitor origins, never emit `*`, and always emit `Vary: Origin`.
*   **G2B.1.2 (Dual Web + Native Version Guard):** Extend `clientVersionGuard` to validate both `X-ZeroERP-Native-Version: <semver>` (against `minNativeVersion`, falling back to `X-ZeroERP-Client-Version: native:<semver>`) and `X-ZeroERP-Client-Version: web:<semver>` (against `minWebVersion`). Exempt `/api/v1/meta/compatibility`, `/api/v1/health`, `/api/v1/health/ready`, and `/api/ota/*` from `426`. Include `upgradeTarget: "web" | "native"` in `426 CLIENT_UPGRADE_REQUIRED` responses.
*   **G2B.1.3 (Refresh-Token Family Replay Detection & 30-Day Mobile TTL):** Add forward-only migration `0007_phase2b_session_families.sql` adding `family_id UUID NOT NULL` (backfilled to `id`) and `SECURITY DEFINER` function `sys.resolve_refresh_session(p_refresh_hash TEXT)` returning revoked rows so `AuthService.rotateRefreshToken` revokes the entire `family_id` on replay or concurrent rotation race. Keep `AuthServiceConfig.sessionTtlSec` (14 days for `web_cookie`) and add `refreshTokenTtlSec` (30 days for `jwt_bearer`). Keep `GET /api/v1/meta/compatibility` unchanged (zero OpenAPI churn and zero Split-Trust OTA redirection risk).

### Milestone 2B.2 — Dual-Surface SPA Runtime (`apps/app`)
*   **G2B.2.1 (Lazy-Loaded Platform Bridge):** Add `apps/app/src/lib/platform/` (`bridge.ts`, `url.ts`, `ota.ts`) with version-pinned Capacitor plugin packages installed in both `apps/app/package.json` and `apps/mobile/package.json`, loaded exclusively via lazy `await import(...)` behind `if (isNativePlatform())` guards. Keep initial web bundle overhead `< 20 KB` gzipped, pass `scripts/check-spa-purity.ts`, and run `vitest` in `happy-dom` without native runtimes.
*   **G2B.2.2 (Server-URL-First Onboarding & Bearer Auth):** Add a Server URL connection step inside `/login` (shown automatically on native when no `serverUrl` is saved, and accessible via "Switch Server"). Enforce `https://` in release builds, probe `GET <serverUrl>/api/v1/meta/compatibility` (5-second timeout, validating `apiVersion === "1"` and `minNativeVersion`), and authenticate via `POST /api/v1/auth/login` with `surface: "jwt_bearer"`, storing tokens in OS Keychain (`AfterFirstUnlockThisDeviceOnly`) / Android Keystore (`allowBackup="false"`).
*   **G2B.2.3 (Unified `authorizedFetch` & Single-Flight `401` Refresh):** Centralize URL prefixing, headers, `credentials`, `authEpoch` race guard, `Request.clone()`/`FormData` retry safety, and native-only single-flight `401` refresh into one `authorizedFetch()` helper in `apps/app/src/lib/api/client.ts` used by `apiFetch`, `createTypedApiClient`, `apiDownload`, and `loadRuntimeConfig`.
*   **G2B.2.4 (Mobile Viewport, Safe Areas, Camera & `426` Split):** Add `viewport-fit=cover`, safe-area CSS insets, `@capacitor/status-bar` theme sync, Android hardware back-button routing, native receipt capture in `/inbox` (uploading `photo.webPath` to `POST /api/v1/attachments`), native file share in `apiDownload`, and `upgradeTarget`-aware `426` banner actions in `+layout.svelte`.

### Milestone 2B.3 — Capacitor Native Shells (`apps/mobile`)
*   **G2B.3.1 (Isolated Mobile Workspace):** Create `apps/mobile/` with `capacitor.config.ts` pointing `webDir: "../app/build"`, iOS (`ios/`) and Android (`android/`) native projects, `zeroerp://` deep-link scheme, strict App Transport Security (ATS), Android `network_security_config.xml` (cleartext disabled in release), `android:allowBackup="false"`, and Android SDK 35 edge-to-edge inset configuration.
*   **G2B.3.2 (Split-Trust, Key Rotation & Store Compliance):** Pin an array of `{ kid, publicKeyPem }` Ed25519 OTA public keys at build time via `ZEROERP_OTA_PUBLIC_KEYS` (enabling zero-downtime CI key rotation without bricking deployed binaries). Include Apple `PrivacyInfo.xcprivacy` (`CA92.1` UserDefaults, `C617.1` FileTimestamp), `ITSAppUsesNonExemptEncryption`, and App Store Guideline 2.1 reviewer demo credentials in the release runbook. Guarantee mobile executes first-party assets only (Tier-1 declarative JSON plugin UI only).
*   **G2B.3.3 (Environment-Driven White-Label Builds):** Read `ZEROERP_APP_ID`, `ZEROERP_APP_NAME`, `ZEROERP_DEFAULT_SERVER_URL`, `ZEROERP_OTA_URL`, and `ZEROERP_OTA_PUBLIC_KEYS` from `process.env` in `apps/mobile/capacitor.config.ts` and `apps/app/vite.config.ts` so self-hosters can produce white-label builds without a fragile Xcode/Gradle mutation script.

### Milestone 2B.4 — Clean-Room Apache 2.0 `@zeroerp/ota` & Health-Gated Rollout
*   **G2B.4.1 (Zero-DB Apache 2.0 OTA Router):** Create `packages/ota` (Layer 3, depending only on `@zeroerp/contracts`, `hono`, `zod`, and `@aws-sdk/client-s3` for S3/R2) backed by a 3-method `OtaObjectStore` (`getBytes`, `getStream`, `putObject` with atomic local-FS `rename()` and S3/R2 `PutObjectCommand`, strictly scoped to the `ota/` prefix). Implement `POST /api/ota/latest` and `GET /api/ota/bundles/:channel/:version.zip`, mounted inside `apps/api` when `ZEROERP_OTA_ENABLED=true`.
*   **G2B.4.2 (Offline Ed25519 Manifest Signing & Client-Side Verification):** Provide `packages/ota/src/cli.ts` (`keygen`, `sign`, `publish`, `verify`) that zips `apps/app/build`, computes SHA-256, signs the canonical manifest JSON (containing `kid`, `channel`, `version`, `minNativeVersion`, `sha256`, `sizeBytes`, `bundleKey`, `releasedAt`) with an offline Ed25519 private key (`node:crypto`), and publishes the bundle + manifest to `OtaObjectStore`. The runtime OTA server holds only the public key(s) and verifies `manifestSignature` before serving.
*   **G2B.4.3 (Local-Hydration-Gated `notifyAppReady()` & Automatic Rollback):** `apps/app/src/lib/platform/ota.ts` calls `CapacitorUpdater.notifyAppReady()` once SvelteKit's root layout mounts without fatal JS boot errors (zero network dependency, so offline boots and `426 native` responses never cause false web-bundle reverts). Faulty bundles that fail to hydrate within `appReadyTimeout: 10000` (10 seconds) are automatically reverted by `@capgo/capacitor-updater` to the previous known-good or built-in store bundle.

---

## Non-Goals

The following are explicitly out of scope for Phase 2B:
*   **Offline-First Local Ledger or SQLite Sync:** ZeroERP remains online-first; mobile does not cache mutable financial ledgers or stage offline drafts in SQLite.
*   **Push Notifications (APNs / FCM):** Approval notifications continue via Telegram and LINE channels from Phase 1B; native push device tokens are deferred to Phase 2B+ / Phase 3 Cloud.
*   **Biometric Lock Gate (Face ID / Touch ID on resume):** Tokens are protected by OS Keychain/Keystore, but a mandatory biometric unlock overlay on every foreground resume is deferred.
*   **OTA Telemetry Ingestion (`POST /api/ota/stats`):** Disabled via `statsUrl: ""` in `@capgo/capacitor-updater` to avoid an unauthenticated log-flood endpoint on `apps/api`.
*   **Phase 2C:** ETDA PDF/A-3 + UN/CEFACT CII XML signing, UBL 2.1 / PEPPOL BIS 3.0 transport, and self-hosted Web Tier-2 pure HTML/CSS/JS plugin pages (`/p/[pluginId]/[...subpath]`).
*   **Phase 3 (Out-of-Tree Commercial Cloud):** Multi-tenant SaaS control plane, managed App Store distribution per tenant, and billing.
*   **Automated Store Submission (Fastlane Match / Supply):** Phase 2B delivers reproducible native configs and an operator runbook; CI store uploads are configured per release org.

---

## Resolved Decisions (Formerly Open Questions)

*   **Default Official Mobile Bundle ID:** `dev.hotcode.zeroerp` (configurable via `ZEROERP_APP_ID` for white-label builds).
*   **Capacitor Major Version:** Use the latest stable Capacitor major release (Capacitor v7+ / newest available at implementation time, targeting current App Store Xcode / iOS SDK and Android SDK 35+ requirements).

---

## Critical User Journeys (CUJs)

### CUJ 1: Server-URL-First Onboarding & Mobile Login
*   **Given:** A founder installs the ZeroERP iOS/Android app from the App Store / Play Store for the first time.
*   **When:** The founder opens the app, enters their self-hosted server URL (`https://erp.acme.co`), taps **Connect**, verifies the server status badge (`ZeroERP API v0.1.0`), and signs in with email and password.
*   **Then:** The app probes `GET https://erp.acme.co/api/v1/meta/compatibility`, persists the normalized origin in `@capacitor/preferences`, calls `POST https://erp.acme.co/api/v1/auth/login` with `surface: "jwt_bearer"`, stores `{ accessToken, refreshToken }` in OS Keychain (`AfterFirstUnlockThisDeviceOnly`) / Android Keystore, and opens the Close Cockpit with `Authorization: Bearer` headers and safe-area spacing.

### CUJ 2: Silent Token Refresh & Replay-Attack Neutralization
*   **Given:** A mobile user's 15-minute JWT access token has expired while the app was backgrounded, and three dashboard widgets fire API requests simultaneously upon foregrounding.
*   **When:** All three requests receive `401 UNAUTHORIZED`.
*   **Then:** `authorizedFetch()` coalesces them behind a single `POST /api/v1/auth/refresh` request, persists the rotated `(accessToken, refreshToken)` pair, and retries all three requests transparently. If a stolen copy of the old refresh token is later replayed (even after expiry or in a concurrent race), `AuthService.rotateRefreshToken` detects the revoked `refresh_token_hash`, revokes every session sharing that `family_id`, logs a `WARN` event with `traceId`, and returns `401`.

### CUJ 3: Mobile Receipt Capture & Native PDF/CSV Share
*   **Given:** A founder is signed in on the mobile app and receives a printed restaurant tax invoice.
*   **When:** The founder taps **Capture Receipt** in `/inbox`, takes a photo via `@capacitor/camera`, uploads the `photo.webPath` blob as `multipart/form-data` (`file` + `extract`) to `POST /api/v1/attachments`, and later opens `/reports` to export a VAT summary or CPA Review Pack.
*   **Then:** The attachment uploads with `Authorization: Bearer` and `X-ZeroERP-Entity-Id`, enqueuing `ocr.extract` to stage a draft; exporting a report writes the binary to `Directory.Cache` via `@capacitor/filesystem` and opens the OS share sheet via `@capacitor/share`.

### CUJ 4: Signed OTA Bundle Rollout & Faulty-Bundle Auto-Revert
*   **Given:** CI builds `apps/app/build` (`web:0.1.1`), signs the canonical manifest offline with the active Ed25519 release key (`kid`) via `zeroerp-ota publish`, and writes `ota/bundles/production/0.1.1.zip` + `ota/channels/production/latest.json` into `OtaObjectStore`.
*   **When:** A mobile device on `version_build: "0.1.0"` (native) / `version_name: "builtin"` calls `POST /api/ota/latest`.
*   **Then:** `@zeroerp/ota` verifies `manifestSignature` and `minNativeVersion <= 0.1.0` and returns the signed manifest + bundle URL; `ota.ts` verifies `manifestSignature` via lazy-loaded `@noble/ed25519` against the binary-pinned Ed25519 keyset, checks `manifest.channel === expectedChannel`, `nativeVersion >= manifest.minNativeVersion`, `https://` URL (in release), and client-side monotonic semver (`0.1.1 > 0.1.0`), then calls `CapacitorUpdater.download({ url, version, checksum: sha256 })` followed by `CapacitorUpdater.next({ id: bundle.id })`. On next launch, if SvelteKit hydrates cleanly, `notifyAppReady()` commits `0.1.1`; if a broken bundle fails to hydrate within 10 seconds, Capgo automatically reverts to the embedded store bundle.

---

## Architecture & Technical Design

### 1. Workspace Dependency Graph (4-Layer Acyclic Model)

Phase 2B introduces one Layer 3 package (`packages/ota`) and one Layer 4 native shell app (`apps/mobile`). `@zeroerp/ota` has zero dependency on `@zeroerp/db`.

```mermaid
flowchart TD
  subgraph L0["Layer 0: Pure Contracts"]
    C["@zeroerp/contracts"]
  end
  subgraph L1["Layer 1: Persistence & Ports"]
    DB["@zeroerp/db (Migration 0007)"]
  end
  subgraph L3["Layer 3: Adapters & OTA"]
    OTA["@zeroerp/ota (NEW — Apache 2.0, zero-DB)"]
  end
  subgraph L4["Layer 4: Applications"]
    API["apps/api (CORS, Dual 426, Optional /api/ota)"]
    APP["apps/app (SvelteKit SPA + Lazy Capacitor Bridge)"]
    MOB["apps/mobile (NEW — Capacitor iOS/Android Shell)"]
  end

  DB --> C
  OTA --> C
  API --> OTA
  API --> DB
  APP --> C
  MOB -. "bundles webDir: ../app/build" .-> APP
```

**Dependency-Cruiser & Lint Rules:**
*   `.dependency-cruiser.cjs`: Add `ota-only-contracts` restricting `packages/ota/src` to `packages/contracts` and `packages/ota`; exclude `apps/mobile/ios` and `apps/mobile/android` from `options.exclude`. Existing per-package rules (`to: { path: "^(packages/(?!...)|apps/)" }`) prevent any `packages/*` from importing `apps/mobile`.
*   `biome.json`: Exclude `apps/mobile/ios` and `apps/mobile/android` from `files.includes` so generated Xcode/Gradle files do not fail `bun run lint`.

---

### 2. Milestone 2B.1 — API Mobile Readiness & Migration `0007`

#### 2.1 Explicit Capacitor CORS Policy (`apps/api/src/app.ts`)
Mount a thin CORS dispatcher **before** `clientVersionGuard` and `requireAuth` on `/api/*` (skipping `/api/v1/webhooks/*`) and `/runtime-config.json` that delegates to two pre-built `hono/cors` instances (since `hono/cors` accepts a static boolean `credentials`, not a per-origin function):

*   **Config (`ApiAppConfig`):** Add `corsAllowedOrigins: string[]` loaded from `ZEROERP_CORS_ALLOWED_ORIGINS` (comma-separated). Default when unset:
    *   Production (`NODE_ENV === "production"`): `[publicOrigin, "capacitor://localhost", "https://localhost"]`.
    *   Non-production: `[publicOrigin, "capacitor://localhost", "https://localhost", "http://localhost"]`.
*   **Origin & Credentials Split:**
    *   Exact case-insensitive match against `corsAllowedOrigins`; unrecognized origins receive no `Access-Control-Allow-Origin` header. Never emit `*`.
    *   **Web-cookie CORS handler (`credentials: true`):** Used when the matched `Origin` is `publicOrigin` or an explicit `https://` web origin (excluding `https://localhost`).
    *   **Native-bearer CORS handler (`credentials: false`):** Used when the matched `Origin` is `capacitor://localhost`, `https://localhost`, or dev `http://localhost` (which authenticate exclusively via `Authorization: Bearer` with `credentials: "omit"`).
    *   Always emit `Vary: Origin` on CORS responses so CDNs/proxies never cache a Capacitor origin response for a Web client.
*   **Allowed Methods:** `GET, POST, PUT, PATCH, DELETE, OPTIONS`.
*   **Allowed Headers:** `Authorization, Content-Type, X-ZeroERP-Entity-Id, X-ZeroERP-Client-Version, X-ZeroERP-Native-Version, X-ZeroERP-CSRF, Idempotency-Key, X-Trace-Id`.
*   **Exposed Headers:** `X-ZeroERP-API-Version, X-Trace-Id, Content-Disposition`.
*   **`csrfOriginGuard` Alignment:** `csrfOriginGuard` continues to check `[config.publicOrigin, ...config.mcpAllowedOrigins]` for `web_cookie` state-changing requests (and skips `jwt_bearer`). Operators adding a secondary cookie-based web origin must include it in `ZEROERP_MCP_ALLOWED_ORIGINS` / `ZEROERP_PUBLIC_ORIGIN`.

#### 2.2 Dual Client-Version Guard (`apps/api/src/middleware/auth.ts`)
Update `clientVersionGuard` to inspect both headers independently and exempt `/api/v1/meta/compatibility`, `/api/v1/health`, `/api/v1/health/ready`, and `/api/ota/*`:

1.  **Native check (higher priority):** Read `X-ZeroERP-Native-Version: <semver>` (fallback: `X-ZeroERP-Client-Version: native:<semver>`). If valid semver and `< config.minNativeVersion`, return `426`:
    ```json
    {
      "code": "CLIENT_UPGRADE_REQUIRED",
      "upgradeTarget": "native",
      "minVersion": "0.1.0",
      "message": "Native app 0.0.9 is below minimum 0.1.0. Update ZeroERP from the App Store or Google Play."
    }
    ```
2.  **Web/OTA bundle check:** Read `X-ZeroERP-Client-Version: web:<semver>`. If valid semver and `< config.minWebVersion`, return `426`:
    ```json
    {
      "code": "CLIENT_UPGRADE_REQUIRED",
      "upgradeTarget": "web",
      "minVersion": "0.2.0",
      "message": "Web client 0.1.0 is below minimum 0.2.0. Reload or apply the latest OTA update."
    }
    ```

#### 2.3 Migration `0007_phase2b_session_families.sql` & Refresh Replay Detection
*   **Schema Delta (`packages/db/migrations/0007_phase2b_session_families.sql`):**
    *   Add `family_id UUID NOT NULL` to `sys.sessions` (backfilled to `id` for existing rows).
    *   Create partial index `idx_sys_sessions_family ON sys.sessions (org_id, family_id) WHERE revoked_at IS NULL`. (`sys.sessions(refresh_token_hash)` already has a `UNIQUE` B-tree index from `0002_sys_schema.sql`.)
    *   Create `SECURITY DEFINER` function `sys.resolve_refresh_session(p_refresh_hash TEXT)` with `SET search_path = pg_catalog, sys` returning `(session_id, family_id, org_id, user_id, auth_surface, role, allow_accountant_approve, expires_at, revoked_at)` matching `WHERE s.refresh_token_hash = p_refresh_hash` (intentionally including revoked rows so replay is detectable).
    *   `REVOKE ALL ON FUNCTION sys.resolve_refresh_session(TEXT) FROM PUBLIC;` and `GRANT EXECUTE ... TO zeroerp_app;`.
    *   Regenerate `packages/db/src/generated/db.d.ts` via `bun run db:codegen`.
*   **Rotation, Replay & Logout Logic (`apps/api/src/services/auth.service.ts` & `routes/auth.ts`):**
    *   Keep `AuthServiceConfig.sessionTtlSec` (default 14 days for `web_cookie`) and add `refreshTokenTtlSec` (default 30 days for `jwt_bearer`).
    *   On `login()` for **both** `web_cookie` and `jwt_bearer`, set `family_id = sessionId`. Use `refreshTokenTtlSec` for `jwt_bearer` and `sessionTtlSec` for `web_cookie`.
    *   Update signature to `rotateRefreshToken(refreshToken: string, opts?: { traceId?: string })` (called from `apps/api/src/routes/auth.ts` with `{ traceId: c.get("traceId") }`):
        1.  Query `sys.resolve_refresh_session(sha256Hex(refreshToken))`. If not found or `auth_surface !== 'jwt_bearer'`, return `null`.
        2.  **Check `revoked_at !== null` BEFORE `expires_at <= now()`:** If already revoked (replay detected, even if that old token expired), revoke all active sessions in `row.family_id`, log a `WARN` event via `apiLogger` (`traceId`, `orgId`, `userId`, `familyId`), and return `null`.
        3.  If `expires_at <= now()`, return `null`.
        4.  Inside `runInOrgTx(db, row.org_id)`, atomically revoke `row.session_id` (`WHERE id = row.session_id AND revoked_at IS NULL RETURNING id`). If **0 rows** were updated (concurrent rotation race), revoke the entire `row.family_id`, log the `WARN` replay event, and return `null`. Otherwise insert the successor session with the **same `family_id`** and fresh `expires_at = now() + refreshTokenTtlSec`.
    *   On `revokeSession(orgId, sessionId)` (explicit `/logout`), revoke all active rows sharing the session's `family_id`.

---

### 3. Milestone 2B.2 — Dual-Surface SPA Runtime (`apps/app`)

#### 3.1 Lazy-Loaded Platform Bridge (`apps/app/src/lib/platform/`)
Install `@capacitor/core` and the 8 Capacitor plugin packages (`@capacitor/preferences`, `@aparajita/capacitor-secure-storage`, `@capacitor/filesystem`, `@capacitor/share`, `@capacitor/camera`, `@capgo/capacitor-updater`, `@capacitor/app`, `@capacitor/status-bar`) with identical pinned versions in both `apps/app/package.json` and `apps/mobile/package.json`. Load every native plugin **exclusively via dynamic `await import(...)` behind `if (isNativePlatform())`** so Vite splits them into async chunks never downloaded on Web.

Collapse the platform layer into 3 cohesive modules:
1.  **`apps/app/src/lib/platform/url.ts`:** Pure TypeScript URL normalization and validation (`normalizeAndValidateServerUrl`). Rejects non-HTTP(S) schemes, embedded credentials, and non-origin paths/queries. Enforces `https://` when `!import.meta.env.DEV`; permits `http://localhost:*`, `http://127.0.0.1:*`, and `http://10.0.2.2:*` only in dev builds.
2.  **`apps/app/src/lib/platform/bridge.ts`:**
    *   Platform & version helpers (`isNativePlatform`, `getWebVersion`, `getNativeVersion`), with injectable test overrides.
    *   `serverStore`: persists `zeroerp_server_url` in `@capacitor/preferences` on native, `""` on web.
    *   `tokenStore`: persists `{ accessToken, refreshToken }` in `@aparajita/capacitor-secure-storage` configured with iOS Keychain accessibility `AfterFirstUnlockThisDeviceOnly` (preventing iCloud Keychain sync of rotating tokens across devices) and `try/catch` recovery to `null` on Android Keystore decryption failures. On native boot, if `serverStore.getServerUrl()` is empty (e.g., fresh install where iOS Keychain survived uninstall), proactively call `tokenStore.clearTokens()`.
    *   `saveOrShareBlob(blob, filename)`: Blob `<a download>` on web; `@capacitor/filesystem` (`Directory.Cache`) + `@capacitor/share` on native.
    *   `captureReceiptPhoto()`: returns `null` on web; on native uses `@capacitor/camera` (`CameraResultType.Uri`), fetches `photo.webPath` (never `photo.path`, avoiding `file://` CORS in WKWebView), and returns a `File` for `POST /api/v1/attachments`.
3.  **`apps/app/src/lib/platform/ota.ts`:** Local-hydration-gated `markBundleReady()` + Ed25519-verified background update check (detailed in Section 5.3).

**Build-Time Injection (`vite.config.ts`, `vitest.config.ts`, `app.d.ts`):**
*   Inject `__ZEROERP_WEB_VERSION__` (from `ZEROERP_WEB_VERSION ?? pkg.version`), `__ZEROERP_DEFAULT_SERVER_URL__` (from `ZEROERP_DEFAULT_SERVER_URL ?? ""`), `__ZEROERP_OTA_URL__` (from `ZEROERP_OTA_URL ?? ""`), and `__ZEROERP_OTA_PUBLIC_KEYS__` (JSON array of `{ kid, publicKeyPem }`) via `define` in both `apps/app/vite.config.ts` and `apps/app/vitest.config.ts`, with `declare const` types in `apps/app/src/app.d.ts`.

#### 3.2 Server-URL-First Onboarding & Unified `authorizedFetch()`

```mermaid
sequenceDiagram
  participant U as User (Mobile App)
  participant SPA as apps/app (Capacitor WebView)
  participant Key as OS Keychain / Keystore
  participant API as ZeroERP API (Self-Hosted or Cloud)

  U->>SPA: Enter server URL (e.g., https://erp.acme.co)
  SPA->>SPA: normalizeAndValidateServerUrl() (https:// in release)
  SPA->>API: GET /api/v1/meta/compatibility (5s timeout)
  API-->>SPA: 200 { apiVersion: "1", minWebVersion, minNativeVersion, serverVersion }
  SPA->>SPA: Verify nativeVersion >= minNativeVersion & save serverUrl
  U->>SPA: Submit email + password
  SPA->>API: POST /api/v1/auth/login { email, password, surface: "jwt_bearer" }
  API-->>SPA: 200 { accessToken, refreshToken, user, orgs, entities }
  SPA->>Key: Store accessToken + refreshToken (ThisDeviceOnly)
  SPA->>API: GET /api/v1/auth/me (Authorization: Bearer <accessToken>)
  API-->>SPA: 200 { user, entities, locale, defaultView }
```

**Unified `authorizedFetch()` (`apps/app/src/lib/api/client.ts`):**
*   All four client entrypoints (`apiFetch`, `apiDownload`, `loadRuntimeConfig`, and `createTypedApiClient` via `createClient<paths>({ fetch: authorizedFetch })` with hardcoded `credentials: "include"` removed from `createClient`) route through a single `authorizedFetch(input, init)` function.
*   **URL Rewriting & Headers:** On native, for string paths prepend `getServerUrl()`; when `input instanceof Request` (as constructed by `openapi-fetch`, whose `request.url` is already resolved against `window.location.origin`), parse `new URL(input.url)` and rewrite `url.origin === window.location.origin` to `${getServerUrl()}${url.pathname}${url.search}` on a cloned `Request`. Always explicitly set `credentials: isNativePlatform() ? "omit" : "include"` on the outgoing request (never inheriting `input.credentials`). On web set `X-ZeroERP-CSRF: 1` + `X-ZeroERP-Client-Version: web:<ver>`. On native set `Authorization: Bearer <accessToken>`, `X-ZeroERP-Client-Version: web:<ver>`, and `X-ZeroERP-Native-Version: <nativeVer>`. On native, `loadRuntimeConfig()` returns defaults when `getServerUrl()` is empty or fetches `${serverUrl}/runtime-config.json`.
*   **Single-Flight `401` Refresh with `authEpoch` & Retry Safety (Native Only):**
    *   On web (`!isNativePlatform()`), `401` never triggers refresh and throws as before.
    *   Exempt `/api/v1/auth/login`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`, and `/api/v1/meta/compatibility` from `401` refresh.
    *   Before the initial `fetch`, if `input instanceof Request`, clone it (`input.clone()`) so retry does not fail with `Body has already been used`; for `RequestInit` with `FormData`/`string`/`Uint8Array`, re-issue `fetch` with updated `Authorization` header (non-rewindable `ReadableStream` bodies are not retried).
    *   Maintain a monotonic `authEpoch` incremented on `logout()`, `switchServer()`, and `clearTokens()`. The single-flight `activeRefresh` promise captures `const epoch = authEpoch` before `POST /api/v1/auth/refresh`; if `epoch !== authEpoch` on completion, discard the returned tokens and return `null` (preventing stale writes after logout or server switch).
    *   On refresh failure, clear `tokenStore`, reset in-memory `activeEntityId = ""` and `workspace.reset()`, and redirect to `/login`.
*   **Logout & Server Switch (`AppSidebar.svelte` & `/login`):** Both call a shared `signOutClient({ clearServer?: boolean })` helper that invokes `POST /api/v1/auth/logout` (best-effort), increments `authEpoch`, clears `tokenStore`, clears `activeEntityId` in memory and `localStorage`, and resets `workspace` state.

---

### 4. Milestone 2B.3 — Capacitor Native Shells (`apps/mobile`)

```text
apps/mobile/
├── package.json                 # @zeroerp/mobile (Capacitor v7 + plugins, versions pinned to apps/app)
├── tsconfig.json                # Typecheck config for capacitor.config.ts
├── capacitor.config.ts          # Env-driven appId, appName, webDir: "../app/build", CapacitorUpdater
├── ios/                         # Xcode project (ATS, PrivacyInfo.xcprivacy, zeroerp://, Camera/Photos)
└── android/                     # Gradle project (network_security_config.xml, allowBackup=false, SDK 35)
```

*   **`capacitor.config.ts`:** Reads `ZEROERP_APP_ID` (default `dev.hotcode.zeroerp`), `ZEROERP_APP_NAME` (default `ZeroERP`), `webDir: "../app/build"`, `server.androidScheme: "https"`, and `plugins.CapacitorUpdater`:
    *   `autoUpdate: false` (updates are verified and triggered by `ota.ts`).
    *   `appReadyTimeout: 10000` (10-second automatic rollback to last known-good / built-in bundle if `notifyAppReady()` is not called).
    *   `statsUrl: ""` (disables Capgo telemetry posts).
    *   `publicKey` intentionally **unset** (Capgo's native `publicKey` is RSA/AES encryption; ZeroERP verifies Ed25519 manifests in `ota.ts` and uses Capgo's native SHA-256 `checksum` verification on the downloaded zip).
*   **iOS Store Compliance (`ios/App/App/`):**
    *   `Info.plist`: `NSAllowsArbitraryLoads: false`, `ITSAppUsesNonExemptEncryption: false`, `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription`, URL scheme `zeroerp://`.
    *   `PrivacyInfo.xcprivacy`: Declares `NSPrivacyAccessedAPICategoryUserDefaults` (`CA92.1`) and `NSPrivacyAccessedAPICategoryFileTimestamp` (`C617.1`).
*   **Android Security & SDK 35 (`android/app/src/main/`):**
    *   `AndroidManifest.xml`: `android:allowBackup="false"`, `FileProvider` using `${applicationId}.fileprovider`, deep-link intent filter for `zeroerp://`.
    *   `network_security_config.xml`: `cleartextTrafficPermitted="false"` in `base-config`; debug-only overrides for `localhost` and `10.0.2.2`.
    *   Edge-to-edge inset handling for Android SDK 35 (`windowOptOutEdgeToEdgeEnforcement` or CSS `env(safe-area-inset-*)` + `@capacitor/status-bar` overlay mode).

---

### 5. Milestone 2B.4 — Clean-Room Apache 2.0 `@zeroerp/ota`

#### 5.1 Dedicated `OtaObjectStore` & Offline Ed25519 Manifest Signing
To keep `@zeroerp/ota` zero-DB and never weaken `@zeroerp/db`'s tenant-isolated write-once `BlobStore`, `packages/ota/src/store.ts` defines a self-contained 3-method `OtaObjectStore`:
*   `putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void>` — validates `key.startsWith("ota/")` with no `..` segments; `LocalFsOtaStore` writes to a sibling temp file and calls atomic `rename()`; `S3OtaStore` executes `PutObjectCommand`.
*   `getBytes(key: string): Promise<Uint8Array | null>`
*   `getStream(key: string): Promise<{ stream: ReadableStream<Uint8Array>; sizeBytes: number } | null>`

**Storage Layout:**
*   `ota/bundles/<channel>/<version>.zip` — Immutable zipped contents of `apps/app/build`.
*   `ota/channels/<channel>/latest.json` — Offline-signed release manifest (no 60s in-memory cache so emergency rollbacks take effect immediately):
    ```json
    {
      "schemaVersion": 1,
      "kid": "2026-q4",
      "channel": "production",
      "version": "0.1.2",
      "minNativeVersion": "0.1.0",
      "bundleKey": "ota/bundles/production/0.1.2.zip",
      "sha256": "<hex-sha256-of-zip>",
      "sizeBytes": 1843200,
      "releasedAt": "2026-12-13T15:00:00.000Z",
      "manifestSignature": "<base64-ed25519-signature-of-canonical-manifest-without-manifestSignature>"
    }
    ```
*   **`OtaObjectStore` Env Configuration:** `ZEROERP_OTA_STORE_MODE` (`"local"` default, or `"s3"`), `ZEROERP_OTA_LOCAL_DIR` (default `./data/ota`), `ZEROERP_OTA_S3_BUCKET`, `ZEROERP_OTA_S3_REGION`, `ZEROERP_OTA_S3_ENDPOINT`, `ZEROERP_OTA_PUBLIC_CDN_BASE_URL` (optional), and `ZEROERP_OTA_CHANNEL` (default `"production"`).
*   **Shared Canonical Manifest Serialization (`packages/contracts/src/ota.ts`):** Export pure browser-safe `canonicalizeOtaManifestPayload(payload)` (deterministic sorted-key compact JSON over the 9 unsigned fields: `bundleKey`, `channel`, `kid`, `minNativeVersion`, `releasedAt`, `schemaVersion`, `sha256`, `sizeBytes`, `version`) from `@zeroerp/contracts` root so `packages/ota/src/signing.ts` and `apps/app/src/lib/platform/ota.ts` sign and verify identical byte sequences without violating `.dependency-cruiser.cjs`.
*   **Offline Signing (`packages/ota/src/signing.ts` & `cli.ts`):** Uses `node:crypto` Ed25519 (`generateKeyPairSync("ed25519")`, `sign(null, ...)`, `verify(null, ...)`). CI signs only the canonical manifest payload. The runtime OTA server holds only the public key(s) (`ZEROERP_OTA_PUBLIC_KEYS`) and verifies `manifestSignature` on every `latest.json` read (`503 OTA_MANIFEST_INVALID` if tampered).

#### 5.2 Protocol Endpoints (`packages/ota/src/routes.ts`)
Mounted on `apps/api` under `/api/ota` when `ZEROERP_OTA_ENABLED=true` (and exportable for standalone Bun hosting if needed later):

| Method | Path | Behavior |
| :--- | :--- | :--- |
| `POST` | `/api/ota/latest` | Accepts `{ platform: "ios" \| "android", version_build: string, version_name: string, app_id: string, defaultChannel?: string }`. Defaults channel to `ZEROERP_OTA_CHANNEL` (`"production"`) when `defaultChannel` is omitted; validates `channel` (`^[a-z0-9_-]{1,32}$`). Loads and verifies `latest.json` against `ZEROERP_OTA_PUBLIC_KEYS`. Checks `version_build >= manifest.minNativeVersion` (native binary version) AND (`version_name === "builtin"` OR `semverLt(version_name, manifest.version)`). Returns `{ version, url, checksum: sha256, manifest }` (where `url` is `${ZEROERP_OTA_PUBLIC_CDN_BASE_URL}/${bundleKey}` if configured, else `${publicOrigin}/api/ota/bundles/${channel}/${version}.zip`) or `{ message: "up_to_date" }`. |
| `GET` | `/api/ota/bundles/:channel/:filename` | Registered as `/bundles/:channel/:filename` in Hono; validates `channel` (`^[a-z0-9_-]{1,32}$`), strips required `.zip` suffix, and validates `version` (`^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$`). Streams `.zip` from `OtaObjectStore` with `Content-Type: application/zip`, `Content-Length`, `Cache-Control: public, max-age=31536000, immutable`, and `ETag`. |

#### 5.3 Local-Hydration-Gated `notifyAppReady()` & Client Verification (`apps/app/src/lib/platform/ota.ts`)
1.  **Startup Readiness (Zero Network Dependency):** Immediately on native module load, attach a boot-error sentinel (`window.onerror` / `unhandledrejection`). Inside `+layout.svelte` `onMount`, if no fatal boot error occurred, call `CapacitorUpdater.notifyAppReady()` immediately — independent of network connectivity, `serverUrl` configuration, or `426 native` responses. If a broken OTA bundle throws during boot/hydration, `notifyAppReady()` is never called and Capgo's `appReadyTimeout: 10000` automatically reverts to the last known-good / built-in bundle.
2.  **Background Update Check, `@noble/ed25519` Verification & Activation:** After `notifyAppReady()`, if `__ZEROERP_OTA_URL__` and `__ZEROERP_OTA_PUBLIC_KEYS__` are configured (throttled to at most once every 30 minutes per cold launch):
    *   Call `POST ${__ZEROERP_OTA_URL__}` with `{ platform, version_build: nativeVersion, version_name: activeBundleVersion, app_id, defaultChannel: expectedChannel }`.
    *   If a manifest is returned:
        1.  Verify `manifest.manifestSignature` over `canonicalizeOtaManifestPayload(manifest)` against the matching `kid` in `__ZEROERP_OTA_PUBLIC_KEYS__` using lazy-imported `@noble/ed25519` (MIT, ~3 KB gzipped, works across iOS 14+ and all Android WebViews where WebCrypto `Ed25519` is unavailable). Reject if invalid or unknown `kid`.
        2.  Enforce `manifest.channel === expectedChannel`, `semverGte(nativeVersion, manifest.minNativeVersion)`, `semverGt(manifest.version, currentWebVersion)` (preventing downgrade attacks), and `url.startsWith("https://")` in release builds.
        3.  Call `const bundle = await CapacitorUpdater.download({ url, version: manifest.version, checksum: manifest.sha256 })` (Capgo natively verifies SHA-256 before unzipping), then immediately schedule activation via `await CapacitorUpdater.next({ id: bundle.id })` so the next cold start applies it, and show a non-blocking toast (`"Update ready — Restart to apply"`) whose action button calls `await CapacitorUpdater.set({ id: bundle.id })`.

---

### 6. Five-Role PostgreSQL Privilege Matrix (Phase 2B Delta)

| Database Object | `zeroerp_migrator` | `zeroerp_app` | `zeroerp_ledger_writer` | `zeroerp_mcp_ro_draft` | `zeroerp_worker_ro_draft` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `sys.sessions.family_id` (column) | OWNER | R/W (via RLS) | — | — | — |
| `sys.resolve_refresh_session(TEXT)` | OWNER | `EXECUTE` | — | — | — |
| `@zeroerp/ota` (`OtaObjectStore` only) | N/A | N/A | N/A | N/A | N/A |

No new database privileges are granted to `zeroerp_ledger_writer`, `zeroerp_mcp_ro_draft`, or `zeroerp_worker_ro_draft`.

---

### 7. HTTP Endpoint Contracts & OpenAPI Registration

*   `GET /api/v1/meta/compatibility` — **Unchanged** (`{ apiVersion: "1", minWebVersion, minNativeVersion, serverVersion }`).
*   `426 CLIENT_UPGRADE_REQUIRED` response body (across `/api/v1/*` except `/api/v1/meta/compatibility` and `/api/v1/health*`):
    `{ code: "CLIENT_UPGRADE_REQUIRED", upgradeTarget: "web" | "native", minVersion: string, message: string }`.
*   `POST /api/ota/latest` and `GET /api/ota/bundles/:channel/:version.zip` — Implemented in `@zeroerp/ota` with Zod validation, mounted on `apps/api` when `ZEROERP_OTA_ENABLED=true`.

---

## Non-Functional Requirements

*   **Security:**
    *   JWT access tokens expire in 15 minutes; rotating refresh tokens expire in 30 days and revoke the entire `family_id` on replay (checked before expiry) or concurrent rotation race.
    *   Native tokens are stored exclusively in iOS Keychain (`AfterFirstUnlockThisDeviceOnly`) / Android Keystore (`allowBackup="false"`), never `localStorage` or unencrypted `Preferences`.
    *   OTA manifests require valid Ed25519 signatures verified against a binary-pinned `{ kid, publicKeyPem }[]` keyset + client-side monotonic semver + Capgo native SHA-256 checksum verification; the OTA server never holds the private key.
    *   CORS never uses wildcard `*`, never grants `credentials: true` to Capacitor origins, and always emits `Vary: Origin`.
    *   Mobile never executes third-party JavaScript (Tier-1 declarative UI only).
*   **Performance & Bundle Size:**
    *   Web SPA initial bundle adds `< 20 KB` gzipped (Capacitor plugins are code-split behind lazy `await import(...)`).
    *   `GET /api/v1/meta/compatibility` responds in `< 20 ms` (zero DB queries).
*   **Reliability:**
    *   Single-flight `401` refresh with `authEpoch` prevents thundering-herd revocations and logout/server-switch races.
    *   Local-hydration-gated `notifyAppReady()` ensures offline cold starts and `426 native` responses never trigger false OTA reverts; broken JS bundles roll back within 10 seconds (`appReadyTimeout`).
*   **Licensing:**
    *   `@zeroerp/ota` is clean-room Apache 2.0. `@capgo/capacitor-updater` is MPL-2.0 (file-level copyleft, compatible with Apache 2.0 apps). `@aparajita/capacitor-secure-storage` and all `@capacitor/*` packages are MIT.

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **Apple App Store Rejection (Guideline 2.5.2 & 2.1)** | Rejection if OTA appears to run third-party code or if reviewers hit a blank Server URL screen with no demo account. | OTA delivers only first-party `apps/app/build` assets signed by ZeroERP's pinned Ed25519 keys; plugins are Tier-1 declarative JSON only. Provide a hosted demo server URL + reviewer credentials in App Store Connect notes (documented in runbook). |
| **Network Drop Mid-Refresh Trips Replay Detection** | If connectivity drops after the server commits `R1 → R2` but before the client receives HTTP `200`, retrying `R1` revokes `family_id` and forces re-login. | Accepted security trade-off: immediate family revocation on reuse is prioritized over silent grace windows; user is cleanly redirected to `/login` with `serverUrl` preserved. |
| **iOS Keychain Survives Uninstall / Android Restore Crash** | Stale tokens from a prior install leak on reinstall, or Android Keystore throws `AEADBadTagException` after device restore. | Proactively clear `tokenStore` on boot when `serverUrl` is empty; set `AfterFirstUnlockThisDeviceOnly` on iOS and `android:allowBackup="false"` + `try/catch` recovery to `/login` on Android. |
| **Self-Hosted Server Uses Self-Signed TLS** | iOS ATS / Android WebView blocks `fetch()` to internal corporate servers with self-signed certs. | Document Let's Encrypt / Tailscale HTTPS / corporate MDM root CA installation in runbook; never weaken ATS (`NSAllowsArbitraryLoads`) in release builds. |

---

## Alternatives Considered

*   **React Native / Expo Instead of Capacitor:** *Rejected by author* (established in `zeroerp_v1_architecture.md`): ZeroERP's entire UI and Tier-1 Plugin Renderer are already built in Svelte 5 + SvelteKit (`apps/app`). Maintaining a second UI tree in React Native would double frontend effort.
*   **`CapacitorHttp` Native HTTP Bridge Instead of CORS on `apps/api`:** *Rejected by author*: Patching global `fetch` via `CapacitorHttp` breaks `FormData` multipart receipt uploads, streaming binary downloads, and `AbortSignal` timeouts. Explicit CORS allowlisting keeps standard Web `fetch` semantics identical across Web, iOS, and Android.
*   **Capgo Native RSA-2048/AES Encryption (`publicKey` + `session_key`) Instead of Ed25519 Manifest + SHA-256 Checksum:** *Rejected by author*: ZeroERP is open-source so bundle confidentiality (AES encryption) adds no security value over authenticity; Ed25519 manifest signing (with `{ kid }` key rotation) + `@noble/ed25519` verification + Capgo native SHA-256 checksum verification provides tamper-proof authenticity with universal iOS 14+ / Android WebView support and simpler key management.
*   **Reusing `@zeroerp/db` `BlobStore` for `@zeroerp/ota`:** *Rejected by author*: `BlobStore` enforces tenant-scoped, content-addressed, write-once keys (`<orgId>/<entityId>/<sha256>`) and pulls PostgreSQL/Kysely/pg-boss into a zero-DB OTA package. A 3-method `OtaObjectStore` preserves strict separation.

---

## Detailed Implementation Plan

### Milestone 2B.1 — API Mobile Readiness & Migration `0007`

1.  **`packages/db/migrations/0007_phase2b_session_families.sql` (Create):** Add `family_id UUID NOT NULL` to `sys.sessions` (backfilled to `id`), partial index on `(org_id, family_id) WHERE revoked_at IS NULL`, and `SECURITY DEFINER` function `sys.resolve_refresh_session(p_refresh_hash TEXT)` returning revoked rows, granted to `zeroerp_app`.
2.  **`packages/db/src/generated/db.d.ts` (Regenerate):** Run `bun run db:codegen` after applying migration `0007` so `SysSessions` includes `family_id`.
3.  **`apps/api/src/services/auth.service.ts` & `apps/api/src/routes/auth.ts` (Modify):** Keep `sessionTtlSec` (14d), add `refreshTokenTtlSec` (30d); set `family_id = sessionId` on both `web_cookie` and `jwt_bearer` logins; update `rotateRefreshToken(refreshToken, { traceId })` to check `revoked_at !== null` before `expires_at <= now()`, revoke `family_id` on replay or 0-row concurrent race, log `WARN` via `apiLogger`, and revoke `family_id` on `logout`; pass `c.get("traceId")` from `routes/auth.ts`.
4.  **`apps/api/src/middleware/auth.ts` (Modify):** Update `clientVersionGuard` to validate `X-ZeroERP-Native-Version` and `X-ZeroERP-Client-Version`, exempt `/api/v1/meta/compatibility`, `/api/v1/health*`, and `/api/ota/*`, and include `upgradeTarget: "web" | "native"` in `426` responses.
5.  **`apps/api/src/app.ts` (Modify):** Add `corsAllowedOrigins` to `ApiAppConfig` / `loadApiConfigFromEnv()`; mount the two-handler `hono/cors` dispatcher on `/api/*` (excluding `/api/v1/webhooks/*`) and `/runtime-config.json` with split `credentials` and `Vary: Origin`. (Mounting `@zeroerp/ota` at `/api/ota` is deferred to Milestone 2B.4 so 2B.1 builds standalone.)
6.  **`apps/api/test/mobile-readiness.test.ts` (Create):** Integration tests covering Capacitor CORS (split credentials, `Vary: Origin`, webhook exclusion, rejected unknown origins), dual `426` responses (`upgradeTarget: "web"` vs. `"native"`), `/meta/compatibility` & `/api/ota/*` exemptions, 30-day refresh TTL, and refresh-token replay + concurrent-race family revocation.

### Milestone 2B.2 — Dual-Surface SPA Runtime (`apps/app`)

7.  **`apps/app/package.json`, `apps/app/vite.config.ts`, `apps/app/vitest.config.ts` (Modify) & `apps/app/src/app.d.ts` (Create):** Add `@capacitor/core`, `@noble/ed25519`, and the 8 Capacitor plugin packages (version-pinned to `apps/mobile/package.json`); inject `__ZEROERP_WEB_VERSION__`, `__ZEROERP_DEFAULT_SERVER_URL__`, `__ZEROERP_OTA_URL__`, and `__ZEROERP_OTA_PUBLIC_KEYS__` via `define` in both `vite.config.ts` and `vitest.config.ts`, and declare globals in `apps/app/src/app.d.ts`.
8.  **`packages/contracts/src/ota.ts` & `packages/contracts/src/index.ts` (Create / Modify):** Export browser-safe `OtaReleaseManifestPayload` type and `canonicalizeOtaManifestPayload()` helper shared between `@zeroerp/ota` and `apps/app`.
9.  **`apps/app/src/lib/platform/url.ts`, `bridge.ts`, `ota.ts` (Create):** Implement URL validation (`https://` enforced in release), lazy-imported Capacitor wrappers (`serverStore`, `tokenStore` with `AfterFirstUnlockThisDeviceOnly` + boot cleanup, `saveOrShareBlob`, `captureReceiptPhoto` using `photo.webPath`), and local-hydration-gated `markBundleReady()` + `@noble/ed25519` manifest verification + channel/`minNativeVersion`/`https://`/monotonic-semver checks + `CapacitorUpdater.download()` + `next()` / `set()`.
10. **`apps/app/src/lib/api/client.ts` (Modify):** Implement unified `authorizedFetch()` (dynamic `serverUrl` rewriting both string paths and `openapi-fetch` `Request` URLs, explicit `credentials: isNativePlatform() ? "omit" : "include"`, Bearer + `X-ZeroERP-Native-Version` headers, single-flight `401` refresh with `authEpoch` and `Request.clone()` retry safety, native-only, auth/meta exemptions) backing `apiFetch`, `apiDownload`, `loadRuntimeConfig`, and `createTypedApiClient`; export `signOutClient()`; add `upgradeTarget` to `ClientUpgradeRequiredError`.
11. **`apps/app/src/lib/state/workspace.svelte.ts` & `apps/app/src/lib/components/AppSidebar.svelte` (Modify):** Add `upgradeTarget: "web" | "native" | null` to `workspace.svelte.ts` and extend existing `workspace.reset()` to clear `upgradeRequired` and `upgradeTarget`; route `handleLogout()` in `AppSidebar.svelte` through `signOutClient()`.
11. **`apps/app/src/routes/login/+page.svelte` (Modify):** Add Server-URL-First onboarding step on native (defaulting input to `__ZEROERP_DEFAULT_SERVER_URL__`, probing `GET /api/v1/meta/compatibility`, switch-server via `signOutClient({ clearServer: true })`) and submit `surface: "jwt_bearer"` on native vs. `"web_cookie"` on web.
12. **`apps/app/src/routes/+layout.svelte`, `apps/app/src/app.html`, `apps/app/src/app.css` (Modify):** Add `viewport-fit=cover`, safe-area CSS utilities, `@capacitor/status-bar` theme sync, Android `@capacitor/app` back-button handler, `markBundleReady()` + background OTA check in `onMount`, and `upgradeTarget`-aware `426` banner actions.
13. **`apps/app/src/routes/inbox/+page.svelte` & `apps/app/src/lib/i18n/{en,th}.ts` (Modify):** Surface native **Capture Receipt** button uploading `captureReceiptPhoto()` to `POST /api/v1/attachments`; add EN/TH translations for Server URL onboarding, upgrade banners, OTA toast, and camera capture.
14. **`apps/app/test/mobile-client.test.ts` (Create):** Vitest (`happy-dom`) unit tests covering `normalizeAndValidateServerUrl`, single-flight `401` refresh under concurrent requests, `authEpoch` logout/switch-server race, `FormData` retry, dual `426` error mapping, and `ota.ts` Ed25519 signature verification + downgrade rejection + local-hydration readiness.

### Milestone 2B.3 — Capacitor Native Shells (`apps/mobile`)

15. **`apps/mobile/package.json`, `apps/mobile/tsconfig.json`, `apps/mobile/capacitor.config.ts` (Create):** `@zeroerp/mobile` workspace (Capacitor v7 + version-pinned plugins) with env-driven `appId`, `appName`, `webDir: "../app/build"`, `androidScheme: "https"`, and `CapacitorUpdater` (`autoUpdate: false`, `appReadyTimeout: 10000`, `statsUrl: ""`).
16. **`apps/mobile/ios/` & `apps/mobile/android/` (Create):** Generated Capacitor native projects configured with iOS `Info.plist` (ATS, `ITSAppUsesNonExemptEncryption: false`, Camera/Photos strings, `zeroerp://`), `PrivacyInfo.xcprivacy` (`CA92.1`, `C617.1`), Android `network_security_config.xml`, `android:allowBackup="false"`, `${applicationId}.fileprovider`, and SDK 35 edge-to-edge inset config.
17. **`biome.json`, `.dependency-cruiser.cjs`, `.gitignore` (Modify):** Exclude `apps/mobile/ios` and `apps/mobile/android` from Biome and dependency-cruiser; ignore native build artifacts and signing keys (`Pods/`, `DerivedData/`, `.gradle/`, `android/app/build/`, `*.keystore`, `*.jks`, `*.p12`, `*.mobileprovision`).
18. **`docs/runbooks/mobile-release-and-ota.md` (Create):** Operator runbook covering iOS/Android signing, App Store Guideline 2.1/2.5.2 checklist (including demo reviewer server), env-driven white-label builds, Ed25519 `{ kid }` key rotation, and self-hosted OTA deployment.

### Milestone 2B.4 — Clean-Room Apache 2.0 `@zeroerp/ota`

19. **`packages/ota/package.json` & `packages/ota/tsconfig.json` (Create):** `@zeroerp/ota` Apache 2.0 package (Layer 3, zero `@zeroerp/db` dependency).
20. **`packages/ota/src/signing.ts` (Create):** Offline Ed25519 keygen, canonical manifest serialization, signing, and `{ kid }` public-keyset verification via `node:crypto`.
21. **`packages/ota/src/store.ts` (Create):** 3-method `OtaObjectStore` (`LocalFsOtaStore` with atomic temp-file + `rename()`, and `S3OtaStore` via `@aws-sdk/client-s3`) strictly scoped to `ota/`.
22. **`packages/ota/src/routes.ts` & `packages/ota/src/index.ts` (Create):** Hono router implementing `POST /api/ota/latest` (`version_build >= minNativeVersion`, `version_name === "builtin" || semverLt(version_name, version)`, default channel `ZEROERP_OTA_CHANNEL ?? "production"`) and `GET /api/ota/bundles/:channel/:filename` (strip `.zip`, strict semver regex, `Content-Length`, `ETag`), plus barrel exports.
23. **`packages/ota/src/cli.ts` (Create):** CI CLI (`keygen`, `sign`, `publish`, `verify`) producing zipped bundles and signed `latest.json` manifests.
24. **`apps/api/package.json` & `apps/api/src/app.ts` (Modify):** Add `@zeroerp/ota` workspace dependency, load `ZEROERP_OTA_*` env config in `loadApiConfigFromEnv()`, and mount `@zeroerp/ota` at `/api/ota` when `ZEROERP_OTA_ENABLED=true`.
25. **`packages/ota/test/ota.test.ts` (Create):** Unit and HTTP integration tests covering Ed25519 sign/verify, `{ kid }` rotation, tampered manifest rejection (`503`), `version_build` vs. `version_name` (`"builtin"` and semver) gating, `:filename` traversal rejection (`400`), and bundle streaming (`Content-Length`, `ETag`).
26. **`.dependency-cruiser.cjs` & `package.json` (Modify):** Add `ota-only-contracts` rule and include `packages/ota` in root `test` script.

---

## Verification Plan

1.  **Database & API Gate:**
    *   `bun run db:migrate && bun run db:codegen && bun run test:db` — verifies migration `0007_phase2b_session_families.sql` applies cleanly and `sys.resolve_refresh_session` preserves RLS boundaries.
    *   `bun test apps/api/test/mobile-readiness.test.ts` — verifies Capacitor CORS, dual `426` responses, exemptions, 30-day TTL, and refresh-token replay + concurrent-race family revocation.
2.  **OTA Package Gate:**
    *   `bun test packages/ota` — verifies Ed25519 signing/verification, `{ kid }` rotation, tampered manifest rejection, `version_build`/`version_name` gating, and bundle streaming.
3.  **SPA & Purity Gate:**
    *   `bun run openapi:generate && bun run typecheck && bun run lint && bun run lint:deps` — verifies zero layer violations, zero SPA purity regressions, Biome/depcruise ignores for native dirs, and synced OpenAPI types.
    *   `bun run test:app` — verifies `mobile-client.test.ts` (URL validation, single-flight `401` refresh + `authEpoch`, dual `426`, Ed25519 OTA verification + downgrade rejection).
4.  **Native Shell Verification (iOS Simulator + Android Emulator):**
    *   `bun run build && bun run --cwd apps/mobile cap sync` — builds static SPA and syncs into `ios/` and `android/`.
    *   Manual smoke test of CUJ 1–4 on iOS Simulator and Android Emulator against a local/staging `apps/api` + `@zeroerp/ota` instance, including a deliberate broken-bundle OTA rollback test.
