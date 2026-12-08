import type { CurrencyCode, DecimalString, FiscalDate } from "@zeroerp/contracts";
import type { FxRateProviderPort } from "@zeroerp/contracts/server";

/**
 * Bank of Thailand (BOT) daily average exchange rate CSV parser (`FxRateProviderPort`).
 * Expected columns: `date,currency,buying_transfer,selling` (e.g. `2026-12-08,USD,34.1250,34.4850`).
 */
export const botFxRateProvider: FxRateProviderPort = {
  parseRatesCsv(csvText: string) {
    const lines = csvText
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) return [];

    const out: ReturnType<FxRateProviderPort["parseRatesCsv"]> = [];
    for (let i = 1; i < lines.length; i++) {
      const [rawDate, rawCcy, rawBuy, rawSell] = lines[i]!.split(",").map((c) => c.trim());
      if (!rawDate || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate) || !rawCcy) continue;
      const baseCurrency = rawCcy.toUpperCase() as CurrencyCode;
      const rateDate = rawDate as FiscalDate;
      if (rawBuy && /^\d+(\.\d+)?$/.test(rawBuy)) {
        out.push({
          baseCurrency,
          quoteCurrency: "THB",
          rateDate,
          rateType: "central_bank_buy",
          rate: rawBuy as DecimalString,
          source: "bot_daily_csv",
        });
      }
      if (rawSell && /^\d+(\.\d+)?$/.test(rawSell)) {
        out.push({
          baseCurrency,
          quoteCurrency: "THB",
          rateDate,
          rateType: "central_bank_sell",
          rate: rawSell as DecimalString,
          source: "bot_daily_csv",
        });
      }
    }
    return out;
  },
};
