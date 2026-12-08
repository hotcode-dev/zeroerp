import {
  CounterpartyLegalTypeSchema,
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  TaxBorneBySchema,
} from "@zeroerp/contracts";
import type { McpToolDefinition, McpToolRegistrationContext } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import { z } from "zod";
import { computeThaiSettlementDeductions } from "./tax-calculator.ts";

/**
 * Thailand statutory read+draft-only MCP tools (`@zeroerp/pack-th`):
 * - `th_estimate_wht` (read-only)
 * - `th_preview_pp30` (read-only via `TaxSnapshotQueryPort`)
 * - `th_draft_wht_payment` (draft-only via `McpGatewayPort`)
 */
export function buildThaiMcpTools(ctx: McpToolRegistrationContext): McpToolDefinition[] {
  return [
    {
      name: "th_estimate_wht",
      description:
        "Estimate Thailand Withholding Tax (Tor.Por. 4/2528) rate, gross-up, and PND 3/53/54 form routing.",
      readOnly: true,
      inputSchema: z.object({
        preVatBaseTx: DecimalStringSchema,
        currency: CurrencyCodeSchema.default("THB"),
        settlementFxRate: DecimalStringSchema.default("1"),
        whtIncomeType: z.enum([
          "transport",
          "advertising",
          "service_professional",
          "contractor",
          "rent_property",
          "prize",
          "foreign_service_pnd54",
        ]),
        counterpartyLegalType: CounterpartyLegalTypeSchema,
        taxBorneBy: TaxBorneBySchema.default("payee"),
        isContinuousContract: z.boolean().default(false),
        paymentDate: FiscalDateSchema.default("2026-12-15"),
      }),
      async execute(rawArgs) {
        const args = rawArgs as {
          preVatBaseTx: string;
          currency: "THB" | "USD";
          settlementFxRate: string;
          whtIncomeType: string;
          counterpartyLegalType: "individual" | "corporate" | "foreign_corporate";
          taxBorneBy: "payee" | "payer_one_time" | "payer_recurring";
          isContinuousContract: boolean;
          paymentDate: string;
        };
        const res = computeThaiSettlementDeductions(
          {
            direction: "outbound",
            taxRegime: "vat_registered",
            counterpartyLegalType: args.counterpartyLegalType,
            currency: args.currency,
            functionalCurrency: "THB",
            settlementFxRate: args.settlementFxRate,
            preVatSettledBaseTx: args.preVatBaseTx,
            taxBorneBy: args.taxBorneBy,
            isContinuousContract: args.isContinuousContract,
            whtIncomeType: args.whtIncomeType,
          },
          args.paymentDate,
        );
        const markdown = [
          "### Thailand WHT Estimate",
          "| Field | Value |",
          "| --- | --- |",
          `| WHT Rate | ${(Number(res.whtRate) * 100).toFixed(2)}% |`,
          `| Assessable Base (THB) | ${res.assessableIncomeBase} |`,
          `| WHT Amount (THB) | ${res.whtAmountBase} |`,
          `| Absorbed Expense (THB) | ${res.whtAbsorbedBase} |`,
          `| PND Form | ${res.pndForm ?? "Exempt (< 1,000 THB)"} |`,
        ].join("\n");
        return { markdown };
      },
    },

    {
      name: "th_preview_pp30",
      description:
        "Preview monthly Thailand PP30 (ภ.พ. 30) Output VAT vs Input VAT totals from persisted tax snapshots.",
      readOnly: true,
      inputSchema: z.object({
        taxMonth: z.string().regex(/^\d{4}-\d{2}$/, "Expected YYYY-MM"),
        includeAmendments: z.boolean().default(false),
      }),
      async execute(rawArgs) {
        const args = rawArgs as { taxMonth: string; includeAmendments: boolean };
        if (!ctx.taxSnapshots) {
          return { markdown: "TaxSnapshotQueryPort not available in this MCP session." };
        }
        const rows = await ctx.taxSnapshots.listTaxLinesByMonth({
          entityId: ctx.gateway.entityId,
          taxMonth: args.taxMonth,
          taxTypes: ["vat_output", "vat_input"],
          includeAmendments: args.includeAmendments,
        });

        let outputBase = new Decimal(0);
        let outputVat = new Decimal(0);
        let inputBase = new Decimal(0);
        let inputVat = new Decimal(0);
        let cancelledCount = 0;

        for (const r of rows) {
          if (r.taxDocumentStatus === "cancelled") {
            cancelledCount++;
            continue;
          }
          if (r.taxType === "vat_output") {
            outputBase = outputBase.plus(r.taxableBaseBaseCcy);
            outputVat = outputVat.plus(r.taxAmountBaseCcy);
          } else if (r.taxType === "vat_input") {
            inputBase = inputBase.plus(r.taxableBaseBaseCcy);
            inputVat = inputVat.plus(r.taxAmountBaseCcy);
          }
        }
        const netVat = outputVat.minus(inputVat);

        const markdown = [
          `### ภ.พ. 30 (PP30) Preview — ${args.taxMonth}`,
          "| Metric | THB |",
          "| --- | ---: |",
          `| Sales Taxable Base | ${outputBase.toFixed(2)} |`,
          `| Output VAT (7%) | ${outputVat.toFixed(2)} |`,
          `| Purchase Claimable Base | ${inputBase.toFixed(2)} |`,
          `| Input VAT (7%) | ${inputVat.toFixed(2)} |`,
          `| **Net VAT ${netVat.gte(0) ? "Payable" : "Creditable"}** | **${netVat.abs().toFixed(2)}** |`,
          `| Cancelled Tax Invoices (0.00 rows) | ${cancelledCount} |`,
        ].join("\n");
        return { markdown };
      },
    },

    {
      name: "th_draft_wht_payment",
      description:
        "Stage a draft outbound payment with Thailand WHT deduction for human approval (never posts directly).",
      readOnly: false,
      inputSchema: z.object({
        contactId: z.string().uuid(),
        docDate: FiscalDateSchema,
        preVatBaseTx: DecimalStringSchema,
        currency: CurrencyCodeSchema.default("THB"),
        whtIncomeType: z.string().min(1),
        taxBorneBy: TaxBorneBySchema.default("payee"),
        description: z.string().min(1),
        idempotencyKey: z.string().optional(),
      }),
      async execute(rawArgs) {
        const args = rawArgs as {
          contactId: string;
          docDate: string;
          preVatBaseTx: string;
          currency: string;
          whtIncomeType: string;
          taxBorneBy: string;
          description: string;
          idempotencyKey?: string;
        };
        const draft = await ctx.gateway.stageDraft({
          moduleId: "pack.th",
          kind: "core.payment",
          payload: {
            direction: "outbound",
            contactId: args.contactId,
            docDate: args.docDate,
            amount: args.preVatBaseTx,
            currency: args.currency,
            whtIncomeType: args.whtIncomeType,
            taxBorneBy: args.taxBorneBy,
            description: args.description,
          },
          ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}),
        });
        return {
          markdown: `Staged WHT payment draft \`${draft.id}\` (v${draft.version}, risk: \`${draft.riskTier}\`). Human approval is required before posting.`,
          approvalUrl: `/drafts/${draft.id}`,
        };
      },
    },
  ];
}
