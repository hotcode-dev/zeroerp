import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "./helpers/e2e-context.ts";

const ENABLE_SCREENSHOT_BASELINES = process.env.E2E_VISUAL_BASELINES === "true";

test.describe("Phase 2E Accessibility (WCAG 2.1 AA) & Visual Regression", () => {
  test("public /login page has zero critical/serious axe violations and zero console errors", async ({
    page,
  }) => {
    const session = loadE2ESession();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto(`/login?orgSlug=${encodeURIComponent(session.orgSlug)}`);
    await expect(page.getByRole("button", { name: /Acme OIDC SSO/i })).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();

    const blocking = results.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);

    if (ENABLE_SCREENSHOT_BASELINES) {
      await expect(page).toHaveScreenshot("login.png", { animations: "disabled" });
    }
  });

  test("authenticated ERP & Employee Portal pages have zero critical/serious axe violations", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ownerCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    const ownerRoutes = [
      { path: "/settings", name: "settings" },
      { path: "/modules/ext.payroll/runs", name: "payroll-runs" },
    ];

    for (const route of ownerRoutes) {
      await page.goto(route.path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();

      const blocking = results.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious",
      );
      expect(blocking, `Route ${route.path}:\n${JSON.stringify(blocking, null, 2)}`).toEqual([]);

      if (ENABLE_SCREENSHOT_BASELINES) {
        await expect(page).toHaveScreenshot(`${route.name}.png`, { animations: "disabled" });
      }
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ownerCtx.close();

    const empCtx = await browser.newContext({ storageState: session.employeeStorageStatePath });
    const empPage = await empCtx.newPage();
    const empErrors = attachErrorCollectors(empPage);

    const empRoutes = [
      { path: "/portal", name: "portal" },
      { path: "/modules/ext.payroll/my-payslips", name: "my-payslips" },
    ];

    for (const route of empRoutes) {
      await empPage.goto(route.path);
      await expect(empPage.getByRole("heading", { level: 1 })).toBeVisible();

      const results = await new AxeBuilder({ page: empPage })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();

      const blocking = results.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious",
      );
      expect(blocking, `Route ${route.path}:\n${JSON.stringify(blocking, null, 2)}`).toEqual([]);

      if (ENABLE_SCREENSHOT_BASELINES) {
        await expect(empPage).toHaveScreenshot(`${route.name}.png`, { animations: "disabled" });
      }
    }

    expect(empErrors.consoleErrors).toEqual([]);
    expect(empErrors.pageErrors).toEqual([]);
    await empCtx.close();
  });
});
