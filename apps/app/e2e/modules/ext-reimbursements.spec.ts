import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Module: ext.reimbursements (My Claims & Approval Queue)", () => {
  test("employee submits a reimbursement claim and owner sees it in Approval Queue", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const empCtx = await browser.newContext({ storageState: session.employeeStorageStatePath });
    const page = await empCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    const description = `Airport taxi for client meeting ${Date.now().toString().slice(-5)}`;
    await page.goto("/modules/ext.reimbursements/my-claims", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: /My Reimbursements/i })).toBeVisible();

    await page.getByTestId("tier1-table-my-claims-table-create-btn").click();
    await page.locator("#tier1-expenseDate").fill("2026-12-10");
    await page.locator("#tier1-amountTx").fill("350.00");
    await page.locator("#tier1-description").fill(description);
    await page.getByTestId("tier1-create-submit-btn").click();
    await expect(page.getByText(description).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await empCtx.close();

    // Owner views approval queue
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const ownerPage = await ownerCtx.newPage();
    const ownerErrors = attachErrorCollectors(ownerPage);

    await ownerPage.goto("/modules/ext.reimbursements/queue", { waitUntil: "networkidle" });
    await expect(ownerPage.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(ownerPage.getByText(description).first()).toBeVisible();
    await expect(
      ownerPage.getByTestId("tier1-row-action-reimbursements-queue-table-approve").first(),
    ).toBeVisible();

    expect(ownerErrors.consoleErrors).toEqual([]);
    expect(ownerErrors.pageErrors).toEqual([]);
    await ownerCtx.close();
  });
});
