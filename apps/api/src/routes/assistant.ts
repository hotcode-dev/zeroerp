import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type AssistantChatMessage,
  AssistantChatMessageSchema,
  type AssistantToolSpec,
  buildChatProvider,
  type ChatProvider,
  TOOL_RESULT_PREFIX,
} from "@zeroerp/ai";
import { todayFiscalDate, type UUIDv7 } from "@zeroerp/contracts";
import type { McpToolDefinition, McpToolRegistrationContext } from "@zeroerp/contracts/server";
import { buildZeroErpMcpTools } from "@zeroerp/mcp";
import type { AgingBuckets, DashboardSummary, ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";
import { runtimeUnavailableResponse } from "../middleware/error-response.ts";
import { principalHasPermission } from "../services/auth.service.ts";

/**
 * Max provider round-trips per assistant turn. Six rounds bounds worst-case
 * cost to 6x a single-turn chat; production telemetry on the `assistant_chat`
 * metric (sys.org_usage_ledger) will reveal if real usage approaches the cap —
 * lower MAX_TOOL_ROUNDS later if needed.
 */
const MAX_TOOL_ROUNDS = 6;

/**
 * Increment 2 — conversational draft staging (the write loop): exactly these
 * four EXISTING stage tools join the read-only surface (no new tools, no
 * schema/migration changes). The human-approval invariant is structural, not
 * conventional: the gateway hardcodes `pending` status (mcp-gateway.ts
 * stageDraft) and the 0002 trigger `trg_sys_drafts_mcp_guard` forbids the MCP
 * DB role from staging anything else — no posting path exists to relax.
 */
const STAGE_TOOL_ALLOWLIST: ReadonlySet<string> = new Set([
  "stage_invoice_draft",
  "stage_expense_draft",
  "stage_journal_draft",
  "stage_credit_note_draft",
]);

/**
 * Increment 2 guardrail prompt, delivered through the provider's optional
 * `systemInstruction` channel (never a system-role chat message —
 * AssistantChatMessageSchema only allows user/assistant roles). Mirrors the
 * MCP server instructions (packages/mcp/src/server.ts) and the builtin module
 * guidance (packages/core/src/modules/builtin-modules.ts): staging never posts,
 * sends, or approves; humans approve in the Drafts Inbox.
 */
const ASSISTANT_GUARDRAIL_INSTRUCTION = [
  "You are the ZeroERP built-in assistant. You may stage drafts (invoice, expense, journal, credit note) on the user's behalf,",
  "but you must never claim a document is posted, sent, or approved — you never post, send, or approve anything yourself.",
  "Every staged draft lands as pending in the Drafts Inbox (/inbox) awaiting human approval:",
  "always point the user to the Drafts Inbox to review and approve, and surface the returned review URL (/drafts/<id>).",
].join(" ");

const assistantChatRequestSchema = z.object({
  message: z.string().min(1).max(2000),
  // M3: history is capped at 20; the /assistant page additionally sends
  // messages.slice(-20) so a long conversation can never 400 mid-chat.
  history: z.array(AssistantChatMessageSchema).max(20).optional(),
});

const AssistantChatResponseSchema = z
  .object({
    answer: z.string(),
    toolCalls: z.array(z.string()),
    remaining: z.number().int().nonnegative(),
  })
  .openapi("AssistantChatResponse");

const assistantChatRoute = createRoute({
  method: "post",
  path: "/chat",
  tags: ["Assistant"],
  request: {
    body: { content: { "application/json": { schema: assistantChatRequestSchema } } },
  },
  responses: {
    200: {
      description:
        "Grounded read-only assistant answer; toolCalls lists the read-only tools executed.",
      content: { "application/json": { schema: AssistantChatResponseSchema } },
    },
    400: { description: "Validation error (message required, history capped at 20)" },
    403: { description: "Human actor with dashboard:read permission required" },
    429: { description: "Monthly assistant quota exceeded" },
    503: { description: "Runtime unavailable" },
  },
});

/**
 * Default args for read-only tools whose schemas require dates. Computed per
 * request from the fiscal today (month-to-date window for flow tools, as-of
 * today for point-in-time tools).
 */
function assistantDefaultArgs(): Record<string, Record<string, unknown>> {
  const today = todayFiscalDate();
  const monthStart = `${today.slice(0, 7)}-01`;
  return {
    get_trial_balance: { fromDate: monthStart, toDate: today },
    get_pnl: { fromDate: monthStart, toDate: today },
    get_balance_sheet: { asOfDate: today },
  };
}

function renderAgingMarkdown(title: string, b: AgingBuckets): string {
  return [
    `**${title}**`,
    "| Bucket | Amount |",
    "| --- | --- |",
    `| Current | ${b.current} |`,
    `| 1-30 days | ${b.days1To30} |`,
    `| 31-60 days | ${b.days31To60} |`,
    `| 61-90 days | ${b.days61To90} |`,
    `| 90+ days | ${b.days90Plus} |`,
    // The Total row renders totalBase verbatim (raw decimal string) so grounded
    // replies carry the exact dashboard figure without reformatting (spec N3).
    `| Total | ${b.totalBase} |`,
    `Open documents: ${b.openCount}`,
  ].join("\n");
}

function renderDashboardSummaryMarkdown(s: DashboardSummary): string {
  return [
    `### Close Cockpit Summary — ${s.legalName} (${s.functionalCurrency})`,
    renderAgingMarkdown("AR Aging (receivables)", s.arAging),
    "",
    renderAgingMarkdown("AP Aging (payables)", s.apAging),
    "",
    `Active period: ${s.activePeriod?.name ?? "none"} · Tax regime: ${s.taxRegime} · Pending drafts: ${s.readiness.pendingDraftsCount}`,
  ].join("\n");
}

/**
 * Assistant-local read-only dashboard tool. Rides through the existing
 * `CoreMcpToolsOptions.extraTools` hook (packages/mcp/src/tools.ts) instead of
 * a parallel renderer; bound to the request's org/entity via closure.
 */
function createDashboardSummaryTool(
  runtime: ZeroErpRuntime,
  orgId: UUIDv7,
  entityId: UUIDv7,
): McpToolDefinition {
  return {
    name: "get_dashboard_summary",
    description:
      "Read-only Close Cockpit summary: AR/AP aging buckets with totals, bank accounts, tax reminders and close readiness for the session-bound entity.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute() {
      const summary = await runtime.closeCockpit.getDashboardSummary(orgId, entityId);
      return { markdown: renderDashboardSummaryMarkdown(summary) };
    },
  };
}

function toToolSpec(tool: McpToolDefinition): AssistantToolSpec {
  let parametersJson: Record<string, unknown> | undefined;
  try {
    parametersJson = z.toJSONSchema(tool.inputSchema) as Record<string, unknown>;
  } catch {
    // Cross-package zod instances can refuse JSON-Schema conversion; the turn
    // still works — required date args come from assistantDefaultArgs().
  }
  return {
    name: tool.name,
    description: tool.description,
    ...(parametersJson ? { parametersJson } : {}),
  };
}

export function createAssistantRoutes(
  runtime: ZeroErpRuntime | null,
  opts: {
    aiMode: "mock" | "gemini";
    publicOrigin: string;
    /** Test seam: inject a scripted ChatProvider (loop/termination tests). */
    chatProvider?: ChatProvider;
  },
) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    // Mirror createDashboardRoutes (dashboard.ts): requirePermission subsumes
    // requireHuman via the shared humanActorGuard preamble (auth.ts). Without
    // this, any human principal could pull trial balance/P&L through tools the
    // UI would never show them (permission-bypass read path).
    app.use("*", requireEntity(db), requirePermission("dashboard:read"));
  }

  app.openapi(assistantChatRoute, async (c) => {
    if (!runtime) {
      return runtimeUnavailableResponse(c);
    }
    const body = c.req.valid("json") as {
      message: string;
      history?: AssistantChatMessage[];
    };
    const p = getPrincipal(c);
    const entityId = getEntityId(c);

    // M1: construct the gateway FIRST (503 guard) — a degraded config must
    // never burn the monthly assistant cap on turns that cannot answer.
    let gateway: ReturnType<ZeroErpRuntime["createMcpGateway"]>;
    try {
      gateway = runtime.createMcpGateway(p.orgId, entityId, "assistant-chat");
    } catch {
      return runtimeUnavailableResponse(c);
    }

    const quota = await runtime.usageQuota.checkAndConsume({
      orgId: p.orgId,
      entityId,
      metric: "assistant_chat",
      units: 1,
    });
    if (!quota.allowed) {
      return c.json(
        {
          code: "QUOTA_EXCEEDED",
          message: "Monthly assistant quota reached for this organization; try again next month.",
        },
        429,
      );
    }

    // Tool surface (Increment 2): the same gateway/service queries backing the
    // dashboard and the MCP server — read-only tools PLUS exactly the four
    // allowlisted draft-staging tools (STAGE_TOOL_ALLOWLIST). Every other
    // write tool stays filtered out and is answered with the unavailable
    // guard below. Staged drafts land as `pending` in sys.drafts / /inbox for
    // human approval; no posting path is added here (audit Major 1: the
    // default mock deployment still answers Increment-1-style — staging turns
    // require a real provider, which is the only channel that emits toolCalls).
    const taxSnapshots = runtime.createTaxSnapshotPort(p.orgId);
    const coreTools = buildZeroErpMcpTools(gateway, {
      publicOrigin: opts.publicOrigin,
      taxSnapshots,
      extraTools: [createDashboardSummaryTool(runtime, p.orgId, entityId)],
    });
    const toolMap = new Map(
      coreTools
        .filter((t) => t.readOnly || STAGE_TOOL_ALLOWLIST.has(t.name))
        .map((t) => [t.name, t] as const),
    );

    const provider: ChatProvider =
      opts.chatProvider ??
      buildChatProvider(opts.aiMode, {
        ...(process.env.GEMINI_API_KEY ? { apiKey: process.env.GEMINI_API_KEY } : {}),
        ...(process.env.ZEROERP_AI_PRIMARY_MODEL
          ? { model: process.env.ZEROERP_AI_PRIMARY_MODEL }
          : {}),
      });

    const messages: AssistantChatMessage[] = [
      ...(body.history ?? []),
      { role: "user", content: body.message },
    ];
    const defaultArgs = assistantDefaultArgs();
    const toolNamesUsed: string[] = [];
    let answer = "";

    for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
      const out = await provider.complete({
        messages,
        // Full history (including every prior TOOL_RESULT: turn) is passed on
        // each iteration — Gemini keeps the grounding context (audit Major 2).
        tools: [...toolMap.values()].map(toToolSpec),
        // Increment 2 guardrail: never claim posted/sent/approved; point users
        // to the Drafts Inbox. Providers that ignore the field behave as
        // Increment 1 (MockChatProvider does).
        systemInstruction: ASSISTANT_GUARDRAIL_INSTRUCTION,
      });
      // B2 single termination rule: stop when toolCalls is absent or empty,
      // regardless of whether answer is empty.
      if (!out.toolCalls || out.toolCalls.length === 0) {
        answer = out.answer;
        break;
      }
      if (round === MAX_TOOL_ROUNDS) {
        // Round-cap exhaustion is the ONLY place the partial-data note applies.
        answer = `${out.answer}\n\n_Note: answered from partial data — the assistant reached its ${MAX_TOOL_ROUNDS}-round tool limit._`;
        break;
      }
      for (const call of out.toolCalls) {
        const tool = toolMap.get(call.name);
        if (!tool) {
          // Write/hallucinated tools outside the allowlist are never executed.
          // The guard wording stays byte-identical for every non-allowlisted
          // tool (pinned by the allowlist test).
          messages.push({
            role: "assistant",
            content: `${TOOL_RESULT_PREFIX}${JSON.stringify({
              name: call.name,
              result: {
                markdown: `Tool '${call.name}' is not available to the assistant (read-only surface).`,
              },
            })}`,
          });
          continue;
        }
        // Increment 2 AC4 — execution-time refusal: the MCP gateway performs
        // NO permission checks, so the loop enforces the underlying stage
        // permission here, mirroring the UI's requirePermission("drafts:write")
        // gate on the drafts routes. Scope assumption (audit Major 2): the only
        // non-readOnly tools in this map are the four allowlisted stage tools,
        // all gated by drafts:write — when Increment 4 admits other write tool
        // families, replace this single check with a per-tool permission map.
        if (!tool.readOnly && !principalHasPermission(p, "drafts:write", entityId)) {
          messages.push({
            role: "assistant",
            content: `${TOOL_RESULT_PREFIX}${JSON.stringify({
              name: call.name,
              result: {
                markdown: `Tool '${call.name}' was not executed: your role lacks the drafts:write permission required to stage drafts. Ask an administrator to grant it, then try again.`,
              },
            })}`,
          });
          continue;
        }
        const ctx: McpToolRegistrationContext = { gateway, taxSnapshots };
        try {
          const result = await tool.execute(
            { ...defaultArgs[call.name], ...(call.args ?? {}) },
            ctx,
          );
          toolNamesUsed.push(call.name);
          messages.push({
            role: "assistant",
            content: `${TOOL_RESULT_PREFIX}${JSON.stringify({ name: call.name, result })}`,
          });
        } catch (err) {
          // Error containment: a failing tool never 500s the turn. Mirrors the
          // MCP server's catch (packages/mcp/src/server.ts) — serialize
          // err.conflict when present so a draft-conflict result carries the
          // same detail (audit Nit 2).
          const conflict = (err as { conflict?: unknown })?.conflict;
          const detail = conflict
            ? JSON.stringify(conflict)
            : err instanceof Error
              ? err.message
              : String(err);
          messages.push({
            role: "assistant",
            content: `${TOOL_RESULT_PREFIX}${JSON.stringify({
              name: call.name,
              result: { markdown: `Tool '${call.name}' failed: ${detail}` },
            })}`,
          });
        }
      }
    }

    return c.json({ answer, toolCalls: toolNamesUsed, remaining: quota.remaining }, 200);
  });

  return app;
}
