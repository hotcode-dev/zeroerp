import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeTelegramCallback } from "@zeroerp/channels";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";
import { scrubThaiIdPii } from "../src/logger.ts";

const migratorUrl =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5439/zeroerp";
const appUrl =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5439/zeroerp";
const mcpUrl =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5439/zeroerp";

describe("apps/api E2E (Phase 1A CUJs 1, 2, 3, 7 + negative security cases)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let api: ReturnType<typeof createApiApp>["app"];
  const blobDir = join(tmpdir(), `zeroerp-api-e2e-${Date.now()}`);

  const orgId = newUuidV7();
  const suffix = orgId.slice(-12);
  const entityId = newUuidV7();
  const ownerId = newUuidV7();
  const memberId = newUuidV7();
  const ownerEmail = `owner-${suffix}@zeroerp.test`;
  const memberEmail = `member-${suffix}@zeroerp.test`;
  const tgUserId = Number.parseInt(suffix.slice(-7), 16);
  const password = "e2e-test-password-123";
  let expenseAcctId = "";
  let revenueAcctId = "";
  let cashAcctId = "";
  let vendorId = "";
  let customerId = "";

  const webhookSecret = "e2e-tg-webhook-secret";
  const pairingSecret = "e2e-pairing-secret";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`e2e-${suffix}`}, 'E2E Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES
        (${ownerId}, ${ownerEmail}, ${ownerEmail}, ${passwordHash}, 'Founder Owner'),
        (${memberId}, ${memberEmail}, ${memberEmail}, ${passwordHash}, 'Team Member')
    `.execute(migratorDb.db);
    await seedOrgMemberWithRole(migratorDb.db, orgId, ownerId, "owner");
    await seedOrgMemberWithRole(migratorDb.db, orgId, memberId, "member");
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'HotCode Pre-Inc', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      modules: [
        {
          id: "ext.echo",
          moduleApiVersion: 1,
          kind: "feature",
          builtin: false,
          version: "1.0.0",
          registerRoutes: () => ({
            async fetch(req) {
              const url = new URL(req.url);
              return Response.json([url.pathname, url.search, req.method, await req.text()]);
            },
          }),
        },
      ],
    });

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await runtime.moduleRegistry.enableEntityPack(tx, orgId, thaiLocalizationPack.id);
      const seeded = await runtime.accounts.seedCoa(tx, {
        orgId,
        entityId,
        plan: thaiLocalizationPack.coaTemplate(),
        isVatRegistered: false,
      });
      expenseAcctId = seeded["5210"]!;
      revenueAcctId = seeded["4100"]!;
      cashAcctId = seeded["1110"]!;

      await runtime.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-12",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
      });
      await runtime.taxRegistrations.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "non_vat",
        effectiveFrom: "2026-01-01",
      });
      const v = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Demo Cloud Vendor",
      });
      vendorId = v.id;
      const c = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "customer",
        legalType: "foreign_corporate",
        name: "US SaaS Client LLC",
      });
      customerId = c.id;
    });

    const built = createApiApp({
      runtime,
      config: {
        publicOrigin: "http://localhost:3000",
        minWebVersion: "0.1.0",
        minNativeVersion: "0.1.0",
        cookieSecure: false,
        jwtSecret: "e2e-jwt-secret-key",
        pairingSecret,
        telegramWebhookSecret: webhookSecret,
        lineChannelSecret: "e2e-line-secret",
        mcpAllowedHosts: ["localhost", "127.0.0.1"],
        mcpAllowedOrigins: ["http://localhost:3000"],
      },
    });
    api = built.app;
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("Meta compatibility, runtime-config, 426 client version guard, Cookie CSRF & JWT refresh rotation", async () => {
    const rc = await api.request("/runtime-config.json");
    expect(rc.status).toBe(200);
    expect(((await rc.json()) as { apiBaseUrl: string }).apiBaseUrl).toBe("/api/v1");

    const compat = await api.request("/api/v1/meta/compatibility");
    expect(compat.status).toBe(200);
    expect(compat.headers.get("X-ZeroERP-API-Version")).toBe("1");

    // Client version below minimum -> 426 Upgrade Required (meta/compatibility is exempt)
    const outdated = await api.request("/api/v1/auth/me", {
      headers: { "X-ZeroERP-Client-Version": "web:0.0.1" },
    });
    expect(outdated.status).toBe(426);

    // Cookie login + CSRF enforcement
    const loginCookie = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "web_cookie" }),
    });
    expect(loginCookie.status).toBe(200);
    const setCookieHdr = loginCookie.headers.get("set-cookie") ?? "";
    expect(setCookieHdr).toContain("zeroerp_sid=");
    const cookiePair = setCookieHdr.split(";")[0]!;

    // Cookie POST without X-ZeroERP-CSRF: 1 fails with 403
    const noCsrf = await api.request("/api/v1/drafts", {
      method: "POST",
      headers: {
        cookie: cookiePair,
        "content-type": "application/json",
        "X-ZeroERP-Entity-Id": entityId,
      },
      body: JSON.stringify({ moduleId: "core.expenses", kind: "core.expense", payload: {} }),
    });
    expect(noCsrf.status).toBe(403);

    // Missing entity header fails with 400
    const noEntity = await api.request("/api/v1/drafts", {
      headers: { cookie: cookiePair },
    });
    expect(noEntity.status).toBe(400);

    // JWT Bearer login + single-use refresh rotation
    const jwtLogin = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "jwt_bearer" }),
    });
    expect(jwtLogin.status).toBe(200);
    const tokens = (await jwtLogin.json()) as { accessToken: string; refreshToken: string };
    expect(tokens.accessToken).toBeTruthy();

    const rotated = await api.request("/api/v1/auth/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: tokens.refreshToken }),
    });
    expect(rotated.status).toBe(200);

    // Reusing old refresh token MUST fail with 401
    const reused = await api.request("/api/v1/auth/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: tokens.refreshToken }),
    });
    expect(reused.status).toBe(401);
  });

  test("CUJ 2 & 3: USD invoice -> approve -> settlement with realized FX -> CSV import idempotency -> Module locks", async () => {
    const login = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "jwt_bearer" }),
    });
    const { accessToken } = (await login.json()) as { accessToken: string };
    const authHeaders = {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "X-ZeroERP-Entity-Id": entityId,
    };

    // Upsert BOT FX rate for USD -> THB
    const fxRes = await api.request("/api/v1/ledger/fx-rates", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        baseCurrency: "USD",
        quoteCurrency: "THB",
        rateDate: "2026-12-01",
        rateType: "central_bank_buy",
        rate: "35.0000",
        source: "BOT",
      }),
    });
    expect(fxRes.status).toBe(201);

    // Stage USD 1,000 invoice draft & approve
    const stageRes = await api.request("/api/v1/drafts", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        moduleId: "core.invoicing",
        kind: "core.invoice",
        payload: {
          contactId: customerId,
          accountId: revenueAcctId,
          docDate: "2026-12-05",
          currency: "USD",
          fxRate: "35.0000",
          fxRateType: "central_bank_buy",
          amount: "1000.00",
          description: "ZeroERP Consulting Sprint",
        },
      }),
    });
    expect(stageRes.status).toBe(201);
    const draft = (await stageRes.json()) as { id: string; version: number; contentSha256: string };

    // Concurrent approval -> 1x 200, 1x 409
    const [a1, a2] = await Promise.all([
      api.request(`/api/v1/drafts/${draft.id}/approve`, {
        method: "POST",
        headers: { ...authHeaders, "Idempotency-Key": "e2e-inv-1" },
        body: JSON.stringify({
          expectedVersion: draft.version,
          contentSha256: draft.contentSha256,
        }),
      }),
      api.request(`/api/v1/drafts/${draft.id}/approve`, {
        method: "POST",
        headers: { ...authHeaders, "Idempotency-Key": "e2e-inv-2" },
        body: JSON.stringify({
          expectedVersion: draft.version,
          contentSha256: draft.contentSha256,
        }),
      }),
    ]);
    const statuses = [a1.status, a2.status].sort();
    expect(statuses).toEqual([200, 409]);
    const okResp = a1.status === 200 ? a1 : a2;
    const posted = (await okResp.json()) as {
      documentId: string;
      journalEntryId: string;
      docNumber: string;
    };
    expect(posted.docNumber).toMatch(/^INV-202612-0001$/);

    // Settle USD 1,000 at Wise execution rate 35.50 (500 THB realized FX gain)
    const settleRes = await api.request("/api/v1/settlements", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        direction: "inbound",
        contactId: customerId,
        paymentDate: "2026-12-10",
        currency: "USD",
        grossAmountTx: "1000.00",
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: "1000.00",
        settlementFxRate: "35.5000",
        settlementFxType: "execution",
        cashAccountId: cashAcctId,
        allocations: [{ documentId: posted.documentId, allocatedDocCcy: "1000.00" }],
      }),
    });
    expect(settleRes.status).toBe(201);
    const settled = (await settleRes.json()) as { realizedFxTotalBase: string };
    expect(settled.realizedFxTotalBase).toBe("500.00");

    // Trial Balance & P&L reflect revenue + FX gain
    const tbRes = await api.request(
      "/api/v1/ledger/trial-balance?fromDate=2026-12-01&toDate=2026-12-31",
      {
        headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
      },
    );
    expect(tbRes.status).toBe(200);
    const tb = (await tbRes.json()) as {
      rows: Array<{ code: string; closingCredit: string; closingDebit: string }>;
    };
    const arRow = tb.rows.find((r) => r.code === "1120");
    expect(arRow?.closingDebit).toBe("0.00");
    expect(arRow?.closingCredit).toBe("0.00");

    // CUJ 3 (Phase 2.1): Bank accounts, CSV statement preview + commit + duplicate SHA-256 409,
    // reconciliation summary, draft field editing (PATCH /api/v1/drafts/:id), and settlement reversal.
    const removedImportRes = await api.request("/api/v1/imports/csv", {
      method: "POST",
      headers: authHeaders,
    });
    expect(removedImportRes.status).toBe(404);

    const createBankRes = await api.request("/api/v1/bank-accounts", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Wise USD Operating",
        institutionCode: "WISE",
        currency: "USD",
        presetId: "wise_csv",
        openingBalanceTx: "0.00",
        openingBalanceDate: "2026-12-01",
      }),
    });
    expect(createBankRes.status).toBe(201);
    const createdBank = (await createBankRes.json()) as {
      id: string;
      glAccountCode: string;
      glAccountId: string;
    };
    expect(createdBank.glAccountCode).toBe("11101");

    const wiseCsv =
      "Date,Amount,Currency,Description,Payment Reference,Running Balance\n10-12-2026,1000.00,USD,Wise Client Payout,WISE-001,1000.00\n";
    const fdPreview = new FormData();
    fdPreview.append("presetId", "wise_csv");
    fdPreview.append("file", new File([wiseCsv], "wise-dec.csv", { type: "text/csv" }));
    const previewRes = await api.request(
      `/api/v1/bank-accounts/${createdBank.id}/imports/preview`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
        body: fdPreview,
      },
    );
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      rows: Array<{ txnDate: string; signedAmountTx: string }>;
      errors: unknown[];
    };
    expect(previewBody.errors).toEqual([]);
    expect(previewBody.rows).toHaveLength(1);
    expect(previewBody.rows[0]!.txnDate).toBe("2026-12-10");

    const fdCommit1 = new FormData();
    fdCommit1.append("presetId", "wise_csv");
    fdCommit1.append("file", new File([wiseCsv], "wise-dec.csv", { type: "text/csv" }));
    const commit1 = await api.request(`/api/v1/bank-accounts/${createdBank.id}/imports`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
      body: fdCommit1,
    });
    expect(commit1.status).toBe(201);
    const commit1Body = (await commit1.json()) as {
      importId: string;
      importedCount: number;
      skippedDuplicates: number;
    };
    expect(commit1Body.importedCount).toBe(1);
    expect(commit1Body.skippedDuplicates).toBe(0);

    // Re-importing the exact same CSV file SHA-256 returns 409 duplicate file
    const fdCommit2 = new FormData();
    fdCommit2.append("presetId", "wise_csv");
    fdCommit2.append("file", new File([wiseCsv], "wise-dec.csv", { type: "text/csv" }));
    const commit2 = await api.request(`/api/v1/bank-accounts/${createdBank.id}/imports`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
      body: fdCommit2,
    });
    expect(commit2.status).toBe(409);

    // Reconciliation view lists the imported statement line and atomic rollback succeeds while unlinked
    const reconRes = await api.request(
      `/api/v1/bank-accounts/${createdBank.id}/reconciliation?asOfDate=2026-12-31`,
      { headers: authHeaders },
    );
    expect(reconRes.status).toBe(200);
    const reconBody = (await reconRes.json()) as {
      summary: { unmatchedCount: number; varianceTx: string };
      unmatchedLines: Array<{ id: string }>;
    };
    expect(reconBody.summary.unmatchedCount).toBe(1);
    expect(reconBody.unmatchedLines).toHaveLength(1);

    const rollbackRes = await api.request(`/api/v1/bank-imports/${commit1Body.importId}/rollback`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(rollbackRes.status).toBe(200);

    // PATCH /api/v1/drafts/:id validates partial per-kind fields cleanly (including dueDate & fxRate)
    const editDraftCreate = await api.request("/api/v1/drafts", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        moduleId: "core.expenses",
        kind: "core.expense",
        payload: { docDate: "2026-12-12", currency: "USD", amount: "250.00", description: "Draft" },
      }),
    });
    expect(editDraftCreate.status).toBe(201);
    const editDraft = (await editDraftCreate.json()) as { id: string; version: number };
    const patchDraftRes = await api.request(`/api/v1/drafts/${editDraft.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: editDraft.version,
        payload: {
          docDate: "2026-12-12",
          dueDate: "2027-01-11",
          currency: "USD",
          fxRate: "34.50",
          amount: "250.00",
          description: "Edited draft fields",
        },
      }),
    });
    expect(patchDraftRes.status).toBe(200);
    const patchedDraft = (await patchDraftRes.json()) as {
      version: number;
      payload: Record<string, unknown>;
    };
    expect(patchedDraft.version).toBe(editDraft.version + 1);
    expect(patchedDraft.payload.dueDate).toBe("2027-01-11");

    const modules = await api.request("/api/v1/modules", { headers: authHeaders });
    expect(modules.status).toBe(200);
    expect(await modules.json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ moduleId: "core.ledger", builtin: true, enabled: true }),
        expect.objectContaining({ moduleId: "pack.th", enabled: true }),
      ]),
    });
    const echo = () =>
      api.request("/api/v1/m/ext.echo/check?q=1", {
        method: "POST",
        headers: authHeaders,
        body: "hello",
      });
    expect((await echo()).status).toBe(404);
    const enable = await api.request("/api/v1/modules/ext.echo", {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    expect(enable.status).toBe(200);
    expect(await (await echo()).json()).toEqual(["/check", "?q=1", "POST", "hello"]);

    const modBuiltin = await api.request("/api/v1/modules/core.ledger", {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    expect(modBuiltin.status).toBe(400);

    const modPack = await api.request("/api/v1/modules/pack.th", {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    expect(modPack.status).toBe(409);

    const entsRes = await api.request("/api/v1/entities", {
      headers: authHeaders,
    });
    expect(entsRes.status).toBe(200);
    const entsBody = (await entsRes.json()) as {
      items: Array<{ id: string; active_pack_id: string; activePackVersion: string | null }>;
    };
    const activeEnt = entsBody.items.find((e) => e.id === entityId);
    expect(activeEnt?.active_pack_id).toBe("pack.th");
    expect(activeEnt?.activePackVersion).toBe("0.1.0");

    // GET /api/v1/reports/integrity reports 0.00 AR/AP variance and ok=true
    const integrityRes = await api.request("/api/v1/reports/integrity?checkBlobs=false", {
      headers: authHeaders,
    });
    expect(integrityRes.status).toBe(200);
    const integrityBody = (await integrityRes.json()) as {
      ok: boolean;
      arVariance: string;
      apVariance: string;
    };
    expect(integrityBody.ok).toBe(true);
    expect(integrityBody.arVariance).toBe("0.00");
    expect(integrityBody.apVariance).toBe("0.00");
  });

  test("Readiness probe (/api/v1/health/ready) and PII-redacting logger", async () => {
    // Healthy DB with 0 failed jobs -> 200 status=ok
    const readyOk = await api.request("/api/v1/health/ready");
    expect(readyOk.status).toBe(200);
    const okBody = (await readyOk.json()) as {
      ok: boolean;
      status: string;
      dbOk: boolean;
      failedJobs15m: number;
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.dbOk).toBe(true);
    expect(okBody.status).toBe("ok");

    // Failed pg-boss job within last 15m -> 200 status=degraded
    const failedJobId = newUuidV7();
    await sql`
      INSERT INTO jobs.job (id, name, state, completed_on)
      VALUES (${failedJobId}::uuid, 'ocr.extract', 'failed', now())
    `.execute(migratorDb.db);
    try {
      const readyDeg = await api.request("/api/v1/health/ready");
      expect(readyDeg.status).toBe(200);
      const degBody = (await readyDeg.json()) as {
        ok: boolean;
        status: string;
        dbOk: boolean;
        failedJobs15m: number;
      };
      expect(degBody.ok).toBe(true);
      expect(degBody.dbOk).toBe(true);
      expect(degBody.status).toBe("degraded");
      expect(degBody.failedJobs15m).toBeGreaterThanOrEqual(1);
    } finally {
      await sql`DELETE FROM jobs.job WHERE id = ${failedJobId}::uuid`.execute(migratorDb.db);
    }

    // Unreachable DB / null runtime -> 503 status=unavailable
    const offlineApi = createApiApp({ runtime: null }).app;
    const ready503 = await offlineApi.request("/api/v1/health/ready");
    expect(ready503.status).toBe(503);
    const downBody = (await ready503.json()) as { ok: boolean; status: string; dbOk: boolean };
    expect(downBody.ok).toBe(false);
    expect(downBody.dbOk).toBe(false);
    expect(downBody.status).toBe("unavailable");

    // Shared logger scrubs 13-digit Thai IDs from message/error strings
    expect(scrubThaiIdPii("Tax ID 0105560000018 and 1-1007-00000-01-9 leaked")).toBe(
      "Tax ID [REDACTED_THAI_ID] and [REDACTED_THAI_ID] leaked",
    );
  });

  test("CUJ 1 & 7: Telegram webhook security + sync approve, MCP PAT 403 on approve & /mcp Host guard", async () => {
    const login = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "jwt_bearer" }),
    });
    const { accessToken } = (await login.json()) as { accessToken: string };
    const authHeaders = {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "X-ZeroERP-Entity-Id": entityId,
    };

    // Invalid Telegram webhook secret -> 401
    const badWh = await api.request("/api/v1/webhooks/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "wrong-secret" },
      body: JSON.stringify({ update_id: 1 }),
    });
    expect(badWh.status).toBe(401);

    // Issue pairing token & pair Telegram user via /pair command
    const pairTokRes = await api.request("/api/v1/auth/chat-pairing/token", {
      method: "POST",
      headers: authHeaders,
    });
    const { token } = (await pairTokRes.json()) as { token: string };

    const pairWh = await api.request("/api/v1/webhooks/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": webhookSecret },
      body: JSON.stringify({
        update_id: 100,
        message: {
          message_id: 10,
          from: { id: tgUserId },
          chat: { id: tgUserId },
          text: `/pair ${token}`,
        },
      }),
    });
    expect(pairWh.status).toBe(200);

    // Stage routine expense draft & approve synchronously via signed Telegram callback
    const dRes = await api.request("/api/v1/drafts", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        moduleId: "core.expenses",
        kind: "core.expense",
        payload: {
          contactId: vendorId,
          accountId: expenseAcctId,
          docDate: "2026-12-12",
          currency: "THB",
          amount: "500.00",
          description: "Telegram Routine Expense",
        },
      }),
    });
    const routineDraft = (await dRes.json()) as {
      id: string;
      version: number;
      contentSha256: string;
    };
    const cbData = encodeTelegramCallback(
      "approve",
      routineDraft.id,
      routineDraft.version,
      routineDraft.contentSha256,
    );

    const cbRes = await api.request("/api/v1/webhooks/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": webhookSecret },
      body: JSON.stringify({
        update_id: 101,
        callback_query: { id: `cb-${suffix}`, from: { id: tgUserId }, data: cbData },
      }),
    });
    expect(cbRes.status).toBe(200);
    expect(((await cbRes.json()) as { action: string }).action).toBe("approved");

    // CUJ 7: Create entity-scoped agent_mcp API key -> verify 403 on /approve + /mcp Host guard
    const keyRes = await api.request("/api/v1/auth/api-keys", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Claude Desktop Agent", actorType: "agent_mcp" }),
    });
    expect(keyRes.status).toBe(201);
    const { plaintextKey } = (await keyRes.json()) as { plaintextKey: string };

    // agent_mcp key CANNOT approve drafts (403 HUMAN_ACTOR_REQUIRED)
    const mcpApproveAttempt = await api.request(`/api/v1/drafts/${routineDraft.id}/approve`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintextKey}`,
        "content-type": "application/json",
        "X-ZeroERP-Entity-Id": entityId,
      },
      body: JSON.stringify({ expectedVersion: 1, contentSha256: routineDraft.contentSha256 }),
    });
    expect(mcpApproveAttempt.status).toBe(403);
    expect(((await mcpApproveAttempt.json()) as { code: string }).code).toBe(
      "HUMAN_ACTOR_REQUIRED",
    );

    // /mcp rejects disallowed Origin header with 403
    const evilMcp = await api.request("http://localhost:3000/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintextKey}`,
        host: "localhost:3000",
        origin: "https://evil.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(evilMcp.status).toBe(403);

    // /mcp accepts allowed Host + Origin with agent_mcp PAT
    const goodMcp = await api.request("http://localhost:3000/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintextKey}`,
        host: "localhost:3000",
        origin: "http://localhost:3000",
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      }),
    });
    expect(goodMcp.status).toBe(200);
  });

  test("Phase 1B.2 E2E: LINE HMAC webhook security, incorporation/VAT cutover HTTP & statutory PP30 export", async () => {
    const login = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "jwt_bearer" }),
    });
    const { accessToken } = (await login.json()) as { accessToken: string };

    // LINE webhook rejects invalid signature with 401
    const badLine = await api.request("/api/v1/webhooks/line", {
      method: "POST",
      headers: { "x-line-signature": "invalid-sig" },
      body: JSON.stringify({ events: [] }),
    });
    expect(badLine.status).toBe(401);

    // Signed LINE webhook succeeds with 200
    const linePayload = JSON.stringify({ events: [] });
    const rawBuf = new TextEncoder().encode(linePayload);
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("e2e-line-secret"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = Buffer.from(await crypto.subtle.sign("HMAC", key, rawBuf)).toString("base64");
    const goodLine = await api.request("/api/v1/webhooks/line", {
      method: "POST",
      headers: { "x-line-signature": sig },
      body: linePayload,
    });
    expect(goodLine.status).toBe(200);

    // Statutory PP30 CSV (UTF-8 BOM) & XLSX endpoints return valid downloads
    const csvRes = await api.request("/api/v1/reports/statutory/pp30?taxMonth=2026-12&format=csv", {
      headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
    });
    expect(csvRes.status).toBe(200);
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    expect(csvBytes.slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
    const csvText = new TextDecoder("utf-8").decode(csvBytes);
    expect(csvText).toContain("tax_invoice_no");

    const xlsxRes = await api.request(
      "/api/v1/reports/statutory/pp30?taxMonth=2026-12&format=xlsx",
      {
        headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
      },
    );
    expect(xlsxRes.status).toBe(200);
    const xlsxBuf = new Uint8Array(await xlsxRes.arrayBuffer());
    expect(xlsxBuf[0]).toBe(0x50);
    expect(xlsxBuf[1]).toBe(0x4b);
  });

  test("Chat inline-approve parity: LINE postback conflict/DRAFT_NOT_FOUND/HIGH_RISK per-event results without aborting the batch; Telegram stale-version 409", async () => {
    const login = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "jwt_bearer" }),
    });
    const { accessToken } = (await login.json()) as { accessToken: string };
    const authHeaders = {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "X-ZeroERP-Entity-Id": entityId,
    };

    const pairTokRes = await api.request("/api/v1/auth/chat-pairing/token", {
      method: "POST",
      headers: authHeaders,
    });
    const { token } = (await pairTokRes.json()) as { token: string };

    const signLine = async (payload: string) => {
      const rawBuf = new TextEncoder().encode(payload);
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode("e2e-line-secret"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      return Buffer.from(await crypto.subtle.sign("HMAC", key, rawBuf)).toString("base64");
    };

    // Pair a dedicated LINE user (upsert binding; idempotent across runs)
    const lineUserId = `line-cu-${suffix}`;
    const pairBody = JSON.stringify({
      events: [
        {
          type: "message",
          webhookEventId: `pair-ev-${suffix}`,
          source: { userId: lineUserId },
          message: { id: `m-pair-${suffix}`, type: "text", text: `/pair ${token}` },
        },
      ],
    });
    const pairRes = await api.request("/api/v1/webhooks/line", {
      method: "POST",
      headers: { "x-line-signature": await signLine(pairBody) },
      body: pairBody,
    });
    expect(pairRes.status).toBe(200);
    const pairJson = (await pairRes.json()) as { results: Array<{ ok: boolean; action?: string }> };
    expect(pairJson.results[0]).toMatchObject({ ok: true, action: "paired" });

    const stageExpense = async (description: string, amount: string, attachmentSha256?: string) => {
      const res = await api.request("/api/v1/drafts", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          moduleId: "core.expenses",
          kind: "core.expense",
          payload: {
            contactId: vendorId,
            accountId: expenseAcctId,
            docDate: "2026-12-12",
            currency: "THB",
            amount,
            description,
          },
          ...(attachmentSha256 ? { attachmentSha256 } : {}),
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string; version: number; contentSha256: string };
    };

    // X: routine draft, then edited via PATCH so any inline callback carrying v1 goes stale
    const draftX = await stageExpense("LINE stale version", "600.00");
    const patchRes = await api.request(`/api/v1/drafts/${draftX.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({
        expectedVersion: draftX.version,
        payload: { description: "edited after staging" },
      }),
    });
    expect(patchRes.status).toBe(200);
    const draftXv2 = (await patchRes.json()) as { version: number };
    expect(draftXv2.version).toBe(draftX.version + 1);

    // Y: routine draft approved inline through the shared helper
    const draftY = await stageExpense("LINE happy path", "750.00");

    // A1/A2: identical attachment sha -> A2 carries DUPLICATE_ATTACHMENT (needs_attention)
    const dupSha = `${suffix}${"0".repeat(52)}`;
    await stageExpense("LINE dup attachment A1", "300.00", dupSha);
    const draftA2 = await stageExpense("LINE dup attachment A2", "300.00", dupSha);

    const missingCb = encodeTelegramCallback("approve", newUuidV7(), 1, "abababababab");

    // Batch: stale-X (conflict) + current-Y (approved) + missing draft + high-risk A2.
    // Before the fix, the thrown DraftConflictError on event 1 aborted the whole batch.
    const batchBody = JSON.stringify({
      events: [
        {
          type: "postback",
          webhookEventId: `ev-stale-${suffix}`,
          source: { userId: lineUserId },
          postback: {
            data: encodeTelegramCallback(
              "approve",
              draftX.id,
              draftX.version,
              draftX.contentSha256,
            ),
          },
        },
        {
          type: "postback",
          webhookEventId: `ev-happy-${suffix}`,
          source: { userId: lineUserId },
          postback: {
            data: encodeTelegramCallback(
              "approve",
              draftY.id,
              draftY.version,
              draftY.contentSha256,
            ),
          },
        },
        {
          type: "postback",
          webhookEventId: `ev-missing-${suffix}`,
          source: { userId: lineUserId },
          postback: { data: missingCb },
        },
        {
          type: "postback",
          webhookEventId: `ev-highrisk-${suffix}`,
          source: { userId: lineUserId },
          postback: {
            data: encodeTelegramCallback(
              "approve",
              draftA2.id,
              draftA2.version,
              draftA2.contentSha256,
            ),
          },
        },
      ],
    });
    const batchRes = await api.request("/api/v1/webhooks/line", {
      method: "POST",
      headers: { "x-line-signature": await signLine(batchBody) },
      body: batchBody,
    });
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as {
      ok: boolean;
      results: Array<Record<string, unknown>>;
    };
    expect(batchJson.ok).toBe(true);
    expect(batchJson.results).toHaveLength(4);

    // Event 2: happy path still approves through the shared helper
    expect(batchJson.results[1]).toMatchObject({ ok: true, action: "approved" });

    // Event 1: stale expectedVersion -> DraftConflictError mapped to the conflict payload
    // (409 semantics from the shared helper), instead of aborting the batch
    const staleResult = batchJson.results[0] as {
      ok: boolean;
      conflict?: { code: string; draftId: string; expectedVersion: number; actualVersion: number };
    };
    expect(staleResult.ok).toBe(false);
    expect(staleResult.conflict?.code).toBe("DRAFT_VERSION_CONFLICT");
    expect(staleResult.conflict?.draftId).toBe(draftX.id);
    expect(staleResult.conflict?.expectedVersion).toBe(draftX.version);
    expect(staleResult.conflict?.actualVersion).toBe(draftXv2.version);

    // Event 3: draft-not-found is distinguished from high-risk-forbidden (Telegram parity)
    expect(batchJson.results[2]).toMatchObject({ ok: false, reason: "DRAFT_NOT_FOUND" });

    // Event 4: needs_attention draft -> high-risk forbidden
    expect(batchJson.results[3]).toMatchObject({
      ok: false,
      reason: "HIGH_RISK_INLINE_APPROVE_FORBIDDEN",
    });

    // Telegram parity: same stale-version callback -> 409 with conflict payload
    const tgUserId2 = tgUserId + 1;
    const pairTgRes = await api.request("/api/v1/webhooks/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": webhookSecret },
      body: JSON.stringify({
        update_id: 200,
        message: {
          message_id: 20,
          from: { id: tgUserId2 },
          chat: { id: tgUserId2 },
          text: `/pair ${token}`,
        },
      }),
    });
    expect(pairTgRes.status).toBe(200);

    const tgCbRes = await api.request("/api/v1/webhooks/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": webhookSecret },
      body: JSON.stringify({
        update_id: 201,
        callback_query: {
          id: `cb-stale-${suffix}`,
          from: { id: tgUserId2 },
          data: encodeTelegramCallback("approve", draftX.id, draftX.version, draftX.contentSha256),
        },
      }),
    });
    expect(tgCbRes.status).toBe(409);
    const tgBody = (await tgCbRes.json()) as {
      ok: boolean;
      conflict?: { code: string; expectedVersion: number; actualVersion: number };
    };
    expect(tgBody.ok).toBe(false);
    expect(tgBody.conflict?.code).toBe("DRAFT_VERSION_CONFLICT");
    expect(tgBody.conflict?.expectedVersion).toBe(draftX.version);
    expect(tgBody.conflict?.actualVersion).toBe(draftXv2.version);
  });

  test("Manual journal with unbalanced lines -> 422 structured LEDGER_UNBALANCED_ENTRY via global onError", async () => {
    const login = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "jwt_bearer" }),
    });
    const { accessToken } = (await login.json()) as { accessToken: string };

    // The route no longer maps LedgerDomainError locally; the global app.onError
    // must still produce the same 422 structured body (regression guard).
    const res = await api.request("/api/v1/ledger/manual-journals", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        "X-ZeroERP-Entity-Id": entityId,
      },
      body: JSON.stringify({
        entryDate: "2026-12-15",
        lines: [
          {
            accountId: expenseAcctId,
            txCurrency: "THB",
            txDebit: "100.00",
            baseDebit: "100.00",
            fxRateDate: "2026-12-15",
          },
          {
            accountId: revenueAcctId,
            txCurrency: "THB",
            txCredit: "90.00",
            baseCredit: "90.00",
            fxRateDate: "2026-12-15",
          },
        ],
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { code: string; userMessage: string };
    expect(body.code).toBe("LEDGER_UNBALANCED_ENTRY");
    expect(body.userMessage).toContain("unbalanced");
  });
});
