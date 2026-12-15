import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Settlements & Bank Reconciliation", () => {
  test("owner loads Settlements and opens Record Settlement dialog", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/settlements", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("settlements-record-btn")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });

  test("owner loads Bank Reconciliation and sees Add Bank Account CTA", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/reconciliation", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("recon-add-bank-btn")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
