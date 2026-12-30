import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type CurrencyCode,
  CurrencyCodeSchema,
  todayFiscalDate,
  type UUIDv7,
  UuidSchema,
} from "@zeroerp/contracts";
import { runInOrgTx } from "@zeroerp/db";
import { ConsolidationService, LedgerDomainError } from "@zeroerp/ledger";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import type { Context } from "hono";
import { type ApiEnv, getPrincipal, requireHuman } from "../middleware/auth.ts";
import { runtimeUnavailableResponse } from "../middleware/error-response.ts";
import { type AuthenticatedPrincipal, principalHasPermission } from "../services/auth.service.ts";

/** Upper bound on selected entities per consolidation request (bounds the per-entity TB fan-out). */
const MAX_CONSOLIDATION_ENTITIES = 100;

const ConsolidationAccountCodeSchema = z.string().openapi({ example: "1110" });

const ConsolidatedContributionSchema = z
  .object({
    entityId: z.string(),
    // Increment 3: source localization pack + source account code (before
    // mapping onto the shared consolidation tree) — per-row traceability rides
    // on these fields, not on the row's accountId (first-occurrence source
    // account UUID, not a stable identity for a many-to-one tree node).
    sourcePackId: z.string(),
    mappedFromCode: z.string(),
    openingDebit: z.string(),
    openingCredit: z.string(),
    periodDebit: z.string(),
    periodCredit: z.string(),
    closingDebit: z.string(),
    closingCredit: z.string(),
    // Increment 2: applied FX translation disclosure — present only for
    // contributions translated into the reporting currency.
    fx: z
      .object({
        rate: z.string(),
        rateDate: z.string(),
        source: z.string(),
        rateType: z.string(),
      })
      .optional(),
  })
  .openapi("ConsolidatedAccountContribution");

const ConsolidatedTbRowSchema = z
  .object({
    // First-occurrence source account UUID; under many-to-one cross-pack mapping
    // it is NOT a stable identity for the tree node — consume
    // contributions[].mappedFromCode/sourcePackId for per-row traceability.
    accountId: z.string(),
    code: ConsolidationAccountCodeSchema,
    nameEn: z.string(),
    accountType: z.enum(["asset", "liability", "equity", "revenue", "expense"]),
    openingDebit: z.string(),
    openingCredit: z.string(),
    periodDebit: z.string(),
    periodCredit: z.string(),
    closingDebit: z.string(),
    closingCredit: z.string(),
    contributions: z.array(ConsolidatedContributionSchema),
  })
  .openapi("ConsolidatedTrialBalanceRow");

const ConsolidatedScopeEntitySchema = z
  .object({
    entityId: z.string(),
    legalName: z.string(),
    functionalCurrency: z.string(),
    activePackId: z.string(),
  })
  .openapi("ConsolidationScopeEntity");

const ConsolidatedTrialBalanceResponseSchema = z
  .object({
    fromDate: z.string(),
    toDate: z.string(),
    functionalCurrency: z.string(),
    // Echo of the reportingCurrency param; absent when omitted (Increment 1 shape).
    reportingCurrency: z.string().optional(),
    activePackId: z.string(),
    // Increment 3: id of the shared consolidation account tree the rows are keyed on.
    accountTreeId: z.string(),
    entities: z.array(ConsolidatedScopeEntitySchema),
    rows: z.array(ConsolidatedTbRowSchema),
    sha256Digest: z.string(),
  })
  .openapi("ConsolidatedTrialBalance");

const ConsolidatedPnlResponseSchema = z
  .object({
    revenue: z.array(ConsolidatedTbRowSchema),
    expenses: z.array(ConsolidatedTbRowSchema),
    totalRevenue: z.string(),
    totalExpenses: z.string(),
    netIncome: z.string(),
  })
  .openapi("ConsolidatedProfitAndLoss");

const ConsolidatedBalanceSheetResponseSchema = z
  .object({
    asOfDate: z.string(),
    assets: z.array(ConsolidatedTbRowSchema),
    liabilities: z.array(ConsolidatedTbRowSchema),
    equity: z.array(ConsolidatedTbRowSchema),
    totalAssets: z.string(),
    totalLiabilities: z.string(),
    totalEquity: z.string(),
    currentEarnings: z.string(),
  })
  .openapi("ConsolidatedBalanceSheet");

const ConsolidationScopeErrorSchema = z
  .object({
    code: z.literal("CONSOLIDATION_SCOPE_MISMATCH"),
    userMessage: z.string(),
    technicalDetail: z.string(),
    recoveryHint: z.string(),
    fixTarget: z.string(),
    context: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("ConsolidationScopeMismatchError");

// 422 body for Increment 2: the full StructuredLedgerError shape the handler
// returns for CONSOLIDATION_FX_RATE_MISSING (code/userMessage/technicalDetail/
// recoveryHint/fixTarget/context) — context.missingRates names each entity,
// currency pair, and as-of date without a usable rate.
const ConsolidationFxRateMissingErrorSchema = z
  .object({
    code: z.literal("CONSOLIDATION_FX_RATE_MISSING"),
    userMessage: z.string(),
    technicalDetail: z.string(),
    recoveryHint: z.string(),
    fixTarget: z.string(),
    context: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("ConsolidationFxRateMissingError");

// 422 body for Increment 3: same StructuredLedgerError shape for
// CONSOLIDATION_ACCOUNT_UNMAPPED — context.unmappedAccounts names each entity,
// localization pack, and account code with no mapping onto the shared
// consolidation tree (fail-closed; never a partial result).
const ConsolidationAccountUnmappedErrorSchema = z
  .object({
    code: z.literal("CONSOLIDATION_ACCOUNT_UNMAPPED"),
    userMessage: z.string(),
    technicalDetail: z.string(),
    recoveryHint: z.string(),
    fixTarget: z.string(),
    context: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("ConsolidationAccountUnmappedError");

const ConsolidationErrorSchema = z
  .object({ code: z.string(), message: z.string() })
  .openapi("ConsolidationApiError");

/**
 * The 400/403/409/422/503 response descriptors shared verbatim by all three
 * consolidation routes — hoisted so the OpenAPI error contract lives in one
 * place (the per-route 200 success descriptor stays inline).
 */
const CONSOLIDATION_ERROR_RESPONSES = {
  400: {
    description:
      "Missing/invalid entityIds (each segment must be a UUID), or invalid reportingCurrency (must be a 3-letter ISO 4217 code)",
    content: { "application/json": { schema: ConsolidationErrorSchema } },
  },
  403: {
    description: "Caller lacks ledger:read on any selected entity, or is not a human actor",
    content: { "application/json": { schema: ConsolidationErrorSchema } },
  },
  409: {
    description:
      "CONSOLIDATION_SCOPE_MISMATCH — entity outside the org, or functional-currency mismatch without reportingCurrency (localization packs are mapped onto the shared consolidation tree, Increment 3)",
    content: { "application/json": { schema: ConsolidationScopeErrorSchema } },
  },
  422: {
    description:
      "CONSOLIDATION_FX_RATE_MISSING — no period-end rate on/before the as-of date for a selected entity/currency pair (reportingCurrency mode); context.missingRates names entity, pair, and date. OR CONSOLIDATION_ACCOUNT_UNMAPPED — an account code (or the entity's whole pack) has no mapping onto the shared consolidation tree; context.unmappedAccounts names entity, pack, and code",
    content: {
      "application/json": {
        schema: z.union([
          ConsolidationFxRateMissingErrorSchema,
          ConsolidationAccountUnmappedErrorSchema,
        ]),
      },
    },
  },
  503: { description: "Runtime unavailable" },
};

const TbQuerySchema = z.object({
  entityIds: z.string().openapi({
    example: "01950000-0000-7000-8000-000000000001,01950000-0000-7000-8000-000000000002",
    description: "Comma-separated entity UUIDs (deduplicated; each must be a UUID).",
  }),
  fromDate: z.string().optional().openapi({ example: "2026-01-01" }),
  toDate: z.string().optional().openapi({ example: "2026-12-31" }),
  // Kept loose (z.string()) on purpose: validated manually in the handler with
  // CurrencyCodeSchema so the 400 body stays { code: "INVALID_REPORTING_CURRENCY",
  // message } under handler control (parseConsolidationEntityIds precedent — a
  // schema-level failure would render as VALIDATION_ERROR from the global handler).
  reportingCurrency: z.string().optional().openapi({
    example: "THB",
    description:
      "Optional 3-letter ISO 4217 reporting currency. Entities whose functional currency differs are translated at their period-end FX rate; omit for same-currency consolidation (Increment 1 behavior).",
  }),
});

const BsQuerySchema = z.object({
  entityIds: z.string().openapi({
    example: "01950000-0000-7000-8000-000000000001,01950000-0000-7000-8000-000000000002",
    description: "Comma-separated entity UUIDs (deduplicated; each must be a UUID).",
  }),
  asOfDate: z.string().optional().openapi({ example: "2026-12-31" }),
  reportingCurrency: z.string().optional().openapi({
    example: "THB",
    description:
      "Optional 3-letter ISO 4217 reporting currency. Entities whose functional currency differs are translated at their period-end FX rate; omit for same-currency consolidation (Increment 1 behavior).",
  }),
});

const consolidatedTrialBalanceRoute = createRoute({
  method: "get",
  path: "/trial-balance",
  tags: ["Ledger", "Consolidation"],
  request: { query: TbQuerySchema },
  responses: {
    200: {
      description:
        "Consolidated trial balance across selected entities — cross-pack accounts mapped onto the shared consolidation tree (Increment 3)",
      content: { "application/json": { schema: ConsolidatedTrialBalanceResponseSchema } },
    },
    ...CONSOLIDATION_ERROR_RESPONSES,
  },
});

const consolidatedPnlRoute = createRoute({
  method: "get",
  path: "/pnl",
  tags: ["Ledger", "Consolidation"],
  request: { query: TbQuerySchema },
  responses: {
    200: {
      description: "Consolidated profit & loss derived from the consolidated trial balance",
      content: { "application/json": { schema: ConsolidatedPnlResponseSchema } },
    },
    ...CONSOLIDATION_ERROR_RESPONSES,
  },
});

const consolidatedBalanceSheetRoute = createRoute({
  method: "get",
  path: "/balance-sheet",
  tags: ["Ledger", "Consolidation"],
  request: { query: BsQuerySchema },
  responses: {
    200: {
      description: "Consolidated balance sheet derived from the consolidated trial balance",
      content: { "application/json": { schema: ConsolidatedBalanceSheetResponseSchema } },
    },
    ...CONSOLIDATION_ERROR_RESPONSES,
  },
});

/**
 * Parses + validates the comma-separated `entityIds` query parameter.
 * Each segment must be a UUID (empty segments like `a,` fail → 400); the result
 * is deduplicated preserving first-occurrence order so the merge can never
 * double-count a repeated entity.
 */
function parseConsolidationEntityIds(
  raw: string,
): { ok: true; entityIds: UUIDv7[] } | { ok: false; message: string } {
  const ids: UUIDv7[] = [];
  const seen = new Set<string>();
  for (const segment of raw.split(",")) {
    const parsed = UuidSchema.safeParse(segment.trim());
    if (!parsed.success) {
      return {
        ok: false,
        message: `Invalid entityIds segment '${segment.trim()}': each segment must be a UUID.`,
      };
    }
    if (!seen.has(parsed.data)) {
      seen.add(parsed.data);
      ids.push(parsed.data);
    }
  }
  if (ids.length === 0) {
    return { ok: false, message: "At least one entityId is required." };
  }
  if (ids.length > MAX_CONSOLIDATION_ENTITIES) {
    return {
      ok: false,
      message: `At most ${MAX_CONSOLIDATION_ENTITIES} entities per consolidation request.`,
    };
  }
  return { ok: true, entityIds: ids };
}

/**
 * Validates the optional `reportingCurrency` query param (Increment 2). The query
 * schema keeps it a loose `z.string().optional()` so this handler-level check
 * controls the 400 body ({ code: "INVALID_REPORTING_CURRENCY", message }) — a
 * schema-level validation failure would instead render as VALIDATION_ERROR from
 * the global error handler. `!== undefined` (not truthiness) so a present-but-empty
 * `?reportingCurrency=` is rejected too.
 */
function parseReportingCurrency(
  raw: string | undefined,
): { ok: true; currency?: CurrencyCode } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true };
  const parsed = CurrencyCodeSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message: `Invalid reportingCurrency '${raw}': expected a 3-letter ISO 4217 currency code.`,
    };
  }
  return { ok: true, currency: parsed.data };
}

/**
 * Shared preamble guard for the three consolidation read handlers: runtime
 * availability (503), authenticated principal, entityIds parsing (400),
 * reportingCurrency parsing (400), and the per-entity `ledger:read` permission
 * loop (403). Returns a discriminated union so each handler stays a few lines:
 * `{ ok: false }` carries the pre-built error response to return verbatim;
 * `{ ok: true }` narrows `runtime` (for runInOrgTx), the principal, the parsed
 * entity ids, and the reporting currency. Same checks, same order, same
 * response bodies/statuses as the former inline preamble.
 */
function guardConsolidationRequest(
  c: Context<ApiEnv>,
  runtime: ZeroErpRuntime | null,
  query: { entityIds: string; reportingCurrency?: string | undefined },
):
  | {
      ok: true;
      runtime: ZeroErpRuntime;
      p: AuthenticatedPrincipal;
      entityIds: UUIDv7[];
      reportingCurrency: CurrencyCode | undefined;
    }
  | { ok: false; response: Response } {
  if (!runtime) {
    return {
      ok: false,
      response: runtimeUnavailableResponse(c),
    };
  }
  const p = getPrincipal(c);
  const parsed = parseConsolidationEntityIds(query.entityIds);
  if (!parsed.ok) {
    return {
      ok: false,
      response: c.json({ code: "INVALID_ENTITY_IDS", message: parsed.message }, 400),
    };
  }
  const reporting = parseReportingCurrency(query.reportingCurrency);
  if (!reporting.ok) {
    return {
      ok: false,
      response: c.json({ code: "INVALID_REPORTING_CURRENCY", message: reporting.message }, 400),
    };
  }
  for (const entityId of parsed.entityIds) {
    if (!principalHasPermission(p, "ledger:read", entityId)) {
      return {
        ok: false,
        response: c.json(
          {
            code: "FORBIDDEN_PERMISSION",
            message: `Permission 'ledger:read' is required for entity ${entityId}.`,
          },
          403,
        ),
      };
    }
  }
  return {
    ok: true,
    runtime,
    p,
    entityIds: parsed.entityIds,
    reportingCurrency: reporting.currency,
  };
}

/**
 * Maps a ConsolidationService-thrown LedgerDomainError to its HTTP response:
 * CONSOLIDATION_SCOPE_MISMATCH → 409, any other structured ledger error (e.g.
 * CONSOLIDATION_FX_RATE_MISSING) → 422. Non-domain errors are re-thrown for
 * the app-level onError handler, matching the former inline catch blocks.
 */
function mapConsolidationError(c: Context<ApiEnv>, err: unknown): Response {
  if (err instanceof LedgerDomainError) {
    const status = err.structured.code === "CONSOLIDATION_SCOPE_MISMATCH" ? 409 : 422;
    return c.json(err.structured, status);
  }
  throw err;
}

/**
 * Read-only multi-entity consolidation: consolidated trial balance, P&L, and
 * balance sheet across entities of one org. Same-currency by default
 * (Increment 1); with the optional `reportingCurrency` param, entities in
 * differing functional currencies are translated at period-end FX rates
 * (Increment 2 — every translated contribution discloses rate/rateDate/source/
 * rateType; a missing rate fails closed with 422 CONSOLIDATION_FX_RATE_MISSING).
 * Entities on different localization packs are supported (Increment 3): a
 * fail-closed pre-pass maps every entity's accounts onto the shared
 * consolidation tree before merging; an unmapped code (or unknown pack) fails
 * closed with 422 CONSOLIDATION_ACCOUNT_UNMAPPED, and every contribution
 * discloses sourcePackId + mappedFromCode.
 *
 * Mounted at `/api/v1/ledger/consolidation` — MUST be registered on the parent app
 * BEFORE `/api/v1/ledger` (see app.ts): Hono merges sub-app routes (including the
 * ledger sub-app's `use("*")` entity/permission middleware) in registration order,
 * so a later-registered ledger wildcard would otherwise intercept these paths and
 * 400 with ENTITY_HEADER_REQUIRED. This sub-app therefore carries no wildcard
 * entity middleware; each handler enforces `ledger:read` per selected entity (403).
 */
export function createConsolidationRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  app.use("*", requireHuman());

  app.openapi(consolidatedTrialBalanceRoute, async (c) => {
    const guard = guardConsolidationRequest(c, runtime, c.req.valid("query"));
    if (!guard.ok) return guard.response;

    const fromDate = c.req.valid("query").fromDate ?? `${new Date().getUTCFullYear()}-01-01`;
    const toDate = c.req.valid("query").toDate ?? `${new Date().getUTCFullYear()}-12-31`;
    try {
      const result = await runInOrgTx(guard.runtime.db.db, guard.p.orgId, (tx) =>
        new ConsolidationService(tx).getConsolidatedTrialBalance(
          guard.entityIds,
          fromDate,
          toDate,
          guard.reportingCurrency,
        ),
      );
      return c.json(result, 200);
    } catch (err) {
      return mapConsolidationError(c, err);
    }
  });

  app.openapi(consolidatedPnlRoute, async (c) => {
    const guard = guardConsolidationRequest(c, runtime, c.req.valid("query"));
    if (!guard.ok) return guard.response;

    const fromDate = c.req.valid("query").fromDate ?? `${new Date().getUTCFullYear()}-01-01`;
    const toDate = c.req.valid("query").toDate ?? `${new Date().getUTCFullYear()}-12-31`;
    try {
      const result = await runInOrgTx(guard.runtime.db.db, guard.p.orgId, (tx) =>
        new ConsolidationService(tx).getConsolidatedProfitAndLoss(
          guard.entityIds,
          fromDate,
          toDate,
          guard.reportingCurrency,
        ),
      );
      return c.json(result, 200);
    } catch (err) {
      return mapConsolidationError(c, err);
    }
  });

  app.openapi(consolidatedBalanceSheetRoute, async (c) => {
    const guard = guardConsolidationRequest(c, runtime, c.req.valid("query"));
    if (!guard.ok) return guard.response;

    const asOfDate = c.req.valid("query").asOfDate ?? todayFiscalDate();
    try {
      const result = await runInOrgTx(guard.runtime.db.db, guard.p.orgId, (tx) =>
        new ConsolidationService(tx).getConsolidatedBalanceSheet(
          guard.entityIds,
          asOfDate,
          guard.reportingCurrency,
        ),
      );
      return c.json(result, 200);
    } catch (err) {
      return mapConsolidationError(c, err);
    }
  });

  return app;
}
