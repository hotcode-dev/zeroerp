import type { CurrencyCode, DecimalString, FiscalDate } from "@zeroerp/contracts";
import type { FxRateProviderPort } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";

export const BOT_PER_100_CURRENCIES: readonly CurrencyCode[] = ["JPY", "IDR", "KRW", "VND"];
const PER_100_SET = new Set<string>(BOT_PER_100_CURRENCIES);
const HUNDRED = new Decimal(100);

function normalizeBotRate(rawValue: unknown, baseCurrency: CurrencyCode): DecimalString | null {
  if (typeof rawValue !== "string" && typeof rawValue !== "number") return null;
  const cleaned = String(rawValue).replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const parsed = new Decimal(cleaned);
  if (parsed.lte(0)) return null;
  const normalized = PER_100_SET.has(baseCurrency) ? parsed.div(HUNDRED) : parsed;
  return normalized.toDecimalPlaces(10, Decimal.ROUND_HALF_UP).toFixed(10) as DecimalString;
}

type ParsedBotRate = ReturnType<FxRateProviderPort["parseRatesCsv"]>[number];

/**
 * Bank of Thailand (BOT) daily average exchange rate CSV & v2 JSON parser (`FxRateProviderPort`).
 * Pure & network-free: divides 100-unit quoted currencies (JPY, IDR, KRW, VND) by 100 via `Decimal`.
 */
export const botFxRateProvider: FxRateProviderPort = {
  per100Currencies: BOT_PER_100_CURRENCIES,

  parseRatesCsv(csvText: string): ParsedBotRate[] {
    const lines = csvText
      .replace(/^\uFEFF/, "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) return [];

    const out: ParsedBotRate[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i]!.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      const [rawDate, rawCcy, rawBuy, rawSell] = cols;
      if (!rawDate || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate) || !rawCcy) continue;
      const baseCurrency = rawCcy.trim().toUpperCase() as CurrencyCode;
      if (!/^[A-Z]{3}$/.test(baseCurrency)) continue;
      const rateDate = rawDate as FiscalDate;

      const buyRate = normalizeBotRate(rawBuy, baseCurrency);
      if (buyRate) {
        out.push({
          baseCurrency,
          quoteCurrency: "THB",
          rateDate,
          rateType: "central_bank_buy",
          rate: buyRate,
          source: "bot_daily_csv",
        });
      }

      const sellRate = normalizeBotRate(rawSell, baseCurrency);
      if (sellRate) {
        out.push({
          baseCurrency,
          quoteCurrency: "THB",
          rateDate,
          rateType: "central_bank_sell",
          rate: sellRate,
          source: "bot_daily_csv",
        });
      }
    }
    return out;
  },

  parseCentralBankRatesJson(payload: unknown): ParsedBotRate[] {
    if (!payload || typeof payload !== "object") return [];
    const root = payload as {
      result?: {
        data?: {
          data_detail?: Array<Record<string, unknown>>;
        };
      };
    };
    const details = root.result?.data?.data_detail;
    if (!Array.isArray(details)) return [];

    const out: ParsedBotRate[] = [];
    for (const row of details) {
      if (!row || typeof row !== "object") continue;
      const rawPeriod = typeof row.period === "string" ? row.period.trim() : "";
      const rawCcy =
        typeof row.currency_id === "string" ? row.currency_id.trim().toUpperCase() : "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawPeriod) || !/^[A-Z]{3}$/.test(rawCcy)) continue;
      const baseCurrency = rawCcy as CurrencyCode;
      const rateDate = rawPeriod as FiscalDate;

      const buyRate = normalizeBotRate(row.buying_transfer, baseCurrency);
      if (buyRate) {
        out.push({
          baseCurrency,
          quoteCurrency: "THB",
          rateDate,
          rateType: "central_bank_buy",
          rate: buyRate,
          source: "bot_v2_api",
        });
      }

      const sellRate = normalizeBotRate(row.selling, baseCurrency);
      if (sellRate) {
        out.push({
          baseCurrency,
          quoteCurrency: "THB",
          rateDate,
          rateType: "central_bank_sell",
          rate: sellRate,
          source: "bot_v2_api",
        });
      }
    }
    return out;
  },
};
