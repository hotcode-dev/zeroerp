import type { DecimalString, FiscalDate } from "@zeroerp/contracts";
import type {
  ComputedTaxLine,
  DeductionResult,
  SettlementTaxContext,
  TaxComputationResult,
  TaxContext,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";

function round2(v: Decimal): DecimalString {
  return v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/**
 * Pure synchronous IFRS/GAAP & Sales Tax computation:
 * - `non_vat`: 0% tax on all documents.
 * - `sales_tax`: Outbound invoices/receipts/notes apply `explicitTaxRate` -> `sales_tax_output`;
 *   inbound vendor bills treat sales tax as non-recoverable (0 separate `vat_input` line).
 * - `vat_registered`: Applies `explicitTaxRate` (default 0.00) -> `vat_output` / `vat_input` / `vat_non_deductible`.
 */
export function computeGlobalDocumentTaxes(
  ctx: TaxContext,
  _asOfDate: FiscalDate,
): TaxComputationResult {
  const fx = new Decimal(ctx.fxRate);
  let subtotal = new Decimal(0);
  let taxTotal = new Decimal(0);
  const taxLines: ComputedTaxLine[] = [];

  const isOutbound =
    ctx.docType === "invoice" ||
    ctx.docType === "receipt" ||
    ctx.docType === "credit_note" ||
    ctx.docType === "debit_note";

  for (const line of ctx.lines) {
    const baseTx = new Decimal(line.lineAmountTx);
    subtotal = subtotal.plus(baseTx);

    if (ctx.taxRegime === "non_vat") continue;

    const rate = line.explicitTaxRate ? new Decimal(line.explicitTaxRate) : new Decimal(0);
    if (rate.lte(0)) continue;

    if (ctx.taxRegime === "sales_tax") {
      if (!isOutbound) {
        // US/global purchase sales tax is non-recoverable (included in expense/asset line).
        continue;
      }
      const taxTx = baseTx.mul(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const baseCcy = baseTx.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const taxBaseCcy = taxTx.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      taxTotal = taxTotal.plus(taxTx);
      taxLines.push({
        taxType: "sales_tax_output",
        taxRate: rate.toFixed(6),
        taxableBaseTx: round2(baseTx),
        taxAmountTx: round2(taxTx),
        taxableBaseBaseCcy: round2(baseCcy),
        taxAmountBaseCcy: round2(taxBaseCcy),
      });
      continue;
    }

    // Generic VAT regime
    if (line.taxDeductibility === "exempt") continue;
    const taxTx = baseTx.mul(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const baseCcy = baseTx.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const taxBaseCcy = taxTx.mul(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    taxTotal = taxTotal.plus(taxTx);

    const taxType: ComputedTaxLine["taxType"] = isOutbound
      ? line.taxPoint === "cash"
        ? "vat_output_deferred"
        : "vat_output"
      : line.taxDeductibility === "non_deductible"
        ? "vat_non_deductible"
        : line.taxPoint === "cash"
          ? "vat_input_deferred"
          : "vat_input";

    taxLines.push({
      taxType,
      taxRate: rate.toFixed(6),
      taxableBaseTx: round2(baseTx),
      taxAmountTx: round2(taxTx),
      taxableBaseBaseCcy: round2(baseCcy),
      taxAmountBaseCcy: round2(taxBaseCcy),
    });
  }

  return {
    subtotalTx: round2(subtotal),
    taxTotalTx: round2(taxTotal),
    grandTotalTx: round2(subtotal.plus(taxTotal)),
    taxLines,
  };
}

/**
 * Global IFRS/GAAP pack does not impose statutory Thai WHT deductions on settlements.
 */
export function computeGlobalSettlementDeductions(
  ctx: SettlementTaxContext,
  _asOfDate: FiscalDate,
): DeductionResult {
  const baseTx = new Decimal(ctx.preVatSettledBaseTx);
  const fx = new Decimal(ctx.settlementFxRate);
  return {
    whtRate: "0.000000",
    assessableIncomeTx: round2(baseTx),
    assessableIncomeBase: round2(baseTx.mul(fx)),
    whtAmountTx: "0.00",
    whtAmountBase: "0.00",
    whtAbsorbedBase: "0.00",
  };
}
