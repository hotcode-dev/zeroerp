import { type FiscalDate, type FiscalPeriodStatus, newUuidV7 } from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";
import { LedgerDomainError, mapPgErrorToStructured } from "./posting.service.ts";

export class FiscalPeriodService {
  async createPeriod(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      name: string;
      startDate: FiscalDate;
      endDate: FiscalDate;
    },
  ): Promise<{ id: string }> {
    const id = newUuidV7();
    await tx
      .insertInto("ledger.fiscal_periods")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        name: input.name,
        start_date: input.startDate,
        end_date: input.endDate,
        status: "open",
      })
      .execute();
    return { id };
  }

  async transitionStatus(
    tx: DbTx,
    input: {
      entityId: string;
      periodId: string;
      nextStatus: FiscalPeriodStatus;
      actorUserId: string;
    },
  ): Promise<{ id: string; status: FiscalPeriodStatus }> {
    // Acquire FOR UPDATE row lock serializing against concurrent FOR SHARE journal inserts.
    const current = await tx
      .selectFrom("ledger.fiscal_periods")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.periodId)
      .forUpdate()
      .executeTakeFirst();

    if (!current) {
      throw new LedgerDomainError({
        code: "LEDGER_PERIOD_NOT_FOUND",
        userMessage: "Fiscal period not found.",
        technicalDetail: `periodId=${input.periodId}`,
        recoveryHint: "Select an existing fiscal period.",
        fixTarget: "open_period_picker",
      });
    }

    try {
      await tx
        .updateTable("ledger.fiscal_periods")
        .set({
          status: input.nextStatus,
          locked_by_user_id: input.nextStatus === "locked" ? input.actorUserId : null,
          locked_at: input.nextStatus === "locked" ? new Date() : null,
        })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.periodId)
        .execute();
    } catch (err) {
      throw new LedgerDomainError(mapPgErrorToStructured(err));
    }

    return { id: input.periodId, status: input.nextStatus };
  }

  async findEarliestOpenPeriod(
    tx: DbTx,
    entityId: string,
    onOrAfterDate?: FiscalDate,
  ): Promise<{ id: string; startDate: FiscalDate; endDate: FiscalDate } | null> {
    let q = tx
      .selectFrom("ledger.fiscal_periods")
      .select(["id", "start_date", "end_date"])
      .where("entity_id", "=", entityId)
      .where("status", "=", "open");
    if (onOrAfterDate) {
      q = q.where("end_date", ">=", onOrAfterDate);
    }
    const row = await q.orderBy("start_date", "asc").limit(1).executeTakeFirst();
    return row ? { id: row.id, startDate: row.start_date, endDate: row.end_date } : null;
  }
}
