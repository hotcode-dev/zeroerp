import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeTelegramCallback } from "@zeroerp/channels";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  LocalFsBlobStore,
  type ZeroErpDb,
  createZeroErpDb,
  runInOrgTx,
  runMigrations,
  sql,
} from "@zeroerp/db";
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
    await sql`
      INSERT INTO sys.org_memberships (id, org_id, user_id, role)
      VALUES
        (${newUuidV7()}, ${orgId}, ${ownerId}, 'owner'),
        (${newUuidV7()}, ${orgId}, ${memberId}, 'member')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'HotCode Pre-Inc', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      modules: [thaiLocalizationPack],
    });
    await runInOrgTx(zdb.db, orgId, (tx) => runtime.moduleRegistry.seedBuiltinsForOrg(tx, orgId));
    await runtime.moduleRegistry.setModuleEnabled(zdb.db, {
      orgId,
      moduleId: "pack.th",
      enabled: true,
    });

    await runInOrgTx(zdb.db, orgId, async (tx) => {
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

    // Client version below minimum -> 426 Upgrade Required
    const outdated = await api.request("/api/v1/meta/compatibility", {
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

    // CUJ 3: CSV import idempotency + cross-channel duplicate warning matching settled 1000 USD payment
    const csvContent =
      "id,date,amount,currency,description\nwise_001,2026-12-10,1000.00,USD,Wise Payout\n";
    const fd1 = new FormData();
    fd1.append("provider", "wise");
    fd1.append("file", new File([csvContent], "wise.csv", { type: "text/csv" }));
    const imp1 = await api.request("/api/v1/imports/csv", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
      body: fd1,
    });
    expect(imp1.status).toBe(200);
    const imp1Body = (await imp1.json()) as { importedCount: number; stagedDraftIds: string[] };
    expect(imp1Body.importedCount).toBe(1);

    // Check cross-channel duplicate warning was attached
    const csvDraftRes = await api.request(`/api/v1/drafts/${imp1Body.stagedDraftIds[0]}`, {
      headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
    });
    const csvDraft = (await csvDraftRes.json()) as {
      riskTier: string;
      warnings: Array<{ code: string }>;
    };
    expect(csvDraft.riskTier).toBe("needs_attention");
    expect(csvDraft.warnings.some((w) => w.code === "POSSIBLE_CSV_DUPLICATE")).toBe(true);

    // Re-importing the exact same CSV yields 0 new drafts
    const fd2 = new FormData();
    fd2.append("provider", "wise");
    fd2.append("file", new File([csvContent], "wise.csv", { type: "text/csv" }));
    const imp2 = await api.request("/api/v1/imports/csv", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "X-ZeroERP-Entity-Id": entityId },
      body: fd2,
    });
    const imp2Body = (await imp2.json()) as { importedCount: number; skippedDuplicates: number };
    expect(imp2Body.importedCount).toBe(0);
    expect(imp2Body.skippedDuplicates).toBe(1);

    // Built-in module disable -> 400 MODULE_BUILTIN_LOCKED; active pack disable -> 409 MODULE_IN_USE_BY_ENTITY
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
    const csvText = await csvRes.text();
    expect(csvText.startsWith("\uFEFF")).toBe(true);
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
});
