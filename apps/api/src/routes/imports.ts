import { OpenAPIHono } from "@hono/zod-openapi";
import type { DraftWarning } from "@zeroerp/contracts";
import { parsePayoutCsv } from "@zeroerp/core";
import { runInOrgTx } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requireHuman,
} from "../middleware/auth.ts";

export function createImportRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.use("*", requireHuman("member"), requireEntity(db));

  /**
   * Multipart Stripe/Wise payout CSV import:
   * - Idempotent on `(entity_id, provider, external_event_id)` in `ops.external_events`
   * - Flags cross-channel duplicate warning (`POSSIBLE_CSV_DUPLICATE`) when matching existing payment
   * - Stages drafts in `sys.drafts`
   */
  app.post("/csv", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const form = await c.req.formData();
    const file = form.get("file");
    const provider = String(form.get("provider") ?? "csv_payout").toLowerCase();

    let csvText = "";
    if (file instanceof File) {
      csvText = await file.text();
    } else if (typeof file === "string") {
      csvText = file;
    } else {
      return c.json({ code: "CSV_REQUIRED", message: "Multipart field 'file' is required." }, 400);
    }

    const rows = parsePayoutCsv(csvText);
    let importedCount = 0;
    let skippedDuplicates = 0;
    const stagedDraftIds: string[] = [];

    for (const row of rows) {
      const outcome = await runInOrgTx(db, p.orgId, async (tx) => {
        const rec = await runtime.externalEvents.recordEvent(tx, {
          orgId: p.orgId,
          entityId,
          provider,
          externalEventId: row.externalEventId,
          eventDate: row.eventDate,
          amountTx: row.amountTx,
          currency: row.currency,
          rawPayload: row.raw,
        });
        if (!rec.inserted) return { inserted: false as const, possibleDup: false };

        const possibleDup = await runtime.externalEvents.hasPossibleDuplicatePayment(tx, {
          entityId,
          amountTx: row.amountTx,
          currency: row.currency,
          eventDate: row.eventDate,
        });
        return { inserted: true as const, eventId: rec.id, possibleDup };
      });

      if (!outcome.inserted) {
        skippedDuplicates++;
        continue;
      }

      const initialWarnings: DraftWarning[] = outcome.possibleDup
        ? [
            {
              code: "POSSIBLE_CSV_DUPLICATE",
              message: `Possible cross-channel duplicate matching existing payment (${row.currency} ${row.amountTx} near ${row.eventDate}).`,
            },
          ]
        : [];

      const draft = await runtime.drafts.createDraft(db, {
        orgId: p.orgId,
        entityId,
        moduleId: "core.settlements",
        kind: "core.payment",
        payload: {
          provider,
          externalEventId: row.externalEventId,
          docDate: row.eventDate,
          amount: row.amountTx,
          currency: row.currency,
          description: row.description,
        },
        sourceActor: "human",
        actorId: p.userId,
        sourceChannel: `csv:${provider}`,
        externalMessageId: `${provider}:${row.externalEventId}`,
        idempotencyKey: `csv:${provider}:${row.externalEventId}`,
        initialWarnings,
      });

      await runInOrgTx(db, p.orgId, async (tx) => {
        await tx
          .updateTable("ops.external_events")
          .set({ draft_id: draft.id })
          .where("id", "=", outcome.eventId!)
          .execute();
      });

      importedCount++;
      stagedDraftIds.push(draft.id);
    }

    return c.json({
      provider,
      totalRows: rows.length,
      importedCount,
      skippedDuplicates,
      stagedDraftIds,
    });
  });

  return app;
}
