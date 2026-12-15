import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Employee Portal & Surface Isolation", () => {
  test("employee lands on /portal, sees self-service cards, and is redirected from ERP routes", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const empCtx = await browser.newContext({ storageState: session.employeeStorageStatePath });
    const page = await empCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/portal", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("portal-card-ext.people-my-profile")).toBeVisible();
    await expect(page.getByTestId("portal-card-ext.reimbursements-my-claims")).toBeVisible();
    await expect(page.getByTestId("portal-card-ext.payroll-my-payslips")).toBeVisible();

    // Portal isolation: visiting ERP-only /settings redirects employee back to /portal
    await page.goto("/settings");
    await page.waitForURL((url) => url.pathname === "/portal", { timeout: 10_000 });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await empCtx.close();
  });
});
