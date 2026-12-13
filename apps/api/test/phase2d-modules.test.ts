import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import { budgetsModule, peopleModule, reimbursementsModule } from "@zeroerp/core";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const APP_DB_URL =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5439/zeroerp";
const MIGRATOR_DB_URL =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5439/zeroerp";

const PUBLIC_ORIGIN = "http://localhost:3000";

async function loginCookie(
  app: ReturnType<typeof createApiApp>["app"],
  email: string,
  password: string,
): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, surface: "web_cookie" }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0]!;
}

describe("Phase 2D.2 — ext.people & ext.reimbursements End-to-End DB & API", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let blobDir: string;
  let app: ReturnType<typeof createApiApp>["app"];

  const suffix = newUuidV7().slice(-10);
  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const ownerId = newUuidV7();
  const accountantId = newUuidV7();
  const ownerEmail = `p2d2-owner-${suffix}@zeroerp.local`;
  const accountantEmail = `p2d2-acct-${suffix}@zeroerp.local`;
  const password = "StrongPassword2D2!";

  beforeAll(async () => {
    await runMigrations(MIGRATOR_DB_URL);
    blobDir = await mkdtemp(join(tmpdir(), "zeroerp-p2d2-"));
    zdb = createZeroErpDb({ appUrl: APP_DB_URL });
    migratorDb = createZeroErpDb({ appUrl: MIGRATOR_DB_URL });

    const pwHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`p2d2-${suffix}`}, 'Phase2D2 Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES
        (${ownerId}, ${ownerEmail}, ${ownerEmail}, ${pwHash}, 'Owner 2D2'),
        (${accountantId}, ${accountantEmail}, ${accountantEmail}, ${pwHash}, 'Carol Accountant')
    `.execute(migratorDb.db);

    await seedOrgMemberWithRole(migratorDb.db, orgId, ownerId, "owner");
    await seedOrgMemberWithRole(migratorDb.db, orgId, accountantId, "accountant");

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
      VALUES (${entityId}, ${orgId}, 'Acme TH Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '00000')
    `.execute(migratorDb.db);

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      modules: [budgetsModule, peopleModule, reimbursementsModule],
    });
    app = createApiApp({
      runtime,
      config: {
        publicOrigin: PUBLIC_ORIGIN,
        jwtSecret: "phase2d2-modules-jwt-secret-32chars!",
      },
    }).app;
  });

  afterAll(async () => {
    await zdb.close();
    await migratorDb.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("module role sync, employee self-service profile, receipt upload, reimbursement approval -> expense_bill draft", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, password);
    const ownerHeaders = {
      cookie: ownerCookie,
      origin: PUBLIC_ORIGIN,
      "x-zeroerp-csrf": "1",
      "x-zeroerp-entity-id": entityId,
      "content-type": "application/json",
    };

    // 1. Enable ext.reimbursements with dependencies (enables ext.people first, creating `employee` role)
    const enableRes = await app.request("/api/v1/modules/ext.reimbursements", {
      method: "PATCH",
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: true, enableWithDependencies: true }),
    });
    expect(enableRes.status).toBe(200);

    // Verify `employee` role was created with both ext.people and ext.reimbursements permissions
    const rolesRes = await app.request("/api/v1/roles", { headers: { cookie: ownerCookie } });
    expect(rolesRes.status).toBe(200);
    const rolesBody = (await rolesRes.json()) as {
      items: Array<{ id: string; slug: string; permissions: string[] }>;
    };
    const employeeRole = rolesBody.items.find((r) => r.slug === "employee");
    expect(employeeRole).toBeDefined();
    expect(employeeRole!.permissions).toContain("ext.people:read:own");
    expect(employeeRole!.permissions).toContain("ext.people:write:own");
    expect(employeeRole!.permissions).toContain("ext.reimbursements:read:own");
    expect(employeeRole!.permissions).toContain("ext.reimbursements:submit:own");

    // 2. Invite Alice with the `employee` role scoped to entityId
    const aliceEmail = `alice-${suffix}@acme.co`;
    const inviteRes = await app.request("/api/v1/users/invites", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        email: aliceEmail,
        displayName: "Alice Employee",
        roleAssignments: [{ roleId: employeeRole!.id, entityId }],
      }),
    });
    expect(inviteRes.status).toBe(201);
    const invite = (await inviteRes.json()) as { token: string };

    const acceptRes = await app.request(`/api/v1/auth/invites/${invite.token}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password, displayName: "Alice Employee" }),
    });
    expect(acceptRes.status).toBe(200);
    const aliceCookie = (acceptRes.headers.get("set-cookie") ?? "").split(";")[0]!;
    const aliceMe = (await (
      await app.request("/api/v1/auth/me", { headers: { cookie: aliceCookie } })
    ).json()) as {
      user: { id: string };
      entityPermissions: Record<string, string[]>;
    };
    expect(aliceMe.entityPermissions[entityId]).toContain("ext.people:read:own");
    expect(aliceMe.entityPermissions[entityId]).toContain("ext.reimbursements:submit:own");
    expect(aliceMe.entityPermissions[entityId]).not.toContain("dashboard:read");

    // 3. Owner creates Alice's employee profile in ext.people
    const profileRes = await app.request("/api/v1/m/ext.people/profiles", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        userId: aliceMe.user.id,
        employeeCode: "EMP-2D2",
        displayName: "Alice Employee",
        email: aliceEmail,
        department: "Design",
        jobTitle: "Product Designer",
        status: "active",
      }),
    });
    expect(profileRes.status).toBe(201);

    // 4. Alice updates her own payout details via PUT /api/v1/m/ext.people/me
    const aliceHeaders = {
      cookie: aliceCookie,
      origin: PUBLIC_ORIGIN,
      "x-zeroerp-csrf": "1",
      "x-zeroerp-entity-id": entityId,
    };
    const updateMeRes = await app.request("/api/v1/m/ext.people/me", {
      method: "PUT",
      headers: { ...aliceHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "Alice E.",
        promptPayId: "0899998888",
        department: "ShouldBeIgnored",
      }),
    });
    expect(updateMeRes.status).toBe(200);
    const updatedMe = (await updateMeRes.json()) as {
      displayName: string;
      promptPayId: string;
      department: string;
    };
    expect(updatedMe.displayName).toBe("Alice E.");
    expect(updatedMe.promptPayId).toBe("0899998888");
    expect(updatedMe.department).toBe("Design");

    // 5. Alice uploads a receipt via POST /api/v1/m/ext.reimbursements/receipts (without global attachments:write)
    const form = new FormData();
    form.append(
      "file",
      new File(["pdf-receipt-content"], "receipt.pdf", { type: "application/pdf" }),
    );
    const uploadRes = await app.request("/api/v1/m/ext.reimbursements/receipts", {
      method: "POST",
      headers: aliceHeaders,
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { sha256: string };
    expect(uploaded.sha256).toHaveLength(64);

    // 6. Alice submits her reimbursement claim
    const submitRes = await app.request("/api/v1/m/ext.reimbursements/my-claims", {
      method: "POST",
      headers: { ...aliceHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-12-13",
        category: "Travel",
        currency: "THB",
        amountTx: "1250.00",
        description: "Airport taxi",
        attachmentSha256: uploaded.sha256,
      }),
    });
    expect(submitRes.status).toBe(201);
    const claim = (await submitRes.json()) as { id: string; status: string };
    expect(claim.status).toBe("submitted");

    // Alice can download her own receipt via module route, but NOT via global /api/v1/attachments
    const ownReceiptRes = await app.request(
      `/api/v1/m/ext.reimbursements/receipts/${uploaded.sha256}`,
      { headers: { cookie: aliceCookie, "x-zeroerp-entity-id": entityId } },
    );
    expect(ownReceiptRes.status).toBe(200);
    expect(await ownReceiptRes.text()).toBe("pdf-receipt-content");

    const globalAttRes = await app.request(`/api/v1/attachments/${uploaded.sha256}`, {
      headers: { cookie: aliceCookie, "x-zeroerp-entity-id": entityId },
    });
    expect(globalAttRes.status).toBe(403);

    // 7. Carol (accountant) approves the claim -> stages pending `expense_bill` draft in `sys.drafts`
    const acctCookie = await loginCookie(app, accountantEmail, password);
    const acctHeaders = {
      cookie: acctCookie,
      origin: PUBLIC_ORIGIN,
      "x-zeroerp-csrf": "1",
      "x-zeroerp-entity-id": entityId,
      "content-type": "application/json",
    };

    const approveRes = await app.request(
      `/api/v1/m/ext.reimbursements/claims/${claim.id}/approve`,
      {
        method: "POST",
        headers: acctHeaders,
      },
    );
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as {
      status: string;
      draftId: string;
      draft: { id: string; kind: string; status: string; warnings: Array<{ code: string }> };
    };
    expect(approved.status).toBe("drafted");
    expect(approved.draft.kind).toBe("core.expense");
    expect(approved.draft.status).toBe("pending");
    expect(approved.draft.warnings.map((w) => w.code)).toContain("MISSING_CONTACT");

    // Verify draft exists in /api/v1/drafts/:id
    const draftRes = await app.request(`/api/v1/drafts/${approved.draftId}`, {
      headers: { cookie: acctCookie, "x-zeroerp-entity-id": entityId },
    });
    expect(draftRes.status).toBe(200);
    const draftBody = (await draftRes.json()) as { id: string; kind: string; status: string };
    expect(draftBody.id).toBe(approved.draftId);
    expect(draftBody.kind).toBe("core.expense");
    expect(draftBody.status).toBe("pending");

    // 8. Disable + re-enable preserves admin edits to `employee` role (roles_synced_at guard)
    await app.request(`/api/v1/roles/${employeeRole!.id}`, {
      method: "PATCH",
      headers: ownerHeaders,
      body: JSON.stringify({
        name: "Employee",
        permissions: ["ext.people:read:own", "ext.reimbursements:read:own"],
      }),
    });
    await app.request("/api/v1/modules/ext.reimbursements", {
      method: "PATCH",
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    await app.request("/api/v1/modules/ext.reimbursements", {
      method: "PATCH",
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    const rolesAfter = (await (
      await app.request("/api/v1/roles", { headers: { cookie: ownerCookie } })
    ).json()) as { items: Array<{ slug: string; permissions: string[] }> };
    const empAfter = rolesAfter.items.find((r) => r.slug === "employee")!;
    expect(empAfter.permissions).not.toContain("ext.reimbursements:submit:own");
  });
});
