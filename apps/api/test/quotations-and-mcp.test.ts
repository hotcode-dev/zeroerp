import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { newUuidV7 } from "@zeroerp/contracts";
import type { EmailDeliveryPort, EmailMessage } from "@zeroerp/contracts/server";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx, runMigrations, sql } from "@zeroerp/db";
import { buildZeroErpMcpTools } from "@zeroerp/mcp";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

describe("Sales Quotations & MCP draft_rfq / draft_quotation", () => {
  let runtime: ZeroErpRuntime;
  let migratorDb: ReturnType<typeof createZeroErpDb>;
  let app: ReturnType<typeof createApiApp>["app"];

  const sentEmails: EmailMessage[] = [];
  const captureEmail: EmailDeliveryPort = {
    provider: "none",
    async send(msg) {
      sentEmails.push(msg);
      return { status: "sent", messageId: "msg-test-001" };
    },
  };

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const revAcctId = newUuidV7();
  const arAcctId = newUuidV7();
  const vatOutputAcctId = newUuidV7();
  const vatOutputDeferredAcctId = newUuidV7();
  const email = `qt-owner-${userId.slice(-8)}@test.local`;
  const password = "QuotationPassword#2026";
  let customerId = "";
  let vendorId = "";
  let authCookie = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
    });
    const created = createApiApp({ runtime, emailDelivery: captureEmail });
    app = created.app;

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`qt-org-${orgId.slice(-12)}`}, 'Quotation Test Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, tax_id, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'ZeroERP Sales Co., Ltd.', 'บริษัท ซีโร่อีอาร์พี เซลส์ จำกัด', '0105560012345', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    // Seed system + revenue accounts + open fiscal period + VAT registration for end-to-end invoice posting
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
      VALUES (${userId}, ${email}, ${email}, ${passwordHash}, 'Quotation Owner')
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
        registrationNumber: "0105560012345",
        branchCode: "00000",
      });

      const cust = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "customer",
        legalType: "corporate",
        name: "Acme Client Co., Ltd.",
      });
      customerId = cust.id;

      const vend = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Supplier Alpha Co., Ltd.",
      });
      vendorId = vend.id;
    });

    const loginRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, surface: "web_cookie" }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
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

  test("MCP draft_rfq creates draft RFQ with lines/vendors and DB triggers block non-draft writes", async () => {
    const gateway = runtime.createMcpGateway(orgId, entityId, "mcp-key-rfq-test");
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const draftRfqTool = tools.find((t) => t.name === "draft_rfq");
    const listRfqsTool = tools.find((t) => t.name === "list_rfqs");
    expect(draftRfqTool).toBeDefined();
    expect(listRfqsTool).toBeDefined();

    const mcpCtx = { gateway };
    const created = await draftRfqTool!.execute(
      {
        title: "Q4 Cloud Servers RFQ",
        issueDate: "2026-12-27",
        dueDate: "2027-01-10",
        currency: "THB",
        notes: "Need 3-year warranty",
        vendorIds: [vendorId],
        lines: [
          {
            description: "Bare-metal Server 64C",
            qtyRequested: "2",
            targetUnitPriceTx: "95000.00",
            budgetCategory: "Infrastructure",
          },
        ],
      },
      mcpCtx,
    );
    expect(created.markdown).toContain("RFQ-AI-");
    expect(created.markdown).toContain("1 line(s), 1 invited vendor(s)");

    const listed = await listRfqsTool!.execute({}, mcpCtx);
    expect(listed.markdown).toContain("Q4 Cloud Servers RFQ");
    expect(listed.markdown).toContain("draft");

    // Security guard: zeroerp_mcp_ro_draft must be blocked from creating non-draft RFQs
    await expect(
      runInOrgTx(
        runtime.db.mcpDb!,
        orgId,
        async (tx) => {
          await tx
            .insertInto("ops.rfqs")
            .values({
              id: newUuidV7(),
              org_id: orgId,
              entity_id: entityId,
              rfq_number: "RFQ-BAD-001",
              status: "sent",
              title: "Bypass Attempt",
              issue_date: "2026-12-27",
              currency: "THB",
              created_by_actor: "agent_mcp:test",
            })
            .execute();
        },
        { entityId },
      ),
    ).rejects.toThrow(/MCP_PROCUREMENT_DRAFT_ONLY/);
  });

  test("MCP draft_quotation, list_quotations, get_quotation and DB trigger draft-only guard", async () => {
    const gateway = runtime.createMcpGateway(orgId, entityId, "mcp-key-qt-test");
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const draftQtTool = tools.find((t) => t.name === "draft_quotation");
    const listQtTool = tools.find((t) => t.name === "list_quotations");
    const getQtTool = tools.find((t) => t.name === "get_quotation");
    expect(draftQtTool).toBeDefined();
    expect(listQtTool).toBeDefined();
    expect(getQtTool).toBeDefined();

    // 2 * 10,000 - 1,000 discount = 19,000 net + 7% VAT (1,330) = 20,330.00
    const mcpCtx = { gateway };
    const created = await draftQtTool!.execute(
      {
        customerId,
        issueDate: "2026-12-27",
        validUntil: "2027-01-26",
        currency: "THB",
        taxRate: "0.07",
        reference: "CLIENT-RFP-99",
        notes: "Prepared via MCP assistant",
        lines: [
          {
            accountId: revAcctId,
            description: "ZeroERP Enterprise Implementation",
            quantity: "2",
            unitPriceTx: "10000.00",
            discountTx: "1000.00",
          },
        ],
      },
      mcpCtx,
    );
    expect(created.markdown).toContain("QT-AI-");
    expect(created.markdown).toContain("THB 20330.00");
    expect(created.approvalUrl).toBe("http://localhost:3000/quotations");

    const idMatch = created.markdown.match(/`([0-9a-f-]{36})`/);
    expect(idMatch).not.toBeNull();
    const quotationId = idMatch![1]!;

    // Delegation invariants: the MCP draft row keeps the agent actor, a null
    // user id, fx_rate 1, QT-AI- numbering and draft status — and consumes no
    // gapless sequence (the numbering override bypasses SequenceService).
    const rowRes = await sql<{
      quotation_number: string;
      status: string;
      fx_rate: string | number;
      created_by_actor: string;
      created_by_user_id: string | null;
    }>`
      SELECT quotation_number, status, fx_rate, created_by_actor, created_by_user_id
      FROM ops.sales_quotations
      WHERE id = ${quotationId}
    `.execute(migratorDb.db);
    const row = rowRes.rows[0]!;
    expect(row.quotation_number).toMatch(/^QT-AI-[0-9A-F]{8}$/);
    expect(row.status).toBe("draft");
    expect(Number(row.fx_rate)).toBe(1);
    expect(row.created_by_actor).toBe("agent_mcp:mcp-key-qt-test");
    expect(row.created_by_user_id).toBeNull();

    const seqRes = await sql<{ n: number }>`
      SELECT count(*)::int AS n
      FROM ops.document_sequences
      WHERE entity_id = ${entityId} AND doc_type = 'quotation'
    `.execute(migratorDb.db);
    expect(seqRes.rows[0]!.n).toBe(0);

    const listed = await listQtTool!.execute({}, mcpCtx);
    expect(listed.markdown).toContain("Acme Client Co., Ltd.");
    expect(listed.markdown).toContain("20330.00");

    const detail = await getQtTool!.execute({ quotationId }, mcpCtx);
    expect(detail.markdown).toContain("ZeroERP Enterprise Implementation");
    expect(detail.markdown).toContain("19000.00");

    // Security guard: zeroerp_mcp_ro_draft must be blocked from writing non-draft sales quotations
    await expect(
      runInOrgTx(
        runtime.db.mcpDb!,
        orgId,
        async (tx) => {
          await tx
            .insertInto("ops.sales_quotations")
            .values({
              id: newUuidV7(),
              org_id: orgId,
              entity_id: entityId,
              quotation_number: "QT-BAD-001",
              status: "sent",
              customer_id: customerId,
              issue_date: "2026-12-27",
              currency: "THB",
              created_by_actor: "agent_mcp:test",
            })
            .execute();
        },
        { entityId },
      ),
    ).rejects.toThrow(/MCP_QUOTATION_DRAFT_ONLY/);
  });

  test("MCP draft_quotation surfaces CUSTOMER_NOT_FOUND for an unknown customer", async () => {
    // The MCP server surfaces err.message verbatim to the agent; the port must
    // keep the historical CUSTOMER_NOT_FOUND token (not the service's prose
    // message) for this failure mode.
    const gateway = runtime.createMcpGateway(orgId, entityId, "mcp-key-qt-test");
    await expect(
      gateway.quotations.draftQuotation({
        customerId: newUuidV7(),
        issueDate: "2026-12-27",
        currency: "THB",
        lines: [{ description: "Unknown-customer probe", quantity: "1", unitPriceTx: "1000.00" }],
      }),
    ).rejects.toThrow("CUSTOMER_NOT_FOUND");
  });

  test("createQuotation resolveQuotationNumber override bypasses the sequence service", async () => {
    const result = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      runtime.quotations.createQuotation(tx, {
        orgId,
        entityId,
        customerId,
        issueDate: "2026-12-27",
        currency: "THB",
        createdByActor: "test:override",
        resolveQuotationNumber: (id) => `QT-OVR-${id.slice(-6).toUpperCase()}`,
        lines: [
          {
            accountId: revAcctId,
            description: "Override probe line",
            quantity: "1",
            unitPriceTx: "1000.00",
          },
        ],
      }),
    );
    expect(result.quotationNumber).toMatch(/^QT-OVR-[0-9A-F]{6}$/);

    const rowRes = await sql<{
      quotation_number: string;
      created_by_actor: string;
      created_by_user_id: string | null;
    }>`
      SELECT quotation_number, created_by_actor, created_by_user_id
      FROM ops.sales_quotations
      WHERE id = ${result.id}
    `.execute(migratorDb.db);
    const row = rowRes.rows[0]!;
    expect(row.quotation_number).toBe(result.quotationNumber);
    expect(row.created_by_actor).toBe("test:override");
    expect(row.created_by_user_id).toBeNull();

    // The override path must not consume the gapless quotation sequence.
    const seqRes = await sql<{ n: number }>`
      SELECT count(*)::int AS n
      FROM ops.document_sequences
      WHERE entity_id = ${entityId} AND doc_type = 'quotation'
    `.execute(migratorDb.db);
    expect(seqRes.rows[0]!.n).toBe(0);
  });

  test("Sales Quotation HTTP lifecycle: create, edit, PDF, email, accept, convert to invoice draft & post", async () => {
    // 1. Create
    const createRes = await app.request("/api/v1/quotations", {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        customerId,
        issueDate: "2026-12-27",
        validUntil: "2027-01-26",
        currency: "THB",
        taxRate: "0.07",
        reference: "PROJ-2026-A",
        paymentTerms: "Net 30 days",
        notes: "Includes onboarding workshop",
        termsAndConditions: "Valid for 30 days from issue date.",
        lines: [
          {
            accountId: revAcctId,
            description: "Annual SaaS License",
            quantity: "1",
            unitPriceTx: "50000.00",
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      id: string;
      quotationNumber: string;
      grandTotalTx: string;
    };
    expect(created.quotationNumber).toMatch(/^QT-202612-\d{4}$/);
    expect(created.grandTotalTx).toBe("53500.00");

    // 2. Edit draft (add discount 5,000 -> net 45,000 + 7% = 48,150.00)
    const patchRes = await app.request(`/api/v1/quotations/${created.id}`, {
      method: "PATCH",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        lines: [
          {
            accountId: revAcctId,
            description: "Annual SaaS License (Volume Discount)",
            quantity: "1",
            unitPriceTx: "50000.00",
            discountTx: "5000.00",
          },
        ],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { grandTotalTx: string };
    expect(patched.grandTotalTx).toBe("48150.00");

    // 3. Render Typst PDF
    const pdfRes = await app.request(`/api/v1/quotations/${created.id}/pdf`, {
      method: "GET",
      headers: authedHeaders(),
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(Buffer.from(pdfBytes.subarray(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(pdfBytes.byteLength).toBeGreaterThan(5000);

    // 4. Email PDF (auto-marks draft -> sent)
    const emailRes = await app.request(`/api/v1/quotations/${created.id}/email`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        to: "ap@acme-client.test",
        message: "Please review our proposal.",
      }),
    });
    expect(emailRes.status).toBe(200);
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0]!.to).toBe("ap@acme-client.test");
    expect(sentEmails[0]!.attachments?.[0]?.filename).toBe(`${created.quotationNumber}.pdf`);

    // 5. Accept
    const acceptRes = await app.request(`/api/v1/quotations/${created.id}/accept`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({}),
    });
    expect(acceptRes.status).toBe(200);
    expect(((await acceptRes.json()) as { status: string }).status).toBe("accepted");

    // 6. Convert to Invoice Draft in Approval Inbox
    const convertRes = await app.request(`/api/v1/quotations/${created.id}/convert-to-invoice`, {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ invoiceDate: "2026-12-27" }),
    });
    expect(convertRes.status).toBe(201);
    const converted = (await convertRes.json()) as {
      draftId: string;
      status: string;
    };
    expect(converted.status).toBe("converted");
    expect(converted.draftId).toBeTruthy();

    // 7. Approve staged invoice draft -> posts to ledger & links converted_document_id on quotation
    const draft = await runtime.drafts.getDraft(runtime.db.db, orgId, entityId, converted.draftId);
    expect(draft).not.toBeNull();
    const posted = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: draft!.id,
      expectedVersion: draft!.version,
      contentSha256OrPrefix: draft!.contentSha256,
      actor: { type: "human", userId, authSurface: "web_cookie" },
      correlationId: newUuidV7(),
    });
    expect(posted.documentId).toBeTruthy();
    expect(posted.journalEntryId).toBeTruthy();

    const detailRes = await app.request(`/api/v1/quotations/${created.id}`, {
      method: "GET",
      headers: authedHeaders(),
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      quotation: {
        header: { status: string; converted_draft_id: string; converted_document_id: string };
      };
    };
    expect(detail.quotation.header.status).toBe("converted");
    expect(detail.quotation.header.converted_draft_id).toBe(converted.draftId);
    expect(detail.quotation.header.converted_document_id).toBe(posted.documentId!);
  });
});
