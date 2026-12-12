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
 * Central-bank CSV/JSON parsing is injected via `FxRateProviderPort` (never hardcoded to Thailand).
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
      allowOverrideManual?: boolean;
    },
  ): Promise<{ applied: boolean }> {
    const canOverwriteManual =
      Boolean(input.allowOverrideManual) || input.source === "manual_override";

    const res = await tx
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
      .onConflict((oc) => {
        const base = oc
          .columns(["entity_id", "base_currency", "quote_currency", "rate_date", "rate_type"])
          .doUpdateSet({ rate: input.rate, source: input.source });
        return canOverwriteManual
          ? base
          : base.where("ledger.fx_rates.source", "<>", "manual_override");
      })
      .returning("id")
      .executeTakeFirst();

    return { applied: Boolean(res) };
  }

  async importFromProviderCsv(
    tx: DbTx,
    input: { orgId: string; entityId: string; csvText: string; provider: FxRateProviderPort },
  ): Promise<{ imported: number; skippedManualOverrides: number }> {
    const parsed = input.provider.parseRatesCsv(input.csvText);
    let imported = 0;
    let skippedManualOverrides = 0;
    for (const r of parsed) {
      const res = await this.upsertRate(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        ...r,
      });
      if (res.applied) {
        imported++;
      } else {
        skippedManualOverrides++;
      }
    }
    return { imported, skippedManualOverrides };
  }
}
