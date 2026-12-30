import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createModuleTestHarness } from "@zeroerp/module-sdk";
import { type PeopleModuleService, peopleModule } from "../src/modules/people-module.ts";
import { reimbursementsModule } from "../src/modules/reimbursements-module.ts";

describe("Phase 2D.2 — ext.people & ext.reimbursements unit tests (zero-DB)", () => {
  test("ext.people enforces self-edit boundaries, directory RBAC, services, and MCP tools", async () => {
    const aliceId = newUuidV7();
    const bobId = newUuidV7();
    const managerId = newUuidV7();
    const contactId = newUuidV7();

    const people = createModuleTestHarness(peopleModule, {
      permissions: ["ext.people:read:all", "ext.people:manage:all"],
    });

    // HR creates Alice's profile
    const createRes = await people.request("POST", "/profiles", {
      body: {
        userId: aliceId,
        employeeCode: "EMP-001",
        displayName: "Alice Wonder",
        email: "alice@acme.co",
        department: "Engineering",
        jobTitle: "Staff Engineer",
        managerUserId: managerId,
        contactId,
        status: "active",
      },
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; employeeCode: string };
    expect(created.employeeCode).toBe("EMP-001");

    // Employee without :read:all cannot list directory
    const forbiddenDir = await people.request("GET", "/profiles", {
      userId: aliceId,
      permissions: ["ext.people:read:own", "ext.people:write:own"],
    });
    expect(forbiddenDir.status).toBe(403);

    // Alice reads her own profile
    const meRes = await people.request("GET", "/me", {
      userId: aliceId,
      permissions: ["ext.people:read:own"],
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { employeeCode: string; department: string };
    expect(me.employeeCode).toBe("EMP-001");
    expect(me.department).toBe("Engineering");

    // Alice tries to overwrite HR-managed fields (employeeCode, department, status, contactId) via PUT /me
    const editRes = await people.request("PUT", "/me", {
      userId: aliceId,
      permissions: ["ext.people:write:own"],
      body: {
        displayName: "Alice W.",
        phone: "+66 81 111 2222",
        bankName: "KBANK",
        bankAccountNo: "123-4-56789-0",
        promptPayId: "0811112222",
        // Forbidden HR-only fields should be ignored:
        employeeCode: "HACK-999",
        department: "Executive",
        status: "inactive",
        contactId: null,
      },
    });
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()) as Record<string, unknown>;
    expect(edited.displayName).toBe("Alice W.");
    expect(edited.phone).toBe("+66 81 111 2222");
    expect(edited.bankName).toBe("KBANK");
    expect(edited.promptPayId).toBe("0811112222");
    // HR-managed fields remain intact
    expect(edited.employeeCode).toBe("EMP-001");
    expect(edited.department).toBe("Engineering");
    expect(edited.status).toBe("active");
    expect(edited.contactId).toBe(contactId);

    // Bob (no profile) gets 404 on GET /me
    const bobMe = await people.request("GET", "/me", {
      userId: bobId,
      permissions: ["ext.people:read:own"],
    });
    expect(bobMe.status).toBe(404);

    // provideServices: getProfileByUserId & listDirectReports
    const svc = people.getServices<PeopleModuleService>();
    const foundAlice = await svc.getProfileByUserId(aliceId);
    expect(foundAlice?.displayName).toBe("Alice W.");
    const reports = await svc.listDirectReports(managerId);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.userId).toBe(aliceId);

    // MCP tools
    const tools = people.getMcpTools();
    expect(tools.map((t) => t.name)).toEqual(["list_employees", "get_employee_profile"]);
    const listOut = await tools[0]!.execute(
      { department: "Engineering" },
      { gateway: {} as never, storage: people.storage },
    );
    expect(listOut.markdown).toContain("EMP-001");
    expect(listOut.markdown).toContain("Alice W.");
    const getOut = await tools[1]!.execute(
      { employeeCode: "EMP-001" },
      { gateway: {} as never, storage: people.storage },
    );
    expect(getOut.markdown).toContain("Alice W.");
  });

  test("GET and PUT /me return the identical PROFILE_NOT_FOUND 404 when the principal has no profile", async () => {
    const people = createModuleTestHarness(peopleModule, {
      permissions: ["*"],
    });
    const profilelessUserId = newUuidV7();
    const expected = {
      code: "PROFILE_NOT_FOUND",
      message: "No employee profile found for the current user.",
    };

    const getRes = await people.request("GET", "/me", {
      userId: profilelessUserId,
      permissions: ["ext.people:read:own"],
    });
    expect(getRes.status).toBe(404);
    expect(await getRes.json()).toEqual(expected);

    const putRes = await people.request("PUT", "/me", {
      userId: profilelessUserId,
      permissions: ["ext.people:write:own"],
      body: { displayName: "Should Not Persist" },
    });
    expect(putRes.status).toBe(404);
    expect(await putRes.json()).toEqual(expected);
  });

  test("ext.people auto-generates userId when omitted or blank and formats invalid UUID errors cleanly", async () => {
    const people = createModuleTestHarness(peopleModule, {
      permissions: ["ext.people:read:all", "ext.people:manage:all"],
    });

    // Omitting userId succeeds and generates a valid UUID
    const noUserRes = await people.request("POST", "/profiles", {
      body: {
        employeeCode: "EMP-100",
        displayName: "Bob Contractor",
        department: "Operations",
        status: "active",
      },
    });
    expect(noUserRes.status).toBe(201);
    const noUser = (await noUserRes.json()) as { userId: string; employeeCode: string };
    expect(noUser.userId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(noUser.employeeCode).toBe("EMP-100");

    // Blank string userId also auto-generates a valid UUID
    const blankUserRes = await people.request("POST", "/profiles", {
      body: {
        userId: "",
        employeeCode: "EMP-101",
        displayName: "Carol Intern",
        status: "active",
      },
    });
    expect(blankUserRes.status).toBe(201);
    const blankUser = (await blankUserRes.json()) as { userId: string };
    expect(blankUser.userId).not.toBe(noUser.userId);

    // Invalid non-UUID userId returns clean VALIDATION_ERROR
    const invalidRes = await people.request("POST", "/profiles", {
      body: {
        userId: "not-a-uuid",
        employeeCode: "EMP-102",
        displayName: "Dave Invalid",
      },
    });
    expect(invalidRes.status).toBe(400);
    const invalidBody = (await invalidRes.json()) as { code: string; message: string };
    expect(invalidBody.code).toBe("VALIDATION_ERROR");
    expect(invalidBody.message).toContain("userId: Expected UUID");
  });

  test("ext.reimbursements enforces :own isolation, receipt ownership, self-approval block, and idempotent draft staging", async () => {
    const aliceId = newUuidV7();
    const bobId = newUuidV7();
    const carolId = newUuidV7();
    const ownerId = newUuidV7();

    const people = createModuleTestHarness(peopleModule, {
      permissions: ["ext.people:manage:all"],
    });
    // Create Alice (no contactId -> triggers MISSING_CONTACT warning) and Bob
    await people.request("POST", "/profiles", {
      body: {
        userId: aliceId,
        employeeCode: "EMP-101",
        displayName: "Alice Claimant",
        department: "Sales",
        status: "active",
      },
    });
    await people.request("POST", "/profiles", {
      body: {
        userId: bobId,
        employeeCode: "EMP-102",
        displayName: "Bob Colleague",
        department: "Ops",
        status: "active",
      },
    });
    await people.request("POST", "/profiles", {
      body: {
        userId: carolId,
        employeeCode: "EMP-103",
        displayName: "Carol Accountant",
        department: "Finance",
        status: "active",
      },
    });

    const reimb = createModuleTestHarness(reimbursementsModule, {
      services: {
        "ext.people": people.getServices(),
      },
    });

    // 1. Alice uploads a receipt via POST /receipts
    const form = new FormData();
    form.append("file", new File(["receipt-bytes-alice"], "taxi.jpg", { type: "image/jpeg" }));
    const uploadRes = await reimb.request("POST", "/receipts", {
      userId: aliceId,
      permissions: ["ext.reimbursements:read:own", "ext.reimbursements:submit:own"],
      formData: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { sha256: string };
    expect(uploaded.sha256).toHaveLength(64);

    // 2. Alice submits a claim (even if she tries to pass another claimantUserId, server forces aliceId)
    const submitRes = await reimb.request("POST", "/my-claims", {
      userId: aliceId,
      permissions: ["ext.reimbursements:read:own", "ext.reimbursements:submit:own"],
      body: {
        claimantUserId: bobId,
        expenseDate: "2026-12-10",
        category: "Travel",
        currency: "THB",
        amountTx: "1250.5",
        description: "Taxi to client office",
        attachmentSha256: uploaded.sha256,
      },
    });
    expect(submitRes.status).toBe(201);
    const claim = (await submitRes.json()) as {
      id: string;
      claimantUserId: string;
      amountTx: string;
      status: string;
    };
    expect(claim.claimantUserId).toBe(aliceId);
    expect(claim.amountTx).toBe("1250.50");
    expect(claim.status).toBe("submitted");

    // 3. Bob cannot see Alice's claim in /my-claims or download Alice's receipt
    const bobClaims = await reimb.request("GET", "/my-claims", {
      userId: bobId,
      permissions: ["ext.reimbursements:read:own"],
    });
    expect(bobClaims.status).toBe(200);
    expect(((await bobClaims.json()) as { items: unknown[] }).items).toHaveLength(0);

    const bobReceipt = await reimb.request("GET", `/receipts/${uploaded.sha256}`, {
      userId: bobId,
      permissions: ["ext.reimbursements:read:own"],
    });
    expect(bobReceipt.status).toBe(403);

    // Alice CAN download her own receipt
    const aliceReceipt = await reimb.request("GET", `/receipts/${uploaded.sha256}`, {
      userId: aliceId,
      permissions: ["ext.reimbursements:read:own"],
    });
    expect(aliceReceipt.status).toBe(200);
    expect(await aliceReceipt.text()).toBe("receipt-bytes-alice");

    // 4. Self-approval is blocked for non-owner (even with ext.reimbursements:approve:all)
    const selfApprove = await reimb.request("POST", `/claims/${claim.id}/approve`, {
      userId: aliceId,
      permissions: ["ext.reimbursements:read:all", "ext.reimbursements:approve:all"],
    });
    expect(selfApprove.status).toBe(403);
    expect(((await selfApprove.json()) as { code: string }).code).toBe("SELF_APPROVAL_FORBIDDEN");

    // 5. Carol (accountant) approves Alice's claim -> stages expense_bill draft with MISSING_CONTACT warning
    const approveRes1 = await reimb.request("POST", `/claims/${claim.id}/approve`, {
      userId: carolId,
      permissions: ["ext.reimbursements:read:all", "ext.reimbursements:approve:all"],
    });
    expect(approveRes1.status).toBe(200);
    const approved1 = (await approveRes1.json()) as {
      status: string;
      draftId: string;
      draft: {
        id: string;
        kind: string;
        warnings: Array<{ code: string }>;
        payload: Record<string, unknown>;
      };
    };
    expect(approved1.status).toBe("drafted");
    expect(approved1.draft.kind).toBe("core.expense");
    expect(approved1.draft.warnings.map((w) => w.code)).toContain("MISSING_CONTACT");
    expect(approved1.draft.payload.totalAmount).toBe("1250.50");

    // Re-approving is idempotent (same draftId, no duplicate draft)
    const approveRes2 = await reimb.request("POST", `/claims/${claim.id}/approve`, {
      userId: carolId,
      permissions: ["ext.reimbursements:read:all", "ext.reimbursements:approve:all"],
    });
    expect(approveRes2.status).toBe(200);
    const approved2 = (await approveRes2.json()) as { draftId: string };
    expect(approved2.draftId).toBe(approved1.draftId);
    expect(reimb.stagedDrafts.size).toBe(1);

    // 6. Owner ("*") CAN self-approve their own claim if needed
    await people.request("POST", "/profiles", {
      body: {
        userId: ownerId,
        employeeCode: "EMP-000",
        displayName: "Founder Owner",
        status: "active",
      },
    });
    const ownerClaimRes = await reimb.request("POST", "/my-claims", {
      userId: ownerId,
      permissions: ["*"],
      body: {
        expenseDate: "2026-12-11",
        category: "Software",
        currency: "THB",
        amountTx: "300.00",
        description: "Domain renewal",
      },
    });
    const ownerClaim = (await ownerClaimRes.json()) as { id: string };
    const ownerApprove = await reimb.request("POST", `/claims/${ownerClaim.id}/approve`, {
      userId: ownerId,
      permissions: ["*"],
    });
    expect(ownerApprove.status).toBe(200);

    // 7. Reject workflow
    const bobClaimRes = await reimb.request("POST", "/my-claims", {
      userId: bobId,
      permissions: ["ext.reimbursements:submit:own"],
      body: {
        expenseDate: "2026-12-12",
        category: "Meals",
        currency: "THB",
        amountTx: "9999.00",
        description: "Unapproved banquet",
      },
    });
    const bobClaim = (await bobClaimRes.json()) as { id: string };
    const rejectRes = await reimb.request("POST", `/claims/${bobClaim.id}/reject`, {
      userId: carolId,
      permissions: ["ext.reimbursements:approve:all"],
      body: { reason: "Exceeds meal policy" },
    });
    expect(rejectRes.status).toBe(200);
    const rejected = (await rejectRes.json()) as { status: string; rejectionReason: string };
    expect(rejected.status).toBe("rejected");
    expect(rejected.rejectionReason).toBe("Exceeds meal policy");

    // 8. Decimal.js summary aggregation (no float drift)
    const mySummaryRes = await reimb.request("GET", "/my-summary", {
      userId: aliceId,
      permissions: ["ext.reimbursements:read:own"],
    });
    expect(mySummaryRes.status).toBe(200);
    expect(await mySummaryRes.json()).toEqual({
      totalClaims: 1,
      pendingCount: 0,
      totalAmount: "1250.50",
      primaryCurrency: "THB",
    });
  });
});

describe("shared reimbursement-claim fetch-or-404 guard (loadClaimOrNotFound)", () => {
  test("returns 404 CLAIM_NOT_FOUND on /claims/:id approve and reject when the claim does not exist", async () => {
    const harness = createModuleTestHarness(reimbursementsModule, {
      permissions: ["ext.reimbursements:approve:all"],
    });
    const missingClaimId = newUuidV7();
    const probes: ReadonlyArray<{ method: "POST"; path: string; body?: unknown }> = [
      { method: "POST", path: `/claims/${missingClaimId}/approve` },
      { method: "POST", path: `/claims/${missingClaimId}/reject`, body: {} },
    ];

    const failures: string[] = [];
    for (const probe of probes) {
      const res = await harness.request(probe.method, probe.path, { body: probe.body });
      const body = await res.json();
      const expected = { code: "CLAIM_NOT_FOUND", message: "Reimbursement claim not found." };
      if (res.status !== 404 || JSON.stringify(body) !== JSON.stringify(expected)) {
        failures.push(`${probe.method} ${probe.path} -> ${res.status} ${JSON.stringify(body)}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
