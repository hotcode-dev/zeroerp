import { describe, expect, test } from "bun:test";
import { newUuidV7, RfqLineInputSchema, SalesQuotationLineInputSchema } from "@zeroerp/contracts";
import type {
  McpGatewayPort,
  McpProcurementPort,
  McpQuotationPort,
} from "@zeroerp/contracts/server";
import { z } from "zod";
import { buildZeroErpMcpTools } from "../src/tools.ts";

// Rung-2 dedupe: the draft_rfq / draft_quotation MCP tools used to re-declare
// their `lines` element schema inline, field-for-field identical to the
// canonical RfqLineInputSchema / SalesQuotationLineInputSchema in
// @zeroerp/contracts. These guards pin the reuse from both sides:
//   1. the tool's advertised lines validation must stay behaviorally identical
//      to the canonical contract schemas (accept/reject AND exact parse/error
//      output), so re-inlining a drifted copy fails here;
//   2. the handlers must forward the parsed lines to the gateway ports
//      unchanged (field-level payload assertions).
//
// Note: unlike the port-method dedupe guarded by Equals in
// packages/runtime/test/mcp-master-data-input-contracts.test.ts, an `Equals`
// type guard would be a false alarm here: this repo compiles with
// exactOptionalPropertyTypes, zod `.optional()` infers `T | undefined`, while
// the port's inline line declarations use bare `?`. The runtime equivalence
// battery below is the drift guard for this value-level schema reuse.

type LinesHolder = { shape: { lines?: z.ZodType } };

function linesSchemaOf(toolName: string): z.ZodType {
  // buildZeroErpMcpTools only captures the gateway in execute closures; the
  // tool list itself is built without touching it, so an empty stub is safe.
  const tools = buildZeroErpMcpTools({} as McpGatewayPort, {
    publicOrigin: "http://localhost:3000",
  });
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) throw new Error(`tool ${toolName} is not registered`);
  const lines = (tool.inputSchema as unknown as LinesHolder).shape.lines;
  if (!lines) throw new Error(`tool ${toolName} has no lines field`);
  return lines;
}

// Stable fingerprint of a safeParse outcome: success flag plus the exact
// parsed data or issue list — catches drift in constraints, messages, or
// field sets that a bare `.success` check would miss.
function fingerprint(schema: z.ZodType, input: unknown): string {
  const result = schema.safeParse(input);
  return result.success
    ? `ok:${JSON.stringify(result.data)}`
    : `err:${JSON.stringify(result.error.issues)}`;
}

const rfqProbes: unknown[] = [
  [{ description: "Steel bolts M8", qtyRequested: "120" }],
  [
    {
      description: "Gasket",
      qtyRequested: "1.5",
      targetUnitPriceTx: "2.25",
      budgetCategory: "CAPEX",
    },
  ],
  [
    {
      requisitionLineId: newUuidV7(),
      itemId: newUuidV7(),
      description: "x",
      qtyRequested: "3",
    },
  ],
  [], // min(1) violation
  [{ qtyRequested: "1" }], // missing required description
  [{ description: "", qtyRequested: "1" }], // empty description
  [{ description: "d".repeat(500), qtyRequested: "1" }], // max(500) boundary: valid
  [{ description: "d".repeat(501), qtyRequested: "1" }], // over max(500)
  [{ description: "x", qtyRequested: "1.2345678901" }], // 11 fractional digits: invalid
  [{ description: "x", qtyRequested: 1 }], // non-string qty
  [{ description: "x", qtyRequested: "abc" }], // non-decimal qty
  [{ description: "x", qtyRequested: "1", budgetCategory: "b".repeat(120) }], // max(120) boundary: valid
  [{ description: "x", qtyRequested: "1", budgetCategory: "b".repeat(121) }], // over max(120)
  [{ description: "x", qtyRequested: "1", itemId: "not-a-uuid" }], // invalid uuid
  [{ description: "x", qtyRequested: "1", requisitionLineId: 42 }], // wrong type
  "not-an-array",
  { description: "x", qtyRequested: "1" },
];

const quotationProbes: unknown[] = [
  [{ description: "Consulting", quantity: "3", unitPriceTx: "100.00" }],
  [
    {
      description: "Audit",
      quantity: "1",
      unitPriceTx: "50",
      discountTx: "5.00",
      taxPoint: "accrual",
      itemId: newUuidV7(),
      accountId: newUuidV7(),
    },
  ],
  [], // min(1) violation
  [{ quantity: "1", unitPriceTx: "1" }], // missing required description
  [{ description: "", quantity: "1", unitPriceTx: "1" }], // empty description
  [{ description: "d".repeat(500), quantity: "1", unitPriceTx: "1" }], // max(500) boundary: valid
  [{ description: "d".repeat(501), quantity: "1", unitPriceTx: "1" }], // over max(500)
  [{ description: "x", unitPriceTx: "1" }], // missing required quantity
  [{ description: "x", quantity: "1" }], // missing required unitPriceTx
  [{ description: "x", quantity: "1.2345678901", unitPriceTx: "1" }], // 11 fractional digits: invalid
  [{ description: "x", quantity: 2, unitPriceTx: "1" }], // non-string quantity
  [{ description: "x", quantity: "1", unitPriceTx: "1", discountTx: "abc" }], // non-decimal discount
  [{ description: "x", quantity: "1", unitPriceTx: "1", taxPoint: "cash " }], // invalid enum value
  [{ description: "x", quantity: "1", unitPriceTx: "1", taxPoint: "accrual" }], // valid taxPoint
  [{ description: "x", quantity: "1", unitPriceTx: "1", itemId: "nope" }], // invalid uuid
  [
    { description: "x", quantity: "1", unitPriceTx: "1" },
    { description: "y", quantity: "2", unitPriceTx: "2" },
  ],
  "nope",
];

describe("draft_rfq / draft_quotation lines schemas reuse @zeroerp/contracts (Ponytail Rung 2)", () => {
  test("the tools' lines arrays hold the canonical contracts element schemas by identity", () => {
    // Object identity, not just behavioral equivalence: proves tools.ts
    // references the exported contract schemas instead of re-declaring them.
    const rfqLines = linesSchemaOf("draft_rfq") as z.ZodArray;
    const quotationLines = linesSchemaOf("draft_quotation") as z.ZodArray;
    expect(rfqLines.element).toBe(RfqLineInputSchema);
    expect(quotationLines.element).toBe(SalesQuotationLineInputSchema);
  });

  test("lines validation is behaviorally identical to the canonical contracts schemas", () => {
    const canonicalRfqLines = z.array(RfqLineInputSchema).min(1);
    const canonicalQuotationLines = z.array(SalesQuotationLineInputSchema).min(1);
    const toolRfqLines = linesSchemaOf("draft_rfq");
    const toolQuotationLines = linesSchemaOf("draft_quotation");
    for (const probe of rfqProbes) {
      expect(fingerprint(toolRfqLines, probe)).toBe(fingerprint(canonicalRfqLines, probe));
    }
    for (const probe of quotationProbes) {
      expect(fingerprint(toolQuotationLines, probe)).toBe(
        fingerprint(canonicalQuotationLines, probe),
      );
    }
  });

  test("draft_rfq forwards the parsed lines payload to the procurement port unchanged", async () => {
    const rfqCalls: Array<Parameters<McpProcurementPort["draftRfq"]>[0]> = [];
    const vendorId = newUuidV7();
    const procurement = {
      async draftRfq(input: Parameters<McpProcurementPort["draftRfq"]>[0]) {
        rfqCalls.push(input);
        return {
          id: newUuidV7(),
          rfqNumber: "RFQ-AI-0001",
          lineCount: input.lines.length,
          vendorCount: input.vendorIds?.length ?? 0,
        };
      },
    } as unknown as McpProcurementPort;
    const gateway = { procurement } as unknown as McpGatewayPort;
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const tool = tools.find((t) => t.name === "draft_rfq")!;

    const full = await tool.execute(
      {
        title: "Q1 steel",
        issueDate: "2027-01-05",
        currency: "THB",
        vendorIds: [vendorId],
        lines: [
          {
            description: "Steel bolts M8",
            qtyRequested: "120",
            targetUnitPriceTx: "3.50",
            budgetCategory: "CAPEX",
          },
        ],
      },
      { gateway },
    );
    expect(full.markdown).toContain("RFQ-AI-0001");
    expect(rfqCalls).toHaveLength(1);
    expect(rfqCalls[0]).toEqual({
      title: "Q1 steel",
      issueDate: "2027-01-05",
      currency: "THB",
      vendorIds: [vendorId],
      lines: [
        {
          description: "Steel bolts M8",
          qtyRequested: "120",
          targetUnitPriceTx: "3.50",
          budgetCategory: "CAPEX",
        },
      ],
    });

    // Minimal input: absent optionals must stay absent (conditional spreads),
    // never leak as explicit undefined keys into the gateway payload.
    rfqCalls.length = 0;
    await tool.execute(
      {
        title: "Minimal",
        issueDate: "2027-01-06",
        currency: "THB",
        lines: [{ description: "Gasket", qtyRequested: "2" }],
      },
      { gateway },
    );
    expect(rfqCalls[0]).not.toHaveProperty("vendorIds");
    expect(rfqCalls[0]).toEqual({
      title: "Minimal",
      issueDate: "2027-01-06",
      currency: "THB",
      lines: [{ description: "Gasket", qtyRequested: "2" }],
    });
  });

  test("draft_quotation forwards the parsed lines payload to the quotations port unchanged", async () => {
    const quoteCalls: Array<Parameters<McpQuotationPort["draftQuotation"]>[0]> = [];
    const customerId = newUuidV7();
    const quotations = {
      async draftQuotation(input: Parameters<McpQuotationPort["draftQuotation"]>[0]) {
        quoteCalls.push(input);
        return {
          id: newUuidV7(),
          quotationNumber: "QT-AI-0001",
          grandTotalTx: "300.00",
        };
      },
    } as unknown as McpQuotationPort;
    const gateway = { quotations } as unknown as McpGatewayPort;
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const tool = tools.find((t) => t.name === "draft_quotation")!;

    const full = await tool.execute(
      {
        customerId,
        issueDate: "2027-01-05",
        currency: "THB",
        taxRate: "0.07",
        lines: [
          {
            description: "Consulting",
            quantity: "3",
            unitPriceTx: "100.00",
            discountTx: "5.00",
            taxPoint: "accrual",
          },
        ],
      },
      { gateway },
    );
    expect(full.markdown).toContain("QT-AI-0001");
    expect(quoteCalls).toHaveLength(1);
    expect(quoteCalls[0]).toEqual({
      customerId,
      issueDate: "2027-01-05",
      currency: "THB",
      taxRate: "0.07",
      lines: [
        {
          description: "Consulting",
          quantity: "3",
          unitPriceTx: "100.00",
          discountTx: "5.00",
          taxPoint: "accrual",
        },
      ],
    });

    // Minimal input: absent optionals must stay absent, never leak as
    // explicit undefined keys into the gateway payload.
    quoteCalls.length = 0;
    await tool.execute(
      {
        customerId,
        issueDate: "2027-01-06",
        currency: "THB",
        lines: [{ description: "Audit", quantity: "1", unitPriceTx: "50" }],
      },
      { gateway },
    );
    expect(quoteCalls[0]).not.toHaveProperty("taxRate");
    expect(quoteCalls[0]).not.toHaveProperty("validUntil");
    expect(quoteCalls[0]).toEqual({
      customerId,
      issueDate: "2027-01-06",
      currency: "THB",
      lines: [{ description: "Audit", quantity: "1", unitPriceTx: "50" }],
    });
  });
});
