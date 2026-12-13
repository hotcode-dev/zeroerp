import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "./helpers/e2e-context.ts";

test.describe("Phase 2E OIDC SSO & ext.payroll end-to-end", () => {
  test("employee signs in via mock OIDC SSO and lands on /portal", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto(`/login?orgSlug=${encodeURIComponent(session.orgSlug)}`);
    const ssoBtn = page.getByRole("button", { name: /Acme OIDC SSO/i });
    await expect(ssoBtn).toBeVisible();
    await ssoBtn.click();

    // Completes mock OIDC redirect round-trip -> lands in authenticated app (/portal for employee)
    await page.waitForURL((url) => url.pathname.startsWith("/portal") || url.pathname === "/", {
      timeout: 15_000,
    });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });

  test("owner runs 2026-12 Thai payroll, stages core.journal, and employee views My Payslips", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ownerCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/modules/ext.payroll/runs");
    await expect(page.getByRole("heading", { name: /Payroll Runs/i })).toBeVisible();

    // Create 2026-12 payroll run via UI if not already present (supports retries)
    const existingRow = page.getByRole("cell", { name: "2026-12", exact: true });
    if ((await existingRow.count()) === 0) {
      await page.getByRole("button", { name: /New Payroll Run/i }).click();
      await page.locator("#tier1-periodMonth").fill("2026-12");
      await page.locator("#tier1-payDate").fill("2026-12-30");
      await page.getByRole("button", { name: /^Create$/i }).click();
      await expect(page.getByRole("cell", { name: "2026-12", exact: true })).toBeVisible();
    }

    // Calculate run
    const calcBtn = page.getByRole("button", { name: /^Calculate$/i });
    if (await calcBtn.isVisible()) {
      await calcBtn.click();
      await expect(page.getByText(/43033\.33/).first()).toBeVisible();
      await expect(page.getByText(/1216\.67/).first()).toBeVisible();
    }

    // Approve & Stage Journal (accept window.confirm dialog)
    const approveBtn = page.getByRole("button", { name: /Approve & Stage Journal/i });
    if (await approveBtn.isVisible()) {
      page.once("dialog", (dialog) => dialog.accept());
      await approveBtn.click();
      await expect(page.getByRole("button", { name: /Export PND\.1/i })).toBeVisible();
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ownerCtx.close();

    // Employee opens /modules/ext.payroll/my-payslips and sees her 2026-12 payslip
    const empCtx = await browser.newContext({ storageState: session.employeeStorageStatePath });
    const empPage = await empCtx.newPage();
    const empErrors = attachErrorCollectors(empPage);

    await empPage.goto("/modules/ext.payroll/my-payslips");
    await expect(empPage.getByRole("heading", { name: /My Payslips/i })).toBeVisible();
    await expect(empPage.getByRole("cell", { name: "2026-12", exact: true })).toBeVisible();
    await expect(empPage.getByText(/43033\.33/).first()).toBeVisible();
    await expect(empPage.getByRole("button", { name: /Download PDF/i })).toBeVisible();

    expect(empErrors.consoleErrors).toEqual([]);
    expect(empErrors.pageErrors).toEqual([]);
    await empCtx.close();
  });
});
