import { describe, expect, test } from "bun:test";
import { type DraftEnvelope, newUuidV7 } from "@zeroerp/contracts";
import type { McpGatewayPort, McpToolDefinition } from "@zeroerp/contracts/server";
import { z } from "zod";
import { handleStatelessMcpHttpRequest, validateMcpHttpHeaders } from "../src/server.ts";
import { buildZeroErpMcpTools } from "../src/tools.ts";

function makeMockGateway(): McpGatewayPort {
  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const drafts = new Map<string, DraftEnvelope>();

  return {
    orgId,
    entityId,
    async getTrialBalance() {
      return [
        {
          accountId: newUuidV7(),
          code: "1110",
          nameEn: "Cash",
          accountType: "asset",
          openingDebit: "0.00",
          openingCredit: "0.00",
          periodDebit: "1000.00",
          periodCredit: "0.00",
          closingDebit: "1000.00",
          closingCredit: "0.00",
        },
      ];
    },
    async listDocuments() {
      return [];
    },
    async listPendingDrafts() {
      return [...drafts.values()];
    },
    async searchContacts() {
      return [
        {
          id: newUuidV7(),
          name: "Acme",
          contactType: "customer",
          legalType: "corporate",
          taxIdMasked: "*********0018",
        },
      ];
    },
    async stageDraft(input) {
      const id = newUuidV7();
      const env: DraftEnvelope = {
        id,
        orgId,
        entityId,
        moduleId: input.moduleId,
        kind: input.kind,
        schemaVersion: 1,
        version: 1,
        status: "pending",
        riskTier: "routine",
        warnings: [],
        payload: input.payload,
        contentSha256: "a".repeat(64),
        sourceActor: "agent_mcp",
        sourceChannel: "mcp",
        expiresAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      drafts.set(id, env);
      return env;
    },
    async updateDraft(input) {
      const curr = drafts.get(input.draftId);
      if (!curr || curr.version !== input.expectedVersion) {
        const err = new Error("DRAFT_VERSION_CONFLICT") as Error & { conflict?: unknown };
        err.conflict = {
          code: "DRAFT_VERSION_CONFLICT",
          draftId: input.draftId,
          expectedVersion: input.expectedVersion,
          actualVersion: curr?.version ?? 0,
        };
        throw err;
      }
      const next = { ...curr, version: curr.version + 1, payload: input.payload };
      drafts.set(input.draftId, next);
      return next;
    },
  };
}

describe("@zeroerp/mcp read+draft-only server, plugin tools & Host/Origin guards", () => {
  test("never exposes approve/post/period-lock tools and returns plain Markdown + approval link", async () => {
    const gw = makeMockGateway();
    const pluginTool: McpToolDefinition = {
      name: "th_estimate_wht",
      description: "Estimate Thai WHT",
      readOnly: true,
      inputSchema: z.object({ amount: z.string() }),
      async execute() {
        return { markdown: "Estimated WHT: 300.00 THB" };
      },
    };
    const tools = buildZeroErpMcpTools(gw, {
      publicOrigin: "http://localhost:3000",
      extraTools: [pluginTool],
    });
    const names = tools.map((t) => t.name);
    expect(names).toContain("stage_invoice_draft");
    expect(names).toContain("th_estimate_wht");
    expect(names.some((n) => /approve|post|lock|delete/i.test(n))).toBe(false);

    const stageInv = tools.find((t) => t.name === "stage_invoice_draft")!;
    const out = await stageInv.execute(
      {
        contactId: newUuidV7(),
        accountId: newUuidV7(),
        docDate: "2026-12-08",
        currency: "USD",
        amount: "2500.00",
        description: "Advisory",
      },
      { gateway: gw },
    );
    expect(out.approvalUrl).toMatch(/^http:\/\/localhost:3000\/drafts\//);
    expect(out.markdown).not.toContain("::directive");
  });

  test("rejects disallowed Host or Origin headers with 403 on Streamable HTTP /mcp", async () => {
    const gw = makeMockGateway();
    const security = {
      allowedHosts: ["localhost:3000"],
      allowedOrigins: ["http://localhost:3000"],
    };

    const badHostReq = new Request("http://evil.example/mcp", {
      method: "POST",
      headers: { host: "evil.example" },
    });
    expect(validateMcpHttpHeaders(badHostReq, security)).toBe(false);
    const res1 = await handleStatelessMcpHttpRequest(
      badHostReq,
      { gateway: gw, publicOrigin: "http://localhost:3000" },
      security,
    );
    expect(res1.status).toBe(403);

    const badOriginReq = new Request("http://localhost:3000/mcp", {
      method: "POST",
      headers: { host: "localhost:3000", origin: "https://attacker.tld" },
    });
    const res2 = await handleStatelessMcpHttpRequest(
      badOriginReq,
      { gateway: gw, publicOrigin: "http://localhost:3000" },
      security,
    );
    expect(res2.status).toBe(403);
  });
});
