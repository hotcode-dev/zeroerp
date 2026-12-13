import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "./helpers/e2e-context.ts";

test.describe("Phase 2D/2E RBAC, Invites & Settings", () => {
  test("owner views Settings, Team & Roles, SSO settings, and creates/accepts an invite", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ownerCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Verify Security / SSO settings section is reachable
    await expect(page.getByText(/SSO|Single Sign-On/i).first()).toBeVisible();

    // Create an invite via authenticated API from the owner context & verify /invite/[token] UI
    const inviteEmail = `invited-${Date.now()}@e2e.acme.test`;
    const rolesRes = await page.request.get("/api/v1/roles", {
      headers: { "x-zeroerp-entity-id": session.entityId },
    });
    expect(rolesRes.ok()).toBe(true);
    const rolesJson = (await rolesRes.json()) as {
      items?: Array<{ id: string; slug: string }>;
      roles?: Array<{ id: string; slug: string }>;
    };
    const roleList = rolesJson.items ?? rolesJson.roles ?? [];
    const empRole = roleList.find((r) => r.slug === "employee") ?? roleList[0]!;

    const createInviteRes = await page.request.post("/api/v1/users/invites", {
      headers: {
        "x-zeroerp-csrf": "1",
        "x-zeroerp-entity-id": session.entityId,
        "content-type": "application/json",
      },
      data: {
        email: inviteEmail,
        displayName: "Invited User",
        roleAssignments: [{ roleId: empRole.id, entityId: session.entityId }],
      },
    });
    expect(createInviteRes.status()).toBe(201);
    const inviteBody = (await createInviteRes.json()) as {
      token: string;
      deliveryStatus: string;
    };
    expect(inviteBody.token).toBeTruthy();
    expect(["skipped", "sent", "failed"]).toContain(inviteBody.deliveryStatus);

    await ownerCtx.close();

    // Open /invite/<token> in an unauthenticated context and accept with password
    const anonCtx = await browser.newContext();
    const invitePage = await anonCtx.newPage();
    const anonErrors = attachErrorCollectors(invitePage);

    await invitePage.goto(`/invite/${inviteBody.token}`);
    await expect(invitePage.getByText(inviteEmail)).toBeVisible();
    await invitePage.locator("#invite-password").fill("NewInvitedPass123!");
    const confirmInput = invitePage.getByLabel("Confirm Password");
    if (await confirmInput.isVisible()) {
      await confirmInput.fill("NewInvitedPass123!");
    }
    await invitePage.locator('button[type="submit"]').click();

    await invitePage.waitForURL((url) => !url.pathname.startsWith("/invite/"), { timeout: 15_000 });
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(anonErrors.consoleErrors).toEqual([]);
    expect(anonErrors.pageErrors).toEqual([]);
    await anonCtx.close();
  });
});
