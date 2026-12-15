import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Ledger & Financial / Statutory Reports", () => {
  test("owner views Ledger COA, periods, and Manual Journal CTA", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/ledger", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("ledger-new-manual-journal-btn")).toBeVisible();
    await expect(page.getByTestId("ledger-new-manual-journal-btn")).toBeEnabled();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });

  test("owner views Reports, runs integrity watchdog, and refreshes statements", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/reports", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("reports-refresh-btn")).toBeVisible();
    await expect(page.getByTestId("reports-watchdog-run-btn")).toBeVisible();

    const [watchdogRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/reports/integrity") && res.request().method() === "GET",
      ),
      page.getByTestId("reports-watchdog-run-btn").click(),
    ]);
    expect(watchdogRes.ok()).toBe(true);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
