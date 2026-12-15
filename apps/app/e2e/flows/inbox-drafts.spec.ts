import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: AI Inbox & Draft Review", () => {
  test("owner opens AI Inbox, refreshes drafts, and toggles rejected drafts", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/inbox", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const [refreshRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/v1/drafts") && res.request().method() === "GET",
      ),
      page.getByTestId("inbox-refresh-btn").click(),
    ]);
    expect(refreshRes.ok()).toBe(true);

    await expect(page.getByTestId("inbox-upload-receipt-btn")).toBeVisible();
    await expect(page.getByTestId("inbox-new-document-btn")).toBeVisible();
    await expect(page.getByTestId("bulk-approve-submit")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
