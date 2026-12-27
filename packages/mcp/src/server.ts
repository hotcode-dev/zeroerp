import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  PingRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  McpGatewayPort,
  McpToolDefinition,
  TaxSnapshotQueryPort,
} from "@zeroerp/contracts/server";
import { z } from "zod";
import { buildZeroErpMcpTools } from "./tools.ts";

export interface McpSkillDescriptor {
  readonly moduleId: string;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly instructionsMarkdown: string;
}

export interface CreateMcpServerInput {
  gateway: McpGatewayPort;
  publicOrigin: string;
  extraTools?: readonly McpToolDefinition[];
  taxSnapshots?: TaxSnapshotQueryPort;
  skills?: readonly McpSkillDescriptor[];
}

function skillPromptName(skill: McpSkillDescriptor): string {
  return `${skill.moduleId}/${skill.id}`;
}

function skillResourceUri(skill: McpSkillDescriptor): string {
  return `zeroerp://skills/${skill.moduleId}/${skill.id}`;
}

function buildServerInstructions(skills: readonly McpSkillDescriptor[]): string {
  const lines = [
    "ZeroERP MCP server (entity-scoped, read + draft-only).",
    "Never claim a document is posted, approved, or sent: all write tools create drafts for human review in ZeroERP UI (always surface the returned review URL).",
    "When the user asks to approve, issue, or get a PDF for a draft/quotation/PO, call `request_human_confirmation` to generate a 1-click ZeroERP confirmation link (2nd step) where the human verifies, gets audit-logged, and downloads the PDF; use `get_confirmation_status` to check if they confirmed.",
    "Key workflows: use `draft_quotation` / `list_quotations` / `get_quotation` for customer Sales Quotations; `stage_invoice_draft` / `stage_expense_draft` / `stage_journal_draft` / `stage_payment_draft` for Approval Inbox drafts; `draft_purchase_requisition` / `draft_rfq` / `draft_rfq_quote` / `draft_purchase_order` / `stage_matched_bill_draft` for Procurement.",
  ];
  if (skills.length > 0) {
    lines.push(
      "",
      "Available ZeroERP skills (read via MCP prompts, `zeroerp://skills/...` resources, or `list_module_skills`):",
      ...skills.map((s) => `- ${skillPromptName(s)} (${s.name}): ${s.description}`),
    );
  }
  return lines.join("\n");
}

/**
 * Instantiates a fresh, stateless `Server` bound strictly to one request/session's
 * `(orgId, entityId)` `McpGatewayPort`. Must be created per HTTP request to prevent
 * concurrent transport/tenant corruption.
 */
export function createZeroErpMcpServer(input: CreateMcpServerInput): Server {
  const tools = buildZeroErpMcpTools(input.gateway, {
    publicOrigin: input.publicOrigin,
    ...(input.extraTools ? { extraTools: input.extraTools } : {}),
    ...(input.taxSnapshots ? { taxSnapshots: input.taxSnapshots } : {}),
  });
  const byName = new Map(tools.map((t) => [t.name, t]));
  const skills = input.skills ?? [];
  const skillsByPromptName = new Map(skills.map((s) => [skillPromptName(s), s]));
  const skillsByUri = new Map(skills.map((s) => [skillResourceUri(s), s]));

  const server = new Server(
    { name: "zeroerp-mcp", version: "0.1.0" },
    {
      capabilities: {
        tools: {},
        ...(skills.length > 0 ? { prompts: {}, resources: {} } : {}),
      },
      instructions: buildServerInstructions(skills),
    },
  );

  server.setRequestHandler(PingRequestSchema, async () => ({}));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.inputSchema) as Record<string, unknown>,
    })),
  }));

  if (skills.length > 0) {
    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: skills.map((s) => ({
        name: skillPromptName(s),
        title: s.name,
        description: s.description,
      })),
    }));

    server.setRequestHandler(GetPromptRequestSchema, async (req) => {
      const skill = skillsByPromptName.get(req.params.name);
      if (!skill) {
        throw new Error(`Unknown ZeroERP skill prompt: ${req.params.name}`);
      }
      return {
        description: skill.description,
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `# ${skill.name}\n\n${skill.description}\n\n${skill.instructionsMarkdown}`,
            },
          },
        ],
      };
    });

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: skills.map((s) => ({
        uri: skillResourceUri(s),
        name: skillPromptName(s),
        title: s.name,
        description: s.description,
        mimeType: "text/markdown",
      })),
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
      const skill = skillsByUri.get(req.params.uri);
      if (!skill) {
        throw new Error(`Unknown ZeroERP skill resource: ${req.params.uri}`);
      }
      return {
        contents: [
          {
            uri: req.params.uri,
            mimeType: "text/markdown",
            text: `# ${skill.name}\n\n${skill.description}\n\n${skill.instructionsMarkdown}`,
          },
        ],
      };
    });
  }

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = byName.get(req.params.name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown MCP tool: ${req.params.name}` }],
      };
    }
    try {
      const res = await tool.execute(req.params.arguments ?? {}, {
        gateway: input.gateway,
        ...(input.taxSnapshots ? { taxSnapshots: input.taxSnapshots } : {}),
      });
      const text =
        res.approvalUrl && !res.markdown.includes(res.approvalUrl)
          ? `${res.markdown}\n\nReview in ZeroERP: ${res.approvalUrl}`
          : res.markdown;
      return {
        content: [{ type: "text", text }],
      };
    } catch (err) {
      const conflict = (err as { conflict?: unknown })?.conflict;
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: conflict
              ? JSON.stringify(conflict)
              : err instanceof Error
                ? err.message
                : String(err),
          },
        ],
      };
    }
  });

  return server;
}

export async function runMcpStdio(input: CreateMcpServerInput): Promise<void> {
  const server = createZeroErpMcpServer(input);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export interface HttpMcpSecurityConfig {
  allowedHosts: readonly string[];
  allowedOrigins: readonly string[];
}

export function validateMcpHttpHeaders(req: Request, security: HttpMcpSecurityConfig): boolean {
  const host = (req.headers.get("host") ?? "").toLowerCase();
  if (!host) return false;
  const hostname = host.replace(/:\d+$/, "");
  const hostAllowed = security.allowedHosts.some((h) => {
    const allowed = h.toLowerCase();
    return allowed === host || (!allowed.includes(":") && allowed === hostname);
  });
  if (!hostAllowed) {
    return false;
  }
  const origin = req.headers.get("origin");
  if (origin && !security.allowedOrigins.some((o) => o.toLowerCase() === origin.toLowerCase())) {
    return false;
  }
  return true;
}

/**
 * Handles a single stateless Streamable HTTP MCP request with Host + Origin validation
 * and a dedicated per-request `Server` + `WebStandardStreamableHTTPServerTransport`.
 */
export async function handleStatelessMcpHttpRequest(
  req: Request,
  input: CreateMcpServerInput,
  security: HttpMcpSecurityConfig,
): Promise<Response> {
  if (!validateMcpHttpHeaders(req, security)) {
    return new Response(JSON.stringify({ error: "FORBIDDEN_HOST_OR_ORIGIN" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  }

  const server = createZeroErpMcpServer(input);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
}
