import { createHash } from "node:crypto";
import type {
  CurrencyCode,
  FiscalDate,
  FiscalPeriodStatus,
  FxRateType,
  SystemAccountRole,
  UUIDv7,
} from "@zeroerp/contracts";
import type { LedgerQueryPort, TrialBalanceRow } from "@zeroerp/contracts/server";
import { type DbTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import Decimal from "decimal.js";

type QueryExecutor = ZeroErpKysely | DbTx;

/**
 * Canonical rows-only TB integrity digest: `code|openingDebit|openingCredit|periodDebit|periodCredit|closingDebit|closingCredit`
 * per row (rows in code-ASC order), joined by `\n`. Shared by single-entity and consolidated trial balances.
 */
export function computeTrialBalanceDigest(rows: readonly TrialBalanceRow[]): string {
  const canonical = rows
    .map(
      (r) =>
        `${r.code}|${r.openingDebit}|${r.openingCredit}|${r.periodDebit}|${r.periodCredit}|${r.closingDebit}|${r.closingCredit}`,
    )
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}

export interface ProfitAndLossDerivation<R extends TrialBalanceRow = TrialBalanceRow> {
  revenue: R[];
  expenses: R[];
  totalRevenue: string;
  totalExpenses: string;
  netIncome: string;
}

/**
 * Pure P&L derivation from trial-balance rows — the single source of the
 * revenue/expense/net-income math shared by single-entity and consolidated views.
 */
export function deriveProfitAndLossFromRows<R extends TrialBalanceRow>(
  rows: readonly R[],
): ProfitAndLossDerivation<R> {
  const revenue = rows.filter((r) => r.accountType === "revenue");
  const expenses = rows.filter((r) => r.accountType === "expense");
  let totalRevenue = new Decimal(0);
  for (const r of revenue) {
    totalRevenue = totalRevenue.plus(new Decimal(r.periodCredit).minus(r.periodDebit));
  }
  let totalExpenses = new Decimal(0);
  for (const e of expenses) {
    totalExpenses = totalExpenses.plus(new Decimal(e.periodDebit).minus(e.periodCredit));
  }
  return {
    revenue,
    expenses,
    totalRevenue: totalRevenue.toFixed(2),
    totalExpenses: totalExpenses.toFixed(2),
    netIncome: totalRevenue.minus(totalExpenses).toFixed(2),
  };
}

export interface BalanceSheetDerivation<R extends TrialBalanceRow = TrialBalanceRow> {
  asOfDate: FiscalDate;
  assets: R[];
  liabilities: R[];
  equity: R[];
  totalAssets: string;
  totalLiabilities: string;
  totalEquity: string;
  currentEarnings: string;
}

/**
 * Pure balance-sheet derivation from trial-balance rows — the single source of
 * the assets/liabilities/equity/retained-earnings math shared by single-entity
 * and consolidated views.
 */
export function deriveBalanceSheetFromRows<R extends TrialBalanceRow>(
  rows: readonly R[],
  asOfDate: FiscalDate,
): BalanceSheetDerivation<R> {
  const assets = rows.filter((r) => r.accountType === "asset");
  const liabilities = rows.filter((r) => r.accountType === "liability");
  const equity = rows.filter((r) => r.accountType === "equity");

  let totalAssets = new Decimal(0);
  for (const a of assets) {
    totalAssets = totalAssets.plus(new Decimal(a.closingDebit).minus(a.closingCredit));
  }
  let totalLiabilities = new Decimal(0);
  for (const l of liabilities) {
    totalLiabilities = totalLiabilities.plus(new Decimal(l.closingCredit).minus(l.closingDebit));
  }
  let totalEquity = new Decimal(0);
  for (const e of equity) {
    totalEquity = totalEquity.plus(new Decimal(e.closingCredit).minus(e.closingDebit));
  }
  let retainedNetIncome = new Decimal(0);
  for (const r of rows) {
    if (r.accountType === "revenue") {
      retainedNetIncome = retainedNetIncome.plus(
        new Decimal(r.closingCredit).minus(r.closingDebit),
      );
    } else if (r.accountType === "expense") {
      retainedNetIncome = retainedNetIncome.minus(
        new Decimal(r.closingDebit).minus(r.closingCredit),
      );
    }
  }

  return {
    asOfDate,
    assets,
    liabilities,
    equity,
    totalAssets: totalAssets.toFixed(2),
    totalLiabilities: totalLiabilities.toFixed(2),
    totalEquity: totalEquity.plus(retainedNetIncome).toFixed(2),
    currentEarnings: retainedNetIncome.toFixed(2),
  };
}

/**
 * Strictly read-only implementation of `LedgerQueryPort` (Trial Balance + SHA-256 digest,
 * GL, P&L, Balance Sheet, period lookup, FX lookup).
 */
export class LedgerQueryService implements LedgerQueryPort {
  constructor(private readonly db: QueryExecutor) {}

  withTx(tx: DbTx): LedgerQueryService {
    return new LedgerQueryService(tx);
  }

  async getSystemAccounts(entityId: UUIDv7): Promise<Record<SystemAccountRole, UUIDv7>> {
    const rows = await this.db
      .selectFrom("ledger.entity_system_accounts")
      .select(["role", "account_id"])
      .where("entity_id", "=", entityId)
      .execute();
    const map = {} as Record<SystemAccountRole, UUIDv7>;
    for (const r of rows) {
      map[r.role as SystemAccountRole] = r.account_id;
    }
    return map;
  }

  async getTrialBalance(
    entityId: UUIDv7,
    fromDate: FiscalDate,
    toDate: FiscalDate,
  ): Promise<{ rows: TrialBalanceRow[]; sha256Digest: string }> {
    const res = await sql<{
      account_id: string;
      code: string;
      name_en: string;
      name_local: string | null;
      account_type: TrialBalanceRow["accountType"];
      opening_dr: string;
      opening_cr: string;
      period_dr: string;
      period_cr: string;
    }>`
      SELECT
        a.id AS account_id,
        a.code,
        a.name_en,
        a.name_local,
        a.account_type,
        COALESCE(SUM(CASE WHEN je.entry_date < ${fromDate}::date THEN jl.base_debit ELSE 0 END), 0)::text AS opening_dr,
        COALESCE(SUM(CASE WHEN je.entry_date < ${fromDate}::date THEN jl.base_credit ELSE 0 END), 0)::text AS opening_cr,
        COALESCE(SUM(CASE WHEN je.entry_date BETWEEN ${fromDate}::date AND ${toDate}::date THEN jl.base_debit ELSE 0 END), 0)::text AS period_dr,
        COALESCE(SUM(CASE WHEN je.entry_date BETWEEN ${fromDate}::date AND ${toDate}::date THEN jl.base_credit ELSE 0 END), 0)::text AS period_cr
      FROM ledger.accounts a
      LEFT JOIN ledger.journal_lines jl
        ON jl.entity_id = a.entity_id AND jl.account_id = a.id
      LEFT JOIN ledger.journal_entries je
        ON je.entity_id = jl.entity_id AND je.id = jl.entry_id AND je.entry_date <= ${toDate}::date
      WHERE a.entity_id = ${entityId}::uuid
      GROUP BY a.id, a.code, a.name_en, a.name_local, a.account_type
      ORDER BY a.code ASC
    `.execute(this.db);

    const rows: TrialBalanceRow[] = res.rows.map((r) => {
      const openDr = new Decimal(r.opening_dr);
      const openCr = new Decimal(r.opening_cr);
      const perDr = new Decimal(r.period_dr);
      const perCr = new Decimal(r.period_cr);
      const netClose = openDr.plus(perDr).minus(openCr.plus(perCr));
      const closeDr = netClose.isPositive() ? netClose : new Decimal(0);
      const closeCr = netClose.isNegative() ? netClose.abs() : new Decimal(0);

      return {
        accountId: r.account_id,
        code: r.code,
        nameEn: r.name_en,
        ...(r.name_local ? { nameLocal: r.name_local } : {}),
        accountType: r.account_type,
        openingDebit: openDr.toFixed(2),
        openingCredit: openCr.toFixed(2),
        periodDebit: perDr.toFixed(2),
        periodCredit: perCr.toFixed(2),
        closingDebit: closeDr.toFixed(2),
        closingCredit: closeCr.toFixed(2),
      };
    });

    const sha256Digest = computeTrialBalanceDigest(rows);

    return { rows, sha256Digest };
  }

  async getPeriodForDate(
    entityId: UUIDv7,
    date: FiscalDate,
  ): Promise<{
    id: UUIDv7;
    status: FiscalPeriodStatus;
    startDate: FiscalDate;
    endDate: FiscalDate;
  } | null> {
    const row = await this.db
      .selectFrom("ledger.fiscal_periods")
      .select(["id", "status", "start_date", "end_date"])
      .where("entity_id", "=", entityId)
      .where("start_date", "<=", date)
      .where("end_date", ">=", date)
      .executeTakeFirst();

    if (!row) return null;
    return {
      id: row.id,
      status: row.status as FiscalPeriodStatus,
      startDate: row.start_date,
      endDate: row.end_date,
    };
  }

  async getEffectiveFxRate(
    entityId: UUIDv7,
    baseCurrency: CurrencyCode,
    quoteCurrency: CurrencyCode,
    asOfDate: FiscalDate,
    rateType: Exclude<FxRateType, "identity">,
  ): Promise<{ rate: string; rateDate: FiscalDate; source: string } | null> {
    const row = await this.db
      .selectFrom("ledger.fx_rates")
      .select(["rate", "rate_date", "source"])
      .where("entity_id", "=", entityId)
      .where("base_currency", "=", baseCurrency)
      .where("quote_currency", "=", quoteCurrency)
      .where("rate_type", "=", rateType)
      .where("rate_date", "<=", asOfDate)
      .orderBy("rate_date", "desc")
      .limit(1)
      .executeTakeFirst();

    if (!row) return null;
    return { rate: row.rate, rateDate: row.rate_date, source: row.source };
  }

  async getProfitAndLoss(entityId: UUIDv7, fromDate: FiscalDate, toDate: FiscalDate) {
    const { rows } = await this.getTrialBalance(entityId, fromDate, toDate);
    return deriveProfitAndLossFromRows(rows);
  }

  async getBalanceSheet(entityId: UUIDv7, asOfDate: FiscalDate) {
    const { rows } = await this.getTrialBalance(entityId, "1900-01-01", asOfDate);
    return deriveBalanceSheetFromRows(rows, asOfDate);
  }
}
