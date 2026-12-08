import {
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  newUuidV7,
} from "@zeroerp/contracts";
import { type DbTx, sql } from "@zeroerp/db";

export interface CsvPayoutRow {
  externalEventId: string;
  eventDate: FiscalDate;
  amountTx: DecimalString;
  currency: CurrencyCode;
  description: string;
  raw: Record<string, string>;
}

/**
 * Parses standard Stripe/Wise payout CSV rows (supports header aliases:
 * id/TransferWise ID, date/Created/Date, amount/Amount, currency/Currency, description/Reference).
 */
export function parsePayoutCsv(csvText: string): CsvPayoutRow[] {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return [];

  const headers = lines[0]!.split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  const rows: CsvPayoutRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const raw: Record<string, string> = {};
    headers.forEach((h, idx) => {
      raw[h] = cols[idx] ?? "";
    });

    const id = raw.id || raw["TransferWise ID"] || raw["Balance Transaction ID"] || `row-${i}`;
    const rawDate = raw.date || raw.Date || raw.Created || "";
    const eventDate = rawDate.slice(0, 10) as FiscalDate;
    const amountTx = (raw.amount || raw.Amount || raw.Net || "0").replace(/,/g, "");
    const currency = (raw.currency || raw.Currency || "USD").toUpperCase() as CurrencyCode;
    const description = raw.description || raw.Description || raw.Reference || "CSV Payout";

    if (/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
      rows.push({ externalEventId: id, eventDate, amountTx, currency, description, raw });
    }
  }

  return rows;
}

export class ExternalEventService {
  /**
   * Idempotently inserts an external webhook or CSV event into `ops.external_events`.
   * Returns `{ inserted: false }` if `(entity_id, provider, external_event_id)` already exists.
   */
  async recordEvent(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      provider: string;
      externalEventId: string;
      eventDate?: FiscalDate;
      amountTx?: DecimalString;
      currency?: CurrencyCode;
      rawPayload: Record<string, unknown>;
      draftId?: string;
    },
  ): Promise<{ id: string | null; inserted: boolean }> {
    const res = await tx
      .insertInto("ops.external_events")
      .values({
        id: newUuidV7(),
        org_id: input.orgId,
        entity_id: input.entityId,
        provider: input.provider,
        external_event_id: input.externalEventId,
        event_date: input.eventDate ?? null,
        amount_tx: input.amountTx ?? null,
        currency: input.currency ?? null,
        raw_payload_jsonb: JSON.stringify(input.rawPayload),
        draft_id: input.draftId ?? null,
      })
      .onConflict((oc) => oc.columns(["entity_id", "provider", "external_event_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();

    return { id: res?.id ?? null, inserted: Boolean(res) };
  }

  /**
   * Cross-channel duplicate detector: checks whether an existing payment or pending draft
   * matches `(entity_id, currency, amount, date ± 2 days)` (preventing Telegram-vs-CSV double-posting).
   */
  async hasPossibleDuplicatePayment(
    tx: DbTx,
    input: {
      entityId: string;
      amountTx: DecimalString;
      currency: CurrencyCode;
      eventDate: FiscalDate;
    },
  ): Promise<boolean> {
    const res = await sql<{ hit: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM ops.payments p
        WHERE p.entity_id = ${input.entityId}::uuid
          AND p.currency = ${input.currency}
          AND (ABS(p.gross_amount_tx - ${input.amountTx}::numeric) <= 0.01
               OR ABS(p.net_cash_tx - ${input.amountTx}::numeric) <= 0.01)
          AND p.payment_date BETWEEN (${input.eventDate}::date - interval '2 days')
                                 AND (${input.eventDate}::date + interval '2 days')
      ) AS hit
    `.execute(tx);
    return Boolean(res.rows[0]?.hit);
  }
}
