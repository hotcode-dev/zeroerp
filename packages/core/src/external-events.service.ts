import {
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  newUuidV7,
} from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";

export class ExternalEventService {
  /**
   * Idempotently inserts an external webhook event into `ops.external_events`.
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
}
