# ZeroERP Phase 2C Design Specification: E-Invoicing (ETDA PDF/A-3 + CII, UBL 2.1 / PEPPOL) & Self-Hosted Web Tier-2 Plugins

*   **Author:** ZeroERP Engineering
*   **Status:** EGM Reviewed & Hardened (Ready for Implementation)
*   **Date:** 2026-12-13
*   **Baseline:** [zeroerp_v1_architecture.md](./zeroerp_v1_architecture.md) (Phase 1A/1B) + [zeroerp_v2_operational_close.md](./zeroerp_v2_operational_close.md) (Phase 2.0–2.3) + [zeroerp_v2a_global_launch_and_plugins.md](./zeroerp_v2a_global_launch_and_plugins.md) (Phase 2A) + [zeroerp_v2b_native_mobile_and_ota.md](./zeroerp_v2b_native_mobile_and_ota.md) (Phase 2B)

---

## Overview

Phases 1 through 2B delivered ZeroERP's immutable double-entry ledger, Thailand (`@zeroerp/pack-th`) and Global (`@zeroerp/pack-global`) packs, operational monthly close, external connectors, public Plugin Software Development Kit (SDK) with Tier-1 declarative User Interface (UI), and Capacitor native mobile shells with clean-room Apache 2.0 Over-The-Air (OTA) updates.

**Phase 2C** completes the open-source self-hosted Enterprise Resource Planning (ERP) platform across four incremental milestones:

1.  **Milestone 2C.1 — E-Invoicing Ports & Submission Persistence (`@zeroerp/contracts` + Migration `0008`):** Defines `EInvoiceSerializerPort`, `PdfA3EmbedderPort`, `DocumentSignerPort`, and `EInvoiceTransportPort`, wires optional e-invoicing hooks onto `LocalizationPack` and `CreateRuntimeInput`, and adds entity-scoped `ops.einvoice_submissions` with `FORCE RLS`, partial unique active index, and an immutability trigger for submitted records.
2.  **Milestone 2C.2 — Thailand ETDA e-Tax Invoice (UN/CEFACT CII XML + PDF/A-3b Embedding + PEM XMLDSig Signing):** Ships `@zeroerp/einvoice` (Layer 3, zero-DB) with an ETDA Standard 3-2560 UN/CEFACT Cross-Industry Invoice (CII) XML serializer in `@zeroerp/pack-th`, low-level `pdf-lib` COS PDF/A-3b `/AF` Associated File embedding (`useObjectStreams: false`), and native `node:crypto` PEM X.509 XMLDSig signing (fail-closed in production).
3.  **Milestone 2C.3 — International UBL 2.1 / PEPPOL BIS Billing 3.0 & E-Invoice API/UI:** Adds an OASIS Universal Business Language (UBL) 2.1 / PEPPOL BIS Billing 3.0 serializer in `@zeroerp/pack-global`, an SSRF-hardened `HttpPeppolAccessPointTransport` (mock mode when unconfigured), `EInvoiceService` in `packages/runtime`, REST endpoints on `apps/api` with sandboxed attachment downloads, and Generate / Download XML / Download PDF/A-3 actions on `/documents`.
4.  **Milestone 2C.4 — Self-Hosted Web Opt-In Tier-2 Plugin Host (`/p/[pluginId]/[...subpath]`):** Moves `Tier2HtmlJsPageSchema` into browser-safe `packages/contracts/src/ui-schema.ts`, enforces server-side Split-Trust gating (`ZEROERP_TIER2_PLUGINS_ENABLED=true` AND `authSurface === "web_cookie"`) on both `GET /api/v1/modules` and `/api/v1/m/:moduleId/assets/*`, and implements `ZeroPluginHost.svelte` with SHA-256 Subresource Integrity (SRI) verification, Shadow DOM + `shadowRoot.adoptedStyleSheets` (`:host` `--zero-*` tokens), and mobile refusal.

---

## The Problem

Two remaining gaps prevent ZeroERP from supporting statutory electronic invoicing and rich self-hosted web extensions:

1.  **Statutory documents are visual PDFs only, lacking machine-readable e-invoicing:** `TypstPdfRenderer` already supports `pdfStandard: "a-3b"`, and `ops.commercial_documents` stores immutable `issuer_snapshot_jsonb`, `ops.commercial_document_lines`, and `ops.document_tax_lines`, but ZeroERP cannot emit Thailand Electronic Transactions Development Agency (ETDA) UN/CEFACT CII XML embedded in PDF/A-3b, nor international OASIS UBL 2.1 / PEPPOL BIS Billing 3.0 XML.
2.  **Self-hosted plugin authors are limited to Tier-1 summary cards and tables:** `Tier2HtmlJsPage` is currently a server-only placeholder interface in `packages/contracts/src/module.ts`, `apps/api` omits `tier2Pages` from `GET /api/v1/modules`, and `apps/app` has no `/p/[pluginId]/[...subpath]` route or SRI-verified Shadow DOM plugin host.

---

## Goals

### Milestone 2C.1 — E-Invoicing Ports & Migration `0008`
*   **G2C.1.1 (Core E-Invoicing Ports):** Define `EInvoiceFormat`, `EInvoiceDocumentInput`, `EInvoiceSerializerPort`, `PdfA3EmbedderPort`, `DocumentSignerPort`, and `EInvoiceTransportPort` in `packages/contracts/src/ports.ts`. Attach optional `eInvoiceSerializer` to `LocalizationPack` (`packages/contracts/src/localization.ts`) and inject `pdfRenderer`, `pdfA3Embedder`, `documentSigner`, and `eInvoiceTransport` into `CreateRuntimeInput` (`packages/runtime/src/index.ts`) so `packages/runtime` never imports `@zeroerp/einvoice` (preserving `runtime-no-packs-or-adapters`).
*   **G2C.1.2 (Submission Ledger Table `ops.einvoice_submissions`):** Add forward-only migration `0008_phase2c_einvoicing.sql` creating `ops.einvoice_submissions` (`xml_sha256 CHAR(64) NOT NULL`, `FORCE RLS`, `p_org_isolation` with `USING` + `WITH CHECK`, `p_mcp_entity`, composite FK `(entity_id, commercial_document_id) REFERENCES ops.commercial_documents (entity_id, id)`, partial unique index `WHERE status <> 'rejected'`, and a `BEFORE UPDATE` immutability trigger blocking mutation of `xml_blob_key`, `pdfa3_blob_key`, `xml_sha256`, or status regression once `status IN ('submitted', 'accepted')`). Regenerate `packages/db/src/generated/db.d.ts` via `bun run db:codegen`.

### Milestone 2C.2 — Thailand ETDA PDF/A-3b + CII XML & PEM XMLDSig (`@zeroerp/einvoice` + `@zeroerp/pack-th`)
*   **G2C.2.1 (ETDA UN/CEFACT CII XML Serializer):** Implement `serializeEtdaCiiXml()` in `packages/pack-th/src/etda-cii.ts` emitting deterministic ETDA 3-2560 (v2.0) CII XML (`<?xml version="1.0" encoding="UTF-8"?>`, CE ISO-8601 `IssueDateTime`) for `invoice` (`388`), `receipt` (`T03`), `credit_note` (`81`), and `debit_note` (`80`), rejecting unsupported document types (`bill`, `advance_deposit`) with `422`. Handle Non-VAT documents with zero `ops.document_tax_lines` rows cleanly by emitting 0% Non-VAT totals from `subtotal_tx`.
*   **G2C.2.2 (Low-Level COS PDF/A-3b Embedder & Native `node:crypto` PEM Signer):** Create `@zeroerp/einvoice` (Layer 3, zero-DB, depending only on `@zeroerp/contracts` and `pdf-lib` [MIT]) providing:
    *   `PdfLibPdfA3Embedder` implementing `PdfA3EmbedderPort`: uses low-level `pdf-lib` COS objects (`PDFDict`/`PDFArray`/`PDFName`) to construct a valid `/Filespec` (`/F`, `/UF`, `/Desc`, `/AFRelationship /Alternative`, `/EF << /F ref >>`), attaches its reference to `pdfDoc.catalog.set(PDFName.of('AF'), ...)`, updates the uncompressed XMP metadata stream with the PDF/A-3 extension schema, and saves with `{ useObjectStreams: false }`.
    *   `PemXmlDocumentSigner` implementing `DocumentSignerPort`: loads PEM X.509 certificate (`ZEROERP_EINVOICE_CERT_PEM_PATH`) + private key (`ZEROERP_EINVOICE_KEY_PEM_PATH`) natively via `node:crypto` (avoiding OpenSSL 3.x PBES2 incompatibilities in `node-forge`; operators convert `.p12` to PEM at provisioning time via `openssl pkcs12`), computes SHA-256 certificate fingerprint, and emits an enveloped RSA-SHA256 XMLDSig `<ds:Signature>` block with `enveloped-signature` transform, deterministic canonical `<ds:SignedInfo>`, and embedded `<ds:X509Certificate>`.
    *   `DevEphemeralDocumentSigner` for local dev/tests; **fails closed in production** (`NODE_ENV === "production"`) unless a real PEM signer or explicit `ZEROERP_EINVOICE_ALLOW_DEV_SIGNER=true` is configured.

### Milestone 2C.3 — International UBL 2.1 / PEPPOL BIS 3.0 & E-Invoice Service/API/UI
*   **G2C.3.1 (UBL 2.1 / PEPPOL BIS Billing 3.0 Serializer):** Implement `serializeUblPeppolXml()` in `packages/pack-global/src/ubl-peppol.ts` emitting EN 16931 / PEPPOL BIS 3.0 `Invoice` and `CreditNote` XML with tax category codes (`S`, `Z`, `E`, `AE`, `O`), ISO 4217 currencies, ISO 3166-1 alpha-2 countries, and PEPPOL EndpointID (`schemeID`).
*   **G2C.3.2 (E-Invoice Service, SSRF-Hardened Transport & Sandboxed Downloads):**
    *   Add `EInvoiceService` in `packages/runtime/src/einvoice.service.ts` with a `buildCommercialDocumentPdfData()` helper (reading `commercial_documents`, `commercial_document_lines`, `document_tax_lines`, `contacts`, `entities`). Run Typst `--pdf-standard a-3b` + `pdfA3Embedder.embedXml` only when `format === "etda_cii_pdfa3"` and `pack.resolveDocumentTemplate` is defined (leaving `pdfa3_blob_key = NULL` for `ubl21_peppol`).
    *   Implement `HttpPeppolAccessPointTransport` in `packages/einvoice/src/transport.ts` (deterministic mock mode when `ZEROERP_PEPPOL_AP_URL` is unset; in live mode resolves DNS and blocks private/loopback/link-local IPv4 & IPv6 ranges, enforces HTTPS, sets `redirect: "error"`, `AbortSignal.timeout(15_000)`, 1 MiB response cap, `Authorization: Bearer ${ZEROERP_PEPPOL_AP_TOKEN}`, and never executes inside an open DB transaction).
    *   Expose `POST /api/v1/documents/:id/einvoice` (`requireHuman("accountant")`), `GET /api/v1/documents/:id/einvoice`, `GET /api/v1/documents/:id/einvoice/xml`, and `GET /api/v1/documents/:id/einvoice/pdfa3` (`requireHuman("member")` + `requireEntity`, with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox` on `/xml` and `/pdfa3`).
    *   Add **Generate E-Invoice**, **Download XML**, and **Download PDF/A-3** actions on `/documents` for `posted`, `partially_paid`, and `paid` documents.

### Milestone 2C.4 — Self-Hosted Web Opt-In Tier-2 Plugin Host (`/p/[pluginId]/[...subpath]`)
*   **G2C.4.1 (Browser-Safe Schema & Server-Side Split-Trust Gating):**
    *   Move `Tier2HtmlJsPageSchema` (`id`, `subpath`, `labelEn`, `labelLocal?`, `minRole?`, `esmUrl`, `integritySha256`) and `Tier2HtmlJsPage` into `packages/contracts/src/ui-schema.ts`, add `tier2Pages` to `ModuleUiManifestSchema`, and re-export `Tier2HtmlJsPage` from `packages/contracts/src/module.ts`.
    *   Add `ZEROERP_TIER2_PLUGINS_ENABLED` (default `false`) to `ApiAppConfig`. Update `ModuleRegistry.listOrgModules(db, orgId, role, { includeTier2 })` and `createModuleRoutes(runtime, { tier2PluginsEnabled })` to return `tier2Pages` **only** when `tier2PluginsEnabled === true && principal.authSurface === "web_cookie"`.
    *   In `apps/api/src/app.ts` `/api/v1/m/:moduleId/*`, if the module subpath starts with `/assets/`, enforce `config.tier2PluginsEnabled && principal.authSurface === "web_cookie"` (`403` otherwise), restrict to `.js`/`.mjs`, and force `Content-Type: text/javascript; charset=utf-8` + `X-Content-Type-Options: nosniff`.
*   **G2C.4.2 (`ZeroPluginHost.svelte` SRI + Shadow DOM Container):**
    *   Implement `apps/app/src/lib/components/ZeroPluginHost.svelte` (Svelte 5 component attaching `el.attachShadow({ mode: "open" })`) and `apps/app/src/routes/p/[pluginId]/[...subpath]/+page.svelte`.
    *   Hard-refuse execution when `isNativePlatform() === true`.
    *   Look up `(pluginId, subpath)` exclusively from the server-returned `GET /api/v1/modules` manifest (validating `pluginId` against `/^[a-z0-9][a-z0-9._-]{0,63}$/`), verify `esmUrl` via `new URL` normalization against `/api/v1/m/${pluginId}/` (rejecting `%2e`, `%2f`, `\`, external origins), fetch raw ESM bytes, verify `sha256-${base64}` against `integritySha256` before creating a Blob URL, and execute `try { const mod = await importModule(blobUrl); ... } finally { URL.revokeObjectURL(blobUrl); }` (with an injectable `importModule` prop for `happy-dom` unit tests).
    *   Mirror `data-theme` onto the host element and inject `:host` / `:host([data-theme="dark"])` `--zero-*` token CSS via `shadowRoot.adoptedStyleSheets` (with `<style>` fallback for test environments).
    *   Provide an ergonomic `hostCtx.apiFetch(subpath, init)` normalized to `/api/v1/m/${pluginId}/` with locked `X-ZeroERP-Entity-Id`.
*   **G2C.4.3 (Dogfood Tier-2 Demo Page on `ext.budgets`):** Add a single-file, zero-import ESM asset (`GET /assets/overview.js`) to `packages/core/src/modules/budgets-module.ts` with `OVERVIEW_ESM_INTEGRITY` computed deterministically at module load via `createHash("sha256")`.

---

## Non-Goals

*   **Direct Thai RD Live e-Tax ASP Relay / Embedded PAdES PDF Signature Dictionary:** Phase 2C generates XMLDSig-signed ETDA CII XML embedded in PDF/A-3b; embedded PDF PAdES signature dictionaries and live ASP relay hosting belong to Phase 3 Cloud.
*   **PEPPOL SMP/SML Dynamic Participant Lookup & Native AS4 Access Point:** Phase 2C ships an HTTPS Access Point adapter (`HttpPeppolAccessPointTransport`); running an accredited AS4 node is out of scope.
*   **Tier-2 Plugins on Native Mobile or Multi-Tenant SaaS:** Strictly forbidden by ZeroERP's Split-Trust security model.
*   **Multi-Chunk / Transitive Import Tier-2 Bundles:** Tier-2 ESM assets must be single-file, zero-import bundles so SHA-256 SRI covers 100% of executed code.

---

## Critical User Journeys (CUJs)

### CUJ 1: Generating & Downloading a Thai ETDA e-Tax Invoice (PDF/A-3b + CII XML)
*   **Given:** A Thai entity has a posted (`posted`, `partially_paid`, or `paid`) `invoice`, `receipt`, `credit_note`, or `debit_note` in `ops.commercial_documents`.
*   **When:** An accountant or founder clicks **Generate E-Invoice** on `/documents`.
*   **Then:** `POST /api/v1/documents/:id/einvoice` generates ETDA 3-2560 CII XML, signs it with XMLDSig via `DocumentSignerPort`, compiles Typst with `--pdf-standard a-3b`, embeds `ETDA-invoice.xml` via `PdfA3EmbedderPort` (`/AF`, `/AFRelationship /Alternative`, `useObjectStreams: false`), archives both blobs in `BlobStore`, persists `ops.einvoice_submissions`, and enables **Download XML** and **Download PDF/A-3** (served with `Content-Disposition: attachment` and `Content-Security-Policy: sandbox`).

### CUJ 2: Generating & Exporting an International UBL 2.1 / PEPPOL BIS 3.0 Invoice
*   **Given:** A `@zeroerp/pack-global` entity has a posted B2B `invoice` or `credit_note`.
*   **When:** The founder calls `POST /api/v1/documents/:id/einvoice` (optionally `{ transmit: true, recipientEndpointId: "0088:1234567890123" }`).
*   **Then:** `@zeroerp/pack-global` emits valid OASIS UBL 2.1 / PEPPOL BIS Billing 3.0 XML, archives it in `BlobStore` (`pdfa3_blob_key = NULL`), optionally submits via `HttpPeppolAccessPointTransport` outside any DB transaction, and lets the user download the `.xml` file.

### CUJ 3: Rendering an Opt-In Self-Hosted Web Tier-2 Plugin Page with SRI Verification
*   **Given:** A self-hosted admin sets `ZEROERP_TIER2_PLUGINS_ENABLED=true` and enables `ext.budgets`.
*   **When:** A Web user (`web_cookie`) navigates to `/p/ext.budgets/overview`.
*   **Then:** `GET /api/v1/modules` returns `tier2Pages`; `ZeroPluginHost.svelte` fetches `/api/v1/m/ext.budgets/assets/overview.js`, verifies its SHA-256 digest matches `integritySha256`, mounts inside Shadow DOM inheriting `--zero-*` tokens, and renders the live budget overview. Tampered bytes are rejected before execution; native Capacitor mobile (`isNativePlatform()`) and `jwt_bearer` clients are blocked on both client and server.

---

## Architecture & Technical Design

### 1. Workspace Dependency Graph (4-Layer Acyclic Model)

```mermaid
flowchart TD
  subgraph L0["Layer 0: Pure Contracts"]
    C["@zeroerp/contracts (EInvoice & PdfA3Embedder ports, Tier2HtmlJsPageSchema)"]
  end
  subgraph L1["Layer 1: Persistence & Ports"]
    DB["@zeroerp/db (Migration 0008, BlobStore)"]
  end
  subgraph L2["Layer 2: Localization Packs"]
    TH["@zeroerp/pack-th (ETDA CII XML serializer)"]
    GL["@zeroerp/pack-global (UBL 2.1 / PEPPOL serializer)"]
  end
  subgraph L3["Layer 3: Adapters & Runtime"]
    EI["@zeroerp/einvoice (NEW — PDF/A-3 COS embedder, PEM XMLDSig signer, PEPPOL HTTP transport)"]
    RT["@zeroerp/runtime (EInvoiceService via injected ports, TypstPdfRenderer)"]
  end
  subgraph L4["Layer 4: Applications"]
    API["apps/api (wires adapters, /documents/:id/einvoice, Tier-2 asset gating)"]
    APP["apps/app (ZeroPluginHost.svelte, /p/[pluginId]/[...subpath], /documents E-Invoice UI)"]
  end

  DB --> C
  TH --> C
  GL --> C
  EI --> C
  RT --> C
  RT --> DB
  API --> RT
  API --> EI
  API --> TH
  API --> GL
  APP --> C
```

**Dependency-Cruiser Rule (`.dependency-cruiser.cjs`):**
*   Add `einvoice-only-contracts`: `packages/einvoice/src` may import only `packages/contracts` and `packages/einvoice`.

---

### 2. Milestone 2C.1 — E-Invoicing Ports & Migration `0008`

#### 2.1 Core Ports (`packages/contracts/src/ports.ts` & `localization.ts`)
*   `EInvoiceFormat = "etda_cii_pdfa3" | "ubl21_peppol"`
*   `EInvoiceSerializerPort`: `{ format, xmlFilename, serialize(input: EInvoiceDocumentInput): { xml: string; warnings: string[] } }`
*   `PdfA3EmbedderPort`: `{ embedXml(pdfBytes: Uint8Array, input: { filename: string; xmlBytes: Uint8Array; mimeType: string; description?: string }): Promise<Uint8Array> }`
*   `DocumentSignerPort`: `{ signerId: string; signXml(xml: string): Promise<{ signedXml: string; signatureFingerprint: string; certSubject: string }> }`
*   `EInvoiceTransportPort`: `{ transportId: string; submit(input: { idempotencyKey: string; format: EInvoiceFormat; xmlBytes: Uint8Array; pdfA3Bytes?: Uint8Array; recipientEndpointId?: string }): Promise<{ status: "submitted" | "accepted" | "rejected"; transportRef: string; detail?: Record<string, unknown> }> }`

#### 2.2 Migration `0008_phase2c_einvoicing.sql`
*   Create `ops.einvoice_submissions`:
    *   `id UUID PRIMARY KEY`, `org_id UUID NOT NULL`, `entity_id UUID NOT NULL`, `commercial_document_id UUID NOT NULL`
    *   `format TEXT NOT NULL CHECK (format IN ('etda_cii_pdfa3', 'ubl21_peppol'))`
    *   `status TEXT NOT NULL CHECK (status IN ('generated', 'signed', 'submitting', 'submitted', 'accepted', 'rejected'))`
    *   `xml_blob_key TEXT NOT NULL`, `pdfa3_blob_key TEXT`, `xml_sha256 CHAR(64) NOT NULL`
    *   `signature_fingerprint TEXT`, `transport_ref TEXT`, `idempotency_key CHAR(64) NOT NULL`
    *   `warnings_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb`, `validation_report_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb`
    *   `created_by_user_id UUID NOT NULL REFERENCES sys.users(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
    *   `FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)`
    *   `FOREIGN KEY (entity_id, commercial_document_id) REFERENCES ops.commercial_documents (entity_id, id)`
*   Partial unique index `uq_ops_einvoice_active ON ops.einvoice_submissions (entity_id, commercial_document_id, format) WHERE status <> 'rejected'` (preserving rejected attempts as immutable audit rows).
*   Supporting index `idx_ops_einvoice_doc ON ops.einvoice_submissions (org_id, entity_id, commercial_document_id)`.
*   `BEFORE UPDATE` trigger `trg_einvoice_submissions_immutable`: rejects any mutation of `xml_blob_key`, `pdfa3_blob_key`, `xml_sha256`, or status regression once `OLD.status IN ('submitted', 'accepted')`.
*   `FORCE ROW LEVEL SECURITY` with `p_org_isolation` (`USING` + `WITH CHECK`) and `p_mcp_entity` (`RESTRICTIVE` for `zeroerp_mcp_ro_draft`).

---

### 3. Milestone 2C.2–2C.3 — `POST /api/v1/documents/:id/einvoice` Status & Idempotency Contract

*   **Request body:** `{ regenerate?: boolean; transmit?: boolean; recipientEndpointId?: string }` (format derived from active pack's `eInvoiceSerializer.format`).
*   **Blob archival:** `xmlPut = await blobStore.put(orgId, entityId, xmlBytes, "application/xml")` → `xml_blob_key`, `xml_sha256`; when `format === "etda_cii_pdfa3"` and `pack.resolveDocumentTemplate` is present, render Typst `--pdf-standard a-3b`, embed XML via `pdfA3Embedder`, and store via `blobStore.put(orgId, entityId, pdfA3Bytes, "application/pdf")` → `pdfa3_blob_key` (otherwise `NULL`).
*   **Status & Idempotency Matrix:**
    *   Document not found → `404 DOCUMENT_NOT_FOUND`.
    *   Document `status NOT IN ('posted', 'partially_paid', 'paid')`, unsupported `doc_type`, or pack lacks `eInvoiceSerializer` → `422 EINVOICE_NOT_SUPPORTED`.
    *   Existing active row (`status <> 'rejected'`) and `!regenerate`: if `!transmit` (or already `submitted`/`accepted`), return `200`; if `transmit && status IN ('generated', 'signed')`, transition row to `submitting` inside a short DB tx, call `eInvoiceTransport.submit()` **outside** any DB tx, then update row to `submitted`/`accepted`/`rejected`, returning `200`.
    *   Existing active row with `regenerate: true` and `status IN ('submitted', 'accepted', 'submitting')` → `409 EINVOICE_ALREADY_SUBMITTED`.
    *   Existing active row with `regenerate: true` and `status IN ('generated', 'signed')` → regenerate and update row atomically (`SELECT ... FOR UPDATE`), returning `200`.
    *   First generation (or after prior `rejected` row) → `INSERT`, returning `201`.
    *   `GET /:id/einvoice/pdfa3` when `pdfa3_blob_key IS NULL` → `404 EINVOICE_PDFA3_NOT_AVAILABLE`.

---

### 4. Five-Role PostgreSQL Privilege Matrix (Phase 2C Delta)

| Database Object | `zeroerp_migrator` | `zeroerp_app` | `zeroerp_ledger_writer` | `zeroerp_mcp_ro_draft` | `zeroerp_worker_ro_draft` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `ops.einvoice_submissions` | OWNER | `SELECT, INSERT, UPDATE` (RLS) | — | `SELECT` (RLS + `p_mcp_entity`) | `SELECT` (RLS) |

---

## Non-Functional Requirements & Risks

*   **Tier-2 Threat Model (Explicit):** Tier-2 plugins run in the same browser JS realm as `apps/app` and therefore hold **full same-origin ambient session authority**. `hostCtx.apiFetch` and Shadow DOM provide ergonomic scoping and CSS isolation, not a security sandbox. Tier-2 is strictly opt-in for self-hosted root-trust admins (`ZEROERP_TIER2_PLUGINS_ENABLED=false` by default) and blocked on mobile (`isNativePlatform()` and `jwt_bearer`).
*   **Production Signer Fail-Closed:** `DevEphemeralDocumentSigner` is disabled when `NODE_ENV === "production"` unless `ZEROERP_EINVOICE_ALLOW_DEV_SIGNER=true` is explicitly set.
*   **Licensing:** `@zeroerp/einvoice` (Apache 2.0) and `pdf-lib` (MIT) keep the entire dependency tree Apache-2.0 compatible.

---

## Detailed Implementation Plan

### Milestone 2C.1 — E-Invoicing Ports & Migration `0008`
1.  **`packages/contracts/src/ports.ts` & `packages/contracts/src/localization.ts` (Modify):** Add `EInvoiceFormat`, `EInvoiceDocumentInput`, `EInvoiceSerializerPort`, `PdfA3EmbedderPort`, `DocumentSignerPort`, `EInvoiceTransportPort`, and optional `eInvoiceSerializer` on `LocalizationPack`.
2.  **`packages/db/migrations/0008_phase2c_einvoicing.sql` (Create) & `packages/db/src/generated/db.d.ts` (Regenerate):** Create `ops.einvoice_submissions` with `CHAR(64)` hashes, partial unique active index, immutability trigger, `FORCE RLS`, `p_mcp_entity`, and 5-role grants; run `bun run db:migrate && bun run db:codegen`.

### Milestone 2C.2 — `@zeroerp/einvoice` & Thailand ETDA CII XML
3.  **`packages/einvoice/package.json`, `tsconfig.json`, `src/pdfa3.ts`, `src/signer.ts`, `src/transport.ts`, `src/index.ts` (Create):** Implement low-level COS `PdfLibPdfA3Embedder` (`useObjectStreams: false`), `PemXmlDocumentSigner` + fail-closed `DevEphemeralDocumentSigner`, and SSRF-hardened `HttpPeppolAccessPointTransport`.
4.  **`packages/pack-th/src/etda-cii.ts`, `packages/pack-th/src/index.ts`, `packages/pack-th/test/etda-cii.test.ts` (Create / Modify):** Implement ETDA 3-2560 CII XML serializer (supporting Non-VAT empty `taxLines`), wire onto `thaiLocalizationPack`, and add unit tests.
5.  **`packages/einvoice/test/einvoice.test.ts` (Create):** Unit tests covering PDF/A-3 `/AF` COS embedding, PEM XMLDSig signing/verification, production fail-closed signer guard, and PEPPOL transport SSRF/mock behavior.

### Milestone 2C.3 — UBL 2.1 / PEPPOL & E-Invoice Service / API / UI
6.  **`packages/pack-global/src/ubl-peppol.ts`, `packages/pack-global/src/index.ts`, `packages/pack-global/test/ubl-peppol.test.ts` (Create / Modify):** Implement UBL 2.1 / PEPPOL BIS Billing 3.0 serializer, wire onto `globalLocalizationPack`, and add unit tests.
7.  **`packages/runtime/src/einvoice.service.ts` & `packages/runtime/src/index.ts` (Create / Modify):** Implement `EInvoiceService` (`buildCommercialDocumentPdfData`, status/idempotency matrix, port injection via `CreateRuntimeInput`).
8.  **`apps/api/package.json`, `apps/api/src/index.ts`, `apps/api/src/app.ts`, `apps/api/src/routes/documents.ts` (Modify):** Wire `@zeroerp/einvoice` adapters + `TypstPdfRenderer` in `apps/api/src/index.ts`; expose `POST /:id/einvoice`, `GET /:id/einvoice`, `GET /:id/einvoice/xml`, `GET /:id/einvoice/pdfa3` with RBAC + sandboxed attachment headers.
9.  **`apps/app/src/routes/documents/+page.svelte` & `apps/app/src/lib/i18n/{en,th}.ts` (Modify):** Enable row action menu for `posted`, `partially_paid`, and `paid` documents with **Generate E-Invoice**, **Download XML**, and **Download PDF/A-3** actions + EN/TH translations.

### Milestone 2C.4 — Self-Hosted Web Opt-In Tier-2 Plugin Host
10. **`packages/contracts/src/ui-schema.ts` & `packages/contracts/src/module.ts` (Modify):** Move `Tier2HtmlJsPageSchema` / `Tier2HtmlJsPage` (`labelEn`, `labelLocal?`, `minRole?`) into `ui-schema.ts`, add `tier2Pages` to `ModuleUiManifestSchema`, and re-export from `module.ts`.
11. **`packages/runtime/src/module-registry.ts`, `apps/api/src/routes/modules.ts`, `apps/api/src/app.ts` (Modify):** Add `ZEROERP_TIER2_PLUGINS_ENABLED` (default `false`), filter `tier2Pages` by `includeTier2: tier2PluginsEnabled && authSurface === "web_cookie"`, and enforce the same Split-Trust check + `.js`/`.mjs` MIME + `nosniff` on `/api/v1/m/:moduleId/assets/*`.
12. **`packages/core/src/modules/budgets-module.ts` (Modify):** Serve single-file zero-import ESM asset at `GET /assets/overview.js` with deterministic load-time SHA-256 SRI hash in `ui.tier2Pages`.
13. **`apps/app/src/lib/components/ZeroPluginHost.svelte` & `apps/app/src/routes/p/[pluginId]/[...subpath]/+page.svelte` (Create):** Implement SRI-verified Shadow DOM plugin host (`:host` `--zero-*` tokens, `try/finally` `revokeObjectURL`, injectable `importModule` prop, mobile refusal, `new URL` confinement).
14. **`apps/app/src/lib/components/AppSidebar.svelte` & `apps/app/src/lib/state/workspace.svelte.ts` (Modify):** Render Tier-2 links on Web only (`!isNativePlatform()`).
15. **`apps/app/test/tier2-host.test.ts` & `apps/api/test/phase2c-einvoice.test.ts` (Create):** Tests covering SRI match/tamper rejection, Shadow DOM isolation, mobile refusal, Tier-2 disabled-by-default & asset gating, ETDA PDF/A-3 + CII generation, and UBL 2.1 / PEPPOL generation.
16. **`.dependency-cruiser.cjs` & `package.json` (Modify):** Add `einvoice-only-contracts` rule and include `packages/einvoice` in root `test` script.

---

## Verification Plan

1.  **DB & Unit Gate:** `bun run db:migrate && bun run db:codegen && bun run test:db && bun test packages/einvoice packages/pack-th packages/pack-global`
2.  **API Integration Gate:** `bun test apps/api/test/phase2c-einvoice.test.ts`
3.  **SPA & Tier-2 Gate:** `bun run openapi:generate && bun run test:app && bun run build && bun run typecheck && bun run lint && bun run lint:deps`
