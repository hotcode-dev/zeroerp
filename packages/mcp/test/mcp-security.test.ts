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

  const contacts = new Map<string, { id: string; name: string; isActive: boolean }>();
  const items = new Map<string, { id: string; name: string; isActive: boolean }>();

  return {
    orgId,
    entityId,
    async getEntity() {
      return { id: entityId, legal_name: "Test Co.", functional_currency: "THB", is_active: true };
    },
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
    async getPnl() {
      return { totalRevenue: "1000.00", totalExpense: "200.00", netIncome: "800.00" };
    },
    async getBalanceSheet() {
      return { totalAssets: "1000.00", totalLiabilities: "200.00", totalEquity: "800.00" };
    },
    async listAccounts() {
      return [];
    },
    async createAccount() {
      return { id: newUuidV7() };
    },
    async setAccountArchived() {
      return { ok: true };
    },
    async listJournalEntries() {
      return [];
    },
    async listFiscalPeriods() {
      return [];
    },
    async listFxRates() {
      return [];
    },
    async listDocuments() {
      return [];
    },
    async getDocument() {
      return null;
    },
    async listSettlements() {
      return [];
    },
    async listModules() {
      return [{ module_id: "core.ledger", builtin: true, enabled: true }];
    },
    async listBankAccounts() {
      return [
        {
          id: newUuidV7(),
          name: "KBank THB",
          institution_code: "KBANK",
          currency: "THB",
          gl_account_code: "11101",
          opening_balance_tx: "0.00",
          is_active: true,
        },
      ];
    },
    async getReconciliationStatus() {
      return [
        {
          name: "KBank THB",
          currency: "THB",
          as_of_date: "2026-12-31",
          statement_closing_tx: "1000.00",
          ledger_cash_closing_tx: "1000.00",
          unmatched_count: 0,
          partially_matched_count: 0,
          matched_count: 1,
        },
      ];
    },
    async listTaxRegistrations() {
      return [];
    },
    async listPendingDrafts(input) {
      return [...drafts.values()].filter(
        (d) => d.status === "pending" || (input.includeRejected && d.status === "rejected"),
      );
    },
    async getDraft(id) {
      return drafts.get(id) ?? null;
    },
    async searchContacts() {
      return [
        {
          id: newUuidV7(),
          name: "Acme",
          contactType: "customer",
          legalType: "corporate",
          taxIdMasked: "*********0018",
          isActive: true,
        },
      ];
    },
    async createContact(input) {
      const id = newUuidV7();
      contacts.set(id, { id, name: input.name, isActive: true });
      return { id };
    },
    async updateContact(input) {
      const curr = contacts.get(input.contactId);
      if (curr && input.isActive !== undefined) curr.isActive = input.isActive;
      return { id: input.contactId, ok: true };
    },
    async listItems() {
      return [...items.values()];
    },
    async createItem(input) {
      const id = newUuidV7();
      items.set(id, { id, name: input.name, isActive: true });
      return { id };
    },
    async updateItem(input) {
      const curr = items.get(input.itemId);
      if (curr && input.isActive !== undefined) curr.isActive = input.isActive;
      return { id: input.itemId, ok: true };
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
    async rejectDraft(id) {
      const curr = drafts.get(id);
      if (curr && curr.status === "pending") {
        drafts.set(id, { ...curr, status: "rejected" });
      }
      return { ok: true };
    },
    async restoreDraft(id) {
      const curr = drafts.get(id);
      if (!curr || curr.status !== "rejected") return null;
      const next: DraftEnvelope = { ...curr, status: "pending" };
      drafts.set(id, next);
      return next;
    },
  };
}

describe("@zeroerp/mcp read+draft-only server, module tools & Host/Origin guards", () => {
  test("never exposes approve/post/period-lock tools and returns plain Markdown + approval link", async () => {
    const gw = makeMockGateway();
    const moduleTool: McpToolDefinition = {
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
      extraTools: [moduleTool],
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

    expect(names).toContain("list_bank_accounts");
    expect(names).toContain("get_reconciliation_status");
    const modules = await tools
      .find((t) => t.name === "list_modules")!
      .execute({}, { gateway: gw });
    expect(modules.markdown).toContain("core.ledger");
    expect(names).not.toContain("record_fx_rate");

    const listBanksTool = tools.find((t) => t.name === "list_bank_accounts")!;
    const bankOut = await listBanksTool.execute({}, { gateway: gw });
    expect(bankOut.markdown).toContain("KBank THB");

    const reconStatusTool = tools.find((t) => t.name === "get_reconciliation_status")!;
    const reconOut = await reconStatusTool.execute({ asOfDate: "2026-12-31" }, { gateway: gw });
    expect(reconOut.markdown).toContain("1000.00");

    // Verify full Option 2 reversible soft-reject / restore & master-data tools are registered
    for (const expectedName of [
      "get_entity",
      "get_pnl",
      "get_balance_sheet",
      "list_accounts",
      "create_account",
      "archive_account",
      "restore_account",
      "list_journal_entries",
      "list_fiscal_periods",
      "list_fx_rates",
      "get_document",
      "list_settlements",
      "list_tax_registrations",
      "get_draft",
      "stage_journal_draft",
      "stage_credit_note_draft",
      "stage_payment_draft",
      "stage_advance_deposit_draft",
      "reject_draft",
      "restore_draft",
      "create_contact",
      "update_contact",
      "archive_contact",
      "restore_contact",
      "list_items",
      "create_item",
      "update_item",
      "archive_item",
      "restore_item",
    ]) {
      expect(names).toContain(expectedName);
    }

    // Soft-reject and restore a staged draft
    const listPending = await gw.listPendingDrafts({ limit: 10 });
    const draftId = listPending[0]!.id;
    const rejectTool = tools.find((t) => t.name === "reject_draft")!;
    const restoreTool = tools.find((t) => t.name === "restore_draft")!;
    await rejectTool.execute({ draftId }, { gateway: gw });
    expect((await gw.listPendingDrafts({ limit: 10 })).length).toBe(0);
    expect((await gw.listPendingDrafts({ limit: 10, includeRejected: true })).length).toBe(1);
    const restored = await restoreTool.execute({ draftId }, { gateway: gw });
    expect(restored.markdown).toContain("Restored draft");
    expect((await gw.listPendingDrafts({ limit: 10 })).length).toBe(1);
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

  test("returns a complete JSON-RPC initialize response on stateless HTTP /mcp", async () => {
    const gw = makeMockGateway();
    const security = {
      allowedHosts: ["localhost:3000"],
      allowedOrigins: ["http://localhost:3000"],
    };

    const req = new Request("http://localhost:3000/mcp", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      }),
    });

    const res = await handleStatelessMcpHttpRequest(
      req,
      { gateway: gw, publicOrigin: "http://localhost:3000" },
      security,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as {
      jsonrpc: string;
      id: number;
      result?: { serverInfo?: { name: string } };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    expect(body.result?.serverInfo?.name).toBe("zeroerp-mcp");
  });

  test("exposes skills via initialize instructions, MCP prompts, MCP resources, and handles ping", async () => {
    const gw = makeMockGateway();
    const security = {
      allowedHosts: ["localhost:3000"],
      allowedOrigins: ["http://localhost:3000"],
    };
    const skills = [
      {
        moduleId: "core.invoicing",
        id: "sales-quotations-invoicing",
        name: "Sales Quotations & AR Invoicing",
        description: "Draft customer Sales Quotations and stage AR invoice drafts.",
        instructionsMarkdown: "Use `draft_quotation` for multi-line quotes.",
      },
    ];

    const rpc = async (id: number, method: string, params?: Record<string, unknown>) => {
      const req = new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
      });
      const res = await handleStatelessMcpHttpRequest(
        req,
        { gateway: gw, publicOrigin: "http://localhost:3000", skills },
        security,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { result?: Record<string, unknown>; error?: unknown };
    };

    const init = await rpc(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "hermes-test", version: "1.0.0" },
    });
    expect(init.error).toBeUndefined();
    expect(String(init.result?.instructions ?? "")).toContain(
      "core.invoicing/sales-quotations-invoicing",
    );
    expect(String(init.result?.instructions ?? "")).toContain("draft_quotation");
    expect(init.result?.capabilities).toMatchObject({ tools: {}, prompts: {}, resources: {} });

    const ping = await rpc(2, "ping");
    expect(ping.error).toBeUndefined();
    expect(ping.result).toEqual({});

    const promptsList = await rpc(3, "prompts/list");
    expect(promptsList.result?.prompts).toEqual([
      {
        name: "core.invoicing/sales-quotations-invoicing",
        title: "Sales Quotations & AR Invoicing",
        description: "Draft customer Sales Quotations and stage AR invoice drafts.",
      },
    ]);

    const promptGet = await rpc(4, "prompts/get", {
      name: "core.invoicing/sales-quotations-invoicing",
    });
    const promptMsgs = promptGet.result?.messages as Array<{ content: { text: string } }>;
    expect(promptMsgs[0]?.content.text).toContain("Use `draft_quotation` for multi-line quotes.");

    const resourcesList = await rpc(5, "resources/list");
    expect(resourcesList.result?.resources).toEqual([
      {
        uri: "zeroerp://skills/core.invoicing/sales-quotations-invoicing",
        name: "core.invoicing/sales-quotations-invoicing",
        title: "Sales Quotations & AR Invoicing",
        description: "Draft customer Sales Quotations and stage AR invoice drafts.",
        mimeType: "text/markdown",
      },
    ]);

    const resourceRead = await rpc(6, "resources/read", {
      uri: "zeroerp://skills/core.invoicing/sales-quotations-invoicing",
    });
    const contents = resourceRead.result?.contents as Array<{ uri: string; text: string }>;
    expect(contents[0]?.uri).toBe("zeroerp://skills/core.invoicing/sales-quotations-invoicing");
    expect(contents[0]?.text).toContain("Use `draft_quotation` for multi-line quotes.");
  });
});
