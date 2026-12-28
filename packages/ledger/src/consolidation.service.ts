import type { CurrencyCode, DecimalString, FiscalDate, UUIDv7 } from "@zeroerp/contracts";
import type { TrialBalanceRow } from "@zeroerp/contracts/server";
import type { DbTx, ZeroErpKysely } from "@zeroerp/db";
import Decimal from "decimal.js";
import { LedgerDomainError } from "./posting.service.ts";
import {
  type BalanceSheetDerivation,
  computeTrialBalanceDigest,
  deriveBalanceSheetFromRows,
  deriveProfitAndLossFromRows,
  LedgerQueryService,
  type ProfitAndLossDerivation,
} from "./query.service.ts";

type QueryExecutor = ZeroErpKysely | DbTx;

/** Balance-sheet inception date (matches `LedgerQueryService.getBalanceSheet`). */
const BS_INCEPTION_DATE = "1900-01-01";

export interface ConsolidationEntityScope {
  entityId: UUIDv7;
  legalName: string;
  functionalCurrency: CurrencyCode;
  activePackId: string;
}

/** One entity's contribution to a consolidated account code (only entities whose COA contains the code). */
export interface ConsolidatedAccountContribution {
  entityId: UUIDv7;
  openingDebit: DecimalString;
  openingCredit: DecimalString;
  periodDebit: DecimalString;
  periodCredit: DecimalString;
  closingDebit: DecimalString;
  closingCredit: DecimalString;
}

export interface ConsolidatedTrialBalanceRow extends TrialBalanceRow {
  contributions: ConsolidatedAccountContribution[];
}

export interface ConsolidatedTrialBalance {
  fromDate: FiscalDate;
  toDate: FiscalDate;
  functionalCurrency: CurrencyCode;
  activePackId: string;
  /** Deduplicated, scope-resolved entities in first-occurrence input order. */
  entities: ConsolidationEntityScope[];
  rows: ConsolidatedTrialBalanceRow[];
  sha256Digest: string;
}

export type ConsolidationExclusionReason = "NOT_IN_ORG" | "CURRENCY_MISMATCH" | "PACK_MISMATCH";

export interface ConsolidationExclusion {
  entityId: UUIDv7;
  legalName?: string;
  reason: ConsolidationExclusionReason;
}

export type ConsolidatedProfitAndLoss = ProfitAndLossDerivation<ConsolidatedTrialBalanceRow>;
export type ConsolidatedBalanceSheet = BalanceSheetDerivation<ConsolidatedTrialBalanceRow>;

interface MergedAccount {
  accountId: string;
  code: string;
  nameEn: string;
  nameLocal?: string;
  accountType: TrialBalanceRow["accountType"];
  openingDebit: Decimal;
  openingCredit: Decimal;
  periodDebit: Decimal;
  periodCredit: Decimal;
  closingDebit: Decimal;
  closingCredit: Decimal;
  contributions: ConsolidatedAccountContribution[];
}

function consolidationScopeError(
  context: Record<string, unknown>,
  technicalDetail: string,
): LedgerDomainError {
  return new LedgerDomainError({
    code: "CONSOLIDATION_SCOPE_MISMATCH",
    userMessage:
      "Every selected entity must belong to your organization and share one functional currency and localization pack.",
    technicalDetail,
    recoveryHint:
      "Deselect the excluded entities. FX translation and cross-pack account mapping are planned follow-up increments.",
    fixTarget: "none",
    context,
  });
}

/**
 * Strictly read-only multi-entity consolidation (Increment 1): aggregates per-entity
 * trial balances of same-currency / same-pack entities into group-level P&L and
 * balance-sheet statements. Never posts to the ledger; scope violations raise a typed
 * `CONSOLIDATION_SCOPE_MISMATCH` (HTTP 409) instead of silently aggregating a subset.
 *
 * The caller must run this inside `runInOrgTx` so `sys.entities` RLS hides
 * other-organization entities (reported as `NOT_IN_ORG` exclusions). Per-entity
 * `ledger:read` enforcement lives in the API route (403 before this service runs).
 */
export class ConsolidationService {
  constructor(private readonly db: QueryExecutor) {}

  async getConsolidatedTrialBalance(
    entityIds: readonly UUIDv7[],
    fromDate: FiscalDate,
    toDate: FiscalDate,
  ): Promise<ConsolidatedTrialBalance> {
    // Deduplicate immediately: the merge must never double-count a repeated entityId.
    const uniqueIds = [...new Set(entityIds)];
    if (uniqueIds.length === 0) {
      throw consolidationScopeError(
        { exclusions: [] },
        "At least one entityId is required for consolidation.",
      );
    }

    // Scope resolution under org RLS: entities from other organizations are
    // invisible to this transaction and surface as NOT_IN_ORG exclusions.
    const entityRows = await this.db
      .selectFrom("sys.entities")
      .select(["id", "legal_name", "functional_currency", "active_pack_id"])
      .where("id", "in", uniqueIds)
      .execute();
    const byId = new Map(entityRows.map((r) => [r.id, r]));
    const missing = uniqueIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw consolidationScopeError(
        { exclusions: missing.map((entityId) => ({ entityId, reason: "NOT_IN_ORG" })) },
        `Entities not found in the caller's organization: ${missing.join(", ")}.`,
      );
    }

    // Deterministic scope order: first-occurrence order of the deduplicated input.
    const scope = uniqueIds.map((id) => byId.get(id)!);
    const reference = scope[0]!;
    const exclusions: ConsolidationExclusion[] = [];
    for (const entity of scope.slice(1)) {
      if (entity.functional_currency !== reference.functional_currency) {
        exclusions.push({
          entityId: entity.id,
          legalName: entity.legal_name,
          reason: "CURRENCY_MISMATCH",
        });
      } else if (entity.active_pack_id !== reference.active_pack_id) {
        exclusions.push({
          entityId: entity.id,
          legalName: entity.legal_name,
          reason: "PACK_MISMATCH",
        });
      }
    }
    if (exclusions.length > 0) {
      throw consolidationScopeError(
        {
          exclusions,
          reference: {
            functionalCurrency: reference.functional_currency,
            activePackId: reference.active_pack_id,
          },
        },
        `Reference scope ${reference.functional_currency}/${reference.active_pack_id}; mismatched: ${exclusions
          .map((e) => `${e.entityId} (${e.reason})`)
          .join(", ")}.`,
      );
    }

    // Per-entity trial balances merged by account code with exact Decimal math.
    const query = new LedgerQueryService(this.db);
    const merged = new Map<string, MergedAccount>();
    for (const entity of scope) {
      const tb = await query.getTrialBalance(entity.id, fromDate, toDate);
      for (const row of tb.rows) {
        let account = merged.get(row.code);
        if (!account) {
          account = {
            accountId: row.accountId,
            code: row.code,
            nameEn: row.nameEn,
            ...(row.nameLocal ? { nameLocal: row.nameLocal } : {}),
            accountType: row.accountType,
            openingDebit: new Decimal(0),
            openingCredit: new Decimal(0),
            periodDebit: new Decimal(0),
            periodCredit: new Decimal(0),
            closingDebit: new Decimal(0),
            closingCredit: new Decimal(0),
            contributions: [],
          };
          merged.set(row.code, account);
        }
        account.openingDebit = account.openingDebit.plus(new Decimal(row.openingDebit));
        account.openingCredit = account.openingCredit.plus(new Decimal(row.openingCredit));
        account.periodDebit = account.periodDebit.plus(new Decimal(row.periodDebit));
        account.periodCredit = account.periodCredit.plus(new Decimal(row.periodCredit));
        account.closingDebit = account.closingDebit.plus(new Decimal(row.closingDebit));
        account.closingCredit = account.closingCredit.plus(new Decimal(row.closingCredit));
        account.contributions.push({
          entityId: entity.id,
          openingDebit: row.openingDebit,
          openingCredit: row.openingCredit,
          periodDebit: row.periodDebit,
          periodCredit: row.periodCredit,
          closingDebit: row.closingDebit,
          closingCredit: row.closingCredit,
        });
      }
    }

    const rows: ConsolidatedTrialBalanceRow[] = [...merged.values()]
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
      .map((account) => ({
        accountId: account.accountId,
        code: account.code,
        nameEn: account.nameEn,
        ...(account.nameLocal ? { nameLocal: account.nameLocal } : {}),
        accountType: account.accountType,
        openingDebit: account.openingDebit.toFixed(2),
        openingCredit: account.openingCredit.toFixed(2),
        periodDebit: account.periodDebit.toFixed(2),
        periodCredit: account.periodCredit.toFixed(2),
        closingDebit: account.closingDebit.toFixed(2),
        closingCredit: account.closingCredit.toFixed(2),
        contributions: account.contributions,
      }));

    return {
      fromDate,
      toDate,
      functionalCurrency: reference.functional_currency,
      activePackId: reference.active_pack_id,
      entities: scope.map((entity) => ({
        entityId: entity.id,
        legalName: entity.legal_name,
        functionalCurrency: entity.functional_currency,
        activePackId: entity.active_pack_id,
      })),
      rows,
      sha256Digest: computeTrialBalanceDigest(rows),
    };
  }

  async getConsolidatedProfitAndLoss(
    entityIds: readonly UUIDv7[],
    fromDate: FiscalDate,
    toDate: FiscalDate,
  ): Promise<ConsolidatedProfitAndLoss> {
    const { rows } = await this.getConsolidatedTrialBalance(entityIds, fromDate, toDate);
    return deriveProfitAndLossFromRows(rows);
  }

  async getConsolidatedBalanceSheet(
    entityIds: readonly UUIDv7[],
    asOfDate: FiscalDate,
  ): Promise<ConsolidatedBalanceSheet> {
    const { rows } = await this.getConsolidatedTrialBalance(entityIds, BS_INCEPTION_DATE, asOfDate);
    return deriveBalanceSheetFromRows(rows, asOfDate);
  }
}
