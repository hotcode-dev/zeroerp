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

describe("defineTool: one validation point per tool (no schema-vs-handler drift)", () => {
  test("every tool with required fields rejects raw args before touching the gateway", async () => {
    // A gateway that records and fails on ANY property access proves that
    // validation happens inside defineTool before the handler body runs.
    const touched: string[] = [];
    const gateway = new Proxy({} as McpGatewayPort, {
      get(_target, prop) {
        touched.push(String(prop));
        throw new Error(`gateway touched before validation: ${String(prop)}`);
      },
    });
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    let checked = 0;
    for (const tool of tools) {
      // Tools whose advertised schema accepts {} are exercised elsewhere;
      // every tool that REQUIRES fields must reject empty raw args.
      if (tool.inputSchema.safeParse({}).success) continue;
      checked += 1;
      await expect(tool.execute({}, { gateway })).rejects.toThrow();
    }
    expect(checked).toBeGreaterThanOrEqual(30);
    expect(touched).toEqual([]);
  });

  test("forwards the parsed payload (schema defaults applied) to the handler, not raw args", async () => {
    const staged: Array<Record<string, unknown>> = [];
    const gateway = {
      async stageDraft(input: {
        moduleId: string;
        kind: string;
        payload: Record<string, unknown>;
      }) {
        staged.push(input as unknown as Record<string, unknown>);
        return {
          id: newUuidV7(),
          kind: input.kind,
          status: "pending",
          riskTier: "routine",
        };
      },
    } as unknown as McpGatewayPort;
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const stageInv = tools.find((t) => t.name === "stage_invoice_draft")!;
    // No currency supplied: the inputSchema default ("USD") must be applied
    // by the single defineTool parse before the handler sees the payload.
    const out = await stageInv.execute(
      {
        contactId: newUuidV7(),
        accountId: newUuidV7(),
        docDate: "2026-12-08",
        amount: "2500.00",
        description: "Advisory",
      },
      { gateway },
    );
    expect(staged).toHaveLength(1);
    expect(staged[0]!.payload).toMatchObject({ currency: "USD" });
    expect(out.markdown).toContain("USD 2500.00");
    expect(out.approvalUrl).toMatch(/^http:\/\/localhost:3000\/drafts\//);
  });

  test("tools.ts validates raw args through defineTool exactly once (no per-tool duplicate schemas)", () => {
    const src = toolsSrc();
    // Exactly one rawArgs parse site in the whole file: inside defineTool.
    expect(src.split(".parse(rawArgs").length - 1).toBe(1);
    // Every tool entry is declared through defineTool — no bare tool literals.
    const lines = src.split("\n");
    const entries = lines.filter((l) => l.startsWith('      name: "'));
    const wrapped = lines.filter((l) => l === "    defineTool({");
    expect(wrapped.length).toBe(entries.length);
    expect(entries.length).toBeGreaterThanOrEqual(45);
  });
});
