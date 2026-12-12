import type { z } from "zod";
import type { McpGatewayPort, TaxSnapshotQueryPort } from "./ports.ts";

export interface McpToolRegistrationContext {
  readonly gateway: McpGatewayPort;
  readonly taxSnapshots?: TaxSnapshotQueryPort;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType;
  readonly readOnly: boolean;
  execute(
    args: unknown,
    ctx: McpToolRegistrationContext,
  ): Promise<{ markdown: string; approvalUrl?: string }>;
}
