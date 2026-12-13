import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type CurrencyCode,
  CurrencyCodeSchema,
  DecimalStringSchema,
  type FiscalDate,
  FiscalDateSchema,
  FxRateTypeSchema,
  newUuidV7,
} from "@zeroerp/contracts";
import { runInOrgTx } from "@zeroerp/db";
import { LedgerDomainError, LedgerQueryService } from "@zeroerp/ledger";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";

const ISO_CURRENCY_ALLOWLIST = new Set<string>([
  "THB",
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "SGD",
  "HKD",
  "AUD",
  "CAD",
  "CHF",
  "CNY",
  "CNH",
  "MYR",
  "IDR",
  "KRW",
  "VND",
  "PHP",
  "TWD",
  "INR",
  "NZD",
  "SEK",
  "NOK",
  "DKK",
  "AED",
  "SAR",
  "MMK",
  "LAK",
  "KHR",
  "BND",
  "PKR",
  "BDT",
  "LKR",
  "NPR",
  "ZAR",
  "BRL",
  "MXN",
  "RUB",
  "TRY",
  "PLN",
  "CZK",
  "HUF",
  "ILS",
  "QAR",
  "KWD",
  "BHD",
  "OMR",
]);

const QUOTE_RATE_LIMIT_MAX = 60;
const QUOTE_RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_FX_CSV_BYTES = 2 * 1024 * 1024;

function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
}

function getBangkokDateBounds(): { minDate: string; maxDate: string } {
  // Asia/Bangkok is UTC+7 with no DST
  const bkk = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const maxDate = bkk.toISOString().slice(0, 10);
  const minYear = bkk.getUTCFullYear() - 2;
  const month = bkk.getUTCMonth() + 1;
  const maxDayInMinYear = new Date(Date.UTC(minYear, month, 0)).getUTCDate();
  const day = Math.min(bkk.getUTCDate(), maxDayInMinYear);
  const minDate = `${minYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { minDate, maxDate };
}

const FxQuoteQuerySchema = z.object({
  currency: z.string().length(3).openapi({ example: "USD" }),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .openapi({ example: "2026-12-15" }),
  side: z.enum(["ar", "ap"]).openapi({ example: "ar" }),
});

const FxQuoteResponseSchema = z
  .object({
    rate: z.string(),
    rateType: z.enum(["central_bank_buy", "central_bank_sell", "mid", "execution", "identity"]),
    rateDate: z.string(),
    source: z.string(),
    lagWeekdays: z.number().int().nonnegative(),
    staleWarning: z.boolean(),
    botFetchDegraded: z.boolean(),
  })
  .openapi("FxQuoteResponse");

const FxImportCsvResponseSchema = z
  .object({
    imported: z.number().int().nonnegative(),
    skippedManualOverrides: z.number().int().nonnegative(),
  })
  .openapi("FxImportCsvResponse");

const fxQuoteRoute = createRoute({
  method: "get",
  path: "/fx-rates/quote",
  tags: ["Ledger", "FX Rates"],
  request: {
    query: FxQuoteQuerySchema,
  },
  responses: {
    200: {
      description: "Resolved central-bank FX quote",
      content: { "application/json": { schema: FxQuoteResponseSchema } },
    },
    400: { description: "Invalid currency or date outside [today - 2 years, today]" },
    422: { description: "FX rate missing or stale (> 7 weekdays)" },
    429: { description: "Per-org quote rate limit exceeded" },
    503: { description: "Runtime unavailable" },
  },
});

const fxImportCsvRoute = createRoute({
  method: "post",
  path: "/fx-rates/import-csv",
  tags: ["Ledger", "FX Rates"],
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ csvText: z.string().min(1) }).openapi("FxImportCsvJsonRequest"),
        },
        "multipart/form-data": {
          schema: z.object({ file: z.any() }).openapi("FxImportCsvMultipartRequest"),
        },
      },
    },
  },
  responses: {
    201: {
      description: "BOT CSV rates imported while protecting manual overrides",
      content: { "application/json": { schema: FxImportCsvResponseSchema } },
    },
    400: { description: "Missing or oversized CSV payload" },
    422: { description: "Pack FX provider unavailable or invalid CSV" },
    503: { description: "Runtime unavailable" },
  },
});

const PeriodStatusBodySchema = z
  .object({
    status: z.enum(["open", "soft_closed", "locked"]),
    expectedPeriodSnapshotToken: z.string().optional(),
    nilMonthConfirmed: z.boolean().optional(),
  })
  .openapi("PeriodStatusTransitionRequest");

const PeriodStatusResponseSchema = z
  .object({
    ok: z.literal(true),
    status: z.enum(["open", "soft_closed", "locked"]),
    periodSnapshotToken: z.string(),
  })
  .openapi("PeriodStatusTransitionResponse");

const transitionPeriodStatusRoute = createRoute({
  method: "post",
  path: "/periods/{id}/status",
  tags: ["Ledger", "Fiscal Periods"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: { "application/json": { schema: PeriodStatusBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Fiscal period status transitioned cleanly",
      content: { "application/json": { schema: PeriodStatusResponseSchema } },
    },
    409: { description: "PERIOD_CONCURRENT_POSTING — snapshot token stale" },
    422: { description: "CLOSE_GATE_FAILED or LEDGER_PERIOD_LOCKED" },
    503: { description: "Runtime unavailable" },
  },
});

export function createLedgerRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;
  const quoteRateBuckets = new Map<string, number[]>();

  if (db) {
    app.use("*", requireEntity(db), requirePermission("ledger:read"));
    app.use("/fx-rates/import-csv", requirePermission("ledger:write"));
    app.use("/periods/:id/status", requirePermission("ledger:write"));
  }

  app.openapi(transitionPeriodStatusRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id: periodId } = c.req.valid("param");
    const body = c.req.valid("json");

    try {
      const res = await runtime.closeCockpit.transitionPeriodStatusWithGates({
        orgId: p.orgId,
        entityId,
        periodId,
        nextStatus: body.status,
        actorUserId: p.userId,
        ...(body.expectedPeriodSnapshotToken !== undefined
          ? { expectedPeriodSnapshotToken: body.expectedPeriodSnapshotToken }
          : {}),
        ...(body.nilMonthConfirmed !== undefined
          ? { nilMonthConfirmed: body.nilMonthConfirmed }
          : {}),
      });
      return c.json(
        {
          ok: true as const,
          status: res.status,
          periodSnapshotToken: res.periodSnapshotToken,
        },
        200,
      );
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        const status = err.structured.code === "PERIOD_CONCURRENT_POSTING" ? 409 : 422;
        return c.json(err.structured, status);
      }
      throw err;
    }
  });

  app.openapi(fxQuoteRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);

    // Per-org fixed-window rate limiter (60 req/min)
    const now = Date.now();
    const bucket = (quoteRateBuckets.get(p.orgId) ?? []).filter(
      (ts) => now - ts < QUOTE_RATE_LIMIT_WINDOW_MS,
    );
    if (bucket.length >= QUOTE_RATE_LIMIT_MAX) {
      quoteRateBuckets.set(p.orgId, bucket);
      return c.json(
        {
          code: "RATE_LIMITED",
          message: "Too many FX quote requests for this organization. Please retry shortly.",
        },
        429,
      );
    }
    bucket.push(now);
    quoteRateBuckets.set(p.orgId, bucket);

    const { currency: rawCurrency, date, side } = c.req.valid("query");
    const currency = rawCurrency.toUpperCase();
    if (!ISO_CURRENCY_ALLOWLIST.has(currency)) {
      return c.json(
        {
          code: "INVALID_CURRENCY",
          message: `Currency '${rawCurrency}' is not in the supported ISO-4217 allowlist.`,
        },
        400,
      );
    }

    const { minDate, maxDate } = getBangkokDateBounds();
    if (!isValidIsoCalendarDate(date) || date < minDate || date > maxDate) {
      return c.json(
        {
          code: "DATE_OUT_OF_RANGE",
          message: `FX quote date '${date}' must be a valid date within [${minDate}, ${maxDate}].`,
        },
        400,
      );
    }

    const entity = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      tx
        .selectFrom("sys.entities")
        .select(["functional_currency", "active_pack_id"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow(),
    );

    const pack = runtime.packRegistry.get(entity.active_pack_id);
    const rateType =
      pack.resolveDefaultFxRateType?.(side) ??
      (side === "ar" ? "central_bank_buy" : "central_bank_sell");

    try {
      const resolved = await runtime.fxResolver.resolveOrFetch({
        orgId: p.orgId,
        entityId,
        baseCurrency: currency as CurrencyCode,
        quoteCurrency: entity.functional_currency as CurrencyCode,
        docDate: date as FiscalDate,
        rateType,
        packId: entity.active_pack_id,
      });
      return c.json(resolved, 200);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  app.openapi(fxImportCsvRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);

    let csvText = "";
    const contentType = c.req.header("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return c.json(
          { code: "MISSING_CSV_FILE", message: "Multipart field 'file' is required." },
          400,
        );
      }
      if (file.size > MAX_FX_CSV_BYTES) {
        return c.json({ code: "CSV_TOO_LARGE", message: "FX CSV exceeds 2 MB limit." }, 400);
      }
      csvText = await file.text();
    } else {
      const rawBody = await c.req.text();
      if (new TextEncoder().encode(rawBody).byteLength > MAX_FX_CSV_BYTES) {
        return c.json({ code: "CSV_TOO_LARGE", message: "FX CSV exceeds 2 MB limit." }, 400);
      }
      const parsed = z.object({ csvText: z.string().min(1) }).safeParse(JSON.parse(rawBody));
      if (!parsed.success) {
        return c.json({ code: "INVALID_BODY", message: "Field 'csvText' is required." }, 400);
      }
      csvText = parsed.data.csvText;
    }

    if (csvText.trim().length === 0) {
      return c.json({ code: "EMPTY_CSV", message: "FX CSV content cannot be empty." }, 400);
    }

    const entity = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      tx
        .selectFrom("sys.entities")
        .select(["active_pack_id"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow(),
    );

    const pack = runtime.packRegistry.get(entity.active_pack_id);
    if (!pack.fxRateProvider) {
      return c.json(
        {
          code: "FX_PROVIDER_UNAVAILABLE",
          message: `Active localization pack '${entity.active_pack_id}' does not provide a CSV FX parser.`,
        },
        422,
      );
    }

    try {
      const result = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
        runtime.fxRates.importFromProviderCsv(tx, {
          orgId: p.orgId,
          entityId,
          csvText,
          provider: pack.fxRateProvider!,
        }),
      );
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      return c.json(
        {
          code: "INVALID_FX_CSV",
          message: err instanceof Error ? err.message : "Failed to parse FX CSV.",
        },
        422,
      );
    }
  });

  app.get("/accounts", async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      tx
        .selectFrom("ledger.accounts")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("code", "asc")
        .execute(),
    );
    return c.json({ items });
  });

  app.post("/accounts", requirePermission("ledger:write"), async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        code: z.string().min(1).max(20),
        nameEn: z.string().min(1),
        nameLocal: z.string().optional(),
        accountType: z.enum(["asset", "liability", "equity", "revenue", "expense"]),
        normalBalance: z.enum(["debit", "credit"]),
        isControlAccount: z.boolean().default(false),
      })
      .parse(await c.req.json());

    const created = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      runtime.accounts.createAccount(tx, {
        orgId: p.orgId,
        entityId,
        code: body.code,
        nameEn: body.nameEn,
        ...(body.nameLocal ? { nameLocal: body.nameLocal } : {}),
        accountType: body.accountType,
        normalBalance: body.normalBalance,
        isControlAccount: body.isControlAccount,
      }),
    );
    return c.json(created, 201);
  });

  app.patch("/accounts/:id", requirePermission("ledger:write"), async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const accountId = c.req.param("id");
    const body = z
      .object({
        archive: z.boolean().optional(),
        nameEn: z.string().min(1).optional(),
        nameLocal: z.string().nullable().optional(),
      })
      .parse(await c.req.json());

    await runInOrgTx(runtime.db.db, p.orgId, async (tx) => {
      if (body.archive === true) {
        await runtime.accounts.softArchiveAccount(tx, entityId, accountId);
      } else if (body.archive === false) {
        await runtime.accounts.restoreAccount(tx, entityId, accountId);
      }
      const patch: Record<string, unknown> = {};
      if (body.nameEn !== undefined) patch.name_en = body.nameEn;
      if (body.nameLocal !== undefined) patch.name_local = body.nameLocal;
      if (Object.keys(patch).length > 0) {
        await tx
          .updateTable("ledger.accounts")
          .set(patch)
          .where("entity_id", "=", entityId)
          .where("id", "=", accountId)
          .execute();
      }
    });
    return c.json({ ok: true });
  });

  app.get("/entries", async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const limit = Math.min(Number(c.req.query("limit") ?? "50") || 50, 100);
    const items = await runInOrgTx(runtime.db.db, p.orgId, async (tx) => {
      const entries = await tx
        .selectFrom("ledger.journal_entries")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("entry_date", "desc")
        .orderBy("posted_at", "desc")
        .limit(limit)
        .execute();
      if (entries.length === 0) return [];
      const lines = await tx
        .selectFrom("ledger.journal_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where(
          "entry_id",
          "in",
          entries.map((e) => e.id),
        )
        .execute();
      const linesByEntry = new Map<string, typeof lines>();
      for (const l of lines) {
        const list = linesByEntry.get(l.entry_id) ?? [];
        list.push(l);
        linesByEntry.set(l.entry_id, list);
      }
      return entries.map((e) => ({ ...e, lines: linesByEntry.get(e.id) ?? [] }));
    });
    return c.json({ items });
  });

  app.post("/manual-journals", requirePermission("ledger:write"), async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        entryDate: FiscalDateSchema,
        entryType: z
          .enum(["standard", "opening_balance", "fx_revaluation", "closing"])
          .default("standard"),
        lines: z
          .array(
            z.object({
              accountId: z.string().uuid(),
              txCurrency: CurrencyCodeSchema,
              txDebit: DecimalStringSchema.default("0"),
              txCredit: DecimalStringSchema.default("0"),
              fxRate: DecimalStringSchema.default("1"),
              fxRateType: FxRateTypeSchema.default("identity"),
              fxRateSource: z.string().default("manual"),
              fxRateDate: FiscalDateSchema,
              baseDebit: DecimalStringSchema.default("0"),
              baseCredit: DecimalStringSchema.default("0"),
              isFunctionalAdjustment: z.boolean().default(false),
            }),
          )
          .min(2),
      })
      .parse(await c.req.json());

    try {
      const res = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
        runtime.ledgerPosting.postEntry(tx, {
          entryId: newUuidV7(),
          orgId: p.orgId,
          entityId,
          entryDate: body.entryDate,
          entryType: body.entryType,
          sourceModule: "core.ledger",
          sourceType: "ManualJournalPosted",
          sourceEventId: newUuidV7(),
          postedByActorType: "human",
          postedByUserId: p.userId,
          traceId: c.get("traceId"),
          orchestratorAuthorized: false,
          lines: body.lines,
        }),
      );
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  app.get("/periods", async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(runtime.db.db, p.orgId, async (tx) => {
      const rows = await tx
        .selectFrom("ledger.fiscal_periods")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("start_date", "asc")
        .execute();
      return Promise.all(
        rows.map(async (row) => ({
          ...row,
          periodSnapshotToken: await runtime.periods.computePeriodSnapshotToken(
            tx,
            entityId,
            row.start_date as FiscalDate,
            row.end_date as FiscalDate,
          ),
        })),
      );
    });
    return c.json({ items });
  });

  app.post("/periods", requirePermission("ledger:write"), async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        name: z.string().min(1),
        startDate: FiscalDateSchema,
        endDate: FiscalDateSchema,
      })
      .parse(await c.req.json());

    const created = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      runtime.periods.createPeriod(tx, {
        orgId: p.orgId,
        entityId,
        name: body.name,
        startDate: body.startDate,
        endDate: body.endDate,
      }),
    );
    return c.json(created, 201);
  });

  app.get("/fx-rates", async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      tx
        .selectFrom("ledger.fx_rates")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("rate_date", "desc")
        .limit(100)
        .execute(),
    );
    return c.json({ items });
  });

  app.post("/fx-rates", requirePermission("ledger:write"), async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        baseCurrency: CurrencyCodeSchema,
        quoteCurrency: CurrencyCodeSchema,
        rateDate: FiscalDateSchema,
        rateType: z.enum(["central_bank_buy", "central_bank_sell", "mid", "execution"]),
        rate: DecimalStringSchema,
        source: z.string().min(1),
      })
      .parse(await c.req.json());

    try {
      const res = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
        runtime.fxRates.upsertRate(tx, {
          orgId: p.orgId,
          entityId,
          baseCurrency: body.baseCurrency,
          quoteCurrency: body.quoteCurrency,
          rateDate: body.rateDate,
          rateType: body.rateType,
          rate: body.rate,
          source: body.source,
        }),
      );
      return c.json({ ok: true, applied: res.applied }, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof Error && err.message.includes("FX_MANUAL_OVERRIDE_PROTECTED")) {
        return c.json(
          {
            code: "FX_MANUAL_OVERRIDE_PROTECTED",
            message: "Cannot overwrite an existing manual FX override without explicit override.",
          },
          422,
        );
      }
      throw err;
    }
  });

  app.get("/trial-balance", async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const fromDate = c.req.query("fromDate") ?? `${new Date().getUTCFullYear()}-01-01`;
    const toDate = c.req.query("toDate") ?? `${new Date().getUTCFullYear()}-12-31`;
    const tb = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      new LedgerQueryService(tx).getTrialBalance(entityId, fromDate, toDate),
    );
    return c.json(tb);
  });

  app.get("/pnl", async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const fromDate = c.req.query("fromDate") ?? `${new Date().getUTCFullYear()}-01-01`;
    const toDate = c.req.query("toDate") ?? `${new Date().getUTCFullYear()}-12-31`;
    const pnl = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      new LedgerQueryService(tx).getProfitAndLoss(entityId, fromDate, toDate),
    );
    return c.json(pnl);
  });

  app.get("/balance-sheet", async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const asOfDate = c.req.query("asOfDate") ?? new Date().toISOString().slice(0, 10);
    const bs = await runInOrgTx(runtime.db.db, p.orgId, (tx) =>
      new LedgerQueryService(tx).getBalanceSheet(entityId, asOfDate),
    );
    return c.json(bs);
  });

  return app;
}
