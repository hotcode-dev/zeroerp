import { describe, expect, test } from "bun:test";
import { mapReversalLines } from "../src/posting.orchestrator.ts";

/** Representative original journal line (debit side) as stored in `ledger.journal_lines`. */
const baseLine = {
  account_id: "acct-ar",
  base_credit: "0.00",
  base_debit: "3500.00",
  fx_rate: "35.000000",
  fx_rate_date: "2026-01-15",
  fx_rate_source: "manual",
  fx_rate_type: "central_bank_buy" as const,
  is_functional_adjustment: false,
  tx_credit: "0.00",
  tx_currency: "THB",
  tx_debit: "100.00",
};

describe("mapReversalLines", () => {
  test("swaps transaction debits and credits", () => {
    const [reversal] = mapReversalLines([baseLine]);
    expect(reversal!.txDebit).toBe(baseLine.tx_credit);
    expect(reversal!.txCredit).toBe(baseLine.tx_debit);
  });

  test("swaps base debits and credits", () => {
    const [reversal] = mapReversalLines([baseLine]);
    expect(reversal!.baseDebit).toBe(baseLine.base_credit);
    expect(reversal!.baseCredit).toBe(baseLine.base_debit);
  });

  test("copies account, currency and fx fields unchanged", () => {
    const [reversal] = mapReversalLines([baseLine]);
    expect(reversal!.accountId).toBe(baseLine.account_id);
    expect(reversal!.txCurrency).toBe(baseLine.tx_currency);
    expect(reversal!.fxRate).toBe(baseLine.fx_rate);
    expect(reversal!.fxRateType).toBe(baseLine.fx_rate_type);
    expect(reversal!.fxRateSource).toBe(baseLine.fx_rate_source);
    expect(reversal!.fxRateDate).toBe(baseLine.fx_rate_date);
  });

  test("preserves isFunctionalAdjustment (true and false)", () => {
    const [falseLine] = mapReversalLines([baseLine]);
    expect(falseLine!.isFunctionalAdjustment).toBe(false);
    const [trueLine] = mapReversalLines([{ ...baseLine, is_functional_adjustment: true }]);
    expect(trueLine!.isFunctionalAdjustment).toBe(true);
  });

  test("produces the exact reversal line shape", () => {
    const [reversal] = mapReversalLines([{ ...baseLine, is_functional_adjustment: true }]);
    expect(reversal).toEqual({
      accountId: baseLine.account_id,
      txCurrency: baseLine.tx_currency,
      txDebit: baseLine.tx_credit,
      txCredit: baseLine.tx_debit,
      fxRate: baseLine.fx_rate,
      fxRateType: baseLine.fx_rate_type,
      fxRateSource: baseLine.fx_rate_source,
      fxRateDate: baseLine.fx_rate_date,
      baseDebit: baseLine.base_credit,
      baseCredit: baseLine.base_debit,
      isFunctionalAdjustment: true,
    });
  });

  test("maps each line independently and preserves order", () => {
    const cashLine = {
      ...baseLine,
      account_id: "acct-cash",
      base_credit: "8750.00",
      base_debit: "0.00",
      tx_credit: "250.00",
      tx_debit: "0.00",
    };
    const result = mapReversalLines([baseLine, cashLine]);
    expect(result).toHaveLength(2);
    expect(result[0]!.accountId).toBe("acct-ar");
    expect(result[0]!.txCredit).toBe("100.00");
    expect(result[1]!.accountId).toBe("acct-cash");
    expect(result[1]!.txDebit).toBe("250.00");
    expect(result[1]!.baseDebit).toBe("8750.00");
    expect(result[1]!.baseCredit).toBe("0.00");
  });

  test("maps an empty list to an empty list", () => {
    expect(mapReversalLines([])).toEqual([]);
  });

  test("does not mutate the source lines", () => {
    const input = [baseLine];
    mapReversalLines(input);
    expect(input[0]).toEqual(baseLine);
  });
});
