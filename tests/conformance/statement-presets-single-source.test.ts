import { describe, expect, test } from "bun:test";
import {
  BUILTIN_STATEMENT_PRESETS,
  STRIPE_BALANCE_CSV_PRESET,
  WISE_CSV_PRESET,
} from "@zeroerp/core";
import { GLOBAL_STATEMENT_PRESETS } from "@zeroerp/pack-global";
import { THAI_STATEMENT_PRESETS } from "@zeroerp/pack-th";

/**
 * Guard for task zf-hdz-cc90b612: the Wise/Stripe bank statement presets must
 * keep a single source of truth (`packages/contracts/src/localization.ts`).
 *
 * Core (`BUILTIN_STATEMENT_PRESETS`), pack-th (`THAI_STATEMENT_PRESETS`), and
 * pack-global (`GLOBAL_STATEMENT_PRESETS`) all reference the same shared
 * constants, so `BankReconciliationService.resolvePresetsForPack` — which seeds
 * from core then overwrites by `id` with each pack's presets — can never serve a
 * divergent (stale) copy. Reintroducing a local literal in any pack, or editing a
 * preset in only one place, breaks the identity/equality assertions below.
 */
describe("Bank statement presets: single source of truth", () => {
  test("canonical Wise CSV preset keeps its exact column mapping", () => {
    expect(WISE_CSV_PRESET).toEqual({
      id: "wise_csv",
      label: "Wise Business CSV",
      institutionCode: "WISE",
      headerRowIndex: 0,
      dateColumn: "Date",
      dateFormat: "DMY",
      fallbackEncoding: "utf-8",
      descriptionColumn: "Description",
      referenceColumn: "Payment Reference",
      amountMode: "signed",
      amountColumn: "Amount",
      balanceColumn: "Running Balance",
    });
  });

  test("canonical Stripe balance CSV preset keeps its exact column mapping", () => {
    expect(STRIPE_BALANCE_CSV_PRESET).toEqual({
      id: "stripe_balance_csv",
      label: "Stripe Balance Transactions CSV",
      institutionCode: "STRIPE",
      headerRowIndex: 0,
      dateColumn: "Created (UTC)",
      dateFormat: "ISO",
      fallbackEncoding: "utf-8",
      descriptionColumn: "Description",
      referenceColumn: "id",
      amountMode: "signed",
      amountColumn: "Net",
    });
  });

  test("core builtin, pack-th, and pack-global presets are the same objects", () => {
    // Single-source: every consumer references the shared contracts constants,
    // so a future per-pack literal would fail reference identity here.
    expect(THAI_STATEMENT_PRESETS[0]).toBe(WISE_CSV_PRESET);
    expect(THAI_STATEMENT_PRESETS[1]).toBe(STRIPE_BALANCE_CSV_PRESET);
    expect(GLOBAL_STATEMENT_PRESETS[0]).toBe(WISE_CSV_PRESET);
    expect(GLOBAL_STATEMENT_PRESETS[1]).toBe(STRIPE_BALANCE_CSV_PRESET);

    // And the value sets the runtime merges are identical (no silent divergence).
    expect(THAI_STATEMENT_PRESETS).toEqual(BUILTIN_STATEMENT_PRESETS);
    expect(GLOBAL_STATEMENT_PRESETS).toEqual(BUILTIN_STATEMENT_PRESETS);
  });
});
