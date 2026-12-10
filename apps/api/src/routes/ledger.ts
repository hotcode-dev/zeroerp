import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  FiscalPeriodStatusSchema,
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
  requireHuman,
} from "../middleware/auth.ts";

export function createLedgerRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.use("*", requireHuman("member"), requireEntity(db));

  app.get("/accounts", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("ledger.accounts")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("code", "asc")
        .execute(),
    );
    return c.json({ items });
  });

  app.post("/accounts", requireHuman("accountant"), async (c) => {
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

    const created = await runInOrgTx(db, p.orgId, (tx) =>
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

  app.patch("/accounts/:id", requireHuman("accountant"), async (c) => {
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

    await runInOrgTx(db, p.orgId, async (tx) => {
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
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const limit = Math.min(Number(c.req.query("limit") ?? "50") || 50, 100);
    const items = await runInOrgTx(db, p.orgId, async (tx) => {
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

  app.post("/manual-journals", requireHuman("accountant"), async (c) => {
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
      const res = await runInOrgTx(db, p.orgId, (tx) =>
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
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("ledger.fiscal_periods")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("start_date", "asc")
        .execute(),
    );
    return c.json({ items });
  });

  app.post("/periods", requireHuman("accountant"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        name: z.string().min(1),
        startDate: FiscalDateSchema,
        endDate: FiscalDateSchema,
      })
      .parse(await c.req.json());

    const created = await runInOrgTx(db, p.orgId, (tx) =>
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

  app.post("/periods/:id/status", requireHuman("accountant"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z.object({ status: FiscalPeriodStatusSchema }).parse(await c.req.json());

    try {
      await runInOrgTx(db, p.orgId, (tx) =>
        runtime.periods.transitionStatus(tx, {
          entityId,
          periodId: c.req.param("id"),
          nextStatus: body.status,
          actorUserId: p.userId,
        }),
      );
      return c.json({ ok: true, status: body.status });
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      throw err;
    }
  });

  app.get("/fx-rates", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(db, p.orgId, (tx) =>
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

  app.post("/fx-rates", requireHuman("accountant"), async (c) => {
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

    await runInOrgTx(db, p.orgId, (tx) =>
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
    return c.json({ ok: true }, 201);
  });

  app.get("/trial-balance", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const fromDate = c.req.query("fromDate") ?? `${new Date().getUTCFullYear()}-01-01`;
    const toDate = c.req.query("toDate") ?? `${new Date().getUTCFullYear()}-12-31`;
    const tb = await runInOrgTx(db, p.orgId, (tx) =>
      new LedgerQueryService(tx).getTrialBalance(entityId, fromDate, toDate),
    );
    return c.json(tb);
  });

  app.get("/pnl", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const fromDate = c.req.query("fromDate") ?? `${new Date().getUTCFullYear()}-01-01`;
    const toDate = c.req.query("toDate") ?? `${new Date().getUTCFullYear()}-12-31`;
    const pnl = await runInOrgTx(db, p.orgId, (tx) =>
      new LedgerQueryService(tx).getProfitAndLoss(entityId, fromDate, toDate),
    );
    return c.json(pnl);
  });

  app.get("/balance-sheet", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const asOfDate = c.req.query("asOfDate") ?? new Date().toISOString().slice(0, 10);
    const bs = await runInOrgTx(db, p.orgId, (tx) =>
      new LedgerQueryService(tx).getBalanceSheet(entityId, asOfDate),
    );
    return c.json(bs);
  });

  return app;
}
