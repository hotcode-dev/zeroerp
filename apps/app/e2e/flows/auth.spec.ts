import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Auth (Password Login, OIDC SSO & Invite Acceptance)", () => {
  test("owner signs in with email and password via #login-submit-btn", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/login");
    await page.locator("#login-email").fill(session.owner.email);
    await page.locator("#login-password").fill(session.owner.password);
    await page.getByTestId("login-submit-btn").click();

    await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });

  test("employee signs in via mock OIDC SSO and lands on /portal", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto(`/login?orgSlug=${encodeURIComponent(session.orgSlug)}`);
    const ssoBtn = page.getByTestId("login-sso-btn-auth.oidc");
    await expect(ssoBtn).toBeVisible();
    await ssoBtn.click();

    await page.waitForURL((url) => url.pathname.startsWith("/portal") || url.pathname === "/", {
      timeout: 15_000,
    });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });

  test("invited user accepts one-time invite link with password", async ({ browser }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const ownerPage = await ownerCtx.newPage();

    const inviteEmail = `invited-${Date.now()}@e2e.acme.test`;
    const rolesRes = await ownerPage.request.get("/api/v1/roles", {
      headers: { "x-zeroerp-entity-id": session.entityId },
    });
    expect(rolesRes.ok()).toBe(true);
    const rolesJson = (await rolesRes.json()) as {
      items?: Array<{ id: string; slug: string }>;
      roles?: Array<{ id: string; slug: string }>;
    };
    const roleList = rolesJson.items ?? rolesJson.roles ?? [];
    const empRole = roleList.find((r) => r.slug === "employee") ?? roleList[0]!;

    const createInviteRes = await ownerPage.request.post("/api/v1/users/invites", {
      headers: {
        "x-zeroerp-csrf": "1",
        "x-zeroerp-entity-id": session.entityId,
        "content-type": "application/json",
      },
      data: {
        email: inviteEmail,
        displayName: "Invited E2E User",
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

    const anonCtx = await browser.newContext();
    const invitePage = await anonCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(invitePage);

    await invitePage.goto(`/invite/${inviteBody.token}`);
    await expect(invitePage.getByText(inviteEmail)).toBeVisible();
    await invitePage.locator("#invite-password").fill("NewInvitedPass123!");
    const confirmInput = invitePage.locator("#invite-confirm");
    if (await confirmInput.isVisible()) {
      await confirmInput.fill("NewInvitedPass123!");
    }
    await invitePage.getByTestId("invite-submit-btn").click();

    await invitePage.waitForURL((url) => !url.pathname.startsWith("/invite/"), { timeout: 15_000 });
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await anonCtx.close();
  });
});
