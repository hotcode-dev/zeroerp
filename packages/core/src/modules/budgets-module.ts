import { CurrencyCodeSchema, DecimalStringSchema } from "@zeroerp/contracts";
import {
  createModuleRouter,
  defineModule,
  defineTier1Screen,
  jsonResponse,
} from "@zeroerp/plugin-sdk";
import Decimal from "decimal.js";
import { z } from "zod";

const BUDGET_RECORD_TYPE = "budget_line";

const BudgetLineInputSchema = z.object({
  periodMonth: z.string().regex(/^\d{4}-\d{2}$/, "Expected YYYY-MM period month"),
  category: z.string().min(1).max(120),
  currency: CurrencyCodeSchema.default("THB"),
  limitAmount: DecimalStringSchema,
  notes: z.string().max(500).optional(),
});

const budgetsScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "budgets",
  titleEn: "Monthly Budgets",
  titleLocal: "งบประมาณรายเดือน",
  descriptionEn: "Track monthly departmental spending limits stored in scoped module records.",
  descriptionLocal: "ติดตามวงเงินงบประมาณรายเดือนสำหรับแต่ละหมวดค่าใช้จ่าย",
  minRole: "member",
  blocks: [
    {
      type: "summary_cards",
      id: "budgets-summary",
      sourcePath: "/summary",
      cards: [
        {
          key: "totalBudgets",
          labelEn: "Active Budget Lines",
          labelLocal: "รายการงบประมาณ",
          format: "integer",
        },
        {
          key: "totalLimitAmount",
          labelEn: "Total Budgeted",
          labelLocal: "งบประมาณรวม",
          format: "currency",
          currencyKey: "primaryCurrency",
        },
        {
          key: "latestPeriod",
          labelEn: "Latest Period",
          labelLocal: "งวดล่าสุด",
          format: "badge",
        },
      ],
    },
    {
      type: "table",
      id: "budgets-table",
      titleEn: "Budget Lines",
      titleLocal: "รายการงบประมาณ",
      sourcePath: "/records",
      idKey: "id",
      emptyMessageEn: "No budget lines yet. Add your first monthly budget limit.",
      emptyMessageLocal: "ยังไม่มีรายการงบประมาณ เริ่มสร้างวงเงินรายเดือนรายการแรก",
      columns: [
        { key: "periodMonth", labelEn: "Period", labelLocal: "งวด", format: "badge" },
        { key: "category", labelEn: "Category", labelLocal: "หมวดหมู่", format: "text" },
        {
          key: "limitAmount",
          labelEn: "Limit",
          labelLocal: "วงเงิน",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        { key: "notes", labelEn: "Notes", labelLocal: "หมายเหตุ", format: "text" },
      ],
      createForm: {
        buttonLabelEn: "New Budget",
        buttonLabelLocal: "เพิ่มงบประมาณ",
        titleEn: "Create Budget Line",
        titleLocal: "สร้างรายการงบประมาณ",
        submitPath: "/records",
        minRole: "accountant",
        fields: [
          {
            name: "periodMonth",
            labelEn: "Period (YYYY-MM)",
            labelLocal: "งวด (YYYY-MM)",
            type: "text",
            required: true,
            placeholder: "2026-12",
          },
          {
            name: "category",
            labelEn: "Category",
            labelLocal: "หมวดหมู่",
            type: "text",
            required: true,
            placeholder: "Cloud & Software",
          },
          {
            name: "currency",
            labelEn: "Currency",
            labelLocal: "สกุลเงิน",
            type: "currency",
            required: true,
            defaultValue: "THB",
          },
          {
            name: "limitAmount",
            labelEn: "Limit Amount",
            labelLocal: "วงเงิน",
            type: "decimal",
            required: true,
            placeholder: "50000.00",
          },
          {
            name: "notes",
            labelEn: "Notes",
            labelLocal: "หมายเหตุ",
            type: "textarea",
            required: false,
          },
        ],
      },
      deleteAction: {
        pathTemplate: "/records/:id",
        minRole: "accountant",
        confirmEn: "Delete this budget line?",
        confirmLocal: "ต้องการลบรายการงบประมาณนี้หรือไม่?",
      },
    },
  ],
});

/**
 * First-party optional feature module exercising the full ZeroERP plugin surface:
 * scoped `ops.module_records` storage, RBAC-enforced routes, Tier-1 declarative UI,
 * read-only MCP tool (`list_budgets`), and CLI command (`zeroerp m ext.budgets list`).
 */
export const budgetsModule = defineModule({
  moduleApiVersion: 1,
  id: "ext.budgets",
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "feature",
  builtin: false,
  requires: { "core.ledger": "^0.1.0" },
  recordSchemas: {
    [BUDGET_RECORD_TYPE]: {
      currentVersion: 1,
      schema: BudgetLineInputSchema,
    },
  },
  ui: {
    navItems: [
      {
        id: "budgets",
        labelEn: "Budgets",
        labelLocal: "งบประมาณ",
        href: "/modules/ext.budgets/budgets",
        minRole: "member",
      },
    ],
    tier1Schemas: [budgetsScreen],
  },
  skills: [
    {
      id: "budgets-tracking",
      name: "Monthly Budget Tracking",
      description: "Query and review monthly departmental spending limits in ZeroERP.",
      instructionsMarkdown:
        "Use `list_budgets` (optional `periodMonth: 'YYYY-MM'`) to inspect active entity budgets before proposing expense drafts or reviewing monthly variance.",
    },
  ],
  registerRoutes(ctx) {
    return createModuleRouter(ctx, [
      {
        method: "GET",
        path: "/summary",
        minRole: "member",
        async handler() {
          const rows = await ctx.storage.list({ recordType: BUDGET_RECORD_TYPE, limit: 500 });
          let total = new Decimal(0);
          let primaryCurrency = "THB";
          let latestPeriod = "—";
          for (const r of rows) {
            const amt = typeof r.data.limitAmount === "string" ? r.data.limitAmount : "0";
            total = total.plus(amt);
            if (typeof r.data.currency === "string" && primaryCurrency === "THB") {
              primaryCurrency = r.data.currency;
            }
            if (typeof r.data.periodMonth === "string" && r.data.periodMonth > latestPeriod) {
              latestPeriod = r.data.periodMonth;
            }
          }
          return jsonResponse({
            totalBudgets: rows.length,
            totalLimitAmount: total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            primaryCurrency,
            latestPeriod: rows.length > 0 ? latestPeriod : "—",
          });
        },
      },
      {
        method: "GET",
        path: "/records",
        minRole: "member",
        async handler({ query }) {
          const limit = Math.min(200, Math.max(1, Number(query.get("limit") ?? "100") || 100));
          const rows = await ctx.storage.list({ recordType: BUDGET_RECORD_TYPE, limit });
          return jsonResponse({
            items: rows.map((r) => ({
              id: r.id,
              ...r.data,
              createdAt: r.createdAt,
              updatedAt: r.updatedAt,
            })),
          });
        },
      },
      {
        method: "POST",
        path: "/records",
        minRole: "accountant",
        async handler({ request }) {
          const parsed = BudgetLineInputSchema.parse(await request.json());
          const normalizedLimit = new Decimal(parsed.limitAmount)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2);
          const rec = await ctx.storage.put({
            recordType: BUDGET_RECORD_TYPE,
            schemaVersion: 1,
            uniqueKey: `${parsed.periodMonth}:${parsed.category.trim().toLowerCase()}`,
            sortKey: `${parsed.periodMonth}:${parsed.category.trim().toLowerCase()}`,
            data: {
              periodMonth: parsed.periodMonth,
              category: parsed.category.trim(),
              currency: parsed.currency,
              limitAmount: normalizedLimit,
              notes: parsed.notes?.trim() ?? "",
            },
          });
          return jsonResponse({ id: rec.id, ...rec.data }, 201);
        },
      },
      {
        method: "DELETE",
        path: "/records/:id",
        minRole: "accountant",
        async handler({ params }) {
          const deleted = await ctx.storage.delete(BUDGET_RECORD_TYPE, params.id ?? "");
          if (!deleted) {
            return jsonResponse({ code: "NOT_FOUND", message: "Budget line not found." }, 404);
          }
          return jsonResponse({ ok: true });
        },
      },
    ]);
  },
  registerMcpTools() {
    return [
      {
        name: "list_budgets",
        description: "List active monthly budget lines configured for the current legal entity.",
        inputSchema: z.object({
          periodMonth: z
            .string()
            .regex(/^\d{4}-\d{2}$/)
            .optional()
            .describe("Optional YYYY-MM filter"),
        }),
        readOnly: true,
        async execute(rawArgs, ctx) {
          const args = z.object({ periodMonth: z.string().optional() }).parse(rawArgs ?? {});
          const rows =
            (await ctx.storage?.list({ recordType: BUDGET_RECORD_TYPE, limit: 200 })) ?? [];
          const filtered = args.periodMonth
            ? rows.filter((r) => r.data.periodMonth === args.periodMonth)
            : rows;
          if (filtered.length === 0) {
            return { markdown: "No budget lines found." };
          }
          const lines = filtered.map(
            (r) =>
              `- **${String(r.data.periodMonth)}** | ${String(r.data.category)}: ${String(r.data.limitAmount)} ${String(r.data.currency)}`,
          );
          return { markdown: `### Monthly Budgets (${filtered.length})\n${lines.join("\n")}` };
        },
      },
    ];
  },
  registerCliCommands() {
    return [
      {
        name: "list",
        description: "List active monthly budget lines for an entity",
        argsSchema: z.object({
          period: z.string().optional(),
        }),
        async run(args, ctx) {
          const rows = await ctx.storage.list({ recordType: BUDGET_RECORD_TYPE, limit: 200 });
          const period = typeof args.period === "string" ? args.period : undefined;
          const filtered = period ? rows.filter((r) => r.data.periodMonth === period) : rows;
          return {
            moduleId: "ext.budgets",
            count: filtered.length,
            items: filtered.map((r) => ({ id: r.id, ...r.data })),
          };
        },
      },
    ];
  },
});
