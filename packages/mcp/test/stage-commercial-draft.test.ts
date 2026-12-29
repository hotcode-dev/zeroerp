import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newUuidV7 } from "@zeroerp/contracts";
import type { McpGatewayPort } from "@zeroerp/contracts/server";
import { buildZeroErpMcpTools } from "../src/tools.ts";

/**
 * Regression guards for the stageCommercialDraft dedupe: stage_invoice_draft
 * and stage_expense_draft shared a byte-identical execute body that now lives
 * once in the file-local helper. These tests pin (a) the per-tool behavior the
 * helper must preserve — moduleId/kind identity and the USD/THB schema-level
 * currency defaults — and (b) the source state, so the duplicate body cannot
 * silently come back or the helper be unwired.
 */

// Fixed id so both tools' markdown can be compared byte-for-byte.
const DRAFT_ID = "3f9a1c2e-7b4d-4a61-9c8e-2d5b7a9e0f42";

function makeCapturingGateway() {
  const calls: Array<{
    moduleId: string;
    kind: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  const gateway = {
    async stageDraft(input: (typeof calls)[number]) {
      calls.push(input);
      return { id: DRAFT_ID, kind: input.kind, status: "pending", riskTier: "routine" };
    },
  } as unknown as McpGatewayPort;
  return { gateway, calls };
}

const BASE_ARGS = {
  contactId: newUuidV7(),
  accountId: newUuidV7(),
  docDate: "2026-12-29",
  amount: "2500.00",
  description: "Advisory",
};

function toolsSrc(): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", "tools.ts"),
    "utf8",
  );
}

function expectedMarkdown(kind: string, currencyAmount: string): string {
  const approvalUrl = `http://localhost:3000/drafts/${DRAFT_ID}`;
  return [
    "| Draft ID | Kind | Amount | Status | Risk Tier |",
    "| --- | --- | --- | --- | --- |",
    `| ${DRAFT_ID} | ${kind} | ${currencyAmount} | pending | routine |`,
    "",
    `Review and approve in ZeroERP: ${approvalUrl}`,
  ].join("\n");
}

describe("stageCommercialDraft: shared body preserves per-tool behavior", () => {
  test("stage_invoice_draft keeps core.invoicing/core.invoice with the USD default", async () => {
    const { gateway, calls } = makeCapturingGateway();
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const tool = tools.find((t) => t.name === "stage_invoice_draft")!;
    const out = await tool.execute({ ...BASE_ARGS }, { gateway });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.moduleId).toBe("core.invoicing");
    expect(calls[0]!.kind).toBe("core.invoice");
    // The defineTool schema parse must apply the invoice default ("USD").
    expect(calls[0]!.payload).toMatchObject({ currency: "USD" });
    expect(out.markdown).toBe(expectedMarkdown("core.invoice", "USD 2500.00"));
    expect(out.approvalUrl).toBe(`http://localhost:3000/drafts/${DRAFT_ID}`);
  });

  test("stage_expense_draft keeps core.expenses/core.expense with the THB default", async () => {
    const { gateway, calls } = makeCapturingGateway();
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const tool = tools.find((t) => t.name === "stage_expense_draft")!;
    const out = await tool.execute({ ...BASE_ARGS }, { gateway });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.moduleId).toBe("core.expenses");
    expect(calls[0]!.kind).toBe("core.expense");
    // The expense default ("THB") must not leak from the invoice tool.
    expect(calls[0]!.payload).toMatchObject({ currency: "THB" });
    expect(out.markdown).toBe(expectedMarkdown("core.expense", "THB 2500.00"));
    expect(out.approvalUrl).toBe(`http://localhost:3000/drafts/${DRAFT_ID}`);
  });

  test("an explicit currency overrides each tool's default in payload and markdown", async () => {
    const { gateway, calls } = makeCapturingGateway();
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const inv = tools.find((t) => t.name === "stage_invoice_draft")!;
    const invOut = await inv.execute({ ...BASE_ARGS, currency: "EUR" }, { gateway });
    expect(calls[0]!.payload).toMatchObject({ currency: "EUR" });
    expect(invOut.markdown).toContain("EUR 2500.00");

    const exp = tools.find((t) => t.name === "stage_expense_draft")!;
    const expOut = await exp.execute({ ...BASE_ARGS, currency: "JPY" }, { gateway });
    expect(calls[1]!.payload).toMatchObject({ currency: "JPY" });
    expect(expOut.markdown).toContain("JPY 2500.00");
  });

  test("idempotencyKey is forwarded when given and omitted from the gateway call otherwise", async () => {
    const { gateway, calls } = makeCapturingGateway();
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const inv = tools.find((t) => t.name === "stage_invoice_draft")!;
    await inv.execute({ ...BASE_ARGS, idempotencyKey: "key-1" }, { gateway });
    expect(calls[0]!.idempotencyKey).toBe("key-1");

    const exp = tools.find((t) => t.name === "stage_expense_draft")!;
    await exp.execute({ ...BASE_ARGS }, { gateway });
    // The conditional spread must not emit an undefined/empty key.
    expect("idempotencyKey" in calls[1]!).toBe(false);
  });

  test("both tools render the same markdown skeleton through the shared helper", async () => {
    const { gateway } = makeCapturingGateway();
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const inv = await tools
      .find((t) => t.name === "stage_invoice_draft")!
      .execute({ ...BASE_ARGS }, { gateway });
    const exp = await tools
      .find((t) => t.name === "stage_expense_draft")!
      .execute({ ...BASE_ARGS }, { gateway });
    // Identical structure: only the kind cell and currency default differ.
    const invRows = inv.markdown.split("\n");
    const expRows = exp.markdown.split("\n");
    expect(invRows).toHaveLength(expRows.length);
    for (let i = 0; i < invRows.length; i += 1) {
      if (i === 2) continue; // data row: kind + currency differ by design
      expect(invRows[i]).toBe(expRows[i]);
    }
  });
});

describe("tools.ts source guards: one shared body, no re-duplication", () => {
  test("the commercial draft table and review line exist exactly once (in the helper)", () => {
    const src = toolsSrc();
    expect((src.match(/Draft ID", "Kind", "Amount", "Status", "Risk Tier/g) ?? []).length).toBe(1);
    expect((src.match(/Review and approve in ZeroERP/g) ?? []).length).toBe(1);
  });

  test("stageCommercialDraft is defined once and delegated to exactly twice", () => {
    const src = toolsSrc();
    // 1 definition + 2 call sites.
    expect((src.match(/stageCommercialDraft/g) ?? []).length).toBe(3);
    expect(src).toMatch(
      /stageCommercialDraft\(\s*gateway,\s*baseUrl,\s*"core\.invoicing",\s*"core\.invoice",\s*args,?\s*\)/,
    );
    expect(src).toMatch(
      /stageCommercialDraft\(\s*gateway,\s*baseUrl,\s*"core\.expenses",\s*"core\.expense",\s*args,?\s*\)/,
    );
  });

  test("out-of-scope stage_* tools keep their own inline bodies", () => {
    const src = toolsSrc();
    for (const name of [
      "stage_journal_draft",
      "stage_credit_note_draft",
      "stage_payment_draft",
      "stage_advance_deposit_draft",
    ]) {
      expect(src).toContain(`name: "${name}"`);
    }
    // Journal still maps entryDate -> docDate inline (untouched by the dedupe).
    expect(src).toContain("payload: { ...payload, docDate: args.entryDate }");
  });
});
