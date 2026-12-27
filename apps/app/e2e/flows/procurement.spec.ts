import { expect, test } from "@playwright/test";
import { attachErrorCollectors, loadE2ESession } from "../helpers/e2e-context.ts";

test.describe("Flow: Procurement (PR -> RFQ -> PO -> GRN -> 3-Way Match) & Change Password UI", () => {
  test("renders all procurement pages, settings tab, and Change Password dialog cleanly", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    for (const path of [
      "/procurement",
      "/procurement/requisitions",
      "/procurement/rfqs",
      "/procurement/purchase-orders",
      "/procurement/receipts",
      "/procurement/catalog",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }

    // Verify Settings -> Procurement tab renders
    await page.goto("/settings");
    await page.getByTestId("settings-tab-procurement").click();
    await expect(page.getByText("Matching Tolerances & Spend Controls")).toBeVisible();
    await expect(page.getByText("Tiered Approval Brackets")).toBeVisible();

    // Verify Change Password modal opens from sidebar user menu and validates mismatch
    await page.getByTestId("nav-user-menu-btn").click();
    await page.getByTestId("nav-change-password-btn").click();
    await expect(page.locator("#cp-current")).toBeVisible();
    await page.locator("#cp-current").fill("CurrentPass#1234");
    await page.locator("#cp-new").fill("NewPassword#12345");
    await page.locator("#cp-confirm").fill("DifferentPassword#12345");
    await page.getByTestId("change-password-submit-btn").click();
    await expect(page.getByText(/do not match/i)).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });

  test("end-to-end PO -> GRN -> Matched Bill Draft renders 3-way match panel on /drafts/[id]", async ({
    browser,
  }) => {
    const session = loadE2ESession();
    const ctx = await browser.newContext({ storageState: session.storageStatePath });
    const page = await ctx.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    const headers = {
      "x-zeroerp-csrf": "1",
      "x-zeroerp-entity-id": session.entityId,
      "content-type": "application/json",
    };

    // 1. Create vendor
    const vendorRes = await page.request.post("/api/v1/contacts", {
      headers,
      data: {
        contactType: "vendor",
        legalType: "corporate",
        name: `E2E Procurement Vendor ${Date.now()}`,
        paymentTermsDays: 30,
      },
    });
    expect(vendorRes.status()).toBe(201);
    const { id: vendorId } = (await vendorRes.json()) as { id: string };

    // 2. Create PO
    const poRes = await page.request.post("/api/v1/procurement/purchase-orders", {
      headers,
      data: {
        vendorId,
        orderDate: "2026-12-27",
        currency: "THB",
        lines: [
          {
            description: "E2E Server Rack",
            matchMode: "three_way",
            qtyOrdered: "2",
            unitPriceTx: "15000.00",
          },
        ],
      },
    });
    expect(poRes.status()).toBe(201);
    const { id: poId, poNumber } = (await poRes.json()) as { id: string; poNumber: string };

    // 3. Approve PO (solo-owner fallback or admin)
    const approveRes = await page.request.post(
      `/api/v1/procurement/purchase-orders/${poId}/approve`,
      {
        headers,
      },
    );
    expect(approveRes.ok()).toBe(true);

    // 4. Fetch PO line ID & record GRN
    const detailRes = await page.request.get(`/api/v1/procurement/purchase-orders/${poId}`, {
      headers: { "x-zeroerp-entity-id": session.entityId },
    });
    const detail = (await detailRes.json()) as { lines: Array<{ id: string }> };
    const poLineId = detail.lines[0]!.id;

    const grnRes = await page.request.post("/api/v1/procurement/receipts", {
      headers,
      data: {
        purchaseOrderId: poId,
        receiptType: "receipt",
        receiptDate: "2026-12-27",
        lines: [{ poLineId, qtyReceived: "2" }],
      },
    });
    expect(grnRes.status()).toBe(201);

    // 5. Generate matched Vendor Bill draft from PO and open /drafts/[draftId]
    const billDraftRes = await page.request.post(
      `/api/v1/procurement/purchase-orders/${poId}/create-bill-draft`,
      {
        headers,
        data: { billDate: "2026-12-27" },
      },
    );
    expect(billDraftRes.status()).toBe(201);
    const { draftId } = (await billDraftRes.json()) as { draftId: string };

    await page.goto(`/drafts/${draftId}`);
    await expect(page.getByText("Procurement PO / GRN Match")).toBeVisible();
    await expect(page.getByText(poNumber)).toBeVisible();
    await expect(page.getByTestId("draft-link-po-toggle")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
