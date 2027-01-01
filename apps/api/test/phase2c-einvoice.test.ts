import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import { budgetsModule } from "@zeroerp/core";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import {
  createMinimalTestPdf,
  DevEphemeralDocumentSigner,
  HttpPeppolAccessPointTransport,
  PdfLibPdfA3Embedder,
  verifyEnvelopedXmlSignature,
} from "@zeroerp/einvoice";
import { globalLocalizationPack } from "@zeroerp/pack-global";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const migratorUrl =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5439/zeroerp";
const appUrl =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5439/zeroerp";
const mcpUrl =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5439/zeroerp";

describe("Phase 2C — E-Invoicing (ETDA PDF/A-3 + UBL 2.1) & Tier-2 Split-Trust Gating", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let apiTier2Off: ReturnType<typeof createApiApp>["app"];
  let apiTier2On: ReturnType<typeof createApiApp>["app"];
  const signer = new DevEphemeralDocumentSigner();
  const blobDir = join(tmpdir(), `zeroerp-phase2c-${Date.now()}`);

  const orgId = newUuidV7();
  const suffix = orgId.slice(-12);
  const userId = newUuidV7();
  const email = `p2c-${suffix}@zeroerp.test`;
  const password = "phase2c-test-password";
  let thEntityId = "";
  let glEntityId = "";
  let thDocId = "";
  let glDocId = "";

  async function loginBearer(app: typeof apiTier2On) {
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, surface: "jwt_bearer" }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginCookie(app: typeof apiTier2On) {
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, surface: "web_cookie" }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  }

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`p2c-${suffix}`}, 'Phase2C Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES (${userId}, ${email}, ${email}, ${passwordHash}, 'Phase2C Owner')
    `.execute(migratorDb.db);
    await seedOrgMemberWithRole(migratorDb.db, orgId, userId, "owner");

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack, globalLocalizationPack],
      modules: [budgetsModule],
      pdfRenderer: { render: () => createMinimalTestPdf() },
      pdfA3Embedder: new PdfLibPdfA3Embedder(),
      documentSigner: signer,
      eInvoiceTransport: new HttpPeppolAccessPointTransport(),
    });

    apiTier2Off = createApiApp({
      runtime,
      config: { tier2ModulesEnabled: false, jwtSecret: "phase2c-test-jwt-secret-32chars!" },
    }).app;
    apiTier2On = createApiApp({
      runtime,
      config: { tier2ModulesEnabled: true, jwtSecret: "phase2c-test-jwt-secret-32chars!" },
    }).app;

    // Seed Thai + Global entities using the real API
    const token = await loginBearer(apiTier2Off);
    const thEntRes = await apiTier2Off.request("/api/v1/entities", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        legalName: "HotCode Thailand Co., Ltd.",
        legalType: "thai_co_ltd",
        taxId: "0105566001234",
        branchCode: "00000",
        functionalCurrency: "THB",
        activePackId: "pack.th",
        initialTaxRegime: "vat_registered",
      }),
    });
    expect(thEntRes.status).toBe(201);
    thEntityId = ((await thEntRes.json()) as { id: string }).id;

    const glEntRes = await apiTier2Off.request("/api/v1/entities", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        legalName: "HotCode Global GmbH",
        legalType: "other_corporate",
        taxId: "DE123456789",
        functionalCurrency: "EUR",
        activePackId: "pack.global",
        initialTaxRegime: "vat_registered",
      }),
    });
    expect(glEntRes.status).toBe(201);
    glEntityId = ((await glEntRes.json()) as { id: string }).id;

    // Enable ext.budgets module
    await runtime.moduleRegistry.setModuleEnabled(zdb.db, {
      orgId,
      moduleId: "ext.budgets",
      enabled: true,
    });

    // Helper to create contact, stage invoice draft, and approve -> posted commercial document
    async function postSampleInvoice(entityId: string, currency: string, taxId: string) {
      await runInOrgTx(zdb.db, orgId, (tx) =>
        runtime.periods.createPeriod(tx, {
          orgId,
          entityId,
          name: "2026-12",
          startDate: "2026-12-01",
          endDate: "2026-12-31",
        }),
      );

      const contactRes = await apiTier2Off.request("/api/v1/contacts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-ZeroERP-Entity-Id": entityId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Test Customer Co.",
          contactType: "customer",
          legalType: "corporate",
          taxId,
        }),
      });
      expect(contactRes.status).toBe(201);
      const contactId = ((await contactRes.json()) as { id: string }).id;

      const revAcct = await runInOrgTx(zdb.db, orgId, (tx) =>
        tx
          .selectFrom("ledger.accounts")
          .select(["id"])
          .where("entity_id", "=", entityId)
          .where("account_type", "=", "revenue")
          .executeTakeFirstOrThrow(),
      );

      const draftRes = await apiTier2Off.request("/api/v1/drafts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-ZeroERP-Entity-Id": entityId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          moduleId: "core.invoicing",
          kind: "core.invoice",
          payload: {
            contactId,
            accountId: revAcct.id,
            docDate: "2026-12-13",
            dueDate: "2027-01-12",
            currency,
            amount: "1000.00",
            description: "ERP Subscription",
            lines: [
              {
                description: "ERP Subscription",
                accountId: revAcct.id,
                quantity: "1",
                unitPriceTx: "1000.00",
                lineAmountTx: "1000.00",
                taxPoint: "accrual",
                taxDeductibility: "deductible",
              },
            ],
          },
        }),
      });
      expect(draftRes.status).toBe(201);
      const draft = (await draftRes.json()) as {
        id: string;
        version: number;
        contentSha256: string;
      };

      const appRes = await apiTier2Off.request(`/api/v1/drafts/${draft.id}/approve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-ZeroERP-Entity-Id": entityId,
          "Idempotency-Key": newUuidV7(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expectedVersion: draft.version,
          contentSha256: draft.contentSha256,
        }),
      });
      if (appRes.status !== 200) {
        throw new Error(`Approve failed (${appRes.status}): ${await appRes.text()}`);
      }
      expect(appRes.status).toBe(200);
      const posted = (await appRes.json()) as { documentId: string };
      return posted.documentId;
    }

    thDocId = await postSampleInvoice(thEntityId, "THB", "0105566009999");
    glDocId = await postSampleInvoice(glEntityId, "EUR", "SE556677889901");
  });

  afterAll(async () => {
    await zdb.close();
    await migratorDb.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("generates signed ETDA CII XML + PDF/A-3 and serves sandboxed attachment downloads", async () => {
    const token = await loginBearer(apiTier2Off);
    const genRes = await apiTier2Off.request(`/api/v1/documents/${thDocId}/einvoice`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-ZeroERP-Entity-Id": thEntityId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(genRes.status).toBe(201);
    const sub = (await genRes.json()) as {
      id: string;
      format: string;
      status: string;
      pdfa3BlobKey: string | null;
    };
    expect(sub.format).toBe("etda_cii_pdfa3");
    expect(sub.status).toBe("signed");
    expect(sub.pdfa3BlobKey).toBeTruthy();

    const xmlRes = await apiTier2Off.request(`/api/v1/documents/${thDocId}/einvoice/xml`, {
      headers: { Authorization: `Bearer ${token}`, "X-ZeroERP-Entity-Id": thEntityId },
    });
    expect(xmlRes.status).toBe(200);
    expect(xmlRes.headers.get("content-disposition")).toContain("attachment");
    expect(xmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(xmlRes.headers.get("content-security-policy")).toBe("sandbox");
    const xmlText = await xmlRes.text();
    expect(verifyEnvelopedXmlSignature(xmlText, signer.getPublicKeyPem())).toBe(true);

    const pdfRes = await apiTier2Off.request(`/api/v1/documents/${thDocId}/einvoice/pdfa3`, {
      headers: { Authorization: `Bearer ${token}`, "X-ZeroERP-Entity-Id": thEntityId },
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfRaw = new TextDecoder("latin1").decode(await pdfRes.arrayBuffer());
    expect(pdfRaw).toContain("/AFRelationship /Alternative");

    // Regenerate over the existing "signed" submission -> the update path of
    // generateOrSubmit (same row updated, 200 created:false), exercising the
    // shared submissionColumns .set() (zf-hdz-ffb684a5 Rung-2 dedupe guard).
    const regenRes = await apiTier2Off.request(`/api/v1/documents/${thDocId}/einvoice`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-ZeroERP-Entity-Id": thEntityId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ regenerate: true }),
    });
    expect(regenRes.status).toBe(200);
    const regenSub = (await regenRes.json()) as { id: string; status: string };
    expect(regenSub.id).toBe(sub.id);
    expect(regenSub.status).toBe("signed");
  });

  test("generates and transmits UBL 2.1 / PEPPOL on global invoice, then blocks regenerate with 409", async () => {
    const token = await loginBearer(apiTier2Off);
    const genRes = await apiTier2Off.request(`/api/v1/documents/${glDocId}/einvoice`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-ZeroERP-Entity-Id": glEntityId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ transmit: true, recipientEndpointId: "0007:5566778899" }),
    });
    expect(genRes.status).toBe(201);
    const sub = (await genRes.json()) as {
      format: string;
      status: string;
      transportRef: string | null;
      pdfa3BlobKey: string | null;
    };
    expect(sub.format).toBe("ubl21_peppol");
    expect(sub.status).toBe("submitted");
    expect(sub.transportRef).toStartWith("mock-ubl21_peppol-");
    expect(sub.pdfa3BlobKey).toBeNull();

    // PDF/A-3 not available for UBL -> 404
    const pdfRes = await apiTier2Off.request(`/api/v1/documents/${glDocId}/einvoice/pdfa3`, {
      headers: { Authorization: `Bearer ${token}`, "X-ZeroERP-Entity-Id": glEntityId },
    });
    expect(pdfRes.status).toBe(404);

    // Regenerating a submitted e-invoice -> 409 EINVOICE_ALREADY_SUBMITTED
    const regenRes = await apiTier2Off.request(`/api/v1/documents/${glDocId}/einvoice`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-ZeroERP-Entity-Id": glEntityId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ regenerate: true }),
    });
    expect(regenRes.status).toBe(409);
  });

  test("enforces Tier-2 Split-Trust gating across tier2ModulesEnabled and web_cookie vs jwt_bearer", async () => {
    const cookieOff = await loginCookie(apiTier2Off);
    const cookieOn = await loginCookie(apiTier2On);
    const bearerOn = await loginBearer(apiTier2On);

    // 1. Disabled by default -> no tier2Pages in /modules and 403 on /assets/overview.js
    const modsOff = await apiTier2Off.request("/api/v1/modules", {
      headers: { Cookie: cookieOff },
    });
    const budgetsOff = (
      (await modsOff.json()) as {
        items: Array<{ moduleId: string; ui?: { tier2Pages?: unknown[] } }>;
      }
    ).items.find((m) => m.moduleId === "ext.budgets");
    expect(budgetsOff?.ui?.tier2Pages).toBeUndefined();

    const assetOff = await apiTier2Off.request("/api/v1/m/ext.budgets/assets/overview.js", {
      headers: { Cookie: cookieOff, "X-ZeroERP-Entity-Id": thEntityId },
    });
    expect(assetOff.status).toBe(403);

    // 2. Enabled on server, but jwt_bearer (mobile) -> stripped from /modules and 403 on /assets/overview.js
    const modsMobile = await apiTier2On.request("/api/v1/modules", {
      headers: { Authorization: `Bearer ${bearerOn}` },
    });
    const budgetsMobile = (
      (await modsMobile.json()) as {
        items: Array<{ moduleId: string; ui?: { tier2Pages?: unknown[] } }>;
      }
    ).items.find((m) => m.moduleId === "ext.budgets");
    expect(budgetsMobile?.ui?.tier2Pages).toBeUndefined();

    const assetMobile = await apiTier2On.request("/api/v1/m/ext.budgets/assets/overview.js", {
      headers: { Authorization: `Bearer ${bearerOn}`, "X-ZeroERP-Entity-Id": thEntityId },
    });
    expect(assetMobile.status).toBe(403);

    // 3. Enabled on server + web_cookie -> exposed in /modules and served with nosniff + JS MIME
    const modsWeb = await apiTier2On.request("/api/v1/modules", {
      headers: { Cookie: cookieOn },
    });
    const budgetsWeb = (
      (await modsWeb.json()) as {
        items: Array<{
          moduleId: string;
          ui?: { tier2Pages?: Array<{ integritySha256: string }> };
        }>;
      }
    ).items.find((m) => m.moduleId === "ext.budgets");
    expect(budgetsWeb?.ui?.tier2Pages?.length).toBe(1);
    expect(budgetsWeb?.ui?.tier2Pages?.[0]?.integritySha256).toStartWith("sha256-");

    const assetWeb = await apiTier2On.request("/api/v1/m/ext.budgets/assets/overview.js", {
      headers: { Cookie: cookieOn, "X-ZeroERP-Entity-Id": thEntityId },
    });
    expect(assetWeb.status).toBe(200);
    expect(assetWeb.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(assetWeb.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
