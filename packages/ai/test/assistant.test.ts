import { describe, expect, test } from "bun:test";
import {
  type AssistantChatMessage,
  AssistantChatMessageSchema,
  buildChatProvider,
  MockChatProvider,
  TOOL_RESULT_PREFIX,
  toGenContent,
} from "../src/assistant.ts";

const msg = (role: "user" | "assistant", content: string): AssistantChatMessage =>
  AssistantChatMessageSchema.parse({ role, content });

const provider = new MockChatProvider();

async function routeFor(text: string): Promise<string | null> {
  const out = await provider.complete({ messages: [msg("user", text)], tools: [] });
  return out.toolCalls?.[0]?.name ?? null;
}

describe("MockChatProvider keyword routing — Increment 1 pins (exact question → exact tool)", () => {
  const PINS: ReadonlyArray<readonly [string, string]> = [
    ["Show me the trial balance", "get_trial_balance"],
    ["What is the balance sheet?", "get_balance_sheet"],
    ["How is the P&L this month?", "get_pnl"],
    ["Profit and loss summary please", "get_pnl"],
    ["What is my current AR/AP aging?", "get_dashboard_summary"],
    ["Who owes us money?", "get_dashboard_summary"],
    ["Bank account balances?", "list_bank_accounts"],
    ["Reconciliation status?", "get_reconciliation_status"],
    ["Which tax filings are due this month?", "list_tax_registrations"],
    ["List the journal entries", "list_journal_entries"],
    ["Show recent invoices", "list_documents"],
    ["Any settlements pending?", "list_settlements"],
    ["List our customers", "search_contacts"],
    ["What items do we sell?", "list_items"],
    ["Pending drafts for approval?", "list_pending_drafts"],
    ["Show the chart of accounts", "list_accounts"],
  ];

  test("every pinned question routes to the pinned read-only tool", async () => {
    for (const [question, tool] of PINS) {
      expect(await routeFor(question), question).toBe(tool);
    }
  });

  test("specific phrases win over generic words (table order is load-bearing)", async () => {
    expect(await routeFor("What is the trial balance?")).toBe("get_trial_balance");
    expect(await routeFor("What is my bank balance?")).toBe("list_bank_accounts");
    expect(await routeFor("accounts receivable aging")).toBe("get_dashboard_summary");
  });

  test("no match → canned capability answer with no tool calls", async () => {
    const out = await provider.complete({ messages: [msg("user", "Hello there")], tools: [] });
    expect(out.toolCalls).toBeUndefined();
    expect(out.answer).toContain("I can answer questions");
  });
});

describe("MockChatProvider round-end signal (B2 single termination rule)", () => {
  test("TOOL_RESULT message → grounded answer + EMPTY toolCalls (loop stops on empty/absent)", async () => {
    const out = await provider.complete({
      messages: [
        msg("user", "What is my current AR/AP aging?"),
        msg(
          "assistant",
          `${TOOL_RESULT_PREFIX}${JSON.stringify({
            name: "get_dashboard_summary",
            result: { markdown: "| Total | 1234.56 |" },
          })}`,
        ),
      ],
      tools: [],
    });
    // Present-but-empty toolCalls: the loop's rule (absent OR empty → stop)
    // ends the round; the answer never carries a partial-data note.
    expect(out.toolCalls).toEqual([]);
    expect(out.answer).toContain("1234.56");
    expect(out.answer).not.toContain("partial data");
  });
});

describe("Gemini protocol translation (M2 marker → functionResponse mapping)", () => {
  test("full history maps faithfully: user text, TOOL_RESULT → functionResponse, prose → model", () => {
    const messages = [
      msg("user", "What is my current AR/AP aging?"),
      msg(
        "assistant",
        `${TOOL_RESULT_PREFIX}${JSON.stringify({
          name: "get_dashboard_summary",
          result: { markdown: "md" },
        })}`,
      ),
      msg("assistant", "Here is the summary"),
    ];
    const contents = messages.map(toGenContent);
    expect(contents[0]).toEqual({
      role: "user",
      parts: [{ text: "What is my current AR/AP aging?" }],
    });
    expect(contents[1]).toEqual({
      role: "user",
      parts: [
        { functionResponse: { name: "get_dashboard_summary", response: { markdown: "md" } } },
      ],
    });
    expect(contents[2]).toEqual({ role: "model", parts: [{ text: "Here is the summary" }] });
  });

  test("malformed TOOL_RESULT payload → unknown_tool with empty response (never throws)", () => {
    const content = toGenContent(msg("assistant", `${TOOL_RESULT_PREFIX}not-json`));
    expect(content.role).toBe("user");
    const part = content.parts?.[0] as { functionResponse?: { name: string; response: unknown } };
    expect(part.functionResponse?.name).toBe("unknown_tool");
    expect(part.functionResponse?.response).toEqual({});
  });
});

describe("buildChatProvider selection (mirrors the buildExtractor AI-mode guard)", () => {
  test("mock mode → MockChatProvider (zero API keys)", () => {
    expect(buildChatProvider("mock")).toBeInstanceOf(MockChatProvider);
  });

  test("gemini mode without a key → deterministic mock fallback", () => {
    expect(buildChatProvider("gemini", {})).toBeInstanceOf(MockChatProvider);
  });

  test("gemini mode with a key → GeminiChatProvider", () => {
    const built = buildChatProvider("gemini", { apiKey: "test-key-not-real" });
    expect(built).not.toBeInstanceOf(MockChatProvider);
  });
});

describe("AssistantChatMessageSchema", () => {
  test("accepts user|assistant with non-empty content; rejects tool role / empty content", () => {
    expect(AssistantChatMessageSchema.safeParse({ role: "tool", content: "x" }).success).toBe(
      false,
    );
    expect(AssistantChatMessageSchema.safeParse({ role: "user", content: "" }).success).toBe(false);
    expect(AssistantChatMessageSchema.safeParse({ role: "assistant", content: "x" }).success).toBe(
      true,
    );
  });
});
