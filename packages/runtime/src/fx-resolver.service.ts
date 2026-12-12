import type {
  CurrencyCode,
  DecimalString,
  FiscalDate,
  FxRateType,
  UUIDv7,
} from "@zeroerp/contracts";
import type { FxRateProviderPort } from "@zeroerp/contracts/server";
import { runInOrgTx, type ZeroErpKysely } from "@zeroerp/db";
import { type FxRateService, LedgerDomainError, LedgerQueryService } from "@zeroerp/ledger";
import type { LocalizationPackRegistry } from "./pack-registry.ts";

export interface CentralBankFxTransport {
  readonly mode: "live" | "mock" | "disabled";
  fetchMonthlyPayload(input: {
    startPeriod: FiscalDate;
    endPeriod: FiscalDate;
  }): Promise<unknown | null>;
}

export interface FxResolutionResult {
  rate: DecimalString;
  rateType: FxRateType;
  rateDate: FiscalDate;
  source: string;
  lagWeekdays: number;
  staleWarning: boolean;
  botFetchDegraded: boolean;
}

export interface FxResolverOptions {
  transport?: CentralBankFxTransport;
  /** Override current clock (ms) for deterministic TTL / cooldown testing. */
  nowMs?: () => number;
  /** Override "today" in Asia/Bangkok (`YYYY-MM-DD`) for deterministic closed-month testing. */
  todayIso?: () => FiscalDate;
  currentMonthTtlMs?: number;
  outageCooldownMs?: number;
}

type ParsedCentralBankRate = ReturnType<FxRateProviderPort["parseRatesCsv"]>[number];

interface MonthPayloadCacheEntry {
  version: number;
  fetchedAtMs: number;
  rates: ParsedCentralBankRate[];
}

const DEFAULT_CURRENT_MONTH_TTL_MS = 30 * 60 * 1000;
const DEFAULT_OUTAGE_COOLDOWN_MS = 60 * 1000;

function formatBangkokToday(nowMs: number): FiscalDate {
  // Asia/Bangkok is UTC+7 with no DST
  const bkk = new Date(nowMs + 7 * 60 * 60 * 1000);
  return bkk.toISOString().slice(0, 10) as FiscalDate;
}

function getMonthBounds(
  monthKey: string,
  todayIso: FiscalDate,
): {
  startPeriod: FiscalDate;
  endPeriod: FiscalDate;
} {
  const [yStr, mStr] = monthKey.split("-");
  const year = Number.parseInt(yStr!, 10);
  const month = Number.parseInt(mStr!, 10);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startPeriod = `${year}-${String(month).padStart(2, "0")}-01` as FiscalDate;
  const monthEnd =
    `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}` as FiscalDate;
  const endPeriod = monthEnd > todayIso && startPeriod <= todayIso ? todayIso : monthEnd;
  return { startPeriod, endPeriod };
}

function previousMonthKey(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  let year = Number.parseInt(yStr!, 10);
  let month = Number.parseInt(mStr!, 10) - 1;
  if (month === 0) {
    year -= 1;
    month = 12;
  }
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Counts Mon–Fri weekdays `d` strictly after `fromDate` and up to `toDate` (`fromDate < d <= toDate`).
 * Excludes Saturdays and Sundays only (not country-specific holidays).
 */
export function countMonFriWeekdaysBetween(fromDate: FiscalDate, toDate: FiscalDate): number {
  if (toDate <= fromDate) return 0;
  const [fy, fm, fd] = fromDate.split("-").map((v) => Number.parseInt(v, 10));
  const [ty, tm, td] = toDate.split("-").map((v) => Number.parseInt(v, 10));
  const cursor = new Date(Date.UTC(fy!, fm! - 1, fd! + 1));
  const end = new Date(Date.UTC(ty!, tm! - 1, td!));
  let count = 0;
  while (cursor <= end) {
    const dow = cursor.getUTCDay();
    if (dow >= 1 && dow <= 5) count++;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return count;
}

/**
 * Layer 3 pre-TX FX resolution service running strictly under `zeroerp_app`.
 * Brackets outbound central-bank fetches with short separate RLS transactions
 * so zero DB locks are ever held across HTTP I/O.
 */
export class FxResolverService {
  private readonly nowMs: () => number;
  private readonly todayIso: () => FiscalDate;
  private readonly currentMonthTtlMs: number;
  private readonly outageCooldownMs: number;

  private readonly monthPayloadCache = new Map<string, MonthPayloadCacheEntry>();
  private readonly hydratedEntityMonths = new Map<string, number>();
  private readonly inFlightFetches = new Map<string, Promise<MonthPayloadCacheEntry | null>>();
  private versionCounter = 0;
  private cooldownUntilMs = 0;

  constructor(
    private readonly db: ZeroErpKysely,
    private readonly fxRates: FxRateService,
    private readonly packs: LocalizationPackRegistry,
    private readonly options: FxResolverOptions = {},
  ) {
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.todayIso = options.todayIso ?? (() => formatBangkokToday(this.nowMs()));
    this.currentMonthTtlMs = options.currentMonthTtlMs ?? DEFAULT_CURRENT_MONTH_TTL_MS;
    this.outageCooldownMs = options.outageCooldownMs ?? DEFAULT_OUTAGE_COOLDOWN_MS;
  }

  get transportMode(): "live" | "mock" | "disabled" {
    return this.options.transport?.mode ?? "disabled";
  }

  /**
   * Resolves an FX rate for `(baseCurrency, quoteCurrency, docDate, rateType)`.
   * - Explicit execution rate bypasses DB/HTTP lookup.
   * - Exact DB hit returns immediately in 1 short TX.
   * - Cache miss lazily fetches the `YYYY-MM` calendar month (<= 31 days) outside DB TX,
   *   hydrates `ledger.fx_rates` protecting `manual_override` rows, and falls back to prior
   *   month on days 1–7.
   * - Enforces Mon–Fri staleness thresholds (>3 warn; >7 throw `STALE_FX_RATE`).
   */
  async resolveOrFetch(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    baseCurrency: CurrencyCode;
    quoteCurrency: CurrencyCode;
    docDate: FiscalDate;
    rateType: Exclude<FxRateType, "identity">;
    packId: string;
    explicitFxRate?: DecimalString;
    explicitFxType?: FxRateType;
    explicitFxDate?: FiscalDate;
    explicitFxSource?: string;
  }): Promise<FxResolutionResult> {
    if (input.baseCurrency === input.quoteCurrency) {
      return {
        rate: "1",
        rateType: "identity",
        rateDate: input.docDate,
        source: "system",
        lagWeekdays: 0,
        staleWarning: false,
        botFetchDegraded: false,
      };
    }

    if (input.explicitFxRate && /^\d+(?:\.\d+)?$/.test(input.explicitFxRate)) {
      return {
        rate: input.explicitFxRate,
        rateType:
          input.explicitFxType && input.explicitFxType !== "identity"
            ? input.explicitFxType
            : "execution",
        rateDate: input.explicitFxDate ?? input.docDate,
        source: input.explicitFxSource ?? "manual_override",
        lagWeekdays: 0,
        staleWarning: false,
        botFetchDegraded: false,
      };
    }

    // 1. Short TX A: check exact rate_date = docDate hit.
    const exactHit = await runInOrgTx(this.db, input.orgId, (tx) =>
      tx
        .selectFrom("ledger.fx_rates")
        .select(["rate", "rate_date", "source"])
        .where("entity_id", "=", input.entityId)
        .where("base_currency", "=", input.baseCurrency)
        .where("quote_currency", "=", input.quoteCurrency)
        .where("rate_date", "=", input.docDate)
        .where("rate_type", "=", input.rateType)
        .executeTakeFirst(),
    );

    if (exactHit) {
      return {
        rate: exactHit.rate,
        rateType: input.rateType,
        rateDate: exactHit.rate_date as FiscalDate,
        source: exactHit.source,
        lagWeekdays: 0,
        staleWarning: false,
        botFetchDegraded: false,
      };
    }

    // 2. Miss -> hydrate calendar month YYYY-MM (zero DB locks held during HTTP fetch).
    const monthKey = input.docDate.slice(0, 7);
    const hydrate1 = await this.hydrateMonthIfNeeded(
      input.orgId,
      input.entityId,
      input.packId,
      monthKey,
    );
    let botFetchDegraded = hydrate1.degraded;

    // 3. Short TX C: query latest rate_date <= docDate.
    let fxRow = await runInOrgTx(this.db, input.orgId, (tx) =>
      new LedgerQueryService(tx).getEffectiveFxRate(
        input.entityId,
        input.baseCurrency,
        input.quoteCurrency,
        input.docDate,
        input.rateType,
      ),
    );

    // On days 1–7 of the month, if no rate exists yet on or before docDate, also hydrate YYYY-(MM-1).
    const dayOfMonth = Number.parseInt(input.docDate.slice(8, 10), 10);
    if (!fxRow && dayOfMonth <= 7) {
      const prevKey = previousMonthKey(monthKey);
      const hydratePrev = await this.hydrateMonthIfNeeded(
        input.orgId,
        input.entityId,
        input.packId,
        prevKey,
      );
      botFetchDegraded = botFetchDegraded || hydratePrev.degraded;
      fxRow = await runInOrgTx(this.db, input.orgId, (tx) =>
        new LedgerQueryService(tx).getEffectiveFxRate(
          input.entityId,
          input.baseCurrency,
          input.quoteCurrency,
          input.docDate,
          input.rateType,
        ),
      );
    }

    if (!fxRow) {
      throw new LedgerDomainError({
        code: "MISSING_FX_RATE",
        userMessage: `No exchange rate found for ${input.baseCurrency}/${input.quoteCurrency} on or before ${input.docDate}.`,
        technicalDetail: `currency=${input.baseCurrency}/${input.quoteCurrency}, docDate=${input.docDate}, rateType=${input.rateType}, degraded=${botFetchDegraded}`,
        recoveryHint: "Enter a manual override exchange rate or import central-bank CSV rates.",
        fixTarget: "fx_rate_input",
      });
    }

    const lagWeekdays = countMonFriWeekdaysBetween(fxRow.rateDate, input.docDate);
    if (lagWeekdays > 7) {
      throw new LedgerDomainError({
        code: "STALE_FX_RATE",
        userMessage: `Latest ${input.baseCurrency}/${input.quoteCurrency} rate (${fxRow.rateDate}) is ${lagWeekdays} weekdays older than ${input.docDate} (max 7 weekdays).`,
        technicalDetail: `currency=${input.baseCurrency}, rateDate=${fxRow.rateDate}, docDate=${input.docDate}, lagWeekdays=${lagWeekdays}`,
        recoveryHint:
          "Enter a manual override exchange rate or import updated central-bank CSV rates.",
        fixTarget: "fx_rate_input",
        context: {
          rateDate: fxRow.rateDate,
          lagWeekdays,
          botFetchDegraded,
        },
      });
    }

    const staleWarning = lagWeekdays > 3;
    const effectiveSource =
      botFetchDegraded && fxRow.rateDate < input.docDate
        ? "bot_fetch_degraded"
        : fxRow.rateDate < input.docDate && fxRow.source === "bot_v2_api"
          ? "bot_carry_forward"
          : fxRow.source;

    return {
      rate: fxRow.rate,
      rateType: input.rateType,
      rateDate: fxRow.rateDate,
      source: effectiveSource,
      lagWeekdays,
      staleWarning,
      botFetchDegraded,
    };
  }

  private async hydrateMonthIfNeeded(
    orgId: UUIDv7,
    entityId: UUIDv7,
    packId: string,
    monthKey: string,
  ): Promise<{ degraded: boolean }> {
    const transport = this.options.transport;
    if (!transport || transport.mode === "disabled") {
      return { degraded: false };
    }
    if (!this.packs.has(packId)) {
      return { degraded: false };
    }
    const pack = this.packs.get(packId);
    const parser = pack.fxRateProvider?.parseCentralBankRatesJson;
    if (!parser) {
      return { degraded: false };
    }

    const now = this.nowMs();
    const todayIso = this.todayIso();
    const currentMonthKey = todayIso.slice(0, 7);
    const cacheKey = `${pack.id}:${monthKey}`;
    const existing = this.monthPayloadCache.get(cacheKey);
    const isClosedMonth = monthKey < currentMonthKey;
    const isCacheFresh =
      existing !== undefined &&
      (isClosedMonth || now - existing.fetchedAtMs < this.currentMonthTtlMs);

    let entry: MonthPayloadCacheEntry | null = isCacheFresh ? existing : null;
    let degraded = false;

    if (!entry) {
      if (now < this.cooldownUntilMs) {
        // Outage cooldown active -> fall back to stale cached payload if present or DB carry-forward
        if (existing) {
          entry = existing;
        }
        degraded = true;
      } else {
        let pending = this.inFlightFetches.get(cacheKey);
        if (!pending) {
          const { startPeriod, endPeriod } = getMonthBounds(monthKey, todayIso);
          pending = (async () => {
            try {
              const rawPayload = await transport.fetchMonthlyPayload({ startPeriod, endPeriod });
              if (!rawPayload) return null;
              const parsedRates = parser(rawPayload);
              const nextEntry: MonthPayloadCacheEntry = {
                version: ++this.versionCounter,
                fetchedAtMs: this.nowMs(),
                rates: parsedRates,
              };
              this.monthPayloadCache.set(cacheKey, nextEntry);
              return nextEntry;
            } catch {
              this.cooldownUntilMs = this.nowMs() + this.outageCooldownMs;
              return null;
            } finally {
              this.inFlightFetches.delete(cacheKey);
            }
          })();
          this.inFlightFetches.set(cacheKey, pending);
        }

        const fetched = await pending;
        if (fetched) {
          entry = fetched;
        } else {
          degraded = true;
        }
      }
    }

    if (entry && entry.rates.length > 0) {
      const entityHydrationKey = `${entityId}:${cacheKey}`;
      const alreadyHydratedVersion = this.hydratedEntityMonths.get(entityHydrationKey);
      if (alreadyHydratedVersion !== entry.version) {
        // Short TX B: batch upsert parsed rates under zeroerp_app, skipping manual_override rows.
        await runInOrgTx(this.db, orgId, async (tx) => {
          for (const r of entry.rates) {
            await this.fxRates.upsertRate(tx, {
              orgId,
              entityId,
              baseCurrency: r.baseCurrency,
              quoteCurrency: r.quoteCurrency,
              rateDate: r.rateDate,
              rateType: r.rateType,
              rate: r.rate,
              source: r.source,
              allowOverrideManual: false,
            });
          }
        });
        this.hydratedEntityMonths.set(entityHydrationKey, entry.version);
      }
    }

    return { degraded };
  }
}
