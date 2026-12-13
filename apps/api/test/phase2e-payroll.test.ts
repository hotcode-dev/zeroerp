import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { payrollModule, peopleModule } from "@zeroerp/core";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";
import { AuthService } from "../src/services/auth.service.ts";

const APP_URL =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5432/zeroerp";
const MCP_URL =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5432/zeroerp";
const WORKER_URL =
  process.env.DATABASE_WORKER_URL ??
  "postgres://zeroerp_worker_ro_draft:zeroerp_worker_dev@localhost:5432/zeroerp";

const VALID_TAX_ID_ALICE = "1100700000001";

describe("Phase 2E.3 ext.payroll API + core.journal posting end-to-end", () => {
  const db = createZeroErpDb({ appUrl: APP_URL, mcpUrl: MCP_URL, workerUrl: WORKER_URL });
  const blobStore = new LocalFsBlobStore("/tmp/zeroerp-payroll-test-blobs");
  const runtime = createZeroErpRuntime({
    db,
    blobStore,
    packs: [thaiLocalizationPack],
    modules: [peopleModule, payrollModule],
    pdfRenderer: {
      async render(input) {
        const text = `%PDF-1.4\n% ${String(input.data.employeeName ?? "")} ${String(input.data.netPay ?? "")}\n`;
        return new TextEncoder().encode(text);
      },
    },
  });
  const { app } = createApiApp({
    runtime,
    config: {
      publicOrigin: "http://localhost:3000",
      cookieSecure: false,
    },
  });

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const ownerId = newUuidV7();
  const ownerRoleId = newUuidV7();
  let ownerCookie = "";

  function authedHeaders(extra: Record<string, string> = {}) {
    return {
      cookie: ownerCookie,
      "x-zeroerp-csrf": "1",
      "x-zeroerp-entity-id": entityId,
      ...extra,
    };
  }

  beforeAll(async () => {
    const suffix = orgId.slice(-8);
    await db.db
      .insertInto("sys.orgs")
      .values({ id: orgId, name: `Payroll Test Org ${suffix}`, slug: `payroll-test-${suffix}` })
      .execute();

    const pwHash = await Bun.password.hash("TestPassword123!");
    await db.db
      .insertInto("sys.users")
      .values({
        id: ownerId,
        email: `payroll-owner-${suffix}@acme.test`,
        email_normalized: `payroll-owner-${suffix}@acme.test`,
        password_hash: pwHash,
        display_name: "Carol Owner",
        locale: "en",
        default_view: "founder",
      })
      .execute();

    await runInOrgTx(db.db, orgId, async (tx) => {
      await tx
        .insertInto("sys.entities")
        .values({
          id: entityId,
          org_id: orgId,
          legal_name: "Acme TH Co., Ltd.",
          legal_type: "thai_co_ltd",
          functional_currency: "THB",
          functional_currency_scale: 2,
          active_pack_id: "pack.th",
          branch_code: "00000",
          timezone: "Asia/Bangkok",
          is_active: true,
        })
        .execute();

      await tx
        .insertInto("sys.roles")
        .values({
          id: ownerRoleId,
          org_id: orgId,
          slug: "owner",
          name: "Owner",
          description: "Owner",
          is_system: true,
          is_locked: true,
        })
        .execute();

      await tx
        .insertInto("sys.role_permissions")
        .values({ org_id: orgId, role_id: ownerRoleId, permission: "*" })
        .execute();

      const membershipId = newUuidV7();
      await tx
        .insertInto("sys.org_memberships")
        .values({
          id: membershipId,
          org_id: orgId,
          user_id: ownerId,
          is_active: true,
        })
        .execute();

      await tx
        .insertInto("sys.org_membership_roles")
        .values({
          id: newUuidV7(),
          org_id: orgId,
          membership_id: membershipId,
          role_id: ownerRoleId,
          entity_id: null,
        })
        .execute();

      // Seed Thai COA including new payroll accounts (5240, 5245, 5246, 2160, 2165, 2166)
      const coa = thaiLocalizationPack.coaTemplate();
      for (const acct of coa.accounts) {
        const acctId = newUuidV7();
        await tx
          .insertInto("ledger.accounts")
          .values({
            id: acctId,
            org_id: orgId,
            entity_id: entityId,
            code: acct.code,
            name_en: acct.nameEn,
            name_local: acct.nameLocal ?? null,
            account_type: acct.accountType,
            normal_balance: acct.normalBalance,
            is_control_account: Boolean(acct.isControlAccount),
            is_active: true,
          })
          .execute();
      }

      // Open fiscal period covering 2026-12
      await tx
        .insertInto("ledger.fiscal_periods")
        .values({
          id: newUuidV7(),
          org_id: orgId,
          entity_id: entityId,
          name: "2026-12",
          start_date: "2026-12-01",
          end_date: "2026-12-31",
          status: "open",
        })
        .execute();
    });

    const authService = new AuthService(db.db, {
      jwtSecret: "dev-only-jwt-secret-change-in-production",
      cookieName: "zeroerp_sid",
      cookieSecure: false,
    });
    const session = await authService.createSessionForUser({
      orgId,
      userId: ownerId,
      surface: "web_cookie",
    });
    ownerCookie = `zeroerp_sid=${session.cookieToken!}`;

    // Enable ext.payroll with ext.people dependency
    await runtime.moduleRegistry.setModuleEnabled(db.db, {
      orgId,
      moduleId: "ext.payroll",
      enabled: true,
      enableWithDependencies: true,
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("calculates CUJ 3 payroll, stages & posts core.journal to ledger, exports files, and serves PDF payslip", async () => {
    // 1. Create employee profile in ext.people for ownerId (acting as Alice for self-payslip test)
    const profileRes = await app.request("/api/v1/m/ext.people/profiles", {
      method: "POST",
      headers: authedHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        userId: ownerId,
        employeeCode: "EMP-101",
        displayName: "Ms. Alice Somchai",
        department: "Engineering",
        jobTitle: "Staff Engineer",
        bankName: "KBANK",
        bankAccountNo: "012-3-45678-9",
      }),
    });
    expect(profileRes.status).toBe(201);

    // 2. Create compensation profile (45,000 THB, SSF Section 33)
    const compRes = await app.request("/api/v1/m/ext.payroll/compensation", {
      method: "POST",
      headers: authedHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        userId: ownerId,
        baseSalaryMonthly: "45000.00",
        currency: "THB",
        taxId13: VALID_TAX_ID_ALICE,
        ssoEnrolled: true,
        ssoSection: "33",
      }),
    });
    expect(compRes.status).toBe(201);

    // 3. Create & calculate 2026-12 run
    const createRunRes = await app.request("/api/v1/m/ext.payroll/runs", {
      method: "POST",
      headers: authedHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        periodMonth: "2026-12",
        payDate: "2026-12-30",
      }),
    });
    expect(createRunRes.status).toBe(201);
    const run = (await createRunRes.json()) as { id: string };

    const calcRes = await app.request(`/api/v1/m/ext.payroll/runs/${run.id}/calculate`, {
      method: "POST",
      headers: authedHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({}),
    });
    expect(calcRes.status).toBe(200);
    const calc = (await calcRes.json()) as {
      totalGross: string;
      totalSsoEmployee: string;
      totalSsoEmployer: string;
      totalPnd1Wht: string;
      totalNetPay: string;
    };
    expect(calc.totalGross).toBe("45000.00");
    expect(calc.totalSsoEmployee).toBe("750.00");
    expect(calc.totalSsoEmployer).toBe("750.00");
    expect(calc.totalPnd1Wht).toBe("1216.67");
    expect(calc.totalNetPay).toBe("43033.33");

    // 4. Approve payroll run -> stages core.journal draft
    const approveRunRes = await app.request(`/api/v1/m/ext.payroll/runs/${run.id}/approve`, {
      method: "POST",
      headers: authedHeaders(),
    });
    expect(approveRunRes.status).toBe(200);
    const approvedRun = (await approveRunRes.json()) as {
      status: string;
      draftId: string;
      draft: { id: string; version: number; contentSha256: string; kind: string };
    };
    expect(approvedRun.status).toBe("staged");
    expect(approvedRun.draft.kind).toBe("core.journal");

    // 5. Approve & post the staged core.journal draft via Drafts Inbox API (PostingOrchestrator)
    const postDraftRes = await app.request(`/api/v1/drafts/${approvedRun.draftId}/approve`, {
      method: "POST",
      headers: authedHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        expectedVersion: approvedRun.draft.version,
        contentSha256: approvedRun.draft.contentSha256,
      }),
    });
    expect(postDraftRes.status).toBe(200);
    const posted = (await postDraftRes.json()) as { journalEntryId: string };
    expect(posted.journalEntryId).toBeTruthy();

    // 6. Export RD Prep PND.1 & สปส. 1-10
    const pnd1Res = await app.request(`/api/v1/m/ext.payroll/runs/${run.id}/export/pnd1-rdprep`, {
      method: "GET",
      headers: authedHeaders(),
    });
    expect(pnd1Res.status).toBe(200);
    expect(await pnd1Res.text()).toContain(
      `${VALID_TAX_ID_ALICE}|Ms.|Alice|Somchai|30122569|45000.00|1216.67|1`,
    );

    const ssoRes = await app.request(`/api/v1/m/ext.payroll/runs/${run.id}/export/sso-110`, {
      method: "GET",
      headers: authedHeaders(),
    });
    expect(ssoRes.status).toBe(200);
    expect(await ssoRes.text()).toContain(
      `${VALID_TAX_ID_ALICE},Ms.,Alice,Somchai,15000.00,750.00,750.00`,
    );

    // 7. Download Employee Portal PDF payslip
    const pdfRes = await app.request(`/api/v1/m/ext.payroll/my-payslips/${run.id}/pdf`, {
      method: "GET",
      headers: authedHeaders(),
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfText = await pdfRes.text();
    expect(pdfText).toContain("Ms. Alice Somchai 43033.33");
  });
});
