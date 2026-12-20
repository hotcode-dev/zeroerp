import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockDocumentExtractor } from "@zeroerp/ai";
import { LineChannelAdapter, TelegramChannelAdapter } from "@zeroerp/channels";
import { newUuidV7 } from "@zeroerp/contracts";
import type { DocumentExtractorPort } from "@zeroerp/contracts/server";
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
import {
  createZeroErpRuntime,
  isTypstBinAvailable,
  TypstBinUnavailableError,
  TypstPdfRenderer,
} from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";
import {
  type ChannelNotifyJobData,
  handleChannelNotifyBatch,
  handleOcrExtractJob,
  handlePdfRenderJob,
  type WorkerHandlerDeps,
} from "../src/services/worker-handlers.ts";

const migratorUrl =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5439/zeroerp";
const appUrl =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5439/zeroerp";
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  "postgres://zeroerp_worker_ro_draft:zeroerp_worker_dev@localhost:5439/zeroerp";

// Typst is a runtime dependency for statutory PDFs; the settlement test below renders
// a real PDF, so skip it (with a printed reason) when the binary is absent.
const typstAvailable = isTypstBinAvailable();
if (!typstAvailable) {
  console.log(
    "[worker-handlers] Skipping the Typst PDF settlement test: Typst binary not found. " +
      "Install Typst 0.15.1+ (https://typst.app) or set TYPST_BIN to its path.",
  );
}
const typstTest = typstAvailable ? test : test.skip;

describe("Worker handlers: chat media OCR, LINE coalesced notify, Typst PDF persistence & VAT/WHT settlements", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const blobDir = join(tmpdir(), `zeroerp-worker-test-${Date.now()}`);
  const blobStore = new LocalFsBlobStore(blobDir);

  const orgId = newUuidV7();
  const suffix = orgId.slice(-12);
  const entityId = newUuidV7();
  const ownerId = newUuidV7();
  const ownerEmail = `worker-owner-${suffix}@zeroerp.test`;
  const password = "worker-test-password-123";
  let revenueAcctId = "";
  let expenseAcctId = "";
  let cashAcctId = "";
  let customerId = "";
  let vendorId = "";
  let runtime: ReturnType<typeof createZeroErpRuntime>;
  let api: ReturnType<typeof createApiApp>["app"];

  const apiConfig = {
    publicOrigin: "http://localhost:3000",
    cookieName: "zeroerp_sid",
    cookieSecure: false,
    jwtSecret: "worker-test-jwt-secret-32bytes-minimum",
    pairingSecret: "worker-test-pairing-secret",
    mcpAllowedHosts: ["localhost"],
    mcpAllowedOrigins: ["http://localhost:3000"],
    telegramBotToken: "",
    telegramWebhookSecret: "sec",
    lineChannelSecret: "line-sec",
    lineChannelAccessToken: "line-tok",
    minWebVersion: "0.1.0",
    minNativeVersion: "0.1.0",
    serverVersion: "0.1.0",
    aiMode: "mock" as const,
  };

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, workerUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`wrk-${suffix}`}, 'Worker Test Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES (${ownerId}, ${ownerEmail}, ${ownerEmail}, ${passwordHash}, 'Worker Owner')
    `.execute(migratorDb.db);
    await seedOrgMemberWithRole(migratorDb.db, orgId, ownerId, "owner");
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, tax_id, branch_code)
      VALUES (${entityId}, ${orgId}, 'HotCode Co., Ltd.', 'บริษัท ฮอตโค้ด จำกัด', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '0105560000018', '00000')
    `.execute(migratorDb.db);

    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore,
      packs: [thaiLocalizationPack],
    });

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const seeded = await runtime.accounts.seedCoa(tx, {
        orgId,
        entityId,
        plan: thaiLocalizationPack.coaTemplate(),
        isVatRegistered: true,
      });
      revenueAcctId = seeded["4100"]!;
      expenseAcctId = seeded["5210"]!;
      cashAcctId = seeded["1110"]!;

      await runtime.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2027-07",
        startDate: "2027-07-01",
        endDate: "2027-07-31",
      });
      await runtime.taxRegistrations.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "vat_registered",
        effectiveFrom: "2027-01-01",
      });
      customerId = (
        await runtime.contacts.createContact(tx, {
          orgId,
          entityId,
          contactType: "customer",
          legalType: "corporate",
          name: "Thai Client Co., Ltd.",
          taxId: "0105561111111",
          subUnitCode: "00000",
        })
      ).id;
      vendorId = (
        await runtime.contacts.createContact(tx, {
          orgId,
          entityId,
          contactType: "vendor",
          legalType: "corporate",
          name: "Thai Vendor Co., Ltd.",
          taxId: "0105562222222",
          subUnitCode: "00000",
        })
      ).id;
    });

    api = createApiApp({ runtime, config: apiConfig }).app;
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("Telegram & LINE OCR worker downloads bytes, persists ops.attachments under worker role, and coalesces LINE notify with replyToken", async () => {
    const tgBytes = new TextEncoder().encode("telegram-receipt-image-bytes-01");
    const lineBytes1 = new TextEncoder().encode("line-receipt-image-bytes-01");
    const lineBytes2 = new TextEncoder().encode("line-receipt-image-bytes-02");

    const linePushes: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/getFile?")) {
        return Response.json({
          ok: true,
          result: { file_path: "photos/receipt_tg.jpg", file_size: tgBytes.byteLength },
        });
      }
      if (url.includes("/file/bot")) {
        return new Response(tgBytes, { status: 200 });
      }
      if (url.includes("/message/line-msg-1/content")) {
        return new Response(lineBytes1, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      if (url.includes("/message/line-msg-2/content")) {
        return new Response(lineBytes2, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      if (url.startsWith("https://api.line.me/v2/bot/message/")) {
        linePushes.push({
          url,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return Response.json({});
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const queuedNotifies: ChannelNotifyJobData[] = [];
    const deps: WorkerHandlerDeps = {
      zdb,
      runtime,
      blobStore,
      extractor: new MockDocumentExtractor(),
      telegram: new TelegramChannelAdapter({
        botToken: "999:tg-token",
        webhookSecret: "sec",
        fetchFn: mockFetch,
      }),
      line: new LineChannelAdapter({
        channelSecret: "line-sec",
        channelAccessToken: "line-tok",
        fetchFn: mockFetch,
      }),
      pdfRenderer: new TypstPdfRenderer({ timeoutMs: 15_000 }),
      publicOrigin: "http://localhost:3000",
      enqueueChannelNotify: async (n) => {
        queuedNotifies.push(n);
      },
    };

    // 1. Telegram media job
    const tgRes = await handleOcrExtractJob(deps, {
      orgId,
      entityId,
      sourceChannel: "telegram",
      telegramFileId: "tg-file-1",
      externalMessageId: `tg-msg-${suffix}`,
      externalChatId: "chat-tg-1",
      mimeType: "image/jpeg",
    });
    expect(await blobStore.exists(`${orgId}/${entityId}/${tgRes.sha256}`)).toBe(true);
    expect(queuedNotifies).toHaveLength(1);
    expect(queuedNotifies[0]?.channel).toBe("telegram");

    // 2. Two LINE media jobs for the same chat (preserving replyToken fast-path)
    const now = Date.now();
    const lineRes1 = await handleOcrExtractJob(deps, {
      orgId,
      entityId,
      sourceChannel: "line",
      lineMessageId: "line-msg-1",
      externalMessageId: `line-ev-1-${suffix}`,
      externalChatId: "U-line-chat-1",
      replyToken: "reply-tok-older",
      replyTokenIssuedAtMs: now - 10_000,
      mimeType: "image/jpeg",
    });
    const lineRes2 = await handleOcrExtractJob(deps, {
      orgId,
      entityId,
      sourceChannel: "line",
      lineMessageId: "line-msg-2",
      externalMessageId: `line-ev-2-${suffix}`,
      externalChatId: "U-line-chat-1",
      replyToken: "reply-tok-newest",
      replyTokenIssuedAtMs: now - 1_000,
      mimeType: "image/jpeg",
    });
    expect(await blobStore.exists(`${orgId}/${entityId}/${lineRes1.sha256}`)).toBe(true);
    expect(await blobStore.exists(`${orgId}/${entityId}/${lineRes2.sha256}`)).toBe(true);
    expect(queuedNotifies).toHaveLength(3);
    expect(queuedNotifies[1]?.channel).toBe("line");
    expect(queuedNotifies[2]?.replyToken).toBe("reply-tok-newest");

    // 3. Batch channel.notify coalesces the 2 LINE drafts into 1 Flex Carousel using newest replyToken
    await handleChannelNotifyBatch(deps, queuedNotifies.slice(1));
    expect(linePushes).toHaveLength(1);
    expect(linePushes[0]?.url).toBe("https://api.line.me/v2/bot/message/reply");
    expect(linePushes[0]?.body.replyToken).toBe("reply-tok-newest");
    const msgs = linePushes[0]?.body.messages as Array<{
      contents: { type: string; contents: unknown[] };
    }>;
    expect(msgs[0]?.contents.type).toBe("carousel");
    expect(msgs[0]?.contents.contents).toHaveLength(2);
  });

  typstTest(
    "VAT service settlement + outbound WHT issues statutory tax_documents, worker renders Typst PDF & /api/v1/tax-documents/:id/pdf serves it",
    async () => {
      // Login as owner
      const loginRes = await api.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: ownerEmail, password, surface: "web_cookie" }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

      // 1. Approve a cash-basis service invoice (1000 THB + 7% Deferred VAT = 1070 THB)
      const invDraft = await runtime.drafts.createDraft(zdb.db, {
        orgId,
        entityId,
        moduleId: "core.invoicing",
        kind: "core.invoice",
        payload: {
          contactId: customerId,
          accountId: revenueAcctId,
          docDate: "2027-07-10",
          currency: "THB",
          amount: "1000.00",
          description: "Advisory Service",
        },
        sourceActor: "human",
        actorId: ownerId,
        sourceChannel: "web",
      });
      const postedInv = await runtime.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: invDraft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: invDraft.contentSha256,
        actor: { type: "human", userId: ownerId, authSurface: "web_cookie" },
        correlationId: "wrk-inv",
        idempotencyKey: `wrk-inv-${suffix}`,
      });

      // 2. Settle 50% (535 THB) via HTTP API -> should issue statutory Tax Invoice & reclassify Deferred VAT
      const settleRes = await api.request("/api/v1/settlements", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin: "http://localhost:3000",
          "x-zeroerp-csrf": "1",
          "x-zeroerp-entity-id": entityId,
        },
        body: JSON.stringify({
          direction: "inbound",
          contactId: customerId,
          paymentDate: "2027-07-15",
          currency: "THB",
          grossAmountTx: "535.00",
          bankFeeTx: "0.00",
          whtDeductedTx: "15.00",
          netCashTx: "520.00",
          settlementFxRate: "1",
          settlementFxType: "identity",
          cashAccountId: cashAcctId,
          allocations: [{ documentId: postedInv.documentId, allocatedDocCcy: "535.00" }],
        }),
      });
      expect(settleRes.status).toBe(201);
      const settleBody = (await settleRes.json()) as {
        paymentId: string;
        taxDocumentIds?: string[];
      };
      expect(settleBody.taxDocumentIds?.length).toBe(1);
      const taxInvoiceId = settleBody.taxDocumentIds![0]!;

      // 3. Approve an AP bill and pay outbound with 3% WHT -> should issue statutory 50 Tawi WHT certificate
      const billDraft = await runtime.drafts.createDraft(zdb.db, {
        orgId,
        entityId,
        moduleId: "core.expenses",
        kind: "core.expense",
        payload: {
          contactId: vendorId,
          accountId: expenseAcctId,
          docDate: "2027-07-12",
          currency: "THB",
          amount: "2000.00",
          description: "Contractor Consulting",
        },
        sourceActor: "human",
        actorId: ownerId,
        sourceChannel: "web",
      });
      const postedBill = await runtime.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: billDraft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: billDraft.contentSha256,
        actor: { type: "human", userId: ownerId, authSurface: "web_cookie" },
        correlationId: "wrk-bill",
        idempotencyKey: `wrk-bill-${suffix}`,
      });

      const outSettleRes = await api.request("/api/v1/settlements", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin: "http://localhost:3000",
          "x-zeroerp-csrf": "1",
          "x-zeroerp-entity-id": entityId,
        },
        body: JSON.stringify({
          direction: "outbound",
          contactId: vendorId,
          paymentDate: "2027-07-16",
          currency: "THB",
          grossAmountTx: "2140.00",
          bankFeeTx: "0.00",
          whtDeductedTx: "60.00",
          netCashTx: "2080.00",
          settlementFxRate: "1",
          settlementFxType: "identity",
          cashAccountId: cashAcctId,
          allocations: [{ documentId: postedBill.documentId, allocatedDocCcy: "2140.00" }],
        }),
      });
      expect(outSettleRes.status).toBe(201);
      const outBody = (await outSettleRes.json()) as { taxDocumentIds?: string[] };
      expect(outBody.taxDocumentIds?.length).toBe(1);
      const whtCertId = outBody.taxDocumentIds![0]!;

      // 4. Run worker `pdf.render` handler under least-privilege `zeroerp_worker_ro_draft`
      const workerDeps: WorkerHandlerDeps = {
        zdb,
        runtime,
        blobStore,
        extractor: new MockDocumentExtractor(),
        telegram: new TelegramChannelAdapter({ botToken: "", webhookSecret: "" }),
        line: new LineChannelAdapter({ channelSecret: "", channelAccessToken: "" }),
        pdfRenderer: new TypstPdfRenderer({ timeoutMs: 15_000 }),
        publicOrigin: "http://localhost:3000",
        enqueueChannelNotify: async () => {},
      };

      const renderedWht = await handlePdfRenderJob(workerDeps, {
        orgId,
        entityId,
        packId: "pack.th",
        taxDocumentId: whtCertId,
        docKind: "wht_50_tawi",
      });
      expect(renderedWht).not.toBeNull();

      // Verify `ops.tax_documents.pdf_attachment_sha256` was updated by worker role!
      const tdRow = await runInOrgTx(zdb.db, orgId, (tx) =>
        tx
          .selectFrom("ops.tax_documents")
          .select(["pdf_attachment_sha256"])
          .where("id", "=", whtCertId)
          .executeTakeFirstOrThrow(),
      );
      expect(tdRow.pdf_attachment_sha256).toBe(renderedWht!.sha256);

      // 5. Verify `/api/v1/tax-documents/:id/pdf` serves cached PDF with proper auth context
      const pdfRes = await api.request(`/api/v1/tax-documents/${whtCertId}/pdf`, {
        headers: { cookie, "x-zeroerp-entity-id": entityId },
      });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
      const pdfHeader = new TextDecoder().decode(
        new Uint8Array(await pdfRes.arrayBuffer()).slice(0, 5),
      );
      expect(pdfHeader).toBe("%PDF-");

      // Also verify on-demand rendering of the settlement Tax Invoice PDF via `/api/v1/tax-documents/:id/pdf`
      const tivPdfRes = await api.request(`/api/v1/tax-documents/${taxInvoiceId}/pdf`, {
        headers: { cookie, "x-zeroerp-entity-id": entityId },
      });
      expect(tivPdfRes.status).toBe(200);
      expect(tivPdfRes.headers.get("content-type")).toBe("application/pdf");

      // Verify Watchdog reports 0.00 AR/AP variance and zero sequence gaps!
      const report = await runtime.watchdog.verifyEntity(orgId, entityId);
      expect(report.ok).toBe(true);
    },
  );

  test("GET /api/v1/tax-documents/:id/pdf (and the /api/v1/reports alias) returns 503 PDF_RENDERER_UNAVAILABLE when the Typst binary is missing, while cached PDFs still serve", async () => {
    const missingBin = `/nonexistent/zeroerp-test-typst-${suffix}`;
    const prevTypstBin = process.env.TYPST_BIN;
    process.env.TYPST_BIN = missingBin;
    try {
      // A fresh app instance resolves TYPST_BIN at route construction time.
      const appNoTypst = createApiApp({ runtime, config: apiConfig }).app;

      const loginRes = await appNoTypst.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: ownerEmail, password, surface: "web_cookie" }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

      // Issue a statutory tax document via an inbound service settlement.
      const invDraft = await runtime.drafts.createDraft(zdb.db, {
        orgId,
        entityId,
        moduleId: "core.invoicing",
        kind: "core.invoice",
        payload: {
          contactId: customerId,
          accountId: revenueAcctId,
          docDate: "2027-07-10",
          currency: "THB",
          amount: "1000.00",
          description: "Advisory Service",
        },
        sourceActor: "human",
        actorId: ownerId,
        sourceChannel: "web",
      });
      const postedInv = await runtime.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: invDraft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: invDraft.contentSha256,
        actor: { type: "human", userId: ownerId, authSurface: "web_cookie" },
        correlationId: "wrk-503-inv",
        idempotencyKey: `wrk-503-inv-${suffix}`,
      });

      const settleRes = await appNoTypst.request("/api/v1/settlements", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin: "http://localhost:3000",
          "x-zeroerp-csrf": "1",
          "x-zeroerp-entity-id": entityId,
        },
        body: JSON.stringify({
          direction: "inbound",
          contactId: customerId,
          paymentDate: "2027-07-20",
          currency: "THB",
          grossAmountTx: "1070.00",
          bankFeeTx: "0.00",
          whtDeductedTx: "0.00",
          netCashTx: "1070.00",
          settlementFxRate: "1",
          settlementFxType: "identity",
          cashAccountId: cashAcctId,
          allocations: [{ documentId: postedInv.documentId, allocatedDocCcy: "1070.00" }],
        }),
      });
      expect(settleRes.status).toBe(201);
      const settleBody = (await settleRes.json()) as { taxDocumentIds?: string[] };
      const taxDocId = settleBody.taxDocumentIds![0]!;

      // Uncached statutory PDF: actionable 503 on BOTH the primary route and the alias.
      for (const path of [
        `/api/v1/tax-documents/${taxDocId}/pdf`,
        `/api/v1/reports/tax-documents/${taxDocId}/pdf`,
      ]) {
        const res = await appNoTypst.request(path, {
          headers: { cookie, "x-zeroerp-entity-id": entityId },
        });
        expect(res.status).toBe(503);
        const body = (await res.json()) as { code: string; message: string };
        expect(body.code).toBe("PDF_RENDERER_UNAVAILABLE");
        expect(body.message).toContain(missingBin);
        expect(body.message).toContain("TYPST_BIN");
      }

      // Cached PDFs keep serving 200 even while Typst is absent (no render regression).
      const fakePdf = new TextEncoder().encode("%PDF-1.4\n% cached-bytes-for-503-test\n");
      const put = await blobStore.put(orgId, entityId, fakePdf, "application/pdf");
      await runInOrgTx(zdb.workerDb ?? zdb.db, orgId, (tx) =>
        tx
          .updateTable("ops.tax_documents")
          .set({ pdf_attachment_sha256: put.sha256 })
          .where("entity_id", "=", entityId)
          .where("id", "=", taxDocId)
          .execute(),
      );
      const cachedRes = await appNoTypst.request(`/api/v1/tax-documents/${taxDocId}/pdf`, {
        headers: { cookie, "x-zeroerp-entity-id": entityId },
      });
      expect(cachedRes.status).toBe(200);
      expect(cachedRes.headers.get("content-type")).toBe("application/pdf");
    } finally {
      if (prevTypstBin === undefined) delete process.env.TYPST_BIN;
      else process.env.TYPST_BIN = prevTypstBin;
    }
  });

  test("handlePdfRenderJob logs an actionable message when the Typst binary is missing", async () => {
    const loggedErrors: string[] = [];
    const captureLogger = {
      info: () => {},
      warn: () => {},
      error: (_obj: Record<string, unknown>, msg: string) => {
        loggedErrors.push(msg);
      },
    };
    const prevTypstBin = process.env.TYPST_BIN;
    process.env.TYPST_BIN = `/nonexistent/zeroerp-test-typst-${suffix}`;
    try {
      const workerDeps: WorkerHandlerDeps = {
        zdb,
        runtime,
        blobStore,
        extractor: new MockDocumentExtractor(),
        telegram: new TelegramChannelAdapter({ botToken: "", webhookSecret: "" }),
        line: new LineChannelAdapter({ channelSecret: "", channelAccessToken: "" }),
        pdfRenderer: new TypstPdfRenderer(),
        publicOrigin: "http://localhost:3000",
        enqueueChannelNotify: async () => {},
        logger: captureLogger,
      };
      let caught: unknown;
      try {
        await handlePdfRenderJob(workerDeps, {
          orgId,
          entityId,
          packId: "pack.th",
          docKind: "wht_50_tawi",
          data: {},
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(TypstBinUnavailableError);
      expect(loggedErrors.some((msg) => msg.includes("TYPST_BIN"))).toBe(true);
    } finally {
      if (prevTypstBin === undefined) delete process.env.TYPST_BIN;
      else process.env.TYPST_BIN = prevTypstBin;
    }
  });

  test("handleOcrExtractJob stages core.payment on unique high-confidence open-bill match and approval executes postSettlement", async () => {
    const actor = { type: "human" as const, userId: ownerId, authSurface: "web_cookie" as const };

    // 1. Create a single active THB bank account so cashAccountId auto-defaults cleanly
    const bank = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "KBank Operating THB",
      institutionCode: "KBANK",
      currency: "THB",
      openingBalanceTx: "50000.00",
      openingBalanceDate: "2027-07-01",
      actor,
      correlationId: "trace-ocr-pay-bank",
    });

    // 2. Post an open THB vendor bill for 3,210.00 (subtotal 3,000 + VAT 210, 3% WHT = 90 => net 3,120.00)
    const billDraft = await runtime.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expenseAcctId,
        docDate: "2027-07-18",
        currency: "THB",
        amount: "3000.00",
        description: "Monthly IT Support",
        taxPoint: "accrual",
        taxDeductibility: "deductible",
        whtIncomeType: "service_3pct",
      },
      sourceActor: "human",
      actorId: ownerId,
      sourceChannel: "web",
    });
    const postedBill = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: billDraft.id,
      expectedVersion: billDraft.version,
      contentSha256OrPrefix: billDraft.contentSha256,
      actor,
      correlationId: "trace-ocr-pay-bill",
    });

    // 3. Run handleOcrExtractJob with a high-confidence slip matching net 3,120.00 (after 3% pre-VAT WHT = 90.00)
    const slipBytes = new TextEncoder().encode("promptpay-slip-3120-thb");
    const putRes = await blobStore.put(orgId, entityId, slipBytes, "image/jpeg");
    const slipSha = putRes.sha256;
    const slipKey = putRes.blobKey;

    const customExtractor: DocumentExtractorPort = {
      async extract() {
        return {
          vendorName: "Thai Vendor Co., Ltd.",
          vendorTaxId: "0105562222222",
          docDate: "2027-07-20",
          currency: "THB",
          amount: "3120.00",
          confidence: 0.96,
          warnings: [],
          rawFields: { slipRef: "PP-3120" },
        };
      },
    };

    const deps: WorkerHandlerDeps = {
      zdb,
      runtime,
      blobStore,
      extractor: customExtractor,
      telegram: new TelegramChannelAdapter({ botToken: "999:tok", webhookSecret: "sec" }),
      line: new LineChannelAdapter({ channelSecret: "sec", channelAccessToken: "tok" }),
      pdfRenderer: new TypstPdfRenderer({ timeoutMs: 15_000 }),
      publicOrigin: "http://localhost:3000",
      enqueueChannelNotify: async () => undefined,
    };

    const staged = await handleOcrExtractJob(deps, {
      orgId,
      entityId,
      blobKey: slipKey,
      sha256: slipSha,
      mimeType: "image/jpeg",
      sourceChannel: "web",
    });

    expect(staged.draft.moduleId).toBe("core.settlements");
    expect(staged.draft.kind).toBe("core.payment");
    expect(staged.draft.payload.cashAccountId).toBe(bank.glAccountId);
    expect(staged.draft.payload.whtDeductedTx).toBe("90.00");
    expect(staged.draft.payload.netCashTx).toBe("3120.00");
    expect(staged.draft.payload.grossAmountTx).toBe("3210.00");

    // 4. Human approval executes PostingOrchestrator.postSettlement() and closes the open bill!
    const approved = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: staged.draft.id,
      expectedVersion: staged.draft.version,
      contentSha256OrPrefix: staged.draft.contentSha256,
      actor,
      correlationId: "trace-ocr-pay-approve",
    });
    expect(approved.paymentId).toBeDefined();
    expect(approved.journalEntryId).toBeDefined();

    const billAfter = await runInOrgTx(zdb.db, orgId, (tx) =>
      tx
        .selectFrom("ops.commercial_documents")
        .select(["status", "open_balance_tx", "open_balance_base"])
        .where("id", "=", postedBill.documentId!)
        .executeTakeFirstOrThrow(),
    );
    expect(billAfter.status).toBe("paid");
    expect(Number(billAfter.open_balance_tx)).toBe(0);
    expect(Number(billAfter.open_balance_base)).toBe(0);
  });
});
