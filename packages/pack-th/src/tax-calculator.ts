import type { FiscalDate } from "@zeroerp/contracts";
import type {
  ComputedTaxLine,
  DeductionResult,
  SettlementTaxContext,
  TaxComputationResult,
  TaxContext,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";

const ZERO = new Decimal(0);
const ONE = new Decimal(1);
const VAT_RATE = new Decimal("0.07");
const WHT_THRESHOLD_THB = new Decimal("1000.00");

export const THAI_WHT_RATES: Readonly<Record<string, Decimal>> = {
  transport: new Decimal("0.01"),
  advertising: new Decimal("0.02"),
  service_professional: new Decimal("0.03"),
  contractor: new Decimal("0.03"),
  rent_property: new Decimal("0.05"),
  prize: new Decimal("0.05"),
  foreign_service_pnd54: new Decimal("0.15"),
};

function round2(v: Decimal): Decimal {
  return v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/**
 * Pure Thai effective-dated document tax calculator (strictly decimal.js, zero JS number math).
 * Supports Non-VAT (0%) in Phase 1A and full 7% VAT goods accrual / service Undue VAT /
 * non-deductible Input VAT / PP36 reverse charge ready for Phase 1B.
 */
export function computeThaiDocumentTaxes(
  ctx: TaxContext,
  _asOfDate: FiscalDate,
): TaxComputationResult {
  const fx = new Decimal(ctx.fxRate);
  let subtotalTx = ZERO;
  let taxTotalTx = ZERO;
  const taxLines: ComputedTaxLine[] = [];

  for (const line of ctx.lines) {
    const lineAmt = new Decimal(line.lineAmountTx);
    subtotalTx = subtotalTx.plus(lineAmt);

    // Reverse-charge foreign service VAT (PP36, Revenue Code §83/6) applies even pre-VAT on outbound foreign bills.
    if (line.isReverseCharge && (ctx.docType === "bill" || ctx.docType === "receipt")) {
      const vatTx = round2(lineAmt.mul(VAT_RATE));
      const baseB = round2(lineAmt.mul(fx));
      const vatB = round2(vatTx.mul(fx));
      taxLines.push({
        taxType: "vat_reverse_charge",
        taxRate: "0.07",
        taxableBaseTx: lineAmt.toFixed(2),
        taxAmountTx: vatTx.toFixed(2),
        taxableBaseBaseCcy: baseB.toFixed(2),
        taxAmountBaseCcy: vatB.toFixed(2),
      });
      continue;
    }

    if (ctx.taxRegime === "non_vat" || line.taxDeductibility === "exempt") {
      continue;
    }

    const vatTx = round2(lineAmt.mul(VAT_RATE));
    const baseB = round2(lineAmt.mul(fx));
    const vatB = round2(vatTx.mul(fx));
    const isSales =
      ctx.docType === "invoice" ||
      ctx.docType === "credit_note" ||
      ctx.docType === "debit_note" ||
      ctx.docType === "advance_deposit";

    if (isSales) {
      taxTotalTx = taxTotalTx.plus(vatTx);
      const taxType = line.taxPoint === "cash" ? "vat_output_deferred" : "vat_output";
      taxLines.push({
        taxType,
        taxRate: "0.07",
        taxableBaseTx: lineAmt.toFixed(2),
        taxAmountTx: vatTx.toFixed(2),
        taxableBaseBaseCcy: baseB.toFixed(2),
        taxAmountBaseCcy: vatB.toFixed(2),
      });
    } else {
      taxTotalTx = taxTotalTx.plus(vatTx);
      const taxType =
        line.taxDeductibility === "non_deductible"
          ? "vat_non_deductible"
          : line.taxPoint === "cash"
            ? "vat_input_deferred"
            : "vat_input";
      taxLines.push({
        taxType,
        taxRate: "0.07",
        taxableBaseTx: lineAmt.toFixed(2),
        taxAmountTx: vatTx.toFixed(2),
        taxableBaseBaseCcy: baseB.toFixed(2),
        taxAmountBaseCcy: vatB.toFixed(2),
      });
    }
  }

  return {
    subtotalTx: round2(subtotalTx).toFixed(2),
    taxTotalTx: round2(taxTotalTx).toFixed(2),
    grandTotalTx: round2(subtotalTx.plus(taxTotalTx)).toFixed(2),
    taxLines,
  };
}

/**
 * Pure Thai payment-time WHT calculator (Tor.Por. 4/2528):
 * - Threshold: applies when pre-VAT base >= 1,000 THB OR isContinuousContract = true.
 * - `payee`:           wht = base * r
 * - `payer_one_time`:  assessable = base * (1 + r), wht = base * r * (1 + r)  (e.g. 10,000 @ 3% -> 309.00)
 * - `payer_recurring`: assessable = base / (1 - r), wht = assessable - base   (e.g. 10,000 @ 3% -> 309.28)
 */
export function computeThaiSettlementDeductions(
  ctx: SettlementTaxContext,
  _asOfDate: FiscalDate,
): DeductionResult {
  const rate = ctx.whtIncomeType ? THAI_WHT_RATES[ctx.whtIncomeType] : undefined;
  const baseTx = new Decimal(ctx.preVatSettledBaseTx);
  const fx = new Decimal(ctx.settlementFxRate);
  const baseThb = round2(baseTx.mul(fx));

  if (!rate || (!ctx.isContinuousContract && baseThb.lt(WHT_THRESHOLD_THB))) {
    return {
      whtRate: "0",
      assessableIncomeTx: baseTx.toFixed(2),
      assessableIncomeBase: baseThb.toFixed(2),
      whtAmountTx: "0.00",
      whtAmountBase: "0.00",
      whtAbsorbedBase: "0.00",
    };
  }

  let assessableTx: Decimal;
  let whtTx: Decimal;
  let absorbed = false;

  if (ctx.taxBorneBy === "payer_one_time") {
    assessableTx = round2(baseTx.mul(ONE.plus(rate)));
    whtTx = round2(baseTx.mul(rate).mul(ONE.plus(rate)));
    absorbed = true;
  } else if (ctx.taxBorneBy === "payer_recurring") {
    assessableTx = round2(baseTx.div(ONE.minus(rate)));
    whtTx = round2(assessableTx.minus(baseTx));
    absorbed = true;
  } else {
    assessableTx = round2(baseTx);
    whtTx = round2(baseTx.mul(rate));
  }

  const assessableBase = round2(assessableTx.mul(fx));
  const whtBase = round2(whtTx.mul(fx));
  const pndForm =
    ctx.counterpartyLegalType === "individual"
      ? "pnd3"
      : ctx.counterpartyLegalType === "foreign_corporate"
        ? "pnd54"
        : "pnd53";

  return {
    whtRate: rate.toFixed(4),
    assessableIncomeTx: assessableTx.toFixed(2),
    assessableIncomeBase: assessableBase.toFixed(2),
    whtAmountTx: whtTx.toFixed(2),
    whtAmountBase: whtBase.toFixed(2),
    whtAbsorbedBase: absorbed ? whtBase.toFixed(2) : "0.00",
    pndForm,
  };
}
