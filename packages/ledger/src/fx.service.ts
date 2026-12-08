import {
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  type FxRateType,
  newUuidV7,
} from "@zeroerp/contracts";
import type { FxRateProviderPort } from "@zeroerp/contracts/server";
import type { DbTx } from "@zeroerp/db";

/**
 * Country-agnostic FX rate storage and prior-business-day holiday fallback lookup.
 * Central-bank CSV parsing is injected via `FxRateProviderPort` (never hardcoded to Thailand).
 */
export class FxRateService {
  async upsertRate(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      baseCurrency: CurrencyCode;
      quoteCurrency: CurrencyCode;
      rateDate: FiscalDate;
      rateType: Exclude<FxRateType, "identity">;
      rate: DecimalString;
      source: string;
    },
  ): Promise<void> {
    await tx
      .insertInto("ledger.fx_rates")
      .values({
        id: newUuidV7(),
        org_id: input.orgId,
        entity_id: input.entityId,
        base_currency: input.baseCurrency,
        quote_currency: input.quoteCurrency,
        rate_date: input.rateDate,
        rate_type: input.rateType,
        rate: input.rate,
        source: input.source,
      })
      .onConflict((oc) =>
        oc
          .columns(["entity_id", "base_currency", "quote_currency", "rate_date", "rate_type"])
          .doUpdateSet({ rate: input.rate, source: input.source }),
      )
      .execute();
  }

  async importFromProviderCsv(
    tx: DbTx,
    input: { orgId: string; entityId: string; csvText: string; provider: FxRateProviderPort },
  ): Promise<{ imported: number }> {
    const parsed = input.provider.parseRatesCsv(input.csvText);
    for (const r of parsed) {
      await this.upsertRate(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        ...r,
      });
    }
    return { imported: parsed.length };
  }
}
