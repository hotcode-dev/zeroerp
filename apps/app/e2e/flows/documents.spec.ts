import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Documents (Invoicing & Expenses)", () => {
  test("owner opens Documents, filters statuses, and opens New Document dialog", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/documents", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.getByTestId("documents-filter-posted").click();
    await page.getByTestId("documents-filter-all").click();

    await page.getByTestId("documents-new-btn").click();
    await expect(page.getByTestId("new-doc-type-invoice")).toBeVisible();
    await page.getByTestId("new-doc-type-invoice").click();
    await page.getByTestId("new-doc-type-expense").click();
    await page.getByTestId("new-doc-cancel-btn").click();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
