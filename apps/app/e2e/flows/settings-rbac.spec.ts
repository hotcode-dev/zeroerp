import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Settings, RBAC, SSO & Modules", () => {
  test("owner navigates Settings tabs: Entities, Team & Roles, SSO, Modules, and Chat Pairing", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/settings", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Team & Roles tab
    await page.getByTestId("settings-tab-team").click();
    await expect(page.getByTestId("team-generate-invite-btn")).toBeVisible();
    await expect(page.getByTestId("roles-new-btn")).toBeVisible();

    // Security / SSO tab
    await page.getByTestId("settings-tab-sso").click();
    await expect(page.getByTestId("sso-select-provider-auth.oidc")).toBeVisible();
    await expect(page.getByTestId("sso-save-provider-btn")).toBeVisible();

    // Modules tab — verify all 4 optional feature modules are listed
    await page.getByTestId("settings-tab-modules").click();
    await expect(page.getByTestId("settings-module-toggle-ext.budgets")).toBeVisible();
    await expect(page.getByTestId("settings-module-toggle-ext.people")).toBeVisible();
    await expect(page.getByTestId("settings-module-toggle-ext.reimbursements")).toBeVisible();
    await expect(page.getByTestId("settings-module-toggle-ext.payroll")).toBeVisible();

    // Chat Pairing tab
    await page.getByTestId("settings-tab-pairing").click();
    await expect(page.getByTestId("settings-generate-pairing-btn")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
