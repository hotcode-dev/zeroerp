import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "./helpers/e2e-context.ts";

test.describe("Phase 2D Employee Portal, ext.people & ext.reimbursements", () => {
  test("employee lands on /portal, edits My Profile, submits a reimbursement claim, and owner sees approval queue", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const empCtx = await browser.newContext({ storageState: session.employeeStorageStatePath });
    const page = await empCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    // 1. Portal isolation: visiting /portal works cleanly
    await page.goto("/portal");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // 2. ext.people My Profile loads & saves
    await page.goto("/modules/ext.people/my-profile", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: /My Profile/i })).toBeVisible();
    await expect(page.locator("#tier1-form-my-profile-form-displayName")).toHaveValue(
      "Ms. Alice Somchai",
    );
    const phoneInput = page.locator("#tier1-form-my-profile-form-phone");
    await expect(phoneInput).toBeVisible();
    await phoneInput.fill("+66 89 123 4567");
    const [putRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/v1/m/ext.people/me") && res.request().method() === "PUT",
      ),
      page.getByRole("button", { name: /Save Profile/i }).click(),
    ]);
    expect(putRes.ok()).toBe(true);
    await expect(phoneInput).toHaveValue("+66 89 123 4567");

    // 3. ext.reimbursements My Reimbursements renders and opens New Claim dialog
    await page.goto("/modules/ext.reimbursements/my-claims");
    await expect(page.getByRole("heading", { name: /My Reimbursements/i })).toBeVisible();
    await page.getByRole("button", { name: /New Claim/i }).click();
    await page.locator("#tier1-expenseDate").fill("2026-12-10");
    await page.locator("#tier1-amountTx").fill("350.00");
    await page.locator("#tier1-description").fill("Airport taxi for client meeting");
    await page.getByRole("button", { name: /^Create$/i }).click();
    await expect(page.getByText("Airport taxi for client meeting").first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await empCtx.close();

    // 4. Owner views approval queue
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const ownerPage = await ownerCtx.newPage();
    const ownerErrors = attachErrorCollectors(ownerPage);

    await ownerPage.goto("/modules/ext.reimbursements/queue");
    await expect(ownerPage.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(ownerPage.getByText("Airport taxi for client meeting").first()).toBeVisible();

    expect(ownerErrors.consoleErrors).toEqual([]);
    expect(ownerErrors.pageErrors).toEqual([]);
    await ownerCtx.close();
  });
});
