import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";
import { runtimeUnavailableResponse } from "../middleware/error-response.ts";

const AgingBucketsSchema = z.object({
  current: z.string(),
  days1To30: z.string(),
  days31To60: z.string(),
  days61To90: z.string(),
  days90Plus: z.string(),
  totalBase: z.string(),
  openCount: z.number().int().nonnegative(),
});

const DashboardPeriodSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  status: z.enum(["open", "soft_closed", "locked"]),
});

const DashboardBankAccountSchema = z.object({
  bankAccountId: z.string().uuid(),
  name: z.string(),
  institutionCode: z.string(),
  currency: z.string(),
  glAccountId: z.string().uuid(),
  glAccountCode: z.string(),
  ledgerBalanceTx: z.string(),
  statementClosingTx: z.string(),
  unmatchedCount: z.number().int().nonnegative(),
  inTransitBookCount: z.number().int().nonnegative(),
  inTransitBookTx: z.string(),
  varianceTx: z.string(),
});

const TaxReminderSchema = z.object({
  id: z.string(),
  code: z.string(),
  titleEn: z.string(),
  titleLocal: z.string().optional(),
  dueDate: z.string(),
  amountBase: z.string(),
  itemCount: z.number().int().nonnegative(),
  severity: z.enum(["info", "action_required"]),
});

const CloseReadinessChecksSchema = z.object({
  pendingDraftsCount: z.number().int().nonnegative(),
  unmatchedStatementLinesCount: z.number().int().nonnegative(),
  maxBankVarianceTx: z.string(),
  watchdogOk: z.boolean(),
  periodSnapshotToken: z.string(),
  isNilMonth: z.boolean(),
  canSoftClose: z.boolean(),
  canLock: z.boolean(),
  lastBackupVerifiedAt: z.string().nullable(),
});

const DashboardSummaryResponseSchema = z
  .object({
    mode: z.enum(["day0", "active"]),
    entityId: z.string().uuid(),
    legalName: z.string(),
    functionalCurrency: z.string(),
    taxRegime: z.enum(["non_vat", "vat_registered"]),
    activePeriod: DashboardPeriodSchema.nullable(),
    periods: z.array(DashboardPeriodSchema),
    bankAccounts: z.array(DashboardBankAccountSchema),
    arAging: AgingBucketsSchema,
    apAging: AgingBucketsSchema,
    taxReminders: z.array(TaxReminderSchema),
    readiness: CloseReadinessChecksSchema,
  })
  .openapi("DashboardSummary");

const dashboardSummaryRoute = createRoute({
  method: "get",
  path: "/summary",
  tags: ["Dashboard"],
  request: {
    query: z.object({
      periodId: z.string().uuid().optional(),
    }),
  },
  responses: {
    200: {
      description: "Stateless monthly Close Cockpit summary derived live from PostgreSQL",
      content: { "application/json": { schema: DashboardSummaryResponseSchema } },
    },
    503: { description: "Runtime unavailable" },
  },
});

export function createDashboardRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    app.use("*", requireEntity(db), requirePermission("dashboard:read"));
  }

  app.openapi(dashboardSummaryRoute, async (c) => {
    if (!runtime) {
      return runtimeUnavailableResponse(c);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { periodId } = c.req.valid("query");
    const summary = await runtime.closeCockpit.getDashboardSummary(p.orgId, entityId, periodId);
    return c.json(summary, 200);
  });

  return app;
}
