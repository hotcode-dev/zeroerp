import {
  type JournalEntryPlan,
  type JournalLinePlan,
  newUuidV7,
  type OpsDomainEvent,
} from "@zeroerp/contracts";
import type { LockedFxMap, SystemAccountMap } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";

function r2(d: Decimal, scale: number): string {
  return d.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale);
}

/**
 * Pure deterministic `buildPostingPlan(event, accounts, fx)` for `@zeroerp/pack-th`.
 * Zero I/O — executes strictly in memory inside the posting transaction.
 */
export function buildThaiPostingPlan(
  event: OpsDomainEvent,
  accounts: SystemAccountMap,
  fx: LockedFxMap,
): JournalEntryPlan {
  const scale = fx.functionalScale;
  const funcCcy = fx.functionalCurrency;
  const entryId = newUuidV7();
  const baseHeader = {
    entryId,
    orgId: event.orgId,
    entityId: event.entityId,
    entryDate: event.accountingDate,
    sourceModule: "pack.th",
    sourceType: event.eventType,
    sourceEventId: event.eventId,
    postedByActorType: "human" as const,
    postedByUserId: event.actor.userId,
    traceId: event.correlationId,
    orchestratorAuthorized: true,
  };

  const funcLine = (accountId: string, debit: Decimal, credit: Decimal): JournalLinePlan => ({
    accountId,
    txCurrency: funcCcy,
    txDebit: debit.gt(0) ? r2(debit, scale) : "0",
    txCredit: credit.gt(0) ? r2(credit, scale) : "0",
    fxRate: "1",
    fxRateType: "identity",
    fxRateSource: "system",
    fxRateDate: event.accountingDate,
    baseDebit: debit.gt(0) ? r2(debit, scale) : "0",
    baseCredit: credit.gt(0) ? r2(credit, scale) : "0",
    isFunctionalAdjustment: false,
  });

  switch (event.eventType) {
    case "SalesInvoicePosted": {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const grandTx = new Decimal(p.grandTotalTx);
      const grandBase = grandTx.mul(rate);
      const lines: JournalLinePlan[] = [
        {
          accountId: accounts.AR_CONTROL,
          txCurrency: p.currency,
          txDebit: r2(grandTx, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "document",
          fxRateDate: p.taxDate,
          baseDebit: r2(grandBase, scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
      ];

      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        const amtBase = amtTx.mul(rate);
        lines.push({
          accountId: l.accountId,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(amtTx, scale),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "document",
          fxRateDate: p.taxDate,
          baseDebit: "0",
          baseCredit: r2(amtBase, scale),
          isFunctionalAdjustment: false,
        });
      }

      const taxTx = new Decimal(p.taxTotalTx);
      if (taxTx.gt(0)) {
        const hasCashLine = p.lines.some((l) => l.taxPoint === "cash");
        const vatAcct = hasCashLine ? accounts.VAT_OUTPUT_DEFERRED : accounts.VAT_OUTPUT;
        lines.push({
          accountId: vatAcct,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(taxTx, scale),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "document",
          fxRateDate: p.taxDate,
          baseDebit: "0",
          baseCredit: r2(taxTx.mul(rate), scale),
          isFunctionalAdjustment: false,
        });
      }

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "PurchaseBillPosted": {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const grandTx = new Decimal(p.grandTotalTx);
      const grandBase = grandTx.mul(rate);
      const taxTx = new Decimal(p.taxTotalTx);
      const lines: JournalLinePlan[] = [];

      const nonDeductibleAll = p.lines.every((l) => l.taxDeductibility === "non_deductible");
      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        const linePlusNonDed = nonDeductibleAll && p.lines.length === 1 ? amtTx.plus(taxTx) : amtTx;
        lines.push({
          accountId: l.accountId,
          txCurrency: p.currency,
          txDebit: r2(linePlusNonDed, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "document",
          fxRateDate: p.taxDate,
          baseDebit: r2(linePlusNonDed.mul(rate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
      }

      if (taxTx.gt(0) && !nonDeductibleAll) {
        const isDeferred = p.lines.some((l) => l.taxPoint === "cash");
        const vatAcct = isDeferred ? accounts.VAT_INPUT_DEFERRED : accounts.VAT_INPUT;
        lines.push({
          accountId: vatAcct,
          txCurrency: p.currency,
          txDebit: r2(taxTx, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "document",
          fxRateDate: p.taxDate,
          baseDebit: r2(taxTx.mul(rate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
      }

      lines.push({
        accountId: accounts.AP_CONTROL,
        txCurrency: p.currency,
        txDebit: "0",
        txCredit: r2(grandTx, scale),
        fxRate: p.fxRate,
        fxRateType: p.fxRateType,
        fxRateSource: "document",
        fxRateDate: p.taxDate,
        baseDebit: "0",
        baseCredit: r2(grandBase, scale),
        isFunctionalAdjustment: false,
      });

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "SettlementPosted": {
      const p = event.payload;
      const settleFx = new Decimal(p.settlementFxRate);
      const netCashTx = new Decimal(p.netCashTx);
      const bankFeeTx = new Decimal(p.bankFeeTx);
      const whtTx = new Decimal(p.whtDeductedTx);
      const whtAbsorbedBase = new Decimal(p.whtAbsorbedBase ?? "0");
      const lines: JournalLinePlan[] = [];

      let totalAllocDocTx = new Decimal(0);
      let totalBookedBase = new Decimal(0);
      let totalFxNet = new Decimal(0);

      for (const a of p.allocations) {
        const allocTx = new Decimal(a.allocatedDocCcy);
        totalAllocDocTx = totalAllocDocTx.plus(allocTx);
        const booked = allocTx
          .mul(new Decimal(a.bookingFxRate))
          .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
        totalBookedBase = totalBookedBase.plus(booked);
        totalFxNet = totalFxNet.plus(new Decimal(a.realizedFxGainLoss));

        // Service cash-basis Deferred Output VAT reclassification at payment-date BOT buy rate (§78/1 & §9).
        if (a.deferredVatClearedBase && a.outputVatDueBase) {
          const cleared = new Decimal(a.deferredVatClearedBase);
          const due = new Decimal(a.outputVatDueBase);
          if (cleared.gt(0))
            lines.push(funcLine(accounts.VAT_OUTPUT_DEFERRED, cleared, new Decimal(0)));
          if (due.gt(0)) lines.push(funcLine(accounts.VAT_OUTPUT, new Decimal(0), due));
          // Difference between cleared invoice-date Deferred VAT and payment-date Output VAT adjusts FX gain/loss.
          totalFxNet = totalFxNet.plus(cleared.minus(due));
        }
      }

      if (p.direction === "inbound") {
        if (netCashTx.gt(0)) {
          lines.push({
            accountId: p.cashAccountId,
            txCurrency: p.currency,
            txDebit: r2(netCashTx, scale),
            txCredit: "0",
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: "settlement",
            fxRateDate: p.paymentDate,
            baseDebit: r2(netCashTx.mul(settleFx), scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });
        }
        if (bankFeeTx.gt(0)) {
          lines.push({
            accountId: accounts.BANK_FEES_EXPENSE,
            txCurrency: p.currency,
            txDebit: r2(bankFeeTx, scale),
            txCredit: "0",
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: "settlement",
            fxRateDate: p.paymentDate,
            baseDebit: r2(bankFeeTx.mul(settleFx), scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });
        }
        if (whtTx.gt(0)) {
          lines.push({
            accountId: accounts.WHT_RECEIVABLE,
            txCurrency: p.currency,
            txDebit: r2(whtTx, scale),
            txCredit: "0",
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: "settlement",
            fxRateDate: p.paymentDate,
            baseDebit: r2(whtTx.mul(settleFx), scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });
        }

        // Credit AR at booked functional value.
        lines.push({
          accountId: accounts.AR_CONTROL,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(totalAllocDocTx, scale),
          fxRate: totalBookedBase.div(totalAllocDocTx).toFixed(10),
          fxRateType: p.settlementFxType,
          fxRateSource: "booking",
          fxRateDate: p.paymentDate,
          baseDebit: "0",
          baseCredit: r2(totalBookedBase, scale),
          isFunctionalAdjustment: false,
        });
      } else {
        // Outbound AP settlement
        lines.push({
          accountId: accounts.AP_CONTROL,
          txCurrency: p.currency,
          txDebit: r2(totalAllocDocTx, scale),
          txCredit: "0",
          fxRate: totalBookedBase.div(totalAllocDocTx).toFixed(10),
          fxRateType: p.settlementFxType,
          fxRateSource: "booking",
          fxRateDate: p.paymentDate,
          baseDebit: r2(totalBookedBase, scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
        if (whtAbsorbedBase.gt(0)) {
          lines.push(funcLine(accounts.WHT_ABSORBED_EXPENSE, whtAbsorbedBase, new Decimal(0)));
        }
        if (bankFeeTx.gt(0)) {
          lines.push({
            accountId: accounts.BANK_FEES_EXPENSE,
            txCurrency: p.currency,
            txDebit: r2(bankFeeTx, scale),
            txCredit: "0",
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: "settlement",
            fxRateDate: p.paymentDate,
            baseDebit: r2(bankFeeTx.mul(settleFx), scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });
        }
        if (whtTx.gt(0)) {
          lines.push({
            accountId: accounts.WHT_PAYABLE,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: r2(whtTx, scale),
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: "settlement",
            fxRateDate: p.paymentDate,
            baseDebit: "0",
            baseCredit: r2(whtTx.mul(settleFx), scale),
            isFunctionalAdjustment: false,
          });
        }
        if (netCashTx.gt(0)) {
          lines.push({
            accountId: p.cashAccountId,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: r2(netCashTx, scale),
            fxRate: p.settlementFxRate,
            fxRateType: p.settlementFxType,
            fxRateSource: "settlement",
            fxRateDate: p.paymentDate,
            baseDebit: "0",
            baseCredit: r2(netCashTx.mul(settleFx), scale),
            isFunctionalAdjustment: false,
          });
        }
      }

      if (totalFxNet.gt(0)) {
        lines.push(funcLine(accounts.FX_GAIN_REALIZED, new Decimal(0), totalFxNet));
      } else if (totalFxNet.lt(0)) {
        lines.push(funcLine(accounts.FX_LOSS_REALIZED, totalFxNet.abs(), new Decimal(0)));
      }

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "AdvanceReceived": {
      const p = event.payload;
      const fxRate = new Decimal(p.fxRate);
      const netAdvTx = new Decimal(p.netAdvanceTx);
      const vatTx = new Decimal(p.vatAmountTx);
      const whtTx = new Decimal(p.whtDeductedTx);
      const cashTx = netAdvTx.plus(vatTx).minus(whtTx);
      const lines: JournalLinePlan[] = [
        {
          accountId: p.cashAccountId,
          txCurrency: p.currency,
          txDebit: r2(cashTx, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.currency === funcCcy ? "identity" : "execution",
          fxRateSource: "advance",
          fxRateDate: p.receiptDate,
          baseDebit: r2(cashTx.mul(fxRate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
        {
          accountId: accounts.ADVANCE_DEPOSIT_LIABILITY,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(netAdvTx, scale),
          fxRate: p.fxRate,
          fxRateType: p.currency === funcCcy ? "identity" : "execution",
          fxRateSource: "advance",
          fxRateDate: p.receiptDate,
          baseDebit: "0",
          baseCredit: r2(netAdvTx.mul(fxRate), scale),
          isFunctionalAdjustment: false,
        },
      ];
      if (whtTx.gt(0)) {
        lines.push({
          accountId: accounts.WHT_RECEIVABLE,
          txCurrency: p.currency,
          txDebit: r2(whtTx, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.currency === funcCcy ? "identity" : "execution",
          fxRateSource: "advance",
          fxRateDate: p.receiptDate,
          baseDebit: r2(whtTx.mul(fxRate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
      }
      if (vatTx.gt(0)) {
        lines.push({
          accountId: accounts.VAT_OUTPUT,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(vatTx, scale),
          fxRate: p.fxRate,
          fxRateType: p.currency === funcCcy ? "identity" : "execution",
          fxRateSource: "advance",
          fxRateDate: p.receiptDate,
          baseDebit: "0",
          baseCredit: r2(vatTx.mul(fxRate), scale),
          isFunctionalAdjustment: false,
        });
      }
      return { ...baseHeader, entryType: "standard", lines };
    }

    case "AdvanceApplied": {
      const p = event.payload;
      const rate = new Decimal(p.bookingFxRate);
      const amtTx = new Decimal(p.appliedAmountTx);
      const amtBase = amtTx.mul(rate);
      return {
        ...baseHeader,
        entryType: "standard",
        lines: [
          {
            accountId: accounts.ADVANCE_DEPOSIT_LIABILITY,
            txCurrency: p.currency,
            txDebit: r2(amtTx, scale),
            txCredit: "0",
            fxRate: p.bookingFxRate,
            fxRateType: p.currency === funcCcy ? "identity" : "central_bank_buy",
            fxRateSource: "advance_applied",
            fxRateDate: p.appliedDate,
            baseDebit: r2(amtBase, scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          },
          {
            accountId: accounts.AR_CONTROL,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: r2(amtTx, scale),
            fxRate: p.bookingFxRate,
            fxRateType: p.currency === funcCcy ? "identity" : "central_bank_buy",
            fxRateSource: "advance_applied",
            fxRateDate: p.appliedDate,
            baseDebit: "0",
            baseCredit: r2(amtBase, scale),
            isFunctionalAdjustment: false,
          },
        ],
      };
    }

    case "CreditNotePosted": {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const grandTx = new Decimal(p.grandTotalTx);
      const grandBase = grandTx.mul(rate);
      const lines: JournalLinePlan[] = [];

      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        lines.push({
          accountId: l.accountId,
          txCurrency: p.currency,
          txDebit: r2(amtTx, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "credit_note",
          fxRateDate: p.taxDate,
          baseDebit: r2(amtTx.mul(rate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
      }

      // Split VAT reduction between unpaid Deferred/Undue VAT vs paid §86/10 Output VAT
      const unpaidVat = new Decimal(p.unpaidPortionVatBase ?? "0");
      const paidVat = new Decimal(p.paidPortionVatBase ?? "0");
      if (unpaidVat.gt(0)) {
        lines.push(funcLine(accounts.VAT_OUTPUT_DEFERRED, unpaidVat, new Decimal(0)));
      }
      if (paidVat.gt(0)) {
        lines.push(funcLine(accounts.VAT_OUTPUT, paidVat, new Decimal(0)));
      }
      if (unpaidVat.isZero() && paidVat.isZero()) {
        const taxTx = new Decimal(p.taxTotalTx);
        if (taxTx.gt(0)) {
          const hasCash = p.lines.some((l) => l.taxPoint === "cash");
          lines.push(
            funcLine(
              hasCash ? accounts.VAT_OUTPUT_DEFERRED : accounts.VAT_OUTPUT,
              taxTx.mul(rate),
              new Decimal(0),
            ),
          );
        }
      }

      lines.push({
        accountId: accounts.AR_CONTROL,
        txCurrency: p.currency,
        txDebit: "0",
        txCredit: r2(grandTx, scale),
        fxRate: p.fxRate,
        fxRateType: p.fxRateType,
        fxRateSource: "credit_note",
        fxRateDate: p.taxDate,
        baseDebit: "0",
        baseCredit: r2(grandBase, scale),
        isFunctionalAdjustment: false,
      });

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "DebitNotePosted": {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const grandTx = new Decimal(p.grandTotalTx);
      const lines: JournalLinePlan[] = [
        {
          accountId: accounts.AR_CONTROL,
          txCurrency: p.currency,
          txDebit: r2(grandTx, scale),
          txCredit: "0",
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "debit_note",
          fxRateDate: p.taxDate,
          baseDebit: r2(grandTx.mul(rate), scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
      ];
      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        lines.push({
          accountId: l.accountId,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(amtTx, scale),
          fxRate: p.fxRate,
          fxRateType: p.fxRateType,
          fxRateSource: "debit_note",
          fxRateDate: p.taxDate,
          baseDebit: "0",
          baseCredit: r2(amtTx.mul(rate), scale),
          isFunctionalAdjustment: false,
        });
      }
      const taxTx = new Decimal(p.taxTotalTx);
      if (taxTx.gt(0)) {
        lines.push(funcLine(accounts.VAT_OUTPUT, new Decimal(0), taxTx.mul(rate)));
      }
      return { ...baseHeader, entryType: "standard", lines };
    }

    case "TaxInvoiceAttached": {
      const amt = new Decimal(event.payload.inputVatBase);
      return {
        ...baseHeader,
        entryType: "standard",
        lines: [
          funcLine(accounts.VAT_INPUT, amt, new Decimal(0)),
          funcLine(accounts.VAT_INPUT_DEFERRED, new Decimal(0), amt),
        ],
      };
    }

    case "ManualJournalPosted": {
      return {
        ...baseHeader,
        entryType: event.payload.entryType,
        lines: event.payload.lines,
      };
    }

    case "PeriodFXRevaluationPosted": {
      const lines: JournalLinePlan[] = [];
      for (const l of event.payload.lines) {
        const delta = new Decimal(l.baseDelta);
        if (delta.isZero()) continue;
        lines.push({
          accountId: l.accountId,
          txCurrency: l.txCurrency,
          txDebit: "0",
          txCredit: "0",
          fxRate: l.fxRate,
          fxRateType: "central_bank_buy",
          fxRateSource: l.fxRateSource,
          fxRateDate: event.payload.periodEndDate,
          baseDebit: delta.gt(0) ? r2(delta, scale) : "0",
          baseCredit: delta.lt(0) ? r2(delta.abs(), scale) : "0",
          isFunctionalAdjustment: true,
        });
        lines.push({
          accountId: delta.gt(0) ? accounts.FX_GAIN_UNREALIZED : accounts.FX_LOSS_UNREALIZED,
          txCurrency: funcCcy,
          txDebit: "0",
          txCredit: "0",
          fxRate: "1",
          fxRateType: "identity",
          fxRateSource: l.fxRateSource,
          fxRateDate: event.payload.periodEndDate,
          baseDebit: delta.lt(0) ? r2(delta.abs(), scale) : "0",
          baseCredit: delta.gt(0) ? r2(delta, scale) : "0",
          isFunctionalAdjustment: true,
        });
      }
      return { ...baseHeader, entryType: "fx_revaluation", lines };
    }

    default:
      throw new Error(`Unsupported OpsDomainEvent type in Milestone 1A.2: ${event.eventType}`);
  }
}
