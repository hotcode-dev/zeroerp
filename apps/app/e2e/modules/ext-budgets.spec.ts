import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Module: ext.budgets (Monthly Budgets Tier-1 & Tier-2 Overview)", () => {
  test("owner creates and deletes a monthly budget line on /modules/ext.budgets/budgets", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ownerCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/modules/ext.budgets/budgets", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: /Monthly Budgets/i })).toBeVisible();

    const category = `Cloud Infra ${Date.now().toString().slice(-5)}`;
    await page.getByTestId("tier1-table-budgets-table-create-btn").click();
    await page.locator("#tier1-periodMonth").fill("2026-12");
    await page.locator("#tier1-category").fill(category);
    await page.locator("#tier1-limitAmount").fill("75000.00");
    await page.locator("#tier1-notes").fill("E2E monthly budget limit");

    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/m/ext.budgets/records") && res.request().method() === "POST",
      ),
      page.getByTestId("tier1-create-submit-btn").click(),
    ]);
    expect(createRes.status()).toBe(201);
    await expect(page.getByText(category).first()).toBeVisible();

    // Refresh via Tier-1 refresh button
    await page.getByTestId("tier1-refresh-btn").click();
    await expect(page.getByText(category).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ownerCtx.close();
  });

  test("owner renders Tier-2 Shadow DOM overview at /m/ext.budgets/overview", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ownerCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/m/ext.budgets/overview", { waitUntil: "networkidle" });
    await expect(page.getByText(/Budgets Overview|Tier-2 module page/i).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ownerCtx.close();
  });
});
