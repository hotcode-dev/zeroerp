import { type Content, GoogleGenAI } from "@google/genai";
import { z } from "zod";

/**
 * Built-In AI Assistant — chat grounding contract.
 *
 * Increment 1: read-only tool grounding. Increment 2 adds the conversational
 * draft-staging write loop: the API loop may pass an optional `systemInstruction`
 * guardrail to every provider (see ChatProvider below).
 *
 * Message protocol shared by every ChatProvider and the API chat loop:
 * tool results are appended by the loop as assistant messages whose content
 * starts with TOOL_RESULT_PREFIX followed by a JSON `{ name, result }` payload.
 * Providers translate that marker into their native tool-result representation
 * (Gemini: `functionResponse` parts); the loop's single termination rule is
 * provider-agnostic — stop when `toolCalls` is absent or empty, regardless of
 * whether `answer` is empty.
 */
export const TOOL_RESULT_PREFIX = "TOOL_RESULT:";

export const AssistantChatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1),
});
export type AssistantChatMessage = z.infer<typeof AssistantChatMessageSchema>;

export interface AssistantToolCall {
  name: string;
  args: Record<string, unknown>;
}

/**
 * Plain JSON-schema description of a tool the provider may call — read-only
 * queries or, since Increment 2, the allowlisted draft-staging tools. Fed to
 * providers that need native function declarations (Gemini). Built by the API
 * chat loop from the MCP tool definitions; `parametersJson` is optional so a
 * conversion failure (cross-package zod instances) can never block a turn.
 */
export interface AssistantToolSpec {
  name: string;
  description: string;
  parametersJson?: Record<string, unknown>;
}

export interface AssistantChatOutput {
  answer: string;
  /** Present when the provider wants read-only tool execution to ground the answer. */
  toolCalls?: AssistantToolCall[];
  inputTokens?: number;
  outputTokens?: number;
}

export interface ChatProvider {
  complete(input: {
    messages: readonly AssistantChatMessage[];
    tools: readonly AssistantToolSpec[];
    /**
     * Optional guardrail/system prompt (Increment 2). Providers with a native
     * system channel (Gemini) apply it; providers that ignore it behave exactly
     * as Increment 1. A field — not a system-role message — because
     * AssistantChatMessageSchema only allows user/assistant roles.
     */
    systemInstruction?: string;
  }): Promise<AssistantChatOutput>;
}

function safeParseToolResult(raw: string): { name?: unknown; result?: unknown } | null {
  try {
    const parsed = JSON.parse(raw) as { name?: unknown; result?: unknown };
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Increment 1 only — deterministic keyword → tool routing stands in for real
 * grounding until the production chat model lands. The table is pinned
 * byte-for-byte in packages/ai/test/assistant.test.ts; extend it there first.
 * First match wins; order matters (specific phrases before generic words).
 */
const MOCK_KEYWORD_ROUTES: readonly { pattern: RegExp; tool: string }[] = [
  { pattern: /trial balance/i, tool: "get_trial_balance" },
  { pattern: /balance sheet/i, tool: "get_balance_sheet" },
  { pattern: /p&l|p and l|profit and loss|profit & loss|income statement/i, tool: "get_pnl" },
  {
    pattern: /\b(ar|ap)\b|aging|receivable|payable|owe[ds]?|overdue/i,
    tool: "get_dashboard_summary",
  },
  { pattern: /bank (?:account|balance)|cash at bank/i, tool: "list_bank_accounts" },
  { pattern: /reconcil/i, tool: "get_reconciliation_status" },
  { pattern: /\btax\b|pnd|pp\.?30|withholding|\bwht\b/i, tool: "list_tax_registrations" },
  { pattern: /journal entr/i, tool: "list_journal_entries" },
  { pattern: /invoice|receipt|\bbill\b|document/i, tool: "list_documents" },
  { pattern: /settlement|payment/i, tool: "list_settlements" },
  { pattern: /contact|customer|vendor|supplier|client/i, tool: "search_contacts" },
  { pattern: /\bitems?\b|product|\bsku\b|stock/i, tool: "list_items" },
  { pattern: /pending draft|\bdrafts?\b|approval/i, tool: "list_pending_drafts" },
  { pattern: /chart of accounts|\baccounts?\b/i, tool: "list_accounts" },
];

const MOCK_FALLBACK_ANSWER =
  "I can answer questions about your live books — AR/AP aging, trial balance, P&L, balance " +
  "sheet, bank accounts, reconciliation, tax registrations, documents, settlements, contacts, " +
  "items and pending drafts. What would you like to know?";

/**
 * Zero-config deterministic provider for `ZEROERP_AI_MODE=mock` (default): routes
 * data questions to a single read-only tool, then renders the tool's live
 * markdown as the grounded answer and signals round end with an empty
 * `toolCalls` array (the loop stops on empty/absent toolCalls regardless of
 * answer content).
 */
export class MockChatProvider implements ChatProvider {
  async complete({
    messages,
  }: {
    messages: readonly AssistantChatMessage[];
    tools: readonly AssistantToolSpec[];
  }): Promise<AssistantChatOutput> {
    // Grounding phase: the loop appended a TOOL_RESULT: message — render the
    // live result and end the round (empty toolCalls = loop termination).
    const resultMsg = [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && m.content.startsWith(TOOL_RESULT_PREFIX));
    if (resultMsg) {
      const payload = safeParseToolResult(resultMsg.content.slice(TOOL_RESULT_PREFIX.length));
      const result = payload?.result as { markdown?: unknown } | undefined;
      const markdown =
        typeof result?.markdown === "string" && result.markdown.length > 0 ? result.markdown : null;
      return {
        answer: markdown
          ? `Here is what your books show:\n\n${markdown}`
          : "No matching read-only data was returned for this question.",
        // Round-end signal: explicitly empty toolCalls (the loop's single
        // termination rule stops on absent OR empty, regardless of answer).
        toolCalls: [],
      };
    }

    // Routing phase: deterministic keyword → single read-only tool call.
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const text = lastUser?.content ?? "";
    const route = MOCK_KEYWORD_ROUTES.find((r) => r.pattern.test(text));
    if (route) {
      return { answer: "", toolCalls: [{ name: route.tool, args: {} }] };
    }
    return { answer: MOCK_FALLBACK_ANSWER };
  }
}

const DEFAULT_CHAT_MODEL = "gemini-2.5-flash";

/**
 * M2 protocol translation (provider-internal): the shared TOOL_RESULT: marker
 * becomes a native `functionResponse` part (role `user`), assistant prose
 * becomes `model` content, and user text stays `user` — so Gemini receives a
 * faithful function-calling round-trip (full history, including every prior
 * tool-result turn) instead of assistant prose. Exported as the pinned,
 * side-effect-free test seam for this mapping.
 */
export function toGenContent(message: AssistantChatMessage): Content {
  if (message.role === "user") {
    return { role: "user", parts: [{ text: message.content }] };
  }
  if (message.content.startsWith(TOOL_RESULT_PREFIX)) {
    const payload = safeParseToolResult(message.content.slice(TOOL_RESULT_PREFIX.length));
    const name = typeof payload?.name === "string" ? payload.name : "unknown_tool";
    const response = (payload?.result ?? {}) as Record<string, unknown>;
    return { role: "user", parts: [{ functionResponse: { name, response } }] };
  }
  return { role: "model", parts: [{ text: message.content }] };
}

/**
 * Gemini-backed provider reusing `@google/genai` + `ZEROERP_AI_PRIMARY_MODEL`,
 * mirroring the VisionProvider pattern. Selected by `buildChatProvider` only
 * when `ZEROERP_AI_MODE=gemini` AND a key is configured (worker.ts precedent).
 */
export class GeminiChatProvider implements ChatProvider {
  private readonly ai: GoogleGenAI;
  private readonly model: string;

  constructor(apiKey: string, model: string = DEFAULT_CHAT_MODEL) {
    this.ai = new GoogleGenAI({ apiKey });
    this.model = model;
  }

  async complete({
    messages,
    tools,
    systemInstruction,
  }: {
    messages: readonly AssistantChatMessage[];
    tools: readonly AssistantToolSpec[];
    systemInstruction?: string;
  }): Promise<AssistantChatOutput> {
    const response = await this.ai.models.generateContent({
      model: this.model,
      contents: messages.map(toGenContent),
      config: {
        // Increment 2 guardrail channel: applied only when the loop supplies
        // one; absent → identical request shape to Increment 1.
        ...(systemInstruction ? { systemInstruction } : {}),
        tools: tools.map((t) => ({
          functionDeclarations: [
            {
              name: t.name,
              description: t.description,
              ...(t.parametersJson ? { parameters: t.parametersJson } : {}),
            },
          ],
        })),
        temperature: 0,
      },
    });

    const parts = response.candidates?.[0]?.content?.parts ?? [];
    const toolCalls = parts.flatMap((p) =>
      p.functionCall
        ? [
            {
              name: String(p.functionCall.name ?? ""),
              args: (p.functionCall.args ?? {}) as Record<string, unknown>,
            },
          ]
        : [],
    );

    return {
      answer: response.text ?? "",
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }
}

/**
 * Mirrors the `buildExtractor` AI-mode guard (apps/api/src/worker.ts): the
 * Gemini provider is used only when mode=gemini AND an API key is present;
 * every other configuration deterministically falls back to the mock.
 */
export function buildChatProvider(
  mode: "mock" | "gemini",
  opts: { apiKey?: string; model?: string } = {},
): ChatProvider {
  if (mode === "gemini" && opts.apiKey) {
    return new GeminiChatProvider(opts.apiKey, opts.model ?? DEFAULT_CHAT_MODEL);
  }
  return new MockChatProvider();
}
