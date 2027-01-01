import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newUuidV7 } from "@zeroerp/contracts";
import type { McpGatewayPort } from "@zeroerp/contracts/server";
import { buildZeroErpMcpTools } from "../src/tools.ts";

function toolsSrc(): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", "tools.ts"),
    "utf8",
  );
}

// The three repetitions deduped in zf-hdz-cf4aed42: the byte-identical
// list-filter inputSchema (3x), the status/limit spread pairs (5x), and the
// optional-port guard literals (12x Procurement + 3x Quotations). These pins
// lock the deduped shape so the inline literals cannot silently creep back in.
const PROCUREMENT_GUARD_CALLS = 12;
const QUOTATION_GUARD_CALLS = 3;
const LIST_FILTER_ARGS_CALLS = 5;
const LIST_FILTER_SCHEMA_USES = 3;

// Pins the helper's template literal specifically: the out-of-scope
// confirmations guards ("Human confirmation handoff gateway unavailable.")
// are a different wire string and must not be counted here.
const GUARD_TEMPLATE_RE = /\$\{port\} gateway unavailable\./g;
const INLINE_PROCUREMENT_RE = /"Procurement gateway unavailable\."/g;
const INLINE_QUOTATIONS_RE = /"Quotations gateway unavailable\."/g;
const LIST_FILTER_ARGS_CALL_RE = /listFilterArgs\(args\)/g;
const STATUS_SPREAD_RE = /\.\.\.\(args\.status \? \{ status: args\.status \} : \{\}\)/g;
const SCHEMA_DEF_RE = /const ListFilterSchema = z\.object\(\{/g;
const SCHEMA_USE_RE = /inputSchema: ListFilterSchema,/g;
const PROC_GUARD_RE = /gatewayUnavailable\("Procurement"\)/g;
const QUOT_GUARD_RE = /gatewayUnavailable\("Quotations"\)/g;

describe("list-filter + gateway-guard dedupe — source shape", () => {
  const src = toolsSrc();

  test("the guard markdown template lives exactly once, inside the helper", () => {
    expect((src.match(GUARD_TEMPLATE_RE) ?? []).length).toBe(1);
    // The full inline literals are gone — sites call the helper by port name.
    expect((src.match(INLINE_PROCUREMENT_RE) ?? []).length).toBe(0);
    expect((src.match(INLINE_QUOTATIONS_RE) ?? []).length).toBe(0);
  });

  test("every optional-port guard delegates to gatewayUnavailable", () => {
    expect((src.match(PROC_GUARD_RE) ?? []).length).toBe(PROCUREMENT_GUARD_CALLS);
    expect((src.match(QUOT_GUARD_RE) ?? []).length).toBe(QUOTATION_GUARD_CALLS);
  });

  test("the status/limit spread pair lives exactly once, inside listFilterArgs", () => {
    expect((src.match(STATUS_SPREAD_RE) ?? []).length).toBe(1);
    expect((src.match(LIST_FILTER_ARGS_CALL_RE) ?? []).length).toBe(LIST_FILTER_ARGS_CALLS);
  });

  test("ListFilterSchema is defined once and used by the three list tools", () => {
    expect((src.match(SCHEMA_DEF_RE) ?? []).length).toBe(1);
    expect((src.match(SCHEMA_USE_RE) ?? []).length).toBe(LIST_FILTER_SCHEMA_USES);
  });
});

// Minimal valid raw args per guarded tool — the guard fires after schema
// parse, so every entry must satisfy the tool's inputSchema.
const PROCUREMENT_TOOLS: Array<[string, Record<string, unknown>]> = [
  ["list_purchase_orders", {}],
  ["get_purchase_order", { poId: newUuidV7() }],
  [
    "draft_purchase_order",
    {
      vendorId: newUuidV7(),
      orderDate: "2026-12-25",
      currency: "THB",
      lines: [{ description: "GPU Workstation", qtyOrdered: "1", unitPriceTx: "120000.00" }],
    },
  ],
  ["list_goods_receipts", {}],
  ["list_vendor_catalog", {}],
  ["list_purchase_requisitions", {}],
  [
    "draft_purchase_requisition",
    {
      requestDate: "2026-12-25",
      currency: "THB",
      lines: [{ description: "USB-C Docks", qtyRequested: "5" }],
    },
  ],
  ["list_rfqs", {}],
  ["get_rfq_comparison", { rfqId: newUuidV7() }],
  [
    "draft_rfq",
    {
      title: "Docking stations",
      issueDate: "2026-12-25",
      currency: "THB",
      lines: [{ description: "USB-C Docks", qtyRequested: "5" }],
    },
  ],
  [
    "draft_rfq_quote",
    {
      rfqId: newUuidV7(),
      vendorId: newUuidV7(),
      quoteDate: "2026-12-25",
      currency: "THB",
      lines: [{ rfqLineId: newUuidV7(), qtyOffered: "1", unitPriceTx: "100.00" }],
    },
  ],
  [
    "stage_matched_bill_draft",
    {
      poId: newUuidV7(),
      billDate: "2026-12-25",
      lines: [
        {
          poLineId: newUuidV7(),
          quantity: "1",
          unitPriceTx: "100.00",
          accountId: newUuidV7(),
        },
      ],
    },
  ],
];

const QUOTATION_TOOLS: Array<[string, Record<string, unknown>]> = [
  ["list_quotations", {}],
  ["get_quotation", { quotationId: newUuidV7() }],
  [
    "draft_quotation",
    {
      customerId: newUuidV7(),
      issueDate: "2026-12-25",
      currency: "THB",
      lines: [{ description: "Advisory", quantity: "1", unitPriceTx: "2500.00" }],
    },
  ],
];

describe("gateway-unavailable guards — exact advertised behavior", () => {
  const ctx = { gateway: {} as McpGatewayPort };

  test("each procurement-guarded tool returns the exact markdown when the port is absent", async () => {
    const tools = buildZeroErpMcpTools({} as McpGatewayPort, {
      publicOrigin: "http://localhost:3000",
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(PROCUREMENT_TOOLS).toHaveLength(PROCUREMENT_GUARD_CALLS);
    for (const [name, args] of PROCUREMENT_TOOLS) {
      const out = await byName.get(name)!.execute(args, ctx);
      expect(out.markdown, name).toBe("Procurement gateway unavailable.");
      expect(out.approvalUrl, name).toBeUndefined();
    }
  });

  test("each quotations-guarded tool returns the exact markdown when the port is absent", async () => {
    const tools = buildZeroErpMcpTools({} as McpGatewayPort, {
      publicOrigin: "http://localhost:3000",
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(QUOTATION_TOOLS).toHaveLength(QUOTATION_GUARD_CALLS);
    for (const [name, args] of QUOTATION_TOOLS) {
      const out = await byName.get(name)!.execute(args, ctx);
      expect(out.markdown, name).toBe("Quotations gateway unavailable.");
      expect(out.approvalUrl, name).toBeUndefined();
    }
  });
});

describe("listFilterArgs — forwards only the filters the caller supplied", () => {
  test("list_purchase_orders / list_purchase_requisitions / list_rfqs pass the exact opts through", async () => {
    const calls: Array<{ method: string; opts: unknown }> = [];
    const record = (method: string) => (opts?: unknown) => {
      calls.push({ method, opts });
      return Promise.resolve([]);
    };
    const gateway = {
      procurement: {
        listPurchaseOrders: record("listPurchaseOrders"),
        listPurchaseRequisitions: record("listPurchaseRequisitions"),
        listRfqs: record("listRfqs"),
      },
    } as unknown as McpGatewayPort;
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const byName = new Map(tools.map((t) => [t.name, t]));

    await byName.get("list_purchase_orders")!.execute({ status: "issued", limit: 5 }, { gateway });
    await byName.get("list_purchase_orders")!.execute({}, { gateway });
    await byName.get("list_purchase_requisitions")!.execute({ limit: 3 }, { gateway });
    await byName.get("list_rfqs")!.execute({ status: "open" }, { gateway });

    expect(calls).toEqual([
      { method: "listPurchaseOrders", opts: { status: "issued", limit: 5 } },
      { method: "listPurchaseOrders", opts: {} },
      { method: "listPurchaseRequisitions", opts: { limit: 3 } },
      { method: "listRfqs", opts: { status: "open" } },
    ]);
  });

  test("list_documents keeps its docType extra and the schema-default limit (always present)", async () => {
    const calls: unknown[] = [];
    const gateway = {
      listDocuments: (input: unknown) => {
        calls.push(input);
        return Promise.resolve([]);
      },
    } as unknown as McpGatewayPort;
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const byName = new Map(tools.map((t) => [t.name, t]));

    await byName
      .get("list_documents")!
      .execute({ docType: "invoice", status: "issued" }, { gateway });
    await byName.get("list_documents")!.execute({}, { gateway });

    // The port requires limit: number; the inputSchema default(25) guarantees
    // it is always forwarded — identical to the pre-dedupe `limit: args.limit`.
    expect(calls).toEqual([{ status: "issued", limit: 25, docType: "invoice" }, { limit: 25 }]);
  });

  test("list_quotations keeps its customerId extra and omits absent filters", async () => {
    const calls: unknown[] = [];
    const gateway = {
      quotations: {
        listQuotations: (opts: unknown) => {
          calls.push(opts);
          return Promise.resolve([]);
        },
      },
    } as unknown as McpGatewayPort;
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const byName = new Map(tools.map((t) => [t.name, t]));
    const customerId = newUuidV7();

    await byName
      .get("list_quotations")!
      .execute({ status: "draft", customerId, limit: 10 }, { gateway });
    await byName.get("list_quotations")!.execute({}, { gateway });

    expect(calls).toEqual([{ status: "draft", limit: 10, customerId }, {}]);
  });
});
