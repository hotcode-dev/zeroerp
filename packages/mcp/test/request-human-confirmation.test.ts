import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newUuidV7 } from "@zeroerp/contracts";
import type { McpConfirmationPort, McpGatewayPort } from "@zeroerp/contracts/server";
import { buildZeroErpMcpTools } from "../src/tools.ts";

type RequestConfirmationInput = Parameters<McpConfirmationPort["requestConfirmation"]>[0];

/**
 * Minimal stub: buildZeroErpMcpTools only captures the gateway, and
 * request_human_confirmation only touches gateway.confirmations, so a full
 * McpGatewayPort fixture is not needed for this unit-level contract test.
 */
function makeStubGateway(): { gateway: McpGatewayPort; calls: RequestConfirmationInput[] } {
  const calls: RequestConfirmationInput[] = [];
  const challengeId = newUuidV7();
  const confirmations: McpConfirmationPort = {
    async requestConfirmation(input) {
      calls.push(input);
      return {
        id: challengeId,
        targetKind: input.targetKind,
        targetId: input.targetId,
        action: input.action,
        contentSha256: "b".repeat(64),
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        summary: {
          docNumber: "QT-2026-0001",
          kind: "quotation",
          currency: "THB",
          grandTotalTx: "25000.00",
        },
      };
    },
    async getConfirmationStatus() {
      return null;
    },
  };
  return { gateway: { confirmations } as unknown as McpGatewayPort, calls };
}

function confirmationTool(gateway: McpGatewayPort) {
  const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
  return tools.find((t) => t.name === "request_human_confirmation")!;
}

describe("request_human_confirmation input contract (single source of truth)", () => {
  const targetId = newUuidV7();

  const invalidPayloads: Array<[label: string, payload: unknown]> = [
    ["missing targetKind", { targetId, action: "approve_draft" }],
    ["unknown targetKind", { targetKind: "invoice", targetId, action: "approve_draft" }],
    ["missing targetId", { targetKind: "draft", action: "approve_draft" }],
    ["non-UUID targetId", { targetKind: "draft", targetId: "not-a-uuid", action: "approve_draft" }],
    ["missing action", { targetKind: "draft", targetId }],
    ["unknown action", { targetKind: "draft", targetId, action: "approve_everything" }],
    [
      "note longer than 500 chars",
      { targetKind: "draft", targetId, action: "approve_draft", note: "x".repeat(501) },
    ],
    [
      "ttlMinutes below min (4)",
      { targetKind: "draft", targetId, action: "approve_draft", ttlMinutes: 4 },
    ],
    [
      "ttlMinutes above max (61)",
      { targetKind: "draft", targetId, action: "approve_draft", ttlMinutes: 61 },
    ],
    [
      "non-integer ttlMinutes (5.5)",
      { targetKind: "draft", targetId, action: "approve_draft", ttlMinutes: 5.5 },
    ],
  ];

  for (const [label, payload] of invalidPayloads) {
    test(`rejects ${label}: advertised inputSchema and execute re-parse agree`, async () => {
      const { gateway, calls } = makeStubGateway();
      const tool = confirmationTool(gateway);
      // The schema advertised via ListTools must reject the payload...
      expect(tool.inputSchema.safeParse(payload).success).toBe(false);
      // ...and since server.ts forwards raw MCP arguments without pre-validation,
      // execute must independently reject it before it can reach the gateway.
      await expect(tool.execute(payload, { gateway })).rejects.toThrow();
      expect(calls).toHaveLength(0);
    });
  }

  test("accepts a valid payload and forwards parsed args to the confirmation gateway", async () => {
    const { gateway, calls } = makeStubGateway();
    const tool = confirmationTool(gateway);
    const payload: RequestConfirmationInput = {
      targetKind: "quotation",
      targetId,
      action: "send_quotation",
      note: "Ready to issue to Bravo Customer",
      ttlMinutes: 30,
    };
    expect(tool.inputSchema.safeParse(payload).success).toBe(true);
    const out = await tool.execute(payload, { gateway });
    expect(out.markdown).toContain("pending human confirmation");
    expect(out.approvalUrl).toMatch(/^http:\/\/localhost:3000\/approve\/[0-9a-f-]{36}$/);
    expect(calls).toEqual([payload]);
  });

  test("accepts boundary values (ttlMinutes 5 and 60, note at exactly 500 chars)", async () => {
    const { gateway } = makeStubGateway();
    const tool = confirmationTool(gateway);
    for (const ttlMinutes of [5, 60]) {
      const payload = {
        targetKind: "purchase_order",
        targetId: newUuidV7(),
        action: "approve_po",
        note: "x".repeat(500),
        ttlMinutes,
      };
      expect(tool.inputSchema.safeParse(payload).success).toBe(true);
      const out = await tool.execute(payload, { gateway });
      expect(out.approvalUrl).toMatch(/^http:\/\/localhost:3000\/approve\/[0-9a-f-]{36}$/);
    }
  });

  test("tools.ts declares the ttlMinutes constraint exactly once (no verbatim duplicate schema)", () => {
    // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
    // js/file-system-race heuristic (check-then-read on the same path).
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "src", "tools.ts"),
      "utf8",
    );
    const occurrences =
      src.split("ttlMinutes: z.number().int().min(5).max(60).optional()").length - 1;
    expect(occurrences).toBe(1);
  });
});
