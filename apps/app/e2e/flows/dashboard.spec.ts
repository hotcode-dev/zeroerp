import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Dashboard (Close Cockpit)", () => {
  test("owner loads Close Cockpit, switches perspective, and refreshes summary", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("cockpit-refresh-btn")).toBeVisible();

    const [refreshRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/dashboard/summary") && res.request().method() === "GET",
      ),
      page.getByTestId("cockpit-refresh-btn").click(),
    ]);
    expect(refreshRes.ok()).toBe(true);

    // Switch Founder -> CPA -> Founder view
    await page.getByTestId("header-view-cpa").click();
    await page.getByTestId("header-view-founder").click();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
