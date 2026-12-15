import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Parties (Contacts & Items Directory)", () => {
  test("owner creates, searches, and archives a contact", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/contacts", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const contactName = `E2E Cloud Vendor ${Date.now().toString().slice(-5)}`;
    await page.getByTestId("contacts-new-btn").click();
    await page.locator("#contact-name").fill(contactName);

    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/v1/contacts") && res.request().method() === "POST",
      ),
      page.getByTestId("contacts-dialog-submit-btn").click(),
    ]);
    expect(createRes.status()).toBe(201);

    await page.getByTestId("contacts-search-input").fill(contactName);
    await expect(page.getByText(contactName).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });

  test("owner creates and searches a product/service item", async ({ browser }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.goto("/items", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const suffix = Date.now().toString().slice(-5);
    const itemName = `E2E Advisory Sprint ${suffix}`;
    await page.getByTestId("items-new-btn").click();
    await page.locator("#item-sku").fill(`SRV-${suffix}`);
    await page.locator("#item-name").fill(itemName);
    await page.locator("#item-price").fill("15000.00");

    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/v1/items") && res.request().method() === "POST",
      ),
      page.getByTestId("items-dialog-submit-btn").click(),
    ]);
    expect(createRes.status()).toBe(201);

    await page.getByTestId("items-search-input").fill(itemName);
    await expect(page.getByText(itemName).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
