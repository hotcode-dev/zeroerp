import Decimal from "decimal.js";
import type { JournalEntryPlan, JournalLinePlan, OpsDomainEvent } from "./events.ts";
import type { LockedFxMap, SystemAccountMap } from "./localization.ts";
import { type FxRateType, newUuidV7 } from "./primitives.ts";

function r2(d: Decimal, scale: number): string {
  return d.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale);
}

/**
 * Per-pack policy for the shared posting-plan engine. Each localization pack
 * passes its own policy so one engine reproduces every pack's exact statutory
 * posting behavior without copy-pasting the ~800-line journal-line builder.
 */
export interface PostingPlanPolicy {
  /** `sourceModule` stamped onto the journal header, e.g. "pack.global" or "pack.th". */
  sourceModule: string;
  /**
   * Gate deferred output VAT on the `vat_registered` regime.
   * - true: output VAT defers only when `taxRegime === "vat_registered"` AND a
   *   line has `taxPoint === "cash"`; other regimes post directly (pack-global).
   * - false/omitted: any cash-timing line defers output VAT regardless of regime
   *   (pack-th).
   */
  gateDeferredOutputByTaxRegime?: boolean;
  /**
   * OR the `sales_tax` regime into `nonDeductibleAll` for PurchaseBillPosted.
   * - true: sales-tax bills absorb tax into the single expense line and post no
   *   input-VAT line (pack-global).
   * - false/omitted: only an explicit all-lines `non_deductible` deductibility
   *   triggers absorption (pack-th).
   */
  treatSalesTaxRegimeAsNonDeductible?: boolean;
  /**
   * Error thrown for `EntryReversed`. Defaults to the generic unsupported-event
   * error (pack-th fall-through); pack-global overrides it with the
   * LedgerPostingService.reverseEntry() guidance.
   */
  entryReversedErrorMessage?: string;
}

/**
 * Pure deterministic `buildPostingPlan(event, accounts, fx)` engine shared by
 * every localization pack. Supports IFRS / US GAAP posting across `non_vat`,
 * `sales_tax`, and `vat_registered` regimes. Zero I/O — executes strictly in
 * memory inside the posting transaction.
 */
export function buildPostingPlanEngine(
  event: OpsDomainEvent,
  accounts: SystemAccountMap,
  fx: LockedFxMap,
  policy: PostingPlanPolicy,
): JournalEntryPlan {
  const scale = fx.functionalScale;
  const funcCcy = fx.functionalCurrency;
  const entryId = newUuidV7();
  const baseHeader = {
    entryId,
    orgId: event.orgId,
    entityId: event.entityId,
    entryDate: event.accountingDate,
    sourceModule: policy.sourceModule,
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

  /**
   * Transaction-currency companion to `funcLine`: a one-sided line whose base
   * amount is the tx amount re-rated at the payload's fx rate. Only for lines
   * whose fxRate/fxRateType/fxRateSource/fxRateDate come straight from the
   * event payload; lines with computed or non-payload rates (Settlement
   * "booking" rates, clearing lots, FX revaluation) stay hand-written.
   * `amount` is rounded unconditionally — no `gt(0)` guard — so zero/negative
   * payload amounts keep producing the exact strings the inline literals did.
   */
  const txLine = (
    accountId: string,
    currency: string,
    side: "debit" | "credit",
    amount: Decimal,
    fxRate: string,
    fxRateType: FxRateType,
    fxRateSource: string,
    fxRateDate: string,
  ): JournalLinePlan => {
    const rate = new Decimal(fxRate);
    const tx = r2(amount, scale);
    const base = r2(amount.mul(rate), scale);
    return {
      accountId,
      txCurrency: currency,
      txDebit: side === "debit" ? tx : "0",
      txCredit: side === "credit" ? tx : "0",
      fxRate,
      fxRateType,
      fxRateSource,
      fxRateDate,
      baseDebit: side === "debit" ? base : "0",
      baseCredit: side === "credit" ? base : "0",
      isFunctionalAdjustment: false,
    };
  };

  switch (event.eventType) {
    case "SalesInvoicePosted": {
      const p = event.payload;
      const grandTx = new Decimal(p.grandTotalTx);
      const lines: JournalLinePlan[] = [
        txLine(
          accounts.AR_CONTROL,
          p.currency,
          "debit",
          grandTx,
          p.fxRate,
          p.fxRateType,
          p.fxRateSource,
          p.fxRateDate,
        ),
      ];

      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        lines.push(
          txLine(
            l.accountId,
            p.currency,
            "credit",
            amtTx,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );
      }

      const taxTx = new Decimal(p.taxTotalTx);
      if (taxTx.gt(0)) {
        const hasCashLine = p.lines.some((l) => l.taxPoint === "cash");
        const useDeferred = policy.gateDeferredOutputByTaxRegime
          ? p.taxRegime === "vat_registered" && hasCashLine
          : hasCashLine;
        const taxAcct = useDeferred ? accounts.VAT_OUTPUT_DEFERRED : accounts.VAT_OUTPUT;
        lines.push(
          txLine(
            taxAcct,
            p.currency,
            "credit",
            taxTx,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );
      }

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "PurchaseBillPosted": {
      const p = event.payload;
      const grandTx = new Decimal(p.grandTotalTx);
      const taxTx = new Decimal(p.taxTotalTx);
      const lines: JournalLinePlan[] = [];

      const nonDeductibleAll =
        (policy.treatSalesTaxRegimeAsNonDeductible && p.taxRegime === "sales_tax") ||
        p.lines.every((l) => l.taxDeductibility === "non_deductible");

      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        const linePlusNonDed = nonDeductibleAll && p.lines.length === 1 ? amtTx.plus(taxTx) : amtTx;
        lines.push(
          txLine(
            l.accountId,
            p.currency,
            "debit",
            linePlusNonDed,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );
      }

      if (taxTx.gt(0) && !nonDeductibleAll) {
        const isDeferred = p.lines.some((l) => l.taxPoint === "cash");
        const vatAcct = isDeferred ? accounts.VAT_INPUT_DEFERRED : accounts.VAT_INPUT;
        lines.push(
          txLine(
            vatAcct,
            p.currency,
            "debit",
            taxTx,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );
      }

      lines.push(
        txLine(
          accounts.AP_CONTROL,
          p.currency,
          "credit",
          grandTx,
          p.fxRate,
          p.fxRateType,
          p.fxRateSource,
          p.fxRateDate,
        ),
      );

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "SettlementPosted": {
      const p = event.payload;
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
        const settled = new Decimal(a.settledFunctionalCcy);
        const fxGainLoss = new Decimal(a.realizedFxGainLoss);
        const booked =
          p.direction === "inbound" ? settled.minus(fxGainLoss) : settled.plus(fxGainLoss);
        totalBookedBase = totalBookedBase.plus(booked);
        totalFxNet = totalFxNet.plus(fxGainLoss);

        // Deferred output-VAT reclassification at payment date: clear the
        // invoice-date deferred balance, post output VAT due, and fold the
        // cleared-vs-due difference into realized FX.
        if (a.deferredVatClearedBase && a.outputVatDueBase) {
          const cleared = new Decimal(a.deferredVatClearedBase);
          const due = new Decimal(a.outputVatDueBase);
          if (cleared.gt(0)) {
            lines.push(funcLine(accounts.VAT_OUTPUT_DEFERRED, cleared, new Decimal(0)));
          }
          if (due.gt(0)) {
            lines.push(funcLine(accounts.VAT_OUTPUT, new Decimal(0), due));
          }
          totalFxNet = totalFxNet.plus(cleared.minus(due));
        }
      }

      if (p.direction === "inbound") {
        if (netCashTx.gt(0)) {
          lines.push(
            txLine(
              p.cashAccountId,
              p.currency,
              "debit",
              netCashTx,
              p.settlementFxRate,
              p.settlementFxType,
              p.settlementFxSource,
              p.settlementFxDate,
            ),
          );
        }
        if (bankFeeTx.gt(0)) {
          lines.push(
            txLine(
              accounts.BANK_FEES_EXPENSE,
              p.currency,
              "debit",
              bankFeeTx,
              p.settlementFxRate,
              p.settlementFxType,
              p.settlementFxSource,
              p.settlementFxDate,
            ),
          );
        }
        if (whtTx.gt(0)) {
          lines.push(
            txLine(
              accounts.WHT_RECEIVABLE,
              p.currency,
              "debit",
              whtTx,
              p.settlementFxRate,
              p.settlementFxType,
              p.settlementFxSource,
              p.settlementFxDate,
            ),
          );
        }

        // Credit AR at booked functional value.
        lines.push({
          accountId: accounts.AR_CONTROL,
          txCurrency: p.currency,
          txDebit: "0",
          txCredit: r2(totalAllocDocTx, scale),
          fxRate: p.currency === funcCcy ? "1" : totalBookedBase.div(totalAllocDocTx).toFixed(10),
          fxRateType: p.settlementFxType,
          fxRateSource: "booking",
          fxRateDate: p.settlementFxDate,
          baseDebit: "0",
          baseCredit: r2(totalBookedBase, scale),
          isFunctionalAdjustment: false,
        });
      } else {
        // Outbound AP settlement.
        lines.push({
          accountId: accounts.AP_CONTROL,
          txCurrency: p.currency,
          txDebit: r2(totalAllocDocTx, scale),
          txCredit: "0",
          fxRate: p.currency === funcCcy ? "1" : totalBookedBase.div(totalAllocDocTx).toFixed(10),
          fxRateType: p.settlementFxType,
          fxRateSource: "booking",
          fxRateDate: p.settlementFxDate,
          baseDebit: r2(totalBookedBase, scale),
          baseCredit: "0",
          isFunctionalAdjustment: false,
        });
        if (whtAbsorbedBase.gt(0)) {
          lines.push(funcLine(accounts.WHT_ABSORBED_EXPENSE, whtAbsorbedBase, new Decimal(0)));
        }
        if (bankFeeTx.gt(0)) {
          lines.push(
            txLine(
              accounts.BANK_FEES_EXPENSE,
              p.currency,
              "debit",
              bankFeeTx,
              p.settlementFxRate,
              p.settlementFxType,
              p.settlementFxSource,
              p.settlementFxDate,
            ),
          );
        }
        if (whtTx.gt(0)) {
          lines.push(
            txLine(
              accounts.WHT_PAYABLE,
              p.currency,
              "credit",
              whtTx,
              p.settlementFxRate,
              p.settlementFxType,
              p.settlementFxSource,
              p.settlementFxDate,
            ),
          );
        }
        if (netCashTx.gt(0)) {
          lines.push(
            txLine(
              p.cashAccountId,
              p.currency,
              "credit",
              netCashTx,
              p.settlementFxRate,
              p.settlementFxType,
              p.settlementFxSource,
              p.settlementFxDate,
            ),
          );
        }
      }

      if (totalFxNet.gt(0)) {
        lines.push(funcLine(accounts.FX_GAIN_REALIZED, new Decimal(0), totalFxNet));
      } else if (totalFxNet.lt(0)) {
        lines.push(funcLine(accounts.FX_LOSS_REALIZED, totalFxNet.abs(), new Decimal(0)));
      }

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "BankTransactionPosted": {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const amountTx = new Decimal(p.amountTx);
      const bankFeeTx = new Decimal(p.bankFeeTx ?? "0");
      if (amountTx.lte(0)) {
        throw new Error("BankTransactionPosted amountTx must be positive");
      }
      if (bankFeeTx.lt(0)) {
        throw new Error("BankTransactionPosted bankFeeTx cannot be negative");
      }
      if (p.direction === "outbound" && bankFeeTx.gte(amountTx)) {
        throw new Error("BankTransactionPosted bankFeeTx must be less than amountTx for outbound");
      }

      const amountBase = new Decimal(r2(amountTx.mul(rate), scale));
      const feeBase = bankFeeTx.gt(0)
        ? new Decimal(r2(bankFeeTx.mul(rate), scale))
        : new Decimal(0);
      const bankFeeLine = (): JournalLinePlan =>
        txLine(
          accounts.BANK_FEES_EXPENSE,
          p.currency,
          "debit",
          bankFeeTx,
          p.fxRate,
          p.fxRateType,
          p.fxRateSource,
          p.fxRateDate,
        );
      const lines: JournalLinePlan[] = [];

      const isClearingLot = Boolean(
        p.clearsJournalLineId &&
          p.clearedOriginalCurrency &&
          p.clearedOriginalTxAmount &&
          p.clearedOriginalBaseAmount,
      );

      if (p.direction === "inbound") {
        // DR Bank GL for net cash received on statement.
        lines.push(
          txLine(
            p.glAccountId,
            p.currency,
            "debit",
            amountTx,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );

        if (bankFeeTx.gt(0)) lines.push(bankFeeLine());

        if (isClearingLot) {
          const clearedCcy = p.clearedOriginalCurrency!;
          const clearedTx = new Decimal(p.clearedOriginalTxAmount!);
          const clearedBase = new Decimal(r2(new Decimal(p.clearedOriginalBaseAmount!), scale));
          const clearedFx = clearedCcy === funcCcy ? "1" : clearedBase.div(clearedTx).toFixed(10);

          lines.push({
            accountId: p.counterAccountId,
            txCurrency: clearedCcy,
            txDebit: "0",
            txCredit: r2(clearedTx, scale),
            fxRate: clearedFx,
            fxRateType: clearedCcy === funcCcy ? "identity" : "execution",
            fxRateSource: "clearing_lot",
            fxRateDate: p.txnDate,
            baseDebit: "0",
            baseCredit: r2(clearedBase, scale),
            isFunctionalAdjustment: false,
          });

          const realizedFx = amountBase.plus(feeBase).minus(clearedBase);
          if (realizedFx.gt(0)) {
            lines.push(funcLine(accounts.FX_GAIN_REALIZED, new Decimal(0), realizedFx));
          } else if (realizedFx.lt(0)) {
            lines.push(funcLine(accounts.FX_LOSS_REALIZED, realizedFx.abs(), new Decimal(0)));
          }
        } else {
          const counterTx = amountTx.plus(bankFeeTx);
          const counterBase = amountBase.plus(feeBase);
          lines.push({
            accountId: p.counterAccountId,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: r2(counterTx, scale),
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: "0",
            baseCredit: r2(counterBase, scale),
            isFunctionalAdjustment: false,
          });
        }
      } else {
        // Outbound: CR Bank GL for total cash withdrawn on statement.
        if (bankFeeTx.gt(0)) lines.push(bankFeeLine());

        if (isClearingLot) {
          const clearedCcy = p.clearedOriginalCurrency!;
          const clearedTx = new Decimal(p.clearedOriginalTxAmount!);
          const clearedBase = new Decimal(r2(new Decimal(p.clearedOriginalBaseAmount!), scale));
          const clearedFx = clearedCcy === funcCcy ? "1" : clearedBase.div(clearedTx).toFixed(10);

          lines.push({
            accountId: p.counterAccountId,
            txCurrency: clearedCcy,
            txDebit: r2(clearedTx, scale),
            txCredit: "0",
            fxRate: clearedFx,
            fxRateType: clearedCcy === funcCcy ? "identity" : "execution",
            fxRateSource: "clearing_lot",
            fxRateDate: p.txnDate,
            baseDebit: r2(clearedBase, scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });

          const realizedFx = clearedBase.minus(amountBase.minus(feeBase));
          if (realizedFx.gt(0)) {
            lines.push(funcLine(accounts.FX_GAIN_REALIZED, new Decimal(0), realizedFx));
          } else if (realizedFx.lt(0)) {
            lines.push(funcLine(accounts.FX_LOSS_REALIZED, realizedFx.abs(), new Decimal(0)));
          }
        } else {
          const counterTx = amountTx.minus(bankFeeTx);
          const counterBase = amountBase.minus(feeBase);
          lines.push({
            accountId: p.counterAccountId,
            txCurrency: p.currency,
            txDebit: r2(counterTx, scale),
            txCredit: "0",
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: p.fxRateSource,
            fxRateDate: p.fxRateDate,
            baseDebit: r2(counterBase, scale),
            baseCredit: "0",
            isFunctionalAdjustment: false,
          });
        }

        lines.push(
          txLine(
            p.glAccountId,
            p.currency,
            "credit",
            amountTx,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );
      }

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "AdvanceReceived": {
      const p = event.payload;
      const netAdvTx = new Decimal(p.netAdvanceTx);
      const vatTx = new Decimal(p.vatAmountTx);
      const whtTx = new Decimal(p.whtDeductedTx);
      const cashTx = netAdvTx.plus(vatTx).minus(whtTx);
      const lines: JournalLinePlan[] = [
        txLine(
          p.cashAccountId,
          p.currency,
          "debit",
          cashTx,
          p.fxRate,
          p.currency === funcCcy ? "identity" : "execution",
          "advance",
          p.receiptDate,
        ),
        txLine(
          accounts.ADVANCE_DEPOSIT_LIABILITY,
          p.currency,
          "credit",
          netAdvTx,
          p.fxRate,
          p.currency === funcCcy ? "identity" : "execution",
          "advance",
          p.receiptDate,
        ),
      ];
      if (whtTx.gt(0)) {
        lines.push(
          txLine(
            accounts.WHT_RECEIVABLE,
            p.currency,
            "debit",
            whtTx,
            p.fxRate,
            p.currency === funcCcy ? "identity" : "execution",
            "advance",
            p.receiptDate,
          ),
        );
      }
      if (vatTx.gt(0)) {
        lines.push(
          txLine(
            accounts.VAT_OUTPUT,
            p.currency,
            "credit",
            vatTx,
            p.fxRate,
            p.currency === funcCcy ? "identity" : "execution",
            "advance",
            p.receiptDate,
          ),
        );
      }
      return { ...baseHeader, entryType: "standard", lines };
    }

    case "AdvanceApplied": {
      const p = event.payload;
      const amtTx = new Decimal(p.appliedAmountTx);
      return {
        ...baseHeader,
        entryType: "standard",
        lines: [
          txLine(
            accounts.ADVANCE_DEPOSIT_LIABILITY,
            p.currency,
            "debit",
            amtTx,
            p.bookingFxRate,
            p.currency === funcCcy ? "identity" : "central_bank_buy",
            "advance_applied",
            p.appliedDate,
          ),
          txLine(
            accounts.AR_CONTROL,
            p.currency,
            "credit",
            amtTx,
            p.bookingFxRate,
            p.currency === funcCcy ? "identity" : "central_bank_buy",
            "advance_applied",
            p.appliedDate,
          ),
        ],
      };
    }

    case "CreditNotePosted": {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const grandTx = new Decimal(p.grandTotalTx);
      const lines: JournalLinePlan[] = [];

      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        lines.push(
          txLine(
            l.accountId,
            p.currency,
            "debit",
            amtTx,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );
      }

      // Split VAT reduction between unpaid Deferred/Undue VAT vs paid Output VAT.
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
          const hasCashLine = p.lines.some((l) => l.taxPoint === "cash");
          const useDeferred = policy.gateDeferredOutputByTaxRegime
            ? p.taxRegime === "vat_registered" && hasCashLine
            : hasCashLine;
          lines.push(
            funcLine(
              useDeferred ? accounts.VAT_OUTPUT_DEFERRED : accounts.VAT_OUTPUT,
              taxTx.mul(rate),
              new Decimal(0),
            ),
          );
        }
      }

      lines.push(
        txLine(
          accounts.AR_CONTROL,
          p.currency,
          "credit",
          grandTx,
          p.fxRate,
          p.fxRateType,
          p.fxRateSource,
          p.fxRateDate,
        ),
      );

      return { ...baseHeader, entryType: "standard", lines };
    }

    case "DebitNotePosted": {
      const p = event.payload;
      const rate = new Decimal(p.fxRate);
      const grandTx = new Decimal(p.grandTotalTx);
      const lines: JournalLinePlan[] = [
        txLine(
          accounts.AR_CONTROL,
          p.currency,
          "debit",
          grandTx,
          p.fxRate,
          p.fxRateType,
          p.fxRateSource,
          p.fxRateDate,
        ),
      ];
      for (const l of p.lines) {
        const amtTx = new Decimal(l.lineAmountTx);
        lines.push(
          txLine(
            l.accountId,
            p.currency,
            "credit",
            amtTx,
            p.fxRate,
            p.fxRateType,
            p.fxRateSource,
            p.fxRateDate,
          ),
        );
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

    case "EntryReversed":
      throw new Error(
        policy.entryReversedErrorMessage ??
          `Unsupported OpsDomainEvent type in Milestone 1A.2: ${event.eventType}`,
      );
  }
}
