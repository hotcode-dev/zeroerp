import type {
  CurrencyCode,
  DecimalString,
  FiscalDate,
  FxRateType,
  UUIDv7,
} from "@zeroerp/contracts";
import {
  CONSOLIDATION_ACCOUNT_TREE,
  CONSOLIDATION_PACK_ACCOUNT_MAP,
  CONSOLIDATION_TREE_ID,
  type ConsolidationAccountNode,
  type TrialBalanceRow,
} from "@zeroerp/contracts/server";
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
  /**
   * Source localization pack (the entity's `active_pack_id`) and the source
   * account code inside that pack, before mapping onto the shared consolidation
   * tree (Increment 3). Together they make every consolidated amount traceable
   * to its source account across packs.
   */
  sourcePackId: string;
  mappedFromCode: string;
  openingDebit: DecimalString;
  openingCredit: DecimalString;
  periodDebit: DecimalString;
  periodCredit: DecimalString;
  closingDebit: DecimalString;
  closingCredit: DecimalString;
  /**
   * Applied FX translation metadata (Increment 2). Present only when the entity's
   * functional currency differs from `reportingCurrency` and its amounts were
   * translated — so no consolidated row can be silently currency-mixed.
   */
  fx?: ContributionFxTranslation;
}

/**
 * The period-end rate actually applied to one contribution, disclosed in full
 * (rate, date, source, type) so every translated amount is traceable.
 * `rate` semantics: units of `quoteCurrency` per 1 unit of `baseCurrency`
 * (the posting-flow convention — see `LedgerQueryService.getEffectiveFxRate`),
 * therefore translation is `amount × rate`.
 */
export interface ContributionFxTranslation {
  rate: DecimalString;
  rateDate: FiscalDate;
  source: string;
  rateType: Exclude<FxRateType, "identity">;
}

/**
 * rate_type precedence for the period-end-rate tie-break: when several rates share
 * the latest `rate_date` ≤ as-of date for the same currency pair, the first listed
 * type wins. Deterministic and documented; the fx_rates UNIQUE constraint
 * (entity, base, quote, date, type) guarantees at most one row per type, so the
 * winner is unique. Mid-market is the standard consolidation translation basis.
 */
const RATE_TYPE_PRECEDENCE: readonly Exclude<FxRateType, "identity">[] = [
  "mid",
  "execution",
  "central_bank_buy",
  "central_bank_sell",
] as const;

export interface ConsolidatedTrialBalanceRow extends TrialBalanceRow {
  contributions: ConsolidatedAccountContribution[];
}

export interface ConsolidatedTrialBalance {
  fromDate: FiscalDate;
  toDate: FiscalDate;
  functionalCurrency: CurrencyCode;
  /** Echo of the `reportingCurrency` request param; absent when omitted (Increment 1 behavior). */
  reportingCurrency?: CurrencyCode;
  activePackId: string;
  /** Id of the shared consolidation account tree the rows are keyed on (Increment 3). */
  accountTreeId: string;
  /** Deduplicated, scope-resolved entities in first-occurrence input order. */
  entities: ConsolidationEntityScope[];
  rows: ConsolidatedTrialBalanceRow[];
  sha256Digest: string;
}

export type ConsolidationExclusionReason = "NOT_IN_ORG" | "CURRENCY_MISMATCH";

export interface ConsolidationExclusion {
  entityId: UUIDv7;
  legalName?: string;
  reason: ConsolidationExclusionReason;
}

export type ConsolidatedProfitAndLoss = ProfitAndLossDerivation<ConsolidatedTrialBalanceRow>;
export type ConsolidatedBalanceSheet = BalanceSheetDerivation<ConsolidatedTrialBalanceRow>;

interface MergedAccount {
  /** First-occurrence source account UUID; per-row traceability rides on contributions[].mappedFromCode/sourcePackId (not a stable identity for a many-to-one tree node). */
  accountId: string;
  code: string;
  nameEn: string;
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
      "Every selected entity must belong to your organization; without reportingCurrency they must also share one functional currency.",
    technicalDetail,
    recoveryHint:
      "Deselect the excluded entities, or pass reportingCurrency to translate differing functional currencies. Accounts on different localization packs are mapped onto the shared consolidation tree automatically.",
    fixTarget: "none",
    context,
  });
}

/** One entity/currency pair with no usable period-end rate on/before the as-of date. */
interface MissingFxRateEntry {
  entityId: UUIDv7;
  legalName: string;
  baseCurrency: CurrencyCode;
  quoteCurrency: CurrencyCode;
  asOfDate: FiscalDate;
}

/**
 * Fail-closed error for Increment 2 translation: every missing pair is named
 * (entity, currency pair, as-of date) in deterministic first-occurrence scope
 * order. Thrown BEFORE any merging, so a response can never contain partially
 * translated amounts.
 */
function consolidationFxRateMissingError(
  missing: MissingFxRateEntry[],
  asOfDate: FiscalDate,
): LedgerDomainError {
  return new LedgerDomainError({
    code: "CONSOLIDATION_FX_RATE_MISSING",
    userMessage:
      "No FX rate is available for every selected entity/currency pair on or before the as-of date.",
    technicalDetail: missing
      .map(
        (m) =>
          `${m.legalName} (${m.entityId}): ${m.baseCurrency}/${m.quoteCurrency} rate missing on/before ${m.asOfDate}`,
      )
      .join("; "),
    recoveryHint:
      "Add a period-end rate for each listed pair to ledger.fx_rates on or before the as-of date, or omit reportingCurrency to consolidate same-currency entities only.",
    fixTarget: "fx_rate_input",
    context: { missingRates: missing, asOfDate },
  });
}

/** One account code with no mapping onto the shared consolidation tree. */
interface UnmappedAccountEntry {
  entityId: UUIDv7;
  legalName: string;
  packId: string;
  code: string;
}

/**
 * Fail-closed error for Increment 3 cross-pack mapping: every unmapped code is
 * named (entity, pack, code) in deterministic first-occurrence scope order.
 * Thrown BEFORE the FX pre-pass and any merging, so a response can never
 * contain partially mapped amounts — and an entity whose `active_pack_id` has
 * no mapping at all (unknown pack) fails closed the same way.
 */
function consolidationAccountUnmappedError(unmapped: UnmappedAccountEntry[]): LedgerDomainError {
  return new LedgerDomainError({
    code: "CONSOLIDATION_ACCOUNT_UNMAPPED",
    userMessage:
      "Every selected entity's accounts must map onto the shared consolidation account tree.",
    technicalDetail: unmapped
      .map(
        (m) =>
          `${m.legalName} (${m.entityId}): pack ${m.packId} account ${m.code} has no mapping onto consolidation tree ${CONSOLIDATION_TREE_ID}`,
      )
      .join("; "),
    recoveryHint:
      "Extend the consolidation account mapping for the listed pack, or deselect the entity — unmapped codes are never merged silently.",
    fixTarget: "account_mapper",
    context: { unmappedAccounts: unmapped },
  });
}

// Tree-node lookup by code (the tree is code-ASC; a Map keeps the merge O(1)).
const consolidationNodeByCode = new Map<string, ConsolidationAccountNode>(
  CONSOLIDATION_ACCOUNT_TREE.map((node) => [node.code, node]),
);

/**
 * Strictly read-only multi-entity consolidation: aggregates per-entity trial
 * balances into group-level P&L and balance-sheet statements. Never posts to the
 * ledger; scope violations raise a typed `CONSOLIDATION_SCOPE_MISMATCH` (HTTP
 * 409) instead of silently aggregating a subset.
 *
 * Increment 1 (no `reportingCurrency`): same-currency entities only.
 * Increment 2 (`reportingCurrency` set): entities whose functional currency
 * differs are translated into the reporting currency at their period-end rate
 * (lookup pair = base functional / quote reporting — the posting-flow
 * convention; translation = amount × rate). A pair with no usable rate fails
 * closed with `CONSOLIDATION_FX_RATE_MISSING` (HTTP 422) before any merging —
 * never a partial result.
 * Increment 3 (every request): entities on different localization packs are
 * allowed — a fail-closed pre-pass resolves every entity's COA codes (per its
 * `active_pack_id`) onto the shared consolidation account tree BEFORE the FX
 * pre-pass and any merging; unmapped codes (or unknown packs) raise
 * `CONSOLIDATION_ACCOUNT_UNMAPPED` (HTTP 422) naming entity/pack/code in
 * deterministic scope order. The merge is keyed on tree-node codes, and every
 * contribution discloses `sourcePackId` + `mappedFromCode`.
 *
 * The caller must run this inside `runInOrgTx` so `sys.entities` RLS hides
 * other-organization entities (reported as `NOT_IN_ORG` exclusions). Per-entity
 * `ledger:read` enforcement lives in the API route (403 before this service runs).
 */
export class ConsolidationService {
  constructor(private readonly db: QueryExecutor) {}

  /**
   * Period-end rate for the (baseCurrency → quoteCurrency) pair on/before
   * `asOfDate`: the latest `rate_date` ≤ as-of wins; same-date ties break by
   * `RATE_TYPE_PRECEDENCE`. Mirrors `LedgerQueryService.getEffectiveFxRate`'s
   * read pattern (mirror, don't modify) but without a rateType filter.
   * `rate` = units of quote per 1 unit of base, so translation is amount × rate.
   *
   * Accepted tradeoff (this increment): no staleness ceiling — an arbitrarily
   * old rate is usable as long as `rate_date ≤ asOfDate` (the runtime posting
   * flow enforces a 7-weekday STALE_FX_RATE ceiling; consolidation discloses
   * rate/date/source/type on every contribution instead, so nothing is mixed
   * silently).
   */
  private async getPeriodEndFxRate(
    entityId: UUIDv7,
    baseCurrency: CurrencyCode,
    quoteCurrency: CurrencyCode,
    asOfDate: FiscalDate,
  ): Promise<ContributionFxTranslation | null> {
    const rows = await this.db
      .selectFrom("ledger.fx_rates")
      .select(["rate", "rate_date", "source", "rate_type"])
      .where("entity_id", "=", entityId)
      .where("base_currency", "=", baseCurrency)
      .where("quote_currency", "=", quoteCurrency)
      .where("rate_date", "<=", asOfDate)
      .orderBy("rate_date", "desc")
      .execute();
    if (rows.length === 0) return null;
    const latestDate = rows[0]!.rate_date;
    const candidates = rows.filter((r) => r.rate_date === latestDate);
    candidates.sort((a, b) => {
      const ia = RATE_TYPE_PRECEDENCE.indexOf(a.rate_type as Exclude<FxRateType, "identity">);
      const ib = RATE_TYPE_PRECEDENCE.indexOf(b.rate_type as Exclude<FxRateType, "identity">);
      if (ia < ib) return -1;
      if (ia > ib) return 1;
      return 0;
    });
    const best = candidates[0]!;
    return {
      rate: best.rate,
      rateDate: best.rate_date,
      source: best.source,
      rateType: best.rate_type as Exclude<FxRateType, "identity">,
    };
  }

  async getConsolidatedTrialBalance(
    entityIds: readonly UUIDv7[],
    fromDate: FiscalDate,
    toDate: FiscalDate,
    reportingCurrency?: CurrencyCode,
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
      // Increment 3: the pack branch is gone — cross-pack entities are mapped
      // onto the shared consolidation tree by the fail-closed pre-pass below.
      // Without reportingCurrency only the currency branch remains (with
      // reportingCurrency set the translation set covers every entity whose
      // functional currency differs, so this branch is disabled entirely).
      if (!reportingCurrency && entity.functional_currency !== reference.functional_currency) {
        exclusions.push({
          entityId: entity.id,
          legalName: entity.legal_name,
          reason: "CURRENCY_MISMATCH",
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

    // Increment 3 mapping pre-pass (fail-closed): resolve every entity's COA
    // codes — per its `active_pack_id` — onto shared consolidation tree nodes
    // BEFORE the FX pre-pass and any merging. Runs on EVERY request (the FX
    // pre-pass only runs with reportingCurrency set), so a request that could
    // fail both always reports CONSOLIDATION_ACCOUNT_UNMAPPED first. Unknown
    // packs and unmapped codes fail closed; a partial result is never returned.
    const accountRows = await this.db
      .selectFrom("ledger.accounts")
      .select(["entity_id", "code"])
      .where("entity_id", "in", uniqueIds)
      .orderBy("code", "asc")
      .execute();
    const codesByEntity = new Map<UUIDv7, string[]>();
    for (const row of accountRows) {
      const codes = codesByEntity.get(row.entity_id) ?? [];
      codes.push(row.code);
      codesByEntity.set(row.entity_id, codes);
    }
    const unmappedAccounts: UnmappedAccountEntry[] = [];
    // entityId → (source code → tree node): total for every in-scope entity/code
    // after the fail-closed check below; the merge loop consumes it directly.
    const resolvedCodes = new Map<UUIDv7, Map<string, ConsolidationAccountNode>>();
    for (const entity of scope) {
      const packMap = CONSOLIDATION_PACK_ACCOUNT_MAP[entity.active_pack_id];
      const resolved = new Map<string, ConsolidationAccountNode>();
      for (const code of codesByEntity.get(entity.id) ?? []) {
        const target = packMap?.[code];
        const node = target ? consolidationNodeByCode.get(target) : undefined;
        if (node) {
          resolved.set(code, node);
        } else {
          unmappedAccounts.push({
            entityId: entity.id,
            legalName: entity.legal_name,
            packId: entity.active_pack_id,
            code,
          });
        }
      }
      resolvedCodes.set(entity.id, resolved);
    }
    if (unmappedAccounts.length > 0) {
      throw consolidationAccountUnmappedError(unmappedAccounts);
    }

    // Increment 2 translation pre-pass (fail-closed): resolve the period-end rate
    // for every entity whose functional currency differs from the reporting
    // currency BEFORE any merging. Missing rates throw a structured error naming
    // entity/pair/date in deterministic first-occurrence scope order — the
    // response can never contain partially translated amounts. As-of = toDate
    // (the balance-sheet route passes its asOfDate as toDate).
    const rates = new Map<UUIDv7, ContributionFxTranslation>();
    const missingRates: MissingFxRateEntry[] = [];
    if (reportingCurrency) {
      for (const entity of scope) {
        if (entity.functional_currency === reportingCurrency) continue;
        const fx = await this.getPeriodEndFxRate(
          entity.id,
          entity.functional_currency,
          reportingCurrency,
          toDate,
        );
        if (fx) {
          rates.set(entity.id, fx);
        } else {
          missingRates.push({
            entityId: entity.id,
            legalName: entity.legal_name,
            baseCurrency: entity.functional_currency,
            quoteCurrency: reportingCurrency,
            asOfDate: toDate,
          });
        }
      }
      if (missingRates.length > 0) {
        throw consolidationFxRateMissingError(missingRates, toDate);
      }
    }

    // Per-entity trial balances merged by shared tree-node code with exact
    // Decimal math (Increment 3: cross-pack rows for the same canonical account
    // merge into one row; every contribution discloses its source pack/code).
    const query = new LedgerQueryService(this.db);
    const merged = new Map<string, MergedAccount>();
    for (const entity of scope) {
      const tb = await query.getTrialBalance(entity.id, fromDate, toDate);
      const fx = rates.get(entity.id);
      const resolved = resolvedCodes.get(entity.id)!;
      // Translated amounts: amount × rate (rate = quote per 1 base), rounded to
      // 2 decimals per contribution so row totals equal the sum of the displayed
      // contributions by construction. Untranslated entities keep raw amounts.
      const translate = (amount: string): string =>
        fx ? new Decimal(amount).times(fx.rate).toFixed(2) : amount;
      for (const row of tb.rows) {
        // Total by construction: the mapping pre-pass resolved every code of
        // every in-scope entity's COA (TB rows come from ledger.accounts).
        const node = resolved.get(row.code)!;
        let account = merged.get(node.code);
        if (!account) {
          account = {
            accountId: row.accountId,
            code: node.code,
            nameEn: node.nameEn,
            accountType: node.accountType,
            openingDebit: new Decimal(0),
            openingCredit: new Decimal(0),
            periodDebit: new Decimal(0),
            periodCredit: new Decimal(0),
            closingDebit: new Decimal(0),
            closingCredit: new Decimal(0),
            contributions: [],
          };
          merged.set(node.code, account);
        }
        const openingDebit = translate(row.openingDebit);
        const openingCredit = translate(row.openingCredit);
        const periodDebit = translate(row.periodDebit);
        const periodCredit = translate(row.periodCredit);
        const closingDebit = translate(row.closingDebit);
        const closingCredit = translate(row.closingCredit);
        account.openingDebit = account.openingDebit.plus(new Decimal(openingDebit));
        account.openingCredit = account.openingCredit.plus(new Decimal(openingCredit));
        account.periodDebit = account.periodDebit.plus(new Decimal(periodDebit));
        account.periodCredit = account.periodCredit.plus(new Decimal(periodCredit));
        account.closingDebit = account.closingDebit.plus(new Decimal(closingDebit));
        account.closingCredit = account.closingCredit.plus(new Decimal(closingCredit));
        account.contributions.push({
          entityId: entity.id,
          sourcePackId: entity.active_pack_id,
          mappedFromCode: row.code,
          openingDebit,
          openingCredit,
          periodDebit,
          periodCredit,
          closingDebit,
          closingCredit,
          ...(fx ? { fx } : {}),
        });
      }
    }

    const rows: ConsolidatedTrialBalanceRow[] = [...merged.values()]
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
      .map((account) => ({
        accountId: account.accountId,
        code: account.code,
        nameEn: account.nameEn,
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
      // Decision (review NIT 3): the TB response echoes reportingCurrency when
      // the param is set; P&L/BS responses stay currency-unmarked as in
      // Increment 1 — their rows carry per-contribution fx disclosure instead.
      ...(reportingCurrency ? { reportingCurrency } : {}),
      activePackId: reference.active_pack_id,
      // Increment 3: disclose the shared consolidation tree the rows are keyed
      // on (versioned static mapping — see @zeroerp/contracts consolidation-tree).
      accountTreeId: CONSOLIDATION_TREE_ID,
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
    reportingCurrency?: CurrencyCode,
  ): Promise<ConsolidatedProfitAndLoss> {
    const { rows } = await this.getConsolidatedTrialBalance(
      entityIds,
      fromDate,
      toDate,
      reportingCurrency,
    );
    return deriveProfitAndLossFromRows(rows);
  }

  async getConsolidatedBalanceSheet(
    entityIds: readonly UUIDv7[],
    asOfDate: FiscalDate,
    reportingCurrency?: CurrencyCode,
  ): Promise<ConsolidatedBalanceSheet> {
    const { rows } = await this.getConsolidatedTrialBalance(
      entityIds,
      BS_INCEPTION_DATE,
      asOfDate,
      reportingCurrency,
    );
    return deriveBalanceSheetFromRows(rows, asOfDate);
  }
}
