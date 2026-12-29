import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx, runMigrations, sql } from "@zeroerp/db";
import { buildZeroErpMcpTools } from "@zeroerp/mcp";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

describe("2-Step MCP Approval Handoff (Option A: 1-Click Confirmation + Audit Log)", () => {
  let runtime: ZeroErpRuntime;
  let migratorDb: ReturnType<typeof createZeroErpDb>;
  let app: ReturnType<typeof createApiApp>["app"];

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const revAcctId = newUuidV7();
  const arAcctId = newUuidV7();
  const vatOutputAcctId = newUuidV7();
  const vatOutputDeferredAcctId = newUuidV7();
  const email = `mcp-approve-${userId.slice(-8)}@test.local`;
  const password = "ApprovalPassword#2026";
  let customerId = "";
  let authCookie = "";
  let mcpApiKeyPlain = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
    });
    const created = createApiApp({ runtime });
    app = created.app;

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`ap-org-${orgId.slice(-12)}`}, 'Approval Handoff Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, tax_id, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'ZeroERP Approval Co., Ltd.', 'บริษัท อนุมัติ จำกัด', '0105560099999', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
      VALUES
        (${arAcctId}, ${orgId}, ${entityId}, '1200', 'Accounts Receivable', 'asset', 'debit'),
        (${vatOutputAcctId}, ${orgId}, ${entityId}, '2210', 'VAT Output', 'liability', 'credit'),
        (${vatOutputDeferredAcctId}, ${orgId}, ${entityId}, '2215', 'VAT Output Deferred', 'liability', 'credit'),
        (${revAcctId}, ${orgId}, ${entityId}, '4100', 'Consulting Revenue', 'revenue', 'credit')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ledger.entity_system_accounts (org_id, entity_id, role, account_id)
      VALUES
        (${orgId}, ${entityId}, 'AR_CONTROL', ${arAcctId}),
        (${orgId}, ${entityId}, 'VAT_OUTPUT', ${vatOutputAcctId}),
        (${orgId}, ${entityId}, 'VAT_OUTPUT_DEFERRED', ${vatOutputDeferredAcctId})
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, 'FY2026', '2026-01-01', '2026-12-31', 'open')
    `.execute(migratorDb.db);

    const roleId = newUuidV7();
    await sql`
      INSERT INTO sys.roles (id, org_id, slug, name, is_system, is_locked)
      VALUES (${roleId}, ${orgId}, 'owner', 'Owner', true, true)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.role_permissions (org_id, role_id, permission)
      VALUES (${orgId}, ${roleId}, '*')
    `.execute(migratorDb.db);

    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES (${userId}, ${email}, ${email}, ${passwordHash}, 'Alice Founder')
    `.execute(migratorDb.db);
    const membershipId = newUuidV7();
    await sql`
      INSERT INTO sys.org_memberships (id, org_id, user_id, is_active)
      VALUES (${membershipId}, ${orgId}, ${userId}, true)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id)
      VALUES (${newUuidV7()}, ${orgId}, ${membershipId}, ${roleId}, NULL)
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await runtime.taxRegistrations.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "vat_registered",
        effectiveFrom: "2026-01-01",
        registrationNumber: "0105560099999",
        branchCode: "00000",
      });
      const cust = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "customer",
        legalType: "corporate",
        name: "Bravo Customer Co., Ltd.",
      });
      customerId = cust.id;
    });

    const loginRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, surface: "web_cookie" }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // Create an entity-scoped MCP API key to test HTTP rejection on human approval endpoints
    const keyRes = await app.request("/api/v1/auth/api-keys", {
      method: "POST",
      headers: {
        Cookie: authCookie,
        Origin: "http://localhost:3000",
        "X-ZeroERP-CSRF": "1",
        "X-ZeroERP-Entity-Id": entityId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Claude Desktop Key", entityId }),
    });
    expect(keyRes.status).toBe(201);
    const keyBody = (await keyRes.json()) as { apiKey?: string; key?: string; token?: string };
    mcpApiKeyPlain = keyBody.apiKey ?? keyBody.key ?? keyBody.token ?? "";
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  function authedHeaders(extra?: Record<string, string>) {
    return {
      Cookie: authCookie,
      Origin: "http://localhost:3000",
      "X-ZeroERP-CSRF": "1",
      "X-ZeroERP-Entity-Id": entityId,
      ...(extra ?? {}),
    };
  }

  test("Quotation 2-step approval: MCP requests confirmation, blocks MCP self-approval, human confirms & gets audit log + PDF link", async () => {
    const gateway = runtime.createMcpGateway(orgId, entityId, "mcp-key-handoff");
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const draftQt = tools.find((t) => t.name === "draft_quotation")!;
    const reqConfirm = tools.find((t) => t.name === "request_human_confirmation")!;
    const getStatus = tools.find((t) => t.name === "get_confirmation_status")!;

    const qtOut = await draftQt.execute(
      {
        customerId,
        issueDate: "2026-12-27",
        currency: "THB",
        taxRate: "0.07",
        lines: [
          {
            accountId: revAcctId,
            description: "Annual ERP Support",
            quantity: "1",
            unitPriceTx: "25000.00",
          },
        ],
      },
      { gateway },
    );
    const qtId = qtOut.markdown.match(/`([0-9a-f-]{36})`/)![1]!;

    // Step 1: MCP creates confirmation challenge
    const chOut = await reqConfirm.execute(
      {
        targetKind: "quotation",
        targetId: qtId,
        action: "send_quotation",
        note: "Ready to issue to Bravo Customer",
      },
      { gateway },
    );
    expect(chOut.approvalUrl).toMatch(/^http:\/\/localhost:3000\/approve\/[0-9a-f-]{36}$/);
    const challengeId = chOut.approvalUrl!.split("/approve/")[1]!;

    // DB Guard 1: zeroerp_mcp_ro_draft cannot insert an already-approved challenge
    await expect(
      runInOrgTx(
        runtime.db.mcpDb!,
        orgId,
        async (tx) => {
          await tx
            .insertInto("sys.mcp_approval_challenges")
            .values({
              id: newUuidV7(),
              org_id: orgId,
              entity_id: entityId,
              target_kind: "quotation",
              target_id: qtId,
              action: "send_quotation",
              content_sha256: "a".repeat(64),
              status: "approved",
              initiated_by_actor: "agent_mcp:bad",
              approved_by_user_id: userId,
              expires_at: new Date(Date.now() + 60_000),
            })
            .execute();
        },
        { entityId },
      ),
    ).rejects.toThrow(/MCP_APPROVAL_CHALLENGE_PENDING_ONLY/);

    // DB Guard 2: zeroerp_mcp_ro_draft has no UPDATE privilege on sys.mcp_approval_challenges
    await expect(
      runInOrgTx(
        runtime.db.mcpDb!,
        orgId,
        async (tx) => {
          await tx
            .updateTable("sys.mcp_approval_challenges")
            .set({ status: "approved" })
            .where("id", "=", challengeId)
            .execute();
        },
        { entityId },
      ),
    ).rejects.toThrow(/permission denied/i);

    // HTTP Guard: agent_mcp Bearer key cannot call human confirmation API
    if (mcpApiKeyPlain) {
      const mcpConfirmAttempt = await app.request(`/api/v1/approvals/${challengeId}/confirm`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${mcpApiKeyPlain}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(mcpConfirmAttempt.status).toBe(403);
    }

    // Step 2: Human inspects challenge on /api/v1/approvals/:id
    const inspectRes = await app.request(`/api/v1/approvals/${challengeId}`, {
      method: "GET",
      headers: authedHeaders(),
    });
    expect(inspectRes.status).toBe(200);
    const inspected = (await inspectRes.json()) as {
      challenge: { status: string; hashMatches: boolean; canConfirm: boolean };
    };
    expect(inspected.challenge.status).toBe("pending");
    expect(inspected.challenge.hashMatches).toBe(true);
    expect(inspected.challenge.canConfirm).toBe(true);

    // Step 2: Human clicks Confirm & Approve
    const confirmRes = await app.request(`/api/v1/approvals/${challengeId}/confirm`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ decisionNote: "Verified pricing and scope." }),
    });
    expect(confirmRes.status).toBe(200);
    const confirmed = (await confirmRes.json()) as {
      status: string;
      approvedByUserId: string;
      approvedByName: string;
      auditLogId: string;
      result: { status: string; pdfUrl: string; quotationNumber: string };
    };
    expect(confirmed.status).toBe("approved");
    expect(confirmed.approvedByUserId).toBe(userId);
    expect(confirmed.approvedByName).toBe("Alice Founder");
    expect(confirmed.result.status).toBe("sent");
    expect(confirmed.result.pdfUrl).toBe(`/api/v1/quotations/${qtId}/pdf`);

    // Verify immutable sys.audit_log entry recorded user acceptance
    const auditRow = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      tx
        .selectFrom("sys.audit_log")
        .selectAll()
        .where("id", "=", confirmed.auditLogId)
        .executeTakeFirst(),
    );
    expect(auditRow).toBeDefined();
    expect(auditRow!.actor_type).toBe("human");
    expect(auditRow!.actor_id).toBe(userId);
    expect(auditRow!.action).toBe("mcp_approval.accepted");
    expect(auditRow!.target_id).toBe(qtId);

    // Verify MCP get_confirmation_status reflects human acceptance
    const statusOut = await getStatus.execute({ challengeId }, { gateway });
    expect(statusOut.markdown).toContain("APPROVED");
    expect(statusOut.markdown).toContain("Alice Founder");
    expect(statusOut.markdown).toContain(confirmed.result.quotationNumber);

    // Verify instant PDF download works with the returned pdfUrl
    const pdfRes = await app.request(confirmed.result.pdfUrl, {
      method: "GET",
      headers: authedHeaders(),
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
  });

  test("Content-hash integrity check blocks confirmation if quotation changed after link was created", async () => {
    const gateway = runtime.createMcpGateway(orgId, entityId, "mcp-key-integrity");
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const draftQt = tools.find((t) => t.name === "draft_quotation")!;
    const reqConfirm = tools.find((t) => t.name === "request_human_confirmation")!;

    const qtOut = await draftQt.execute(
      {
        customerId,
        issueDate: "2026-12-27",
        currency: "THB",
        lines: [
          { accountId: revAcctId, description: "Phase 1", quantity: "1", unitPriceTx: "1000.00" },
        ],
      },
      { gateway },
    );
    const qtId = qtOut.markdown.match(/`([0-9a-f-]{36})`/)![1]!;
    const chOut = await reqConfirm.execute(
      { targetKind: "quotation", targetId: qtId, action: "send_quotation" },
      { gateway },
    );
    const challengeId = chOut.approvalUrl!.split("/approve/")[1]!;

    // Mutate quotation price after challenge was issued
    const patchRes = await app.request(`/api/v1/quotations/${qtId}`, {
      method: "PATCH",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        lines: [
          {
            accountId: revAcctId,
            description: "Phase 1 (Inflated)",
            quantity: "1",
            unitPriceTx: "99999.00",
          },
        ],
      }),
    });
    expect(patchRes.status).toBe(200);

    // Confirm MUST fail closed with 409 APPROVAL_CONTENT_CHANGED
    const confirmRes = await app.request(`/api/v1/approvals/${challengeId}/confirm`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({}),
    });
    expect(confirmRes.status).toBe(409);
    const errBody = (await confirmRes.json()) as { code: string };
    expect(errBody.code).toBe("APPROVAL_CONTENT_CHANGED");
  });

  test("Approval Inbox Draft 2-step confirmation posts to ledger and rejection logs audit trail", async () => {
    const gateway = runtime.createMcpGateway(orgId, entityId, "mcp-key-draft");
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const stageInv = tools.find((t) => t.name === "stage_invoice_draft")!;
    const reqConfirm = tools.find((t) => t.name === "request_human_confirmation")!;

    // 1. Stage invoice draft & confirm via 2-step handoff
    const staged = await stageInv.execute(
      {
        contactId: customerId,
        accountId: revAcctId,
        docDate: "2026-12-27",
        currency: "THB",
        amount: "5000.00",
        description: "MCP 2-step invoice",
      },
      { gateway },
    );
    const draftId = staged.approvalUrl!.split("/drafts/")[1]!;
    const chOut = await reqConfirm.execute(
      { targetKind: "draft", targetId: draftId, action: "approve_draft" },
      { gateway },
    );
    const challengeId = chOut.approvalUrl!.split("/approve/")[1]!;

    const confirmRes = await app.request(`/api/v1/approvals/${challengeId}/confirm`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ decisionNote: "Approved from 1-click link" }),
    });
    expect(confirmRes.status).toBe(200);
    const confirmed = (await confirmRes.json()) as {
      result: { status: string; journalEntryId: string; docNumber: string };
    };
    expect(confirmed.result.status).toBe("posted");
    expect(confirmed.result.journalEntryId).toBeTruthy();
    expect(confirmed.result.docNumber).toBeTruthy();

    // 2. Reject flow logs mcp_approval.rejected and blocks subsequent confirm
    const staged2 = await stageInv.execute(
      {
        contactId: customerId,
        accountId: revAcctId,
        docDate: "2026-12-27",
        currency: "THB",
        amount: "1200.00",
        description: "Draft to reject",
      },
      { gateway },
    );
    const draftId2 = staged2.approvalUrl!.split("/drafts/")[1]!;
    const chOut2 = await reqConfirm.execute(
      { targetKind: "draft", targetId: draftId2, action: "approve_draft" },
      { gateway },
    );
    const challengeId2 = chOut2.approvalUrl!.split("/approve/")[1]!;

    const rejectRes = await app.request(`/api/v1/approvals/${challengeId2}/reject`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ decisionNote: "Wrong amount" }),
    });
    expect(rejectRes.status).toBe(200);
    const rejected = (await rejectRes.json()) as { status: string; auditLogId: string };
    expect(rejected.status).toBe("rejected");

    const auditReject = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      tx
        .selectFrom("sys.audit_log")
        .select(["action", "actor_id"])
        .where("id", "=", rejected.auditLogId)
        .executeTakeFirst(),
    );
    expect(auditReject?.action).toBe("mcp_approval.rejected");
    expect(auditReject?.actor_id).toBe(userId);

    const retryConfirm = await app.request(`/api/v1/approvals/${challengeId2}/confirm`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({}),
    });
    expect(retryConfirm.status).toBe(409);
  });

  test("Shared INVALID_CHALLENGE_ID guard: non-UUID ids fail closed 400 on GET/confirm/reject; unknown UUIDs pass through to 404", async () => {
    // The guard is shared by all three challenge routes — the 400 contract
    // (code + message + status) must hold identically on each.
    const badId = "not-a-uuid";
    const invalidCases = [
      { method: "GET", url: `/api/v1/approvals/${badId}` },
      { method: "POST", url: `/api/v1/approvals/${badId}/confirm` },
      { method: "POST", url: `/api/v1/approvals/${badId}/reject` },
    ] as const;
    for (const tc of invalidCases) {
      const res = await app.request(tc.url, {
        method: tc.method,
        headers: authedHeaders({ "Content-Type": "application/json" }),
        body: tc.method === "GET" ? undefined : JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string; message: string };
      expect(body.code).toBe("INVALID_CHALLENGE_ID");
      expect(body.message).toBe("Invalid approval challenge ID.");
    }

    // Well-formed but nonexistent UUIDs must pass the guard and reach the
    // not-found contract (proves the helper does not over-reject).
    const ghostId = newUuidV7();
    const ghostCases = [
      { method: "GET", url: `/api/v1/approvals/${ghostId}` },
      { method: "POST", url: `/api/v1/approvals/${ghostId}/confirm` },
      { method: "POST", url: `/api/v1/approvals/${ghostId}/reject` },
    ] as const;
    for (const tc of ghostCases) {
      const res = await app.request(tc.url, {
        method: tc.method,
        headers: authedHeaders({ "Content-Type": "application/json" }),
        body: tc.method === "GET" ? undefined : JSON.stringify({}),
      });
      expect(res.status).toBe(404);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe("APPROVAL_CHALLENGE_NOT_FOUND");
    }
  });
});
