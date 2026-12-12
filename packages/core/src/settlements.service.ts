import {
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  type FxRateType,
  newUuidV7,
} from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";
import Decimal from "decimal.js";

export interface SettlementAllocationInput {
  documentId: string;
  allocatedDocCcy: DecimalString;
  taxDocumentId?: string;
}

export interface ComputedAllocation {
  documentId: string;
  allocatedDocCcy: DecimalString;
  bookingFxRate: DecimalString;
  settlementFxRate: DecimalString;
  bookedFunctionalCcy: DecimalString;
  settledFunctionalCcy: DecimalString;
  realizedFxGainLoss: DecimalString;
  remainingOpenBalanceTx: DecimalString;
  remainingOpenBalanceBase: DecimalString;
  nextDocStatus: "partially_paid" | "paid";
  taxDocumentId?: string;
}

export interface RecordSettlementInput {
  id?: string;
  orgId: string;
  entityId: string;
  direction: "inbound" | "outbound";
  contactId: string;
  paymentDate: FiscalDate;
  currency: CurrencyCode;
  grossAmountTx: DecimalString;
  bankFeeTx: DecimalString;
  whtDeductedTx: DecimalString;
  netCashTx: DecimalString;
  settlementFxRate: DecimalString;
  settlementFxType: FxRateType;
  settlementFxDate?: FiscalDate;
  settlementFxSource?: string;
  cashAccountId: string;
  journalEntryId: string;
  attachmentSha256?: string;
  functionalScale?: number;
  allocations: readonly SettlementAllocationInput[];
}

/**
 * Pure decimal.js tranche FX calculation (zero JS number arithmetic).
 * AR (`inbound`):  gain = (settlementFx - bookingFx) * allocatedDocCcy
 * AP (`outbound`): gain = (bookingFx - settlementFx) * allocatedDocCcy
 */
export function computeAllocationFx(input: {
  direction: "inbound" | "outbound";
  allocatedDocCcy: DecimalString;
  bookingFxRate: DecimalString;
  settlementFxRate: DecimalString;
  scale?: number;
}): {
  bookedFunctionalCcy: DecimalString;
  settledFunctionalCcy: DecimalString;
  realizedFxGainLoss: DecimalString;
} {
  const scale = input.scale ?? 2;
  const alloc = new Decimal(input.allocatedDocCcy);
  const bookFx = new Decimal(input.bookingFxRate);
  const settleFx = new Decimal(input.settlementFxRate);

  const booked = alloc.mul(bookFx).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
  const settled = alloc.mul(settleFx).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);

  // Positive = realized FX gain; negative = realized FX loss.
  const gainLoss = input.direction === "inbound" ? settled.minus(booked) : booked.minus(settled);

  return {
    bookedFunctionalCcy: booked.toFixed(scale),
    settledFunctionalCcy: settled.toFixed(scale),
    realizedFxGainLoss: gainLoss.toFixed(scale),
  };
}

export class SettlementService {
  /**
   * Locks target commercial documents `FOR UPDATE`, validates non-over-settlement
   * using `decimal.js`, computes exact tranche-level realized FX gain/loss, updates
   * `open_balance_tx` / `status`, and inserts `ops.payments` + `ops.payment_allocations`.
   */
  async recordSettlement(
    tx: DbTx,
    input: RecordSettlementInput,
  ): Promise<{ paymentId: string; allocations: ComputedAllocation[] }> {
    const scale = input.functionalScale ?? 2;
    const computed: ComputedAllocation[] = [];

    for (const alloc of input.allocations) {
      const doc = await tx
        .selectFrom("ops.commercial_documents")
        .select(["id", "open_balance_tx", "open_balance_base", "fx_rate", "status", "currency"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", alloc.documentId)
        .forUpdate()
        .executeTakeFirstOrThrow();

      if (doc.status === "voided" || doc.status === "superseded" || doc.status === "paid") {
        throw new Error(`Document ${doc.id} cannot be settled in status=${doc.status}`);
      }

      const openBefore = new Decimal(doc.open_balance_tx);
      const openBaseBefore = new Decimal(doc.open_balance_base);
      const allocAmt = new Decimal(alloc.allocatedDocCcy);
      if (allocAmt.lte(0) || allocAmt.gt(openBefore)) {
        throw new Error(
          `Allocation ${allocAmt.toFixed(scale)} exceeds open balance ${openBefore.toFixed(scale)} on document ${doc.id}`,
        );
      }

      const fx = computeAllocationFx({
        direction: input.direction,
        allocatedDocCcy: alloc.allocatedDocCcy,
        bookingFxRate: doc.fx_rate,
        settlementFxRate: input.settlementFxRate,
        scale,
      });

      const remaining = openBefore.minus(allocAmt);
      const nextStatus: "partially_paid" | "paid" = remaining.isZero() ? "paid" : "partially_paid";

      // Final-tranche base rounding clamp: clamp bookedFunctionalCcy to remaining open_balance_base
      // so AR/AP subledger open_balance_base reaches exact 0.00 on full settlement.
      const settledDec = new Decimal(fx.settledFunctionalCcy);
      const bookedDec = remaining.isZero()
        ? openBaseBefore
        : Decimal.min(new Decimal(fx.bookedFunctionalCcy), openBaseBefore);
      const realizedFxDec =
        input.direction === "inbound" ? settledDec.minus(bookedDec) : bookedDec.minus(settledDec);
      const remainingBase = remaining.isZero() ? new Decimal(0) : openBaseBefore.minus(bookedDec);

      await tx
        .updateTable("ops.commercial_documents")
        .set({
          open_balance_tx: remaining.toFixed(scale),
          open_balance_base: remainingBase.toFixed(scale),
          status: nextStatus,
        })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", doc.id)
        .execute();

      computed.push({
        documentId: doc.id,
        allocatedDocCcy: allocAmt.toFixed(scale),
        bookingFxRate: doc.fx_rate,
        settlementFxRate: input.settlementFxRate,
        bookedFunctionalCcy: bookedDec.toFixed(scale),
        settledFunctionalCcy: settledDec.toFixed(scale),
        realizedFxGainLoss: realizedFxDec.toFixed(scale),
        remainingOpenBalanceTx: remaining.toFixed(scale),
        remainingOpenBalanceBase: remainingBase.toFixed(scale),
        nextDocStatus: nextStatus,
        ...(alloc.taxDocumentId ? { taxDocumentId: alloc.taxDocumentId } : {}),
      });
    }

    const paymentId = input.id ?? newUuidV7();
    await tx
      .insertInto("ops.payments")
      .values({
        id: paymentId,
        org_id: input.orgId,
        entity_id: input.entityId,
        direction: input.direction,
        contact_id: input.contactId,
        payment_date: input.paymentDate,
        currency: input.currency,
        gross_amount_tx: input.grossAmountTx,
        bank_fee_tx: input.bankFeeTx,
        wht_deducted_tx: input.whtDeductedTx,
        net_cash_tx: input.netCashTx,
        settlement_fx_rate: input.settlementFxRate,
        settlement_fx_type: input.settlementFxType,
        settlement_fx_date: input.settlementFxDate ?? input.paymentDate,
        settlement_fx_source: input.settlementFxSource ?? "system",
        cash_account_id: input.cashAccountId,
        journal_entry_id: input.journalEntryId,
        attachment_sha256: input.attachmentSha256 ?? null,
      })
      .execute();

    await tx
      .insertInto("ops.payment_allocations")
      .values(
        computed.map((c) => ({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          payment_id: paymentId,
          document_id: c.documentId,
          allocated_doc_ccy: c.allocatedDocCcy,
          booked_functional_ccy: c.bookedFunctionalCcy,
          settled_functional_ccy: c.settledFunctionalCcy,
          realized_fx_gain_loss: c.realizedFxGainLoss,
          tax_document_id: c.taxDocumentId ?? null,
        })),
      )
      .execute();

    return { paymentId, allocations: computed };
  }
}
