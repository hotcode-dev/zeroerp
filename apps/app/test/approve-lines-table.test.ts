import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "$app/state";
import ApprovePage from "../src/routes/approve/[id]/+page.svelte";

const { apiFetchMock, toastSuccessMock, toastErrorMock, toastInfoMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastInfoMock: vi.fn(),
}));

vi.mock("#lib/api/client.ts", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  apiDownload: vi.fn(() => Promise.resolve("doc.pdf")),
}));

vi.mock("svelte-sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    info: (...args: unknown[]) => toastInfoMock(...args),
  },
}));

// One line carrying BOTH qty fields with different values: whichever branch
// renders it must read only its own parameterized field (regression guard for
// the shared linesTable snippet's qtyField prop).
const LINE = {
  id: "line-1",
  line_no: 1,
  description: "Widget",
  quantity: "3",
  qty_ordered: "7",
  unit_price_tx: "10.50",
  line_amount_tx: "31.50",
};

function approvalResponse(
  targetKind: "quotation" | "purchase_order",
  lines: Array<Record<string, unknown>>,
) {
  return {
    challenge: {
      id: "ch-1",
      entityId: "", // skip workspace.selectEntity side effect
      entityLegalName: null,
      entityCurrency: null,
      targetKind,
      targetId: "doc-1",
      action: targetKind === "quotation" ? "send_quotation" : "approve_po",
      status: "pending" as const,
      contentSha256: "a".repeat(64),
      expectedVersion: null,
      hashMatches: true,
      canConfirm: true,
      summary: {},
      requestedNote: null,
      initiatedByActor: "agent",
      initiatedByApiKeyId: null,
      approvedByUserId: null,
      approvedByName: null,
      decisionNote: null,
      result: null,
      expiresAt: "2026-12-30T00:00:00.000Z",
      decidedAt: null,
      createdAt: "2026-12-30T00:00:00.000Z",
    },
    target: {
      header:
        targetKind === "quotation"
          ? {
              customer_name: "Acme",
              issue_date: "2026-12-01",
              valid_until: "2026-12-31",
              currency: "USD",
              grand_total_tx: "31.50",
            }
          : {
              vendor_name: "Acme",
              order_date: "2026-12-01",
              currency: "USD",
              grand_total_tx: "31.50",
            },
      lines,
    },
    targetError: null,
  };
}

function rowFor(el: HTMLElement): HTMLTableRowElement {
  const row = el.closest("tr");
  expect(row).not.toBeNull();
  return row as HTMLTableRowElement;
}

describe("approve/[id] document-lines table (shared linesTable snippet)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (page as unknown as { params: Record<string, string> }).params = { id: "ch-1" };
  });

  afterEach(() => {
    cleanup();
  });

  it("quotation preview reads Qty from `quantity`, ignoring `qty_ordered`", async () => {
    apiFetchMock.mockResolvedValue(approvalResponse("quotation", [LINE]));

    render(ApprovePage);

    const row = rowFor(await screen.findByText("Widget"));
    expect(row.textContent).toContain("3.00"); // quantity
    expect(row.textContent).not.toContain("7.00"); // qty_ordered must not leak in
    expect(row.textContent).toContain("10.50"); // unit price
    expect(row.textContent).toContain("31.50"); // line amount
  });

  it("purchase-order preview reads Qty from `qty_ordered`, ignoring `quantity`", async () => {
    apiFetchMock.mockResolvedValue(approvalResponse("purchase_order", [LINE]));

    render(ApprovePage);

    const row = rowFor(await screen.findByText("Widget"));
    expect(row.textContent).toContain("7.00"); // qty_ordered
    expect(row.textContent).not.toContain("3.00"); // quantity must not leak in
    expect(row.textContent).toContain("10.50");
    expect(row.textContent).toContain("31.50");
  });

  it("renders the identical 5-column header table in both preview branches", async () => {
    const headers = ["#", "Description", "Qty", "Unit Price", "Amount"];

    apiFetchMock.mockResolvedValue(approvalResponse("quotation", [LINE]));
    const quotation = render(ApprovePage);
    await screen.findByText("Widget");
    const quotationTable = quotation.container.querySelector("table")!;
    expect(quotationTable.querySelectorAll("th")).toHaveLength(5);
    expect([...quotationTable.querySelectorAll("th")].map((th) => th.textContent)).toEqual(headers);
    cleanup();

    apiFetchMock.mockResolvedValue(approvalResponse("purchase_order", [LINE]));
    const po = render(ApprovePage);
    await screen.findByText("Widget");
    const poTable = po.container.querySelector("table")!;
    expect(poTable.querySelectorAll("th")).toHaveLength(5);
    expect([...poTable.querySelectorAll("th")].map((th) => th.textContent)).toEqual(headers);
  });

  it("both branches render byte-identical markup except the parameterized Qty cell", async () => {
    apiFetchMock.mockResolvedValue(approvalResponse("quotation", [LINE]));
    const quotation = render(ApprovePage);
    await screen.findByText("Widget");
    const quotationHtml = quotation.container.querySelector("table")!.outerHTML;
    cleanup();

    // Same line payload: the only rendered difference must be the qty cell
    // ("3.00" from `quantity` vs "7.00" from `qty_ordered`).
    apiFetchMock.mockResolvedValue(approvalResponse("purchase_order", [LINE]));
    const po = render(ApprovePage);
    await screen.findByText("Widget");
    const poHtml = po.container.querySelector("table")!.outerHTML;

    expect(poHtml).toBe(quotationHtml.replaceAll("3.00", "7.00"));
  });

  it("hides the table entirely when the document has no lines (both branches)", async () => {
    apiFetchMock.mockResolvedValue(approvalResponse("quotation", []));
    const quotation = render(ApprovePage);
    await screen.findByText("Customer");
    expect(quotation.container.querySelector("table")).toBeNull();
    expect(screen.queryByText("Unit Price")).toBeNull();
    cleanup();

    apiFetchMock.mockResolvedValue(approvalResponse("purchase_order", []));
    const po = render(ApprovePage);
    await screen.findByText("Vendor");
    expect(po.container.querySelector("table")).toBeNull();
    expect(screen.queryByText("Unit Price")).toBeNull();
  });
});
