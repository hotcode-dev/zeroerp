import { FiscalDateSchema, UuidSchema } from "@zeroerp/contracts";
import type {
  McpGatewayPort,
  McpToolDefinition,
  TaxSnapshotQueryPort,
} from "@zeroerp/contracts/server";
import { z } from "zod";

function toMarkdownTable(headers: string[], rows: string[][]): string {
  const head = `| ${headers.join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
  return `${head}\n${sep}${body ? `\n${body}` : ""}`;
}

export interface CoreMcpToolsOptions {
  publicOrigin: string;
  extraTools?: readonly McpToolDefinition[];
  taxSnapshots?: TaxSnapshotQueryPort;
}

/**
 * Builds ZeroERP's strictly Read+Draft-Only MCP tool list.
 * Never registers approve, post, void, period-lock, or admin tools.
 */
export function buildZeroErpMcpTools(
  gateway: McpGatewayPort,
  opts: CoreMcpToolsOptions,
): McpToolDefinition[] {
  const baseUrl = opts.publicOrigin.replace(/\/$/, "");

  const coreTools: McpToolDefinition[] = [
    {
      name: "get_trial_balance",
      description: "Read-only Trial Balance for the session-bound entity and date range.",
      readOnly: true,
      inputSchema: z.object({
        fromDate: FiscalDateSchema,
        toDate: FiscalDateSchema,
      }),
      async execute(rawArgs) {
        const { fromDate, toDate } = z
          .object({ fromDate: FiscalDateSchema, toDate: FiscalDateSchema })
          .parse(rawArgs);
        const rows = await gateway.getTrialBalance(fromDate, toDate);
        const md = toMarkdownTable(
          ["Code", "Account", "Period Dr", "Period Cr", "Closing Dr", "Closing Cr"],
          rows.map((r) => [
            r.code,
            r.nameEn,
            r.periodDebit,
            r.periodCredit,
            r.closingDebit,
            r.closingCredit,
          ]),
        );
        return { markdown: md };
      },
    },
    {
      name: "list_documents",
      description: "Read-only bounded list (max 100) of posted operational documents.",
      readOnly: true,
      inputSchema: z.object({
        docType: z.string().optional(),
        status: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(25),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            docType: z.string().optional(),
            status: z.string().optional(),
            limit: z.number().int().min(1).max(100).default(25),
          })
          .parse(rawArgs);
        const docs = await gateway.listDocuments({
          limit: args.limit,
          ...(args.docType ? { docType: args.docType } : {}),
          ...(args.status ? { status: args.status } : {}),
        });
        const md = toMarkdownTable(
          ["Number", "Type", "Status", "Date", "Currency", "Total"],
          docs.map((d) => [
            String(d.doc_number ?? ""),
            String(d.doc_type ?? ""),
            String(d.status ?? ""),
            String(d.issue_date ?? ""),
            String(d.currency ?? ""),
            String(d.grand_total_tx ?? ""),
          ]),
        );
        return { markdown: md };
      },
    },
    {
      name: "list_pending_drafts",
      description: "Read-only bounded list of pending operational drafts awaiting human approval.",
      readOnly: true,
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(25),
      }),
      async execute(rawArgs) {
        const { limit } = z
          .object({ limit: z.number().int().min(1).max(100).default(25) })
          .parse(rawArgs);
        const drafts = await gateway.listPendingDrafts({ limit });
        const md = toMarkdownTable(
          ["Draft ID", "Kind", "Version", "Risk Tier", "Review Link"],
          drafts.map((d) => [
            d.id,
            d.kind,
            String(d.version),
            d.riskTier,
            `${baseUrl}/drafts/${d.id}`,
          ]),
        );
        return { markdown: md };
      },
    },
    {
      name: "search_contacts",
      description: "Read-only search over active contacts (sensitive PII is masked).",
      readOnly: true,
      inputSchema: z.object({
        query: z.string().min(1).max(100),
        limit: z.number().int().min(1).max(100).default(20),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            query: z.string().min(1).max(100),
            limit: z.number().int().min(1).max(100).default(20),
          })
          .parse(rawArgs);
        const contacts = await gateway.searchContacts(args);
        const md = toMarkdownTable(
          ["ID", "Name", "Type", "Legal Type", "Tax ID (Masked)"],
          contacts.map((c) => [
            String(c.id ?? ""),
            String(c.name ?? ""),
            String(c.contactType ?? ""),
            String(c.legalType ?? ""),
            String(c.taxIdMasked ?? "-"),
          ]),
        );
        return { markdown: md };
      },
    },
    {
      name: "stage_invoice_draft",
      description: "Stages a pending sales invoice draft in sys.drafts for human approval.",
      readOnly: false,
      inputSchema: z.object({
        contactId: UuidSchema,
        accountId: UuidSchema,
        docDate: FiscalDateSchema,
        currency: z.string().length(3).default("USD"),
        amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
        description: z.string().min(1),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            contactId: UuidSchema,
            accountId: UuidSchema,
            docDate: FiscalDateSchema,
            currency: z.string().length(3).default("USD"),
            amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
            description: z.string().min(1),
            idempotencyKey: z.string().min(1).optional(),
          })
          .parse(rawArgs);
        const { idempotencyKey, ...payload } = args;
        const draft = await gateway.stageDraft({
          moduleId: "core.invoicing",
          kind: "core.invoice",
          payload,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        const md = [
          toMarkdownTable(
            ["Draft ID", "Kind", "Amount", "Status", "Risk Tier"],
            [
              [
                draft.id,
                draft.kind,
                `${args.currency} ${args.amount}`,
                draft.status,
                draft.riskTier,
              ],
            ],
          ),
          "",
          `Review and approve in ZeroERP: ${approvalUrl}`,
        ].join("\n");
        return { markdown: md, approvalUrl };
      },
    },
    {
      name: "stage_expense_draft",
      description: "Stages a pending expense/bill draft in sys.drafts for human approval.",
      readOnly: false,
      inputSchema: z.object({
        contactId: UuidSchema,
        accountId: UuidSchema,
        docDate: FiscalDateSchema,
        currency: z.string().length(3).default("THB"),
        amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
        description: z.string().min(1),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            contactId: UuidSchema,
            accountId: UuidSchema,
            docDate: FiscalDateSchema,
            currency: z.string().length(3).default("THB"),
            amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
            description: z.string().min(1),
            idempotencyKey: z.string().min(1).optional(),
          })
          .parse(rawArgs);
        const { idempotencyKey, ...payload } = args;
        const draft = await gateway.stageDraft({
          moduleId: "core.expenses",
          kind: "core.expense",
          payload,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        const md = [
          toMarkdownTable(
            ["Draft ID", "Kind", "Amount", "Status", "Risk Tier"],
            [
              [
                draft.id,
                draft.kind,
                `${args.currency} ${args.amount}`,
                draft.status,
                draft.riskTier,
              ],
            ],
          ),
          "",
          `Review and approve in ZeroERP: ${approvalUrl}`,
        ].join("\n");
        return { markdown: md, approvalUrl };
      },
    },
    {
      name: "update_draft",
      description: "Updates a pending draft payload using optimistic expectedVersion CAS.",
      readOnly: false,
      inputSchema: z.object({
        draftId: UuidSchema,
        expectedVersion: z.number().int().positive(),
        payload: z.record(z.string(), z.unknown()),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            draftId: UuidSchema,
            expectedVersion: z.number().int().positive(),
            payload: z.record(z.string(), z.unknown()),
          })
          .parse(rawArgs);
        const draft = await gateway.updateDraft(args);
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        return {
          markdown: `Updated draft ${draft.id} to version ${draft.version}.\n\nReview: ${approvalUrl}`,
          approvalUrl,
        };
      },
    },
  ];

  return [...coreTools, ...(opts.extraTools ?? [])];
}
