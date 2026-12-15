import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Module: ext.payroll (Payroll Runs, Compensation & My Payslips)", () => {
  test("owner runs 2026-12 Thai payroll, stages core.journal, and employee views My Payslips", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ownerCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/modules/ext.payroll/runs", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: /Payroll Runs/i })).toBeVisible();

    // Create 2026-12 payroll run via UI if not already present (supports retries)
    const existingRow = page.getByRole("cell", { name: "2026-12", exact: true });
    if ((await existingRow.count()) === 0) {
      await page.getByTestId("tier1-table-payroll-runs-table-create-btn").click();
      await page.locator("#tier1-periodMonth").fill("2026-12");
      await page.locator("#tier1-payDate").fill("2026-12-30");
      await page.getByTestId("tier1-create-submit-btn").click();
      await expect(page.getByRole("cell", { name: "2026-12", exact: true })).toBeVisible();
    }

    // Calculate run
    const calcBtn = page.getByTestId("tier1-row-action-payroll-runs-table-calculate").first();
    if (await calcBtn.isVisible()) {
      await calcBtn.click();
      await expect(page.getByText(/43033\.33/).first()).toBeVisible();
      await expect(page.getByText(/1216\.67/).first()).toBeVisible();
    }

    // Approve & Stage Journal (accept window.confirm dialog)
    const approveBtn = page.getByTestId("tier1-row-action-payroll-runs-table-approve").first();
    if (await approveBtn.isVisible()) {
      page.once("dialog", (dialog) => dialog.accept());
      await approveBtn.click();
      await expect(
        page.getByTestId("tier1-row-action-payroll-runs-table-export-pnd1").first(),
      ).toBeVisible();
    }

    // Also verify Compensation screen loads cleanly
    await page.goto("/modules/ext.payroll/compensation", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("tier1-table-compensation-table-create-btn")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ownerCtx.close();

    // Employee opens /modules/ext.payroll/my-payslips and sees her 2026-12 payslip
    const empCtx = await browser.newContext({ storageState: session.employeeStorageStatePath });
    const empPage = await empCtx.newPage();
    const empErrors = attachErrorCollectors(empPage);

    await empPage.goto("/modules/ext.payroll/my-payslips", { waitUntil: "networkidle" });
    await expect(empPage.getByRole("heading", { name: /My Payslips/i })).toBeVisible();
    await expect(empPage.getByRole("cell", { name: "2026-12", exact: true })).toBeVisible();
    await expect(empPage.getByText(/43033\.33/).first()).toBeVisible();
    await expect(
      empPage.getByTestId("tier1-row-action-my-payslips-table-download-pdf").first(),
    ).toBeVisible();

    expect(empErrors.consoleErrors).toEqual([]);
    expect(empErrors.pageErrors).toEqual([]);
    await empCtx.close();
  });
});
