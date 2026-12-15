import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Module: ext.people (My Profile & People Directory)", () => {
  test("employee loads and saves My Profile via #tier1-form-my-profile-form-submit", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const empCtx = await browser.newContext({ storageState: session.employeeStorageStatePath });
    const page = await empCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/modules/ext.people/my-profile", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: /My Profile/i })).toBeVisible();
    await expect(page.locator("#tier1-form-my-profile-form-displayName")).toHaveValue(
      "Ms. Alice Somchai",
    );

    const phoneInput = page.locator("#tier1-form-my-profile-form-phone");
    await expect(phoneInput).toBeVisible();
    await phoneInput.fill("+66 89 123 4567");

    const [putRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/v1/m/ext.people/me") && res.request().method() === "PUT",
      ),
      page.getByTestId("tier1-form-my-profile-form-submit").click(),
    ]);
    expect(putRes.ok()).toBe(true);
    await expect(phoneInput).toHaveValue("+66 89 123 4567");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await empCtx.close();
  });

  test("owner creates an employee in People Directory without entering a raw UUID", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ownerCtx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ownerCtx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/modules/ext.people/directory", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: /People Directory/i })).toBeVisible();

    const [usersRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/m/ext.people/users") && res.request().method() === "GET",
      ),
      page.getByTestId("tier1-table-people-table-create-btn").click(),
    ]);
    expect(usersRes.ok()).toBe(true);

    const userSelect = page.locator("#tier1-userId");
    await expect(userSelect).toBeVisible();
    await expect(userSelect).toHaveValue("");

    const uniqueSuffix = Date.now().toString().slice(-5);
    const employeeCode = `EMP-${uniqueSuffix}`;
    const displayName = `Somchai Contractor ${uniqueSuffix}`;

    await page.locator("#tier1-employeeCode").fill(employeeCode);
    await page.locator("#tier1-displayName").fill(displayName);
    await page.locator("#tier1-department").fill("Operations");
    await page.locator("#tier1-jobTitle").fill("Operations Analyst");

    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/m/ext.people/profiles") && res.request().method() === "POST",
      ),
      page.getByTestId("tier1-create-submit-btn").click(),
    ]);
    expect(createRes.status()).toBe(201);

    await expect(page.getByText(employeeCode).first()).toBeVisible();
    await expect(page.getByText(displayName).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ownerCtx.close();
  });
});
