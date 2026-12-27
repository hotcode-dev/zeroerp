import {
  CounterpartyLegalTypeSchema,
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  TaxPointSchema,
  UuidSchema,
} from "@zeroerp/contracts";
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
 * Builds ZeroERP's entity-scoped MCP tool list covering full read queries,
 * draft staging/reject/restore, and reversible (soft-archive/restore) master-data CRUD.
 * Never registers approve, post, period-lock, or hard-delete tools.
 */
export function buildZeroErpMcpTools(
  gateway: McpGatewayPort,
  opts: CoreMcpToolsOptions,
): McpToolDefinition[] {
  const baseUrl = opts.publicOrigin.replace(/\/$/, "");

  const coreTools: McpToolDefinition[] = [
    // ── Read Tools ──────────────────────────────────────────────────────────
    {
      name: "get_entity",
      description: "Read-only profile of the session-bound legal entity.",
      readOnly: true,
      inputSchema: z.object({}),
      async execute() {
        const entity = await gateway.getEntity();
        if (!entity) return { markdown: "Entity not found." };
        return {
          markdown: toMarkdownTable(
            ["ID", "Legal Name", "Type", "Currency", "Pack", "Branch", "Active"],
            [
              [
                String(entity.id ?? ""),
                String(entity.legal_name ?? ""),
                String(entity.legal_type ?? ""),
                String(entity.functional_currency ?? ""),
                String(entity.active_pack_id ?? ""),
                String(entity.branch_code ?? ""),
                String(entity.is_active ?? true),
              ],
            ],
          ),
        };
      },
    },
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
      name: "get_pnl",
      description: "Read-only Profit & Loss statement for the session-bound entity and date range.",
      readOnly: true,
      inputSchema: z.object({
        fromDate: FiscalDateSchema,
        toDate: FiscalDateSchema,
      }),
      async execute(rawArgs) {
        const { fromDate, toDate } = z
          .object({ fromDate: FiscalDateSchema, toDate: FiscalDateSchema })
          .parse(rawArgs);
        const pnl = await gateway.getPnl(fromDate, toDate);
        return {
          markdown: [
            `### Profit & Loss (${fromDate} to ${toDate})`,
            toMarkdownTable(
              ["Total Revenue", "Total Expense", "Net Income"],
              [
                [
                  String(pnl.totalRevenue ?? "0.00"),
                  String(pnl.totalExpenses ?? "0.00"),
                  String(pnl.netIncome ?? "0.00"),
                ],
              ],
            ),
          ].join("\n\n"),
        };
      },
    },
    {
      name: "get_balance_sheet",
      description: "Read-only Balance Sheet as of a fiscal date for the session-bound entity.",
      readOnly: true,
      inputSchema: z.object({
        asOfDate: FiscalDateSchema,
      }),
      async execute(rawArgs) {
        const { asOfDate } = z.object({ asOfDate: FiscalDateSchema }).parse(rawArgs);
        const bs = await gateway.getBalanceSheet(asOfDate);
        return {
          markdown: [
            `### Balance Sheet (as of ${asOfDate})`,
            toMarkdownTable(
              ["Total Assets", "Total Liabilities", "Total Equity"],
              [
                [
                  String(bs.totalAssets ?? "0.00"),
                  String(bs.totalLiabilities ?? "0.00"),
                  String(bs.totalEquity ?? "0.00"),
                ],
              ],
            ),
          ].join("\n\n"),
        };
      },
    },
    {
      name: "list_accounts",
      description: "Read-only Chart of Accounts (optionally including soft-archived accounts).",
      readOnly: true,
      inputSchema: z.object({
        includeArchived: z.boolean().default(false),
      }),
      async execute(rawArgs) {
        const args = z.object({ includeArchived: z.boolean().default(false) }).parse(rawArgs);
        const rows = await gateway.listAccounts(args);
        return {
          markdown: toMarkdownTable(
            ["ID", "Code", "Name (EN)", "Type", "Normal", "Active"],
            rows.map((a) => [
              String(a.id ?? ""),
              String(a.code ?? ""),
              String(a.name_en ?? ""),
              String(a.account_type ?? ""),
              String(a.normal_balance ?? ""),
              String(a.is_active ?? true),
            ]),
          ),
        };
      },
    },
    {
      name: "list_journal_entries",
      description: "Read-only bounded list (max 100) of immutable ledger journal entries.",
      readOnly: true,
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(25),
      }),
      async execute(rawArgs) {
        const args = z
          .object({ limit: z.number().int().min(1).max(100).default(25) })
          .parse(rawArgs);
        const entries = await gateway.listJournalEntries(args);
        return {
          markdown: toMarkdownTable(
            ["Entry ID", "Date", "Type", "Source", "Lines"],
            entries.map((e) => [
              String(e.id ?? ""),
              String(e.entry_date ?? ""),
              String(e.entry_type ?? ""),
              String(e.source_type ?? ""),
              String(Array.isArray(e.lines) ? e.lines.length : 0),
            ]),
          ),
        };
      },
    },
    {
      name: "list_fiscal_periods",
      description: "Read-only list of fiscal periods and open/soft_closed/locked statuses.",
      readOnly: true,
      inputSchema: z.object({}),
      async execute() {
        const periods = await gateway.listFiscalPeriods();
        return {
          markdown: toMarkdownTable(
            ["ID", "Name", "Start", "End", "Status"],
            periods.map((p) => [
              String(p.id ?? ""),
              String(p.name ?? ""),
              String(p.start_date ?? ""),
              String(p.end_date ?? ""),
              String(p.status ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "list_fx_rates",
      description: "Read-only bounded list (max 100) of recorded FX exchange rates.",
      readOnly: true,
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(25),
      }),
      async execute(rawArgs) {
        const args = z
          .object({ limit: z.number().int().min(1).max(100).default(25) })
          .parse(rawArgs);
        const rates = await gateway.listFxRates(args);
        return {
          markdown: toMarkdownTable(
            ["Pair", "Date", "Type", "Rate", "Source"],
            rates.map((r) => [
              `${String(r.base_currency ?? "")}/${String(r.quote_currency ?? "")}`,
              String(r.rate_date ?? ""),
              String(r.rate_type ?? ""),
              String(r.rate ?? ""),
              String(r.source ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "list_documents",
      description: "Read-only bounded list (max 100) of operational documents.",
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
          ["ID", "Number", "Type", "Status", "Date", "Currency", "Total", "Open Balance"],
          docs.map((d) => [
            String(d.id ?? ""),
            String(d.doc_number ?? ""),
            String(d.doc_type ?? ""),
            String(d.status ?? ""),
            String(d.issue_date ?? ""),
            String(d.currency ?? ""),
            String(d.grand_total_tx ?? ""),
            String(d.open_balance_tx ?? ""),
          ]),
        );
        return { markdown: md };
      },
    },
    {
      name: "get_document",
      description: "Read-only full detail of a commercial document including lines and tax lines.",
      readOnly: true,
      inputSchema: z.object({
        documentId: UuidSchema,
      }),
      async execute(rawArgs) {
        const { documentId } = z.object({ documentId: UuidSchema }).parse(rawArgs);
        const detail = await gateway.getDocument(documentId);
        if (!detail) return { markdown: `Document ${documentId} not found.` };
        return { markdown: `\`\`\`json\n${JSON.stringify(detail, null, 2)}\n\`\`\`` };
      },
    },
    {
      name: "list_settlements",
      description: "Read-only bounded list (max 100) of recorded payment settlements.",
      readOnly: true,
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(25),
      }),
      async execute(rawArgs) {
        const args = z
          .object({ limit: z.number().int().min(1).max(100).default(25) })
          .parse(rawArgs);
        const items = await gateway.listSettlements(args);
        return {
          markdown: toMarkdownTable(
            ["Payment ID", "Date", "Direction", "Currency", "Gross", "WHT", "Net Cash"],
            items.map((s) => [
              String(s.id ?? ""),
              String(s.payment_date ?? ""),
              String(s.direction ?? ""),
              String(s.currency ?? ""),
              String(s.gross_amount_tx ?? ""),
              String(s.wht_deducted_tx ?? ""),
              String(s.net_cash_tx ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "list_bank_accounts",
      description:
        "Read-only list of configured bank and payout accounts mapped to leaf GL accounts.",
      readOnly: true,
      inputSchema: z.object({}),
      async execute() {
        const items = await gateway.listBankAccounts();
        return {
          markdown: toMarkdownTable(
            ["ID", "Name", "Institution", "Currency", "GL Code", "Opening Balance", "Active"],
            items.map((b) => [
              String(b.id ?? ""),
              String(b.name ?? ""),
              String(b.institution_code ?? ""),
              String(b.currency ?? ""),
              String(b.gl_account_code ?? ""),
              String(b.opening_balance_tx ?? "0.00"),
              String(b.is_active ?? true),
            ]),
          ),
        };
      },
    },
    {
      name: "get_reconciliation_status",
      description:
        "Read-only bank statement reconciliation status (unmatched counts and native-currency balances) as of a date.",
      readOnly: true,
      inputSchema: z.object({
        bankAccountId: UuidSchema.optional(),
        asOfDate: FiscalDateSchema.optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            bankAccountId: UuidSchema.optional(),
            asOfDate: FiscalDateSchema.optional(),
          })
          .parse(rawArgs);
        const rows = await gateway.getReconciliationStatus({
          ...(args.bankAccountId ? { bankAccountId: args.bankAccountId } : {}),
          ...(args.asOfDate ? { asOfDate: args.asOfDate } : {}),
        });
        return {
          markdown: toMarkdownTable(
            [
              "Bank Account",
              "Currency",
              "As Of",
              "Statement Closing",
              "Ledger Closing",
              "Unmatched",
              "Partially Matched",
              "Matched",
            ],
            rows.map((r) => [
              String(r.name ?? ""),
              String(r.currency ?? ""),
              String(r.as_of_date ?? ""),
              String(r.statement_closing_tx ?? "0.00"),
              String(r.ledger_cash_closing_tx ?? "0.00"),
              String(r.unmatched_count ?? 0),
              String(r.partially_matched_count ?? 0),
              String(r.matched_count ?? 0),
            ]),
          ),
        };
      },
    },
    {
      name: "list_tax_registrations",
      description: "Read-only list of effective-dated entity tax registrations (VAT/non-VAT).",
      readOnly: true,
      inputSchema: z.object({}),
      async execute() {
        const regs = await gateway.listTaxRegistrations();
        return {
          markdown: toMarkdownTable(
            ["ID", "Regime", "From", "To", "Branch", "Registration No."],
            regs.map((r) => [
              String(r.id ?? ""),
              String(r.tax_regime ?? ""),
              String(r.effective_from ?? ""),
              String(r.effective_to ?? "open"),
              String(r.branch_code ?? ""),
              String(r.registration_number ?? "-"),
            ]),
          ),
        };
      },
    },
    {
      name: "list_modules",
      description: "Read-only list of organization modules and enabled states.",
      readOnly: true,
      inputSchema: z.object({}),
      async execute() {
        const mods = await gateway.listModules();
        return {
          markdown: toMarkdownTable(
            ["Module ID", "Built-in", "Enabled"],
            mods.map((m) => [
              String(m.module_id ?? ""),
              String(m.builtin ?? false),
              String(m.enabled ?? false),
            ]),
          ),
        };
      },
    },
    {
      name: "list_pending_drafts",
      description:
        "Read-only bounded list of pending drafts (optionally including soft-rejected drafts for restoration).",
      readOnly: true,
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(25),
        includeRejected: z.boolean().default(false),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            limit: z.number().int().min(1).max(100).default(25),
            includeRejected: z.boolean().default(false),
          })
          .parse(rawArgs);
        const drafts = await gateway.listPendingDrafts(args);
        const md = toMarkdownTable(
          ["Draft ID", "Kind", "Status", "Version", "Risk Tier", "Review Link"],
          drafts.map((d) => [
            d.id,
            d.kind,
            d.status,
            String(d.version),
            d.riskTier,
            `${baseUrl}/drafts/${d.id}`,
          ]),
        );
        return { markdown: md };
      },
    },
    {
      name: "get_draft",
      description: "Read-only full detail of a single draft including payload and warnings.",
      readOnly: true,
      inputSchema: z.object({
        draftId: UuidSchema,
      }),
      async execute(rawArgs) {
        const { draftId } = z.object({ draftId: UuidSchema }).parse(rawArgs);
        const draft = await gateway.getDraft(draftId);
        if (!draft) return { markdown: `Draft ${draftId} not found.` };
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        return {
          markdown: `\`\`\`json\n${JSON.stringify(draft, null, 2)}\n\`\`\`\n\nReview: ${approvalUrl}`,
          approvalUrl,
        };
      },
    },
    {
      name: "search_contacts",
      description:
        "Read-only search over contacts (PII masked; optionally includes soft-archived contacts).",
      readOnly: true,
      inputSchema: z.object({
        query: z.string().max(100).optional(),
        limit: z.number().int().min(1).max(100).default(20),
        includeArchived: z.boolean().default(false),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            query: z.string().max(100).optional(),
            limit: z.number().int().min(1).max(100).default(20),
            includeArchived: z.boolean().default(false),
          })
          .parse(rawArgs);
        const contacts = await gateway.searchContacts({
          limit: args.limit,
          includeArchived: args.includeArchived,
          ...(args.query ? { query: args.query } : {}),
        });
        const md = toMarkdownTable(
          ["ID", "Name", "Type", "Legal Type", "Tax ID (Masked)", "Active"],
          contacts.map((c) => [
            String(c.id ?? ""),
            String(c.name ?? ""),
            String(c.contactType ?? ""),
            String(c.legalType ?? ""),
            String(c.taxIdMasked ?? "-"),
            String(c.isActive ?? true),
          ]),
        );
        return { markdown: md };
      },
    },
    {
      name: "list_items",
      description: "Read-only list of catalog items (optionally including soft-archived items).",
      readOnly: true,
      inputSchema: z.object({
        includeArchived: z.boolean().default(false),
      }),
      async execute(rawArgs) {
        const args = z.object({ includeArchived: z.boolean().default(false) }).parse(rawArgs);
        const items = await gateway.listItems(args);
        return {
          markdown: toMarkdownTable(
            ["ID", "SKU", "Name", "Tax Point", "Unit Price", "Currency", "Active"],
            items.map((it) => [
              String(it.id ?? ""),
              String(it.sku ?? "-"),
              String(it.name ?? ""),
              String(it.default_tax_point ?? ""),
              String(it.unit_price ?? "-"),
              String(it.currency ?? "-"),
              String(it.is_active ?? true),
            ]),
          ),
        };
      },
    },

    // ── Draft Staging & Reversible Draft Lifecycle ──────────────────────────
    {
      name: "stage_invoice_draft",
      description: "Stages a pending sales invoice draft in sys.drafts for human approval.",
      readOnly: false,
      inputSchema: z.object({
        contactId: UuidSchema,
        accountId: UuidSchema,
        docDate: FiscalDateSchema,
        currency: CurrencyCodeSchema.default("USD"),
        amount: DecimalStringSchema,
        description: z.string().min(1),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            contactId: UuidSchema,
            accountId: UuidSchema,
            docDate: FiscalDateSchema,
            currency: CurrencyCodeSchema.default("USD"),
            amount: DecimalStringSchema,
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
        currency: CurrencyCodeSchema.default("THB"),
        amount: DecimalStringSchema,
        description: z.string().min(1),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            contactId: UuidSchema,
            accountId: UuidSchema,
            docDate: FiscalDateSchema,
            currency: CurrencyCodeSchema.default("THB"),
            amount: DecimalStringSchema,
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
      name: "stage_journal_draft",
      description: "Stages a pending manual journal draft in sys.drafts for human review.",
      readOnly: false,
      inputSchema: z.object({
        entryDate: FiscalDateSchema,
        description: z.string().min(1),
        currency: CurrencyCodeSchema.default("THB"),
        lines: z
          .array(
            z.object({
              accountId: UuidSchema,
              debit: DecimalStringSchema.default("0"),
              credit: DecimalStringSchema.default("0"),
            }),
          )
          .min(2),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            entryDate: FiscalDateSchema,
            description: z.string().min(1),
            currency: CurrencyCodeSchema.default("THB"),
            lines: z
              .array(
                z.object({
                  accountId: UuidSchema,
                  debit: DecimalStringSchema.default("0"),
                  credit: DecimalStringSchema.default("0"),
                }),
              )
              .min(2),
            idempotencyKey: z.string().min(1).optional(),
          })
          .parse(rawArgs);
        const { idempotencyKey, ...payload } = args;
        const draft = await gateway.stageDraft({
          moduleId: "core.ledger",
          kind: "core.journal",
          payload: { ...payload, docDate: args.entryDate },
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        return {
          markdown: `Staged journal draft ${draft.id} (${args.lines.length} lines).\n\nReview: ${approvalUrl}`,
          approvalUrl,
        };
      },
    },
    {
      name: "stage_credit_note_draft",
      description:
        "Stages a pending credit note draft referencing a commercial document for human review.",
      readOnly: false,
      inputSchema: z.object({
        parentDocumentId: UuidSchema,
        issueDate: FiscalDateSchema,
        amountTx: DecimalStringSchema,
        reasonCode: z.string().min(1),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            parentDocumentId: UuidSchema,
            issueDate: FiscalDateSchema,
            amountTx: DecimalStringSchema,
            reasonCode: z.string().min(1),
            idempotencyKey: z.string().min(1).optional(),
          })
          .parse(rawArgs);
        const { idempotencyKey, ...payload } = args;
        const draft = await gateway.stageDraft({
          moduleId: "core.invoicing",
          kind: "core.credit_note",
          payload: { ...payload, docDate: args.issueDate, amount: args.amountTx },
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        return {
          markdown: `Staged credit note draft ${draft.id} for document ${args.parentDocumentId}.\n\nReview: ${approvalUrl}`,
          approvalUrl,
        };
      },
    },
    {
      name: "stage_payment_draft",
      description: "Stages a pending payment/settlement draft for human review.",
      readOnly: false,
      inputSchema: z.object({
        direction: z.enum(["inbound", "outbound"]),
        contactId: UuidSchema,
        paymentDate: FiscalDateSchema,
        currency: CurrencyCodeSchema.default("THB"),
        grossAmountTx: DecimalStringSchema,
        netCashTx: DecimalStringSchema,
        bankFeeTx: DecimalStringSchema.default("0"),
        whtDeductedTx: DecimalStringSchema.default("0"),
        cashAccountId: UuidSchema,
        allocations: z
          .array(
            z.object({
              documentId: UuidSchema,
              allocatedDocCcy: DecimalStringSchema,
            }),
          )
          .min(1),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            direction: z.enum(["inbound", "outbound"]),
            contactId: UuidSchema,
            paymentDate: FiscalDateSchema,
            currency: CurrencyCodeSchema.default("THB"),
            grossAmountTx: DecimalStringSchema,
            netCashTx: DecimalStringSchema,
            bankFeeTx: DecimalStringSchema.default("0"),
            whtDeductedTx: DecimalStringSchema.default("0"),
            cashAccountId: UuidSchema,
            allocations: z
              .array(
                z.object({
                  documentId: UuidSchema,
                  allocatedDocCcy: DecimalStringSchema,
                }),
              )
              .min(1),
            idempotencyKey: z.string().min(1).optional(),
          })
          .parse(rawArgs);
        const { idempotencyKey, ...payload } = args;
        const draft = await gateway.stageDraft({
          moduleId: "core.settlements",
          kind: "core.payment",
          payload: { ...payload, docDate: args.paymentDate, amount: args.grossAmountTx },
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        return {
          markdown: `Staged payment draft ${draft.id} (${args.currency} ${args.grossAmountTx}).\n\nReview: ${approvalUrl}`,
          approvalUrl,
        };
      },
    },
    {
      name: "stage_advance_deposit_draft",
      description: "Stages a pending customer/vendor advance deposit draft for human review.",
      readOnly: false,
      inputSchema: z.object({
        contactId: UuidSchema,
        docDate: FiscalDateSchema,
        currency: CurrencyCodeSchema.default("THB"),
        amount: DecimalStringSchema,
        description: z.string().min(1),
        idempotencyKey: z.string().min(1).optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            contactId: UuidSchema,
            docDate: FiscalDateSchema,
            currency: CurrencyCodeSchema.default("THB"),
            amount: DecimalStringSchema,
            description: z.string().min(1),
            idempotencyKey: z.string().min(1).optional(),
          })
          .parse(rawArgs);
        const { idempotencyKey, ...payload } = args;
        const draft = await gateway.stageDraft({
          moduleId: "core.invoicing",
          kind: "core.advance_deposit",
          payload,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        const approvalUrl = `${baseUrl}/drafts/${draft.id}`;
        return {
          markdown: `Staged advance deposit draft ${draft.id} (${args.currency} ${args.amount}).\n\nReview: ${approvalUrl}`,
          approvalUrl,
        };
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
    {
      name: "reject_draft",
      description:
        "Soft-rejects a pending draft (reversible via restore_draft; never hard-deletes).",
      readOnly: false,
      inputSchema: z.object({
        draftId: UuidSchema,
      }),
      async execute(rawArgs) {
        const { draftId } = z.object({ draftId: UuidSchema }).parse(rawArgs);
        await gateway.rejectDraft(draftId);
        return {
          markdown: `Soft-rejected draft ${draftId}. You can restore it with \`restore_draft\`.`,
        };
      },
    },
    {
      name: "restore_draft",
      description: "Restores a previously soft-rejected draft back to pending status.",
      readOnly: false,
      inputSchema: z.object({
        draftId: UuidSchema,
      }),
      async execute(rawArgs) {
        const { draftId } = z.object({ draftId: UuidSchema }).parse(rawArgs);
        const restored = await gateway.restoreDraft(draftId);
        if (!restored) {
          return { markdown: `Draft ${draftId} was not in rejected status or not found.` };
        }
        const approvalUrl = `${baseUrl}/drafts/${restored.id}`;
        return {
          markdown: `Restored draft ${restored.id} back to pending.\n\nReview: ${approvalUrl}`,
          approvalUrl,
        };
      },
    },

    // ── Reversible Master-Data CRUD (Soft-Archive & Restore Only) ───────────
    {
      name: "create_contact",
      description: "Creates a customer or vendor contact in the session-bound entity.",
      readOnly: false,
      inputSchema: z.object({
        contactType: z.enum(["customer", "vendor", "both"]),
        legalType: CounterpartyLegalTypeSchema,
        name: z.string().min(1),
        nameLocal: z.string().optional(),
        taxId: z.string().optional(),
        subUnitCode: z.string().optional(),
        bankCode: z.string().optional(),
        bankAccountNo: z.string().optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            contactType: z.enum(["customer", "vendor", "both"]),
            legalType: CounterpartyLegalTypeSchema,
            name: z.string().min(1),
            nameLocal: z.string().optional(),
            taxId: z.string().optional(),
            subUnitCode: z.string().optional(),
            bankCode: z.string().optional(),
            bankAccountNo: z.string().optional(),
          })
          .parse(rawArgs);
        const created = await gateway.createContact({
          contactType: args.contactType,
          legalType: args.legalType,
          name: args.name,
          ...(args.nameLocal ? { nameLocal: args.nameLocal } : {}),
          ...(args.taxId ? { taxId: args.taxId } : {}),
          ...(args.subUnitCode ? { subUnitCode: args.subUnitCode } : {}),
          ...(args.bankCode ? { bankCode: args.bankCode } : {}),
          ...(args.bankAccountNo ? { bankAccountNo: args.bankAccountNo } : {}),
        });
        return { markdown: `Created contact **${args.name}** (\`${created.id}\`).` };
      },
    },
    {
      name: "update_contact",
      description: "Updates editable fields on an existing contact.",
      readOnly: false,
      inputSchema: z.object({
        contactId: UuidSchema,
        name: z.string().min(1).optional(),
        nameLocal: z.string().optional(),
        taxId: z.string().optional(),
        subUnitCode: z.string().optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            contactId: UuidSchema,
            name: z.string().min(1).optional(),
            nameLocal: z.string().optional(),
            taxId: z.string().optional(),
            subUnitCode: z.string().optional(),
          })
          .parse(rawArgs);
        await gateway.updateContact({
          contactId: args.contactId,
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.nameLocal !== undefined ? { nameLocal: args.nameLocal } : {}),
          ...(args.taxId !== undefined ? { taxId: args.taxId } : {}),
          ...(args.subUnitCode !== undefined ? { subUnitCode: args.subUnitCode } : {}),
        });
        return { markdown: `Updated contact \`${args.contactId}\`.` };
      },
    },
    {
      name: "archive_contact",
      description: "Soft-archives a contact (is_active = false; reversible via restore_contact).",
      readOnly: false,
      inputSchema: z.object({ contactId: UuidSchema }),
      async execute(rawArgs) {
        const { contactId } = z.object({ contactId: UuidSchema }).parse(rawArgs);
        await gateway.updateContact({ contactId, isActive: false });
        return {
          markdown: `Soft-archived contact \`${contactId}\`. Restore anytime with \`restore_contact\`.`,
        };
      },
    },
    {
      name: "restore_contact",
      description: "Restores a soft-archived contact back to active status.",
      readOnly: false,
      inputSchema: z.object({ contactId: UuidSchema }),
      async execute(rawArgs) {
        const { contactId } = z.object({ contactId: UuidSchema }).parse(rawArgs);
        await gateway.updateContact({ contactId, isActive: true });
        return { markdown: `Restored contact \`${contactId}\`.` };
      },
    },
    {
      name: "create_item",
      description: "Creates a product or service catalog item in the session-bound entity.",
      readOnly: false,
      inputSchema: z.object({
        sku: z.string().optional(),
        name: z.string().min(1),
        nameLocal: z.string().optional(),
        defaultTaxPoint: TaxPointSchema.default("cash"),
        defaultAccountId: UuidSchema.optional(),
        unitPrice: DecimalStringSchema.optional(),
        currency: CurrencyCodeSchema.optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            sku: z.string().optional(),
            name: z.string().min(1),
            nameLocal: z.string().optional(),
            defaultTaxPoint: TaxPointSchema.default("cash"),
            defaultAccountId: UuidSchema.optional(),
            unitPrice: DecimalStringSchema.optional(),
            currency: CurrencyCodeSchema.optional(),
          })
          .parse(rawArgs);
        const created = await gateway.createItem({
          name: args.name,
          defaultTaxPoint: args.defaultTaxPoint,
          ...(args.sku ? { sku: args.sku } : {}),
          ...(args.nameLocal ? { nameLocal: args.nameLocal } : {}),
          ...(args.defaultAccountId ? { defaultAccountId: args.defaultAccountId } : {}),
          ...(args.unitPrice ? { unitPrice: args.unitPrice } : {}),
          ...(args.currency ? { currency: args.currency } : {}),
        });
        return { markdown: `Created item **${args.name}** (\`${created.id}\`).` };
      },
    },
    {
      name: "update_item",
      description: "Updates editable fields on a catalog item.",
      readOnly: false,
      inputSchema: z.object({
        itemId: UuidSchema,
        name: z.string().min(1).optional(),
        nameLocal: z.string().optional(),
        defaultTaxPoint: TaxPointSchema.optional(),
        defaultAccountId: UuidSchema.optional(),
        unitPrice: DecimalStringSchema.optional(),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            itemId: UuidSchema,
            name: z.string().min(1).optional(),
            nameLocal: z.string().optional(),
            defaultTaxPoint: TaxPointSchema.optional(),
            defaultAccountId: UuidSchema.optional(),
            unitPrice: DecimalStringSchema.optional(),
          })
          .parse(rawArgs);
        await gateway.updateItem({
          itemId: args.itemId,
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.nameLocal !== undefined ? { nameLocal: args.nameLocal } : {}),
          ...(args.defaultTaxPoint !== undefined ? { defaultTaxPoint: args.defaultTaxPoint } : {}),
          ...(args.defaultAccountId !== undefined
            ? { defaultAccountId: args.defaultAccountId }
            : {}),
          ...(args.unitPrice !== undefined ? { unitPrice: args.unitPrice } : {}),
        });
        return { markdown: `Updated item \`${args.itemId}\`.` };
      },
    },
    {
      name: "archive_item",
      description: "Soft-archives a catalog item (is_active = false; reversible via restore_item).",
      readOnly: false,
      inputSchema: z.object({ itemId: UuidSchema }),
      async execute(rawArgs) {
        const { itemId } = z.object({ itemId: UuidSchema }).parse(rawArgs);
        await gateway.updateItem({ itemId, isActive: false });
        return {
          markdown: `Soft-archived item \`${itemId}\`. Restore anytime with \`restore_item\`.`,
        };
      },
    },
    {
      name: "restore_item",
      description: "Restores a soft-archived catalog item back to active status.",
      readOnly: false,
      inputSchema: z.object({ itemId: UuidSchema }),
      async execute(rawArgs) {
        const { itemId } = z.object({ itemId: UuidSchema }).parse(rawArgs);
        await gateway.updateItem({ itemId, isActive: true });
        return { markdown: `Restored item \`${itemId}\`.` };
      },
    },
    {
      name: "create_account",
      description: "Creates a new account in the entity Chart of Accounts.",
      readOnly: false,
      inputSchema: z.object({
        code: z.string().min(1).max(20),
        nameEn: z.string().min(1),
        nameLocal: z.string().optional(),
        accountType: z.enum(["asset", "liability", "equity", "revenue", "expense"]),
        normalBalance: z.enum(["debit", "credit"]),
      }),
      async execute(rawArgs) {
        const args = z
          .object({
            code: z.string().min(1).max(20),
            nameEn: z.string().min(1),
            nameLocal: z.string().optional(),
            accountType: z.enum(["asset", "liability", "equity", "revenue", "expense"]),
            normalBalance: z.enum(["debit", "credit"]),
          })
          .parse(rawArgs);
        const created = await gateway.createAccount({
          code: args.code,
          nameEn: args.nameEn,
          accountType: args.accountType,
          normalBalance: args.normalBalance,
          ...(args.nameLocal ? { nameLocal: args.nameLocal } : {}),
        });
        return { markdown: `Created account **${args.code} ${args.nameEn}** (\`${created.id}\`).` };
      },
    },
    {
      name: "archive_account",
      description:
        "Soft-archives a Chart of Accounts entry (is_active = false; reversible via restore_account).",
      readOnly: false,
      inputSchema: z.object({ accountId: UuidSchema }),
      async execute(rawArgs) {
        const { accountId } = z.object({ accountId: UuidSchema }).parse(rawArgs);
        await gateway.setAccountArchived(accountId, true);
        return {
          markdown: `Soft-archived account \`${accountId}\`. Restore anytime with \`restore_account\`.`,
        };
      },
    },
    {
      name: "restore_account",
      description: "Restores a soft-archived Chart of Accounts entry back to active status.",
      readOnly: false,
      inputSchema: z.object({ accountId: UuidSchema }),
      async execute(rawArgs) {
        const { accountId } = z.object({ accountId: UuidSchema }).parse(rawArgs);
        await gateway.setAccountArchived(accountId, false);
        return { markdown: `Restored account \`${accountId}\`.` };
      },
    },
    // ── Procurement Tools (Read + Trigger-Guarded Drafts) ───────────────────
    {
      name: "list_purchase_orders",
      description: "List entity Purchase Orders (optional status filter).",
      readOnly: true,
      inputSchema: z.object({
        status: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({ status: z.string().optional(), limit: z.number().int().optional() })
          .parse(rawArgs ?? {});
        const rows = await gateway.procurement.listPurchaseOrders({
          ...(args.status ? { status: args.status } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });
        if (rows.length === 0) return { markdown: "No purchase orders found." };
        return {
          markdown: toMarkdownTable(
            ["PO Number", "Vendor", "Date", "Status", "Total", "ID"],
            rows.map((r) => [
              String(r.po_number ?? ""),
              String(r.vendor_name ?? ""),
              String(r.order_date ?? ""),
              String(r.status ?? ""),
              `${String(r.currency ?? "")} ${String(r.grand_total_tx ?? "0.00")}`,
              String(r.id ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "get_purchase_order",
      description:
        "Inspect a Purchase Order with line items (match_mode, qty_ordered, qty_received_net, qty_billed), revisions, and receipts.",
      readOnly: true,
      inputSchema: z.object({ poId: UuidSchema }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const { poId } = z.object({ poId: UuidSchema }).parse(rawArgs);
        const po = await gateway.procurement.getPurchaseOrder(poId);
        if (!po) return { markdown: `Purchase Order \`${poId}\` not found.` };
        const header = po.header as Record<string, unknown>;
        const lines = (po.lines as Array<Record<string, unknown>>) ?? [];
        return {
          markdown: [
            `### ${String(header.po_number)} (Rev ${String(header.revision_no)}) — ${String(header.status)}`,
            `Vendor: **${String(header.vendor_name)}** | Date: ${String(header.order_date)} | Grand Total: **${String(header.currency)} ${String(header.grand_total_tx)}**`,
            "",
            toMarkdownTable(
              [
                "#",
                "Line ID",
                "Description",
                "Match",
                "Ordered",
                "Received",
                "Billed",
                "Unit Price",
              ],
              lines.map((l) => [
                String(l.line_no ?? ""),
                String(l.id ?? ""),
                String(l.description ?? ""),
                String(l.match_mode ?? ""),
                String(l.qty_ordered ?? "0"),
                String(l.qty_received_net ?? "0"),
                String(l.qty_billed ?? "0"),
                String(l.unit_price_tx ?? "0"),
              ]),
            ),
          ].join("\n"),
        };
      },
    },
    {
      name: "draft_purchase_order",
      description:
        "Creates a DRAFT Purchase Order visible in ZeroERP Procurement UI for human review & approval (never approves or sends).",
      readOnly: false,
      inputSchema: z.object({
        vendorId: UuidSchema,
        orderDate: FiscalDateSchema,
        expectedDeliveryDate: FiscalDateSchema.optional(),
        currency: CurrencyCodeSchema,
        notes: z.string().optional(),
        lines: z
          .array(
            z.object({
              itemId: UuidSchema.optional(),
              description: z.string().min(1),
              accountId: UuidSchema.optional(),
              matchMode: z.enum(["two_way", "three_way"]).optional(),
              qtyOrdered: DecimalStringSchema,
              unitPriceTx: DecimalStringSchema,
              budgetCategory: z.string().optional(),
            }),
          )
          .min(1),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({
            vendorId: UuidSchema,
            orderDate: FiscalDateSchema,
            expectedDeliveryDate: FiscalDateSchema.optional(),
            currency: CurrencyCodeSchema,
            notes: z.string().optional(),
            lines: z
              .array(
                z.object({
                  itemId: UuidSchema.optional(),
                  description: z.string().min(1),
                  accountId: UuidSchema.optional(),
                  matchMode: z.enum(["two_way", "three_way"]).optional(),
                  qtyOrdered: DecimalStringSchema,
                  unitPriceTx: DecimalStringSchema,
                  budgetCategory: z.string().optional(),
                }),
              )
              .min(1),
          })
          .parse(rawArgs);
        const created = await gateway.procurement.draftPurchaseOrder({
          vendorId: args.vendorId,
          orderDate: args.orderDate,
          ...(args.expectedDeliveryDate ? { expectedDeliveryDate: args.expectedDeliveryDate } : {}),
          currency: args.currency,
          ...(args.notes ? { notes: args.notes } : {}),
          lines: args.lines.map((l) => ({
            ...(l.itemId ? { itemId: l.itemId } : {}),
            description: l.description,
            ...(l.accountId ? { accountId: l.accountId } : {}),
            ...(l.matchMode ? { matchMode: l.matchMode } : {}),
            qtyOrdered: l.qtyOrdered,
            unitPriceTx: l.unitPriceTx,
            ...(l.budgetCategory ? { budgetCategory: l.budgetCategory } : {}),
          })),
        });
        return {
          markdown: `Created draft Purchase Order **${created.poNumber}** (\`${created.id}\`, total ${args.currency} ${created.grandTotalTx}). Ready for human review & approval.`,
          approvalUrl: `${baseUrl}/procurement/purchase-orders`,
        };
      },
    },
    {
      name: "list_goods_receipts",
      description:
        "List Goods Receipts (GRN) and Returns to Vendor (RTV) for the entity or a specific PO.",
      readOnly: true,
      inputSchema: z.object({
        purchaseOrderId: UuidSchema.optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({ purchaseOrderId: UuidSchema.optional(), limit: z.number().int().optional() })
          .parse(rawArgs ?? {});
        const rows = await gateway.procurement.listGoodsReceipts({
          ...(args.purchaseOrderId ? { purchaseOrderId: args.purchaseOrderId } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });
        if (rows.length === 0) return { markdown: "No goods receipts found." };
        return {
          markdown: toMarkdownTable(
            ["Number", "Type", "PO", "Vendor", "Date"],
            rows.map((r) => [
              String(r.receipt_number ?? ""),
              String(r.receipt_type ?? ""),
              String(r.po_number ?? ""),
              String(r.vendor_name ?? ""),
              String(r.receipt_date ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "list_vendor_catalog",
      description: "List active Vendor Catalog negotiated prices, SKUs, MOQs, and lead times.",
      readOnly: true,
      inputSchema: z.object({
        vendorId: UuidSchema.optional(),
        itemId: UuidSchema.optional(),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({ vendorId: UuidSchema.optional(), itemId: UuidSchema.optional() })
          .parse(rawArgs ?? {});
        const rows = await gateway.procurement.listVendorCatalog({
          ...(args.vendorId ? { vendorId: args.vendorId } : {}),
          ...(args.itemId ? { itemId: args.itemId } : {}),
        });
        if (rows.length === 0) return { markdown: "No vendor catalog items found." };
        return {
          markdown: toMarkdownTable(
            ["Item", "Vendor", "Vendor SKU", "Unit Price", "MOQ", "Lead (d)", "Preferred"],
            rows.map((r) => [
              String(r.item_name ?? ""),
              String(r.vendor_name ?? ""),
              String(r.vendor_sku ?? "—"),
              `${String(r.currency ?? "")} ${String(r.unit_price ?? "0")}`,
              String(r.moq ?? "1"),
              String(r.lead_time_days ?? "0"),
              r.is_preferred ? "Yes" : "No",
            ]),
          ),
        };
      },
    },
    {
      name: "list_purchase_requisitions",
      description: "List internal Purchase Requisitions (PR) for the entity.",
      readOnly: true,
      inputSchema: z.object({
        status: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({ status: z.string().optional(), limit: z.number().int().optional() })
          .parse(rawArgs ?? {});
        const rows = await gateway.procurement.listPurchaseRequisitions({
          ...(args.status ? { status: args.status } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });
        if (rows.length === 0) return { markdown: "No purchase requisitions found." };
        return {
          markdown: toMarkdownTable(
            ["PR Number", "Dept", "Date", "Status", "Est. Total", "ID"],
            rows.map((r) => [
              String(r.pr_number ?? ""),
              String(r.department ?? "—"),
              String(r.request_date ?? ""),
              String(r.status ?? ""),
              `${String(r.currency ?? "")} ${String(r.estimated_total_tx ?? "0.00")}`,
              String(r.id ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "draft_purchase_requisition",
      description: "Creates a DRAFT Purchase Requisition for human submission and approval.",
      readOnly: false,
      inputSchema: z.object({
        requestDate: FiscalDateSchema,
        neededByDate: FiscalDateSchema.optional(),
        currency: CurrencyCodeSchema,
        department: z.string().optional(),
        notes: z.string().optional(),
        lines: z
          .array(
            z.object({
              itemId: UuidSchema.optional(),
              preferredVendorId: UuidSchema.optional(),
              description: z.string().min(1),
              qtyRequested: DecimalStringSchema,
              estimatedUnitPriceTx: DecimalStringSchema.optional(),
              budgetCategory: z.string().optional(),
            }),
          )
          .min(1),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({
            requestDate: FiscalDateSchema,
            neededByDate: FiscalDateSchema.optional(),
            currency: CurrencyCodeSchema,
            department: z.string().optional(),
            notes: z.string().optional(),
            lines: z
              .array(
                z.object({
                  itemId: UuidSchema.optional(),
                  preferredVendorId: UuidSchema.optional(),
                  description: z.string().min(1),
                  qtyRequested: DecimalStringSchema,
                  estimatedUnitPriceTx: DecimalStringSchema.optional(),
                  budgetCategory: z.string().optional(),
                }),
              )
              .min(1),
          })
          .parse(rawArgs);
        const created = await gateway.procurement.draftPurchaseRequisition({
          requestDate: args.requestDate,
          ...(args.neededByDate ? { neededByDate: args.neededByDate } : {}),
          currency: args.currency,
          ...(args.department ? { department: args.department } : {}),
          ...(args.notes ? { notes: args.notes } : {}),
          lines: args.lines.map((l) => ({
            ...(l.itemId ? { itemId: l.itemId } : {}),
            ...(l.preferredVendorId ? { preferredVendorId: l.preferredVendorId } : {}),
            description: l.description,
            qtyRequested: l.qtyRequested,
            ...(l.estimatedUnitPriceTx ? { estimatedUnitPriceTx: l.estimatedUnitPriceTx } : {}),
            ...(l.budgetCategory ? { budgetCategory: l.budgetCategory } : {}),
          })),
        });
        return {
          markdown: `Created draft Purchase Requisition **${created.prNumber}** (\`${created.id}\`, est. ${args.currency} ${created.estimatedTotalTx}).`,
          approvalUrl: `${baseUrl}/procurement/requisitions`,
        };
      },
    },
    {
      name: "list_rfqs",
      description: "List Requests for Quotation (RFQs) for the entity.",
      readOnly: true,
      inputSchema: z.object({
        status: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({ status: z.string().optional(), limit: z.number().int().optional() })
          .parse(rawArgs ?? {});
        const rows = await gateway.procurement.listRfqs({
          ...(args.status ? { status: args.status } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });
        if (rows.length === 0) return { markdown: "No RFQs found." };
        return {
          markdown: toMarkdownTable(
            ["RFQ Number", "Title", "Issue Date", "Due Date", "Status", "ID"],
            rows.map((r) => [
              String(r.rfq_number ?? ""),
              String(r.title ?? ""),
              String(r.issue_date ?? ""),
              String(r.due_date ?? "—"),
              String(r.status ?? ""),
              String(r.id ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "get_rfq_comparison",
      description:
        "Returns side-by-side vendor quote comparison matrix for an RFQ with lowest price & fastest lead time flags.",
      readOnly: true,
      inputSchema: z.object({ rfqId: UuidSchema }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const { rfqId } = z.object({ rfqId: UuidSchema }).parse(rawArgs);
        const comp = await gateway.procurement.getRfqComparison(rfqId);
        if (!comp) return { markdown: `RFQ \`${rfqId}\` not found.` };
        const rfq = comp.rfq as Record<string, unknown>;
        const lines = (comp.lines as Array<Record<string, unknown>>) ?? [];
        const sections = lines.map((line) => {
          const quotes = (line.quotes as Array<Record<string, unknown>>) ?? [];
          const qTable =
            quotes.length === 0
              ? "_No quotes yet_"
              : toMarkdownTable(
                  ["Vendor", "Unit Price", "Qty", "Line Total", "Lead (d)", "Flags"],
                  quotes.map((q) => [
                    String(q.vendorName ?? ""),
                    `${String(q.currency ?? "")} ${String(q.unitPriceTx ?? "")}`,
                    String(q.qtyOffered ?? ""),
                    String(q.lineAmountTx ?? ""),
                    String(q.leadTimeDays ?? "—"),
                    [
                      q.isLowestPrice ? "Lowest Price" : "",
                      q.isFastestLead ? "Fastest" : "",
                      q.isAwarded ? "Awarded" : "",
                    ]
                      .filter(Boolean)
                      .join(", ") || "—",
                  ]),
                );
          return `#### #${String(line.lineNo)} ${String(line.description)} (Qty ${String(line.qtyRequested)})\n${qTable}`;
        });
        return {
          markdown: `### RFQ Comparison: ${String(rfq.rfq_number)} — ${String(rfq.title)}\n\n${sections.join("\n\n")}`,
        };
      },
    },
    {
      name: "draft_rfq",
      description:
        "Creates a DRAFT Request for Quotation (RFQ) with requested line items and optionally invited vendors for human review and dispatch.",
      readOnly: false,
      inputSchema: z.object({
        title: z.string().min(1).max(200),
        issueDate: FiscalDateSchema,
        dueDate: FiscalDateSchema.optional(),
        currency: CurrencyCodeSchema,
        notes: z.string().max(2000).optional(),
        vendorIds: z.array(UuidSchema).optional(),
        lines: z
          .array(
            z.object({
              requisitionLineId: UuidSchema.optional(),
              itemId: UuidSchema.optional(),
              description: z.string().min(1).max(500),
              qtyRequested: DecimalStringSchema,
              targetUnitPriceTx: DecimalStringSchema.optional(),
              budgetCategory: z.string().max(120).optional(),
            }),
          )
          .min(1),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({
            title: z.string().min(1).max(200),
            issueDate: FiscalDateSchema,
            dueDate: FiscalDateSchema.optional(),
            currency: CurrencyCodeSchema,
            notes: z.string().max(2000).optional(),
            vendorIds: z.array(UuidSchema).optional(),
            lines: z
              .array(
                z.object({
                  requisitionLineId: UuidSchema.optional(),
                  itemId: UuidSchema.optional(),
                  description: z.string().min(1).max(500),
                  qtyRequested: DecimalStringSchema,
                  targetUnitPriceTx: DecimalStringSchema.optional(),
                  budgetCategory: z.string().max(120).optional(),
                }),
              )
              .min(1),
          })
          .parse(rawArgs);
        const created = await gateway.procurement.draftRfq({
          title: args.title,
          issueDate: args.issueDate,
          ...(args.dueDate ? { dueDate: args.dueDate } : {}),
          currency: args.currency,
          ...(args.notes ? { notes: args.notes } : {}),
          ...(args.vendorIds ? { vendorIds: args.vendorIds } : {}),
          lines: args.lines.map((l) => ({
            ...(l.requisitionLineId ? { requisitionLineId: l.requisitionLineId } : {}),
            ...(l.itemId ? { itemId: l.itemId } : {}),
            description: l.description,
            qtyRequested: l.qtyRequested,
            ...(l.targetUnitPriceTx ? { targetUnitPriceTx: l.targetUnitPriceTx } : {}),
            ...(l.budgetCategory ? { budgetCategory: l.budgetCategory } : {}),
          })),
        });
        return {
          markdown: `Created draft RFQ **${created.rfqNumber}** (\`${created.id}\`, ${created.lineCount} line(s), ${created.vendorCount} invited vendor(s)). Ready for human review & dispatch.`,
          approvalUrl: `${baseUrl}/procurement/rfqs`,
        };
      },
    },
    {
      name: "draft_rfq_quote",
      description:
        "Records a DRAFT vendor quotation against an open RFQ for human review and award decision.",
      readOnly: false,
      inputSchema: z.object({
        rfqId: UuidSchema,
        vendorId: UuidSchema,
        quoteReference: z.string().optional(),
        quoteDate: FiscalDateSchema,
        currency: CurrencyCodeSchema,
        notes: z.string().optional(),
        lines: z
          .array(
            z.object({
              rfqLineId: UuidSchema,
              qtyOffered: DecimalStringSchema,
              unitPriceTx: DecimalStringSchema,
              leadTimeDays: z.number().int().min(0).optional(),
            }),
          )
          .min(1),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({
            rfqId: UuidSchema,
            vendorId: UuidSchema,
            quoteReference: z.string().optional(),
            quoteDate: FiscalDateSchema,
            currency: CurrencyCodeSchema,
            notes: z.string().optional(),
            lines: z
              .array(
                z.object({
                  rfqLineId: UuidSchema,
                  qtyOffered: DecimalStringSchema,
                  unitPriceTx: DecimalStringSchema,
                  leadTimeDays: z.number().int().min(0).optional(),
                }),
              )
              .min(1),
          })
          .parse(rawArgs);
        const created = await gateway.procurement.draftRfqQuote({
          rfqId: args.rfqId,
          vendorId: args.vendorId,
          ...(args.quoteReference ? { quoteReference: args.quoteReference } : {}),
          quoteDate: args.quoteDate,
          currency: args.currency,
          ...(args.notes ? { notes: args.notes } : {}),
          lines: args.lines.map((l) => ({
            rfqLineId: l.rfqLineId,
            qtyOffered: l.qtyOffered,
            unitPriceTx: l.unitPriceTx,
            ...(l.leadTimeDays !== undefined ? { leadTimeDays: l.leadTimeDays } : {}),
          })),
        });
        return {
          markdown: `Recorded draft vendor quote (\`${created.id}\`, total ${args.currency} ${created.totalTx}).`,
          approvalUrl: `${baseUrl}/procurement/rfqs`,
        };
      },
    },
    {
      name: "stage_matched_bill_draft",
      description:
        "Stages a Vendor Bill draft in Approval Inbox linked to Purchase Order line(s) and automatically runs 2-way/3-way variance evaluation.",
      readOnly: false,
      inputSchema: z.object({
        poId: UuidSchema,
        billDate: FiscalDateSchema,
        lines: z
          .array(
            z.object({
              poLineId: UuidSchema,
              quantity: DecimalStringSchema,
              unitPriceTx: DecimalStringSchema,
              accountId: UuidSchema,
            }),
          )
          .min(1),
      }),
      async execute(rawArgs) {
        if (!gateway.procurement) return { markdown: "Procurement gateway unavailable." };
        const args = z
          .object({
            poId: UuidSchema,
            billDate: FiscalDateSchema,
            lines: z
              .array(
                z.object({
                  poLineId: UuidSchema,
                  quantity: DecimalStringSchema,
                  unitPriceTx: DecimalStringSchema,
                  accountId: UuidSchema,
                }),
              )
              .min(1),
          })
          .parse(rawArgs);
        const res = await gateway.procurement.stageMatchedBillDraft(args);
        const statusNote = res.hasVarianceHold
          ? "**VARIANCE HOLD** (admin/owner override required)"
          : "Matched within tolerance";
        return {
          markdown: `Staged PO-matched Vendor Bill draft \`${res.draftId}\` — ${statusNote} (${res.warningCount} warning(s)).`,
          approvalUrl: `${baseUrl}/drafts/${res.draftId}`,
        };
      },
    },

    // ── Sales Quotations (Customer Quotes) ──────────────────────────────────
    {
      name: "list_quotations",
      description: "Read-only list of customer Sales Quotations for the entity.",
      readOnly: true,
      inputSchema: z.object({
        status: z
          .enum(["draft", "sent", "accepted", "declined", "expired", "converted", "cancelled"])
          .optional(),
        customerId: UuidSchema.optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      async execute(rawArgs) {
        if (!gateway.quotations) return { markdown: "Quotations gateway unavailable." };
        const args = z
          .object({
            status: z
              .enum(["draft", "sent", "accepted", "declined", "expired", "converted", "cancelled"])
              .optional(),
            customerId: UuidSchema.optional(),
            limit: z.number().int().min(1).max(100).optional(),
          })
          .parse(rawArgs ?? {});
        const rows = await gateway.quotations.listQuotations({
          ...(args.status ? { status: args.status } : {}),
          ...(args.customerId ? { customerId: args.customerId } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });
        if (rows.length === 0) return { markdown: "No sales quotations found." };
        return {
          markdown: toMarkdownTable(
            ["Number", "Customer", "Issue Date", "Valid Until", "Status", "Grand Total", "ID"],
            rows.map((r) => [
              String(r.quotation_number ?? ""),
              String(r.customer_name ?? ""),
              String(r.issue_date ?? ""),
              String(r.valid_until ?? "—"),
              String(r.status ?? ""),
              `${String(r.currency ?? "")} ${String(r.grand_total_tx ?? "0.00")}`,
              String(r.id ?? ""),
            ]),
          ),
        };
      },
    },
    {
      name: "get_quotation",
      description: "Read-only full detail of a customer Sales Quotation including line items.",
      readOnly: true,
      inputSchema: z.object({
        quotationId: UuidSchema,
      }),
      async execute(rawArgs) {
        if (!gateway.quotations) return { markdown: "Quotations gateway unavailable." };
        const { quotationId } = z.object({ quotationId: UuidSchema }).parse(rawArgs);
        const detail = await gateway.quotations.getQuotation(quotationId);
        if (!detail) return { markdown: `Quotation \`${quotationId}\` not found.` };
        const header = detail.header as Record<string, unknown>;
        const lines = (detail.lines as Array<Record<string, unknown>>) ?? [];
        return {
          markdown: [
            `### ${String(header.quotation_number)} — ${String(header.status)}`,
            `Customer: **${String(header.customer_name)}** | Issue: ${String(header.issue_date)} | Valid Until: ${String(header.valid_until ?? "—")} | Total: **${String(header.currency)} ${String(header.grand_total_tx)}**`,
            "",
            toMarkdownTable(
              ["#", "Description", "Qty", "Unit Price", "Discount", "Line Amount"],
              lines.map((l) => [
                String(l.line_no ?? ""),
                String(l.description ?? ""),
                String(l.quantity ?? "0"),
                String(l.unit_price_tx ?? "0"),
                String(l.discount_tx ?? "0.00"),
                String(l.line_amount_tx ?? "0.00"),
              ]),
            ),
          ].join("\n"),
        };
      },
    },
    {
      name: "draft_quotation",
      description:
        "Creates a DRAFT customer Sales Quotation visible in ZeroERP Quotations UI for human review, PDF/email dispatch, and optional conversion to an Invoice draft (never sends or posts to ledger).",
      readOnly: false,
      inputSchema: z.object({
        customerId: UuidSchema,
        issueDate: FiscalDateSchema,
        validUntil: FiscalDateSchema.optional(),
        currency: CurrencyCodeSchema,
        taxRate: DecimalStringSchema.optional(),
        reference: z.string().max(120).optional(),
        paymentTerms: z.string().max(120).optional(),
        notes: z.string().max(2000).optional(),
        termsAndConditions: z.string().max(4000).optional(),
        lines: z
          .array(
            z.object({
              itemId: UuidSchema.optional(),
              accountId: UuidSchema.optional(),
              description: z.string().min(1).max(500),
              quantity: DecimalStringSchema,
              unitPriceTx: DecimalStringSchema,
              discountTx: DecimalStringSchema.optional(),
              taxPoint: TaxPointSchema.optional(),
            }),
          )
          .min(1),
      }),
      async execute(rawArgs) {
        if (!gateway.quotations) return { markdown: "Quotations gateway unavailable." };
        const args = z
          .object({
            customerId: UuidSchema,
            issueDate: FiscalDateSchema,
            validUntil: FiscalDateSchema.optional(),
            currency: CurrencyCodeSchema,
            taxRate: DecimalStringSchema.optional(),
            reference: z.string().max(120).optional(),
            paymentTerms: z.string().max(120).optional(),
            notes: z.string().max(2000).optional(),
            termsAndConditions: z.string().max(4000).optional(),
            lines: z
              .array(
                z.object({
                  itemId: UuidSchema.optional(),
                  accountId: UuidSchema.optional(),
                  description: z.string().min(1).max(500),
                  quantity: DecimalStringSchema,
                  unitPriceTx: DecimalStringSchema,
                  discountTx: DecimalStringSchema.optional(),
                  taxPoint: TaxPointSchema.optional(),
                }),
              )
              .min(1),
          })
          .parse(rawArgs);
        const created = await gateway.quotations.draftQuotation({
          customerId: args.customerId,
          issueDate: args.issueDate,
          ...(args.validUntil ? { validUntil: args.validUntil } : {}),
          currency: args.currency,
          ...(args.taxRate ? { taxRate: args.taxRate } : {}),
          ...(args.reference ? { reference: args.reference } : {}),
          ...(args.paymentTerms ? { paymentTerms: args.paymentTerms } : {}),
          ...(args.notes ? { notes: args.notes } : {}),
          ...(args.termsAndConditions ? { termsAndConditions: args.termsAndConditions } : {}),
          lines: args.lines.map((l) => ({
            ...(l.itemId ? { itemId: l.itemId } : {}),
            ...(l.accountId ? { accountId: l.accountId } : {}),
            description: l.description,
            quantity: l.quantity,
            unitPriceTx: l.unitPriceTx,
            ...(l.discountTx ? { discountTx: l.discountTx } : {}),
            ...(l.taxPoint ? { taxPoint: l.taxPoint } : {}),
          })),
        });
        return {
          markdown: `Created draft Sales Quotation **${created.quotationNumber}** (\`${created.id}\`, total ${args.currency} ${created.grandTotalTx}). Ready for human review & sending.`,
          approvalUrl: `${baseUrl}/quotations`,
        };
      },
    },

    // ── 2-Step Human Confirmation Handoff (Never approves/posts directly) ───
    {
      name: "request_human_confirmation",
      description:
        "Creates a short-lived (15 min) 2-step confirmation link for a human to review and approve/confirm a staged Draft, Sales Quotation, or Purchase Order in ZeroERP (with SHA-256 integrity check, human acceptance audit log, and instant PDF download after confirmation). Never executes the approval itself.",
      readOnly: false,
      inputSchema: z.object({
        targetKind: z.enum(["draft", "quotation", "purchase_order"]),
        targetId: UuidSchema,
        action: z.enum([
          "approve_draft",
          "send_quotation",
          "accept_quotation",
          "convert_quotation",
          "approve_po",
        ]),
        note: z.string().max(500).optional(),
        ttlMinutes: z.number().int().min(5).max(60).optional(),
      }),
      async execute(rawArgs) {
        if (!gateway.confirmations) {
          return { markdown: "Human confirmation handoff gateway unavailable." };
        }
        const args = z
          .object({
            targetKind: z.enum(["draft", "quotation", "purchase_order"]),
            targetId: UuidSchema,
            action: z.enum([
              "approve_draft",
              "send_quotation",
              "accept_quotation",
              "convert_quotation",
              "approve_po",
            ]),
            note: z.string().max(500).optional(),
            ttlMinutes: z.number().int().min(5).max(60).optional(),
          })
          .parse(rawArgs);
        const challenge = await gateway.confirmations.requestConfirmation({
          targetKind: args.targetKind,
          targetId: args.targetId,
          action: args.action,
          ...(args.note ? { note: args.note } : {}),
          ...(args.ttlMinutes ? { ttlMinutes: args.ttlMinutes } : {}),
        });
        const confirmUrl = `${baseUrl}/approve/${challenge.id}`;
        const docRef = String(
          challenge.summary.docNumber ?? challenge.summary.kind ?? challenge.targetId,
        );
        const totalDisplay =
          challenge.summary.currency && (challenge.summary.grandTotalTx ?? challenge.summary.amount)
            ? `${String(challenge.summary.currency)} ${String(challenge.summary.grandTotalTx ?? challenge.summary.amount)}`
            : null;
        return {
          markdown: [
            `Created 2-step human confirmation request \`${challenge.id}\` for **${docRef}** (action: \`${challenge.action}\`${totalDisplay ? `, total: **${totalDisplay}**` : ""}).`,
            `- Status: **pending human confirmation** (expires ${challenge.expiresAt})`,
            `- Content SHA-256: \`${challenge.contentSha256.slice(0, 12)}...\``,
            `- **Confirm in ZeroERP (2nd step):** ${confirmUrl}`,
            "",
            `After the user clicks Approve on that page, ZeroERP logs their acceptance and enables instant PDF download (for Quotations / POs). You can check completion with \`get_confirmation_status\` using \`challengeId: "${challenge.id}"\`.`,
          ].join("\n"),
          approvalUrl: confirmUrl,
        };
      },
    },
    {
      name: "get_confirmation_status",
      description:
        "Read-only status check for a 2-step human confirmation link created via `request_human_confirmation`.",
      readOnly: true,
      inputSchema: z.object({
        challengeId: UuidSchema,
      }),
      async execute(rawArgs) {
        if (!gateway.confirmations) {
          return { markdown: "Human confirmation handoff gateway unavailable." };
        }
        const { challengeId } = z.object({ challengeId: UuidSchema }).parse(rawArgs);
        const ch = await gateway.confirmations.getConfirmationStatus(challengeId);
        if (!ch) return { markdown: `Confirmation request \`${challengeId}\` not found.` };
        const confirmUrl = `${baseUrl}/approve/${ch.id}`;
        const lines = [
          `### Confirmation \`${ch.id}\` — **${ch.status.toUpperCase()}**`,
          `- Target: \`${ch.targetKind}\` (\`${ch.targetId}\`) | Action: \`${ch.action}\``,
          `- Expires: ${ch.expiresAt}`,
        ];
        if (ch.approvedByDisplayName) {
          lines.push(`- Decided by: **${ch.approvedByDisplayName}** at ${ch.decidedAt ?? "—"}`);
        }
        if (ch.decisionNote) {
          lines.push(`- Decision note: ${ch.decisionNote}`);
        }
        if (ch.result && Object.keys(ch.result).length > 0) {
          const docNum = ch.result.docNumber ?? ch.result.quotationNumber ?? ch.result.poNumber;
          if (docNum) lines.push(`- Document: **${String(docNum)}**`);
          if (ch.result.journalEntryId) {
            lines.push(`- Journal Entry: \`${String(ch.result.journalEntryId)}\``);
          }
          if (ch.result.draftId) {
            lines.push(`- Created Draft: \`${String(ch.result.draftId)}\``);
          }
          if (ch.result.viewUrl) {
            lines.push(`- View in ZeroERP: ${baseUrl}${String(ch.result.viewUrl)}`);
          }
        }
        if (ch.status === "pending") {
          lines.push(`- **Confirm in ZeroERP:** ${confirmUrl}`);
        }
        return { markdown: lines.join("\n") };
      },
    },
  ];

  return [...coreTools, ...(opts.extraTools ?? [])];
}
