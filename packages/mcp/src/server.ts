import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type {
  McpGatewayPort,
  McpToolDefinition,
  TaxSnapshotQueryPort,
} from "@zeroerp/contracts/server";
import { z } from "zod";
import { buildZeroErpMcpTools } from "./tools.ts";

export interface CreateMcpServerInput {
  gateway: McpGatewayPort;
  publicOrigin: string;
  extraTools?: readonly McpToolDefinition[];
  taxSnapshots?: TaxSnapshotQueryPort;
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

  const server = new Server(
    { name: "zeroerp-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.inputSchema) as Record<string, unknown>,
    })),
  }));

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
      return {
        content: [{ type: "text", text: res.markdown }],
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
