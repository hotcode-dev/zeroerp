import { describe, expect, test } from "bun:test";
import Decimal from "decimal.js";
import {
  type JournalEntryPlan,
  type JournalLinePlan,
  newUuidV7,
  type OpsDomainEvent,
  type OpsEventPayloadMap,
  type OpsEventType,
  type SystemAccountRole,
  SystemAccountRoleSchema,
} from "../src/index.ts";
import { buildPostingPlanEngine, type PostingPlanPolicy } from "../src/posting-plan.ts";
import type { LockedFxMap, SystemAccountMap } from "../src/server.ts";

const FX: LockedFxMap = { functionalCurrency: "USD", functionalScale: 2, rates: {} };

/** Mirrors the policy object `buildGlobalPostingPlan` passes to the engine. */
const GLOBAL_POLICY: PostingPlanPolicy = {
  sourceModule: "pack.global",
  gateDeferredOutputByTaxRegime: true,
  treatSalesTaxRegimeAsNonDeductible: true,
  entryReversedErrorMessage:
    "EntryReversed is executed directly via LedgerPostingService.reverseEntry()",
};

/** Mirrors the policy object `buildThaiPostingPlan` passes to the engine. */
const THAI_POLICY: PostingPlanPolicy = {
  sourceModule: "pack.th",
};

function makeAccounts(): SystemAccountMap {
  const map = {} as Record<SystemAccountRole, string>;
  for (const role of SystemAccountRoleSchema.options) {
    map[role] = newUuidV7();
  }
  return map as SystemAccountMap;
}

function makeEvent<K extends OpsEventType>(
  eventType: K,
  payload: OpsEventPayloadMap[K],
): OpsDomainEvent {
  return {
    eventId: newUuidV7(),
    eventType,
    schemaVersion: 1,
    orgId: newUuidV7(),
    entityId: newUuidV7(),
    occurredAt: "2026-12-01T00:00:00Z",
    accountingDate: "2026-12-01",
    actor: { type: "human", userId: newUuidV7(), authSurface: "web_cookie" },
    correlationId: "corr-posting-plan",
    idempotencyKey: `idem-${eventType}`,
    payload,
  } as OpsDomainEvent;
}

type CommercialPayload = OpsEventPayloadMap["SalesInvoicePosted"];
type CommercialLine = CommercialPayload["lines"][number];

function commercialPayload(
  taxRegime: CommercialPayload["taxRegime"],
  taxPoint: CommercialLine["taxPoint"],
  taxDeductibility: CommercialLine["taxDeductibility"] = "deductible",
  taxTotalTx = "82.50",
  lineAmountTx = "1000.00",
): CommercialPayload {
  return {
    documentId: newUuidV7(),
    docNumber: "DOC-2026-0001",
    contactId: newUuidV7(),
    issueDate: "2026-12-01",
    taxDate: "2026-12-01",
    currency: "USD",
    fxRate: "1",
    fxRateType: "identity",
    fxRateDate: "2026-12-01",
    fxRateSource: "system",
    subtotalTx: lineAmountTx,
    taxTotalTx,
    grandTotalTx: "1082.50",
    taxRegime,
    taxReportingAction: "normal",
    lines: [
      {
        lineNo: 1,
        description: "Line 1",
        accountId: newUuidV7(),
        quantity: "1",
        unitPriceTx: lineAmountTx,
        lineAmountTx,
        taxPoint,
        taxDeductibility,
        isReverseCharge: false,
        taxBorneBy: "payee",
        isContinuousContract: false,
      },
    ],
  };
}

function notePayload(
  taxRegime: CommercialPayload["taxRegime"],
  taxPoint: CommercialLine["taxPoint"],
): OpsEventPayloadMap["CreditNotePosted"] {
  return {
    ...commercialPayload(taxRegime, taxPoint),
    originalDocumentId: newUuidV7(),
    reasonCode: "pricing_correction",
  };
}

function assertBalanced(plan: JournalEntryPlan) {
  let dr = new Decimal(0);
  let cr = new Decimal(0);
  for (const l of plan.lines) {
    dr = dr.plus(l.baseDebit);
    cr = cr.plus(l.baseCredit);
  }
  expect(dr.toFixed(2)).toBe(cr.toFixed(2));
  expect(dr.gt(0)).toBe(true);
}

function withoutEntryId(plan: JournalEntryPlan) {
  const { entryId: _entryId, ...rest } = plan;
  return rest;
}

function taxLineFor(plan: JournalEntryPlan, accountId: string) {
  return plan.lines.find((l) => l.accountId === accountId);
}

describe("shared posting-plan engine (policy parameterization)", () => {
  test("stamps sourceModule from the policy and keeps every other header field identical", () => {
    const accounts = makeAccounts();
    const event = makeEvent("DebitNotePosted", {
      ...commercialPayload("vat_registered", "accrual"),
      originalDocumentId: newUuidV7(),
      reasonCode: "pricing_correction",
    });

    const globalPlan = buildPostingPlanEngine(event, accounts, FX, GLOBAL_POLICY);
    const thaiPlan = buildPostingPlanEngine(event, accounts, FX, THAI_POLICY);

    expect(globalPlan.sourceModule).toBe("pack.global");
    expect(thaiPlan.sourceModule).toBe("pack.th");
    expect(globalPlan.lines).toEqual(thaiPlan.lines);
    const { entryId: _ge, sourceModule: _gs, ...globalRest } = globalPlan;
    const { entryId: _te, sourceModule: _ts, ...thaiRest } = thaiPlan;
    expect(globalRest).toEqual(thaiRest);
    assertBalanced(globalPlan);
  });

  test("difference 1a: global policy gates deferred output VAT on the vat_registered regime", () => {
    const accounts = makeAccounts();

    // vat_registered + cash line -> deferred output VAT.
    const deferred = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("vat_registered", "cash")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    expect(taxLineFor(deferred, accounts.VAT_OUTPUT_DEFERRED)?.baseCredit).toBe("82.50");
    expect(taxLineFor(deferred, accounts.VAT_OUTPUT)).toBeUndefined();

    // sales_tax + cash line -> regime gate blocks deferral; posts directly.
    const salesTax = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("sales_tax", "cash")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    expect(taxLineFor(salesTax, accounts.VAT_OUTPUT)?.baseCredit).toBe("82.50");
    expect(taxLineFor(salesTax, accounts.VAT_OUTPUT_DEFERRED)).toBeUndefined();

    // non_vat + cash line -> direct.
    const nonVat = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("non_vat", "cash")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    expect(taxLineFor(nonVat, accounts.VAT_OUTPUT)?.baseCredit).toBe("82.50");

    // vat_registered + accrual line -> no cash line, direct.
    const accrual = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("vat_registered", "accrual")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    expect(taxLineFor(accrual, accounts.VAT_OUTPUT)?.baseCredit).toBe("82.50");
    expect(taxLineFor(accrual, accounts.VAT_OUTPUT_DEFERRED)).toBeUndefined();
  });

  test("difference 1b: Thai policy defers output VAT for any cash-timing line, no regime gate", () => {
    const accounts = makeAccounts();

    const salesTax = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("sales_tax", "cash")),
      accounts,
      FX,
      THAI_POLICY,
    );
    expect(taxLineFor(salesTax, accounts.VAT_OUTPUT_DEFERRED)?.baseCredit).toBe("82.50");
    expect(taxLineFor(salesTax, accounts.VAT_OUTPUT)).toBeUndefined();

    const nonVat = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("non_vat", "cash")),
      accounts,
      FX,
      THAI_POLICY,
    );
    expect(taxLineFor(nonVat, accounts.VAT_OUTPUT_DEFERRED)?.baseCredit).toBe("82.50");

    // No cash line -> direct output VAT even for vat_registered.
    const accrual = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("vat_registered", "accrual")),
      accounts,
      FX,
      THAI_POLICY,
    );
    expect(taxLineFor(accrual, accounts.VAT_OUTPUT)?.baseCredit).toBe("82.50");
  });

  test("difference 1c: CreditNotePosted fallback tax line honors the same regime gate", () => {
    const accounts = makeAccounts();

    const globalPlan = buildPostingPlanEngine(
      makeEvent("CreditNotePosted", notePayload("sales_tax", "cash")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    // sales_tax != vat_registered -> gate blocks deferral -> direct VAT_OUTPUT debit.
    expect(taxLineFor(globalPlan, accounts.VAT_OUTPUT)?.baseDebit).toBe("82.50");
    expect(taxLineFor(globalPlan, accounts.VAT_OUTPUT_DEFERRED)).toBeUndefined();

    const thaiPlan = buildPostingPlanEngine(
      makeEvent("CreditNotePosted", notePayload("sales_tax", "cash")),
      accounts,
      FX,
      THAI_POLICY,
    );
    // Thai policy: cash line alone defers.
    expect(taxLineFor(thaiPlan, accounts.VAT_OUTPUT_DEFERRED)?.baseDebit).toBe("82.50");

    // Both policies agree when the regime gate is satisfied.
    const globalVat = buildPostingPlanEngine(
      makeEvent("CreditNotePosted", notePayload("vat_registered", "cash")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    const thaiVat = buildPostingPlanEngine(
      makeEvent("CreditNotePosted", notePayload("vat_registered", "cash")),
      accounts,
      FX,
      THAI_POLICY,
    );
    expect(taxLineFor(globalVat, accounts.VAT_OUTPUT_DEFERRED)?.baseDebit).toBe("82.50");
    expect(taxLineFor(thaiVat, accounts.VAT_OUTPUT_DEFERRED)?.baseDebit).toBe("82.50");
  });

  test("difference 2a: global policy ORs sales_tax into nonDeductibleAll (tax absorbed, no input-VAT line)", () => {
    const accounts = makeAccounts();
    const plan = buildPostingPlanEngine(
      makeEvent("PurchaseBillPosted", commercialPayload("sales_tax", "accrual", "deductible")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );

    // Single deductible line absorbs the 82.50 tax: expense DR = 1000.00 + 82.50.
    expect(plan.lines[0]!.txDebit).toBe("1082.50");
    expect(taxLineFor(plan, accounts.VAT_INPUT)).toBeUndefined();
    expect(taxLineFor(plan, accounts.VAT_INPUT_DEFERRED)).toBeUndefined();
    expect(taxLineFor(plan, accounts.AP_CONTROL)?.txCredit).toBe("1082.50");
    assertBalanced(plan);
  });

  test("difference 2b: Thai policy posts a VAT input line for a sales_tax deductible bill", () => {
    const accounts = makeAccounts();
    const plan = buildPostingPlanEngine(
      makeEvent("PurchaseBillPosted", commercialPayload("sales_tax", "accrual", "deductible")),
      accounts,
      FX,
      THAI_POLICY,
    );

    // nonDeductibleAll is false -> expense stays 1000.00 and VAT_INPUT DR 82.50.
    expect(plan.lines[0]!.txDebit).toBe("1000.00");
    expect(taxLineFor(plan, accounts.VAT_INPUT)?.txDebit).toBe("82.50");
    expect(taxLineFor(plan, accounts.AP_CONTROL)?.txCredit).toBe("1082.50");
    assertBalanced(plan);
  });

  test("difference 2c: both policies absorb tax when every line is non_deductible; cash line defers input VAT", () => {
    const accounts = makeAccounts();

    // All-lines non_deductible -> absorption under both policies.
    const nonDedPayload = commercialPayload("vat_registered", "accrual", "non_deductible");
    const globalPlan = buildPostingPlanEngine(
      makeEvent("PurchaseBillPosted", nonDedPayload),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    const thaiPlan = buildPostingPlanEngine(
      makeEvent("PurchaseBillPosted", nonDedPayload),
      accounts,
      FX,
      THAI_POLICY,
    );
    for (const plan of [globalPlan, thaiPlan]) {
      expect(plan.lines[0]!.txDebit).toBe("1082.50");
      expect(taxLineFor(plan, accounts.VAT_INPUT)).toBeUndefined();
      expect(taxLineFor(plan, accounts.VAT_INPUT_DEFERRED)).toBeUndefined();
      assertBalanced(plan);
    }

    // Deductible + cash line -> VAT_INPUT_DEFERRED under both policies (policy-neutral).
    const cashPayload = commercialPayload("vat_registered", "cash", "deductible");
    const globalCash = buildPostingPlanEngine(
      makeEvent("PurchaseBillPosted", cashPayload),
      accounts,
      FX,
      GLOBAL_POLICY,
    );
    const thaiCash = buildPostingPlanEngine(
      makeEvent("PurchaseBillPosted", cashPayload),
      accounts,
      FX,
      THAI_POLICY,
    );
    for (const plan of [globalCash, thaiCash]) {
      expect(taxLineFor(plan, accounts.VAT_INPUT_DEFERRED)?.txDebit).toBe("82.50");
      expect(taxLineFor(plan, accounts.VAT_INPUT)).toBeUndefined();
      assertBalanced(plan);
    }
  });

  test("difference 3: EntryReversed throws the pack-specific error vs the generic unsupported-event error", () => {
    const accounts = makeAccounts();
    const event = makeEvent("EntryReversed", {
      reversesEntryId: newUuidV7(),
      reason: "posted in error",
      orchestratorAuthorized: false,
    });

    expect(() => buildPostingPlanEngine(event, accounts, FX, GLOBAL_POLICY)).toThrow(
      "EntryReversed is executed directly via LedgerPostingService.reverseEntry()",
    );
    expect(() => buildPostingPlanEngine(event, accounts, FX, THAI_POLICY)).toThrow(
      "Unsupported OpsDomainEvent type in Milestone 1A.2: EntryReversed",
    );
  });

  test("parity: policy-neutral events produce identical lines under both policies", () => {
    const accounts = makeAccounts();

    const bankEvent = makeEvent("BankTransactionPosted", {
      bankAccountId: newUuidV7(),
      glAccountId: newUuidV7(),
      txnDate: "2026-12-01",
      direction: "inbound",
      amountTx: "500.00",
      bankFeeTx: "20.00",
      currency: "USD",
      counterAccountId: newUuidV7(),
      fxRate: "1",
      fxRateType: "identity",
      fxRateDate: "2026-12-01",
      fxRateSource: "system",
      memo: "bank inbound",
    });

    const settlementEvent = makeEvent("SettlementPosted", {
      paymentId: newUuidV7(),
      direction: "inbound",
      contactId: newUuidV7(),
      paymentDate: "2026-12-01",
      currency: "USD",
      grossAmountTx: "535.00",
      bankFeeTx: "20.00",
      whtDeductedTx: "15.00",
      netCashTx: "500.00",
      settlementFxRate: "34.00",
      settlementFxType: "central_bank_buy",
      settlementFxDate: "2026-12-01",
      settlementFxSource: "bot_v2_api",
      cashAccountId: accounts.CASH_DEFAULT,
      allocations: [
        {
          documentId: newUuidV7(),
          allocatedDocCcy: "535.00",
          bookingFxRate: "35.00",
          settlementFxRate: "34.00",
          settledFunctionalCcy: "18190.00",
          realizedFxGainLoss: "-535.00",
          deferredVatClearedBase: "1225.00",
          outputVatDueBase: "1190.00",
        },
      ],
    });

    const advanceReceivedEvent = makeEvent("AdvanceReceived", {
      documentId: newUuidV7(),
      docNumber: "ADV-001",
      contactId: newUuidV7(),
      receiptDate: "2026-12-01",
      currency: "USD",
      fxRate: "1",
      netAdvanceTx: "900.00",
      vatAmountTx: "100.00",
      whtDeductedTx: "0.00",
      cashAccountId: accounts.CASH_DEFAULT,
    });

    const advanceAppliedEvent = makeEvent("AdvanceApplied", {
      advanceDocumentId: newUuidV7(),
      targetInvoiceId: newUuidV7(),
      appliedDate: "2026-12-01",
      currency: "USD",
      bookingFxRate: "1",
      appliedAmountTx: "900.00",
    });

    const bankOutboundEvent = makeEvent("BankTransactionPosted", {
      bankAccountId: newUuidV7(),
      glAccountId: newUuidV7(),
      txnDate: "2026-12-01",
      direction: "outbound",
      amountTx: "1000.00",
      bankFeeTx: "20.00",
      currency: "USD",
      counterAccountId: newUuidV7(),
      fxRate: "1",
      fxRateType: "identity",
      fxRateDate: "2026-12-01",
      fxRateSource: "system",
      memo: "bank outbound",
    });

    const taxInvoiceEvent = makeEvent("TaxInvoiceAttached", {
      documentId: newUuidV7(),
      taxDocumentId: newUuidV7(),
      vendorTaxInvoiceNo: "TH-VAT-001",
      claimDate: "2026-12-01",
      inputVatBase: "220.00",
    });

    const manualEvent = makeEvent("ManualJournalPosted", {
      entryType: "standard",
      memo: "parity check",
      lines: [
        {
          accountId: accounts.AR_CONTROL,
          txCurrency: "USD",
          txDebit: "100.00",
          txCredit: "0",
          fxRate: "1",
          fxRateType: "identity",
          fxRateSource: "system",
          fxRateDate: "2026-12-01",
          baseDebit: "100.00",
          baseCredit: "0",
          isFunctionalAdjustment: false,
        },
        {
          accountId: accounts.RETAINED_EARNINGS,
          txCurrency: "USD",
          txDebit: "0",
          txCredit: "100.00",
          fxRate: "1",
          fxRateType: "identity",
          fxRateSource: "system",
          fxRateDate: "2026-12-01",
          baseDebit: "0",
          baseCredit: "100.00",
          isFunctionalAdjustment: false,
        },
      ],
    });

    const events: OpsDomainEvent[] = [
      bankEvent,
      bankOutboundEvent,
      settlementEvent,
      advanceReceivedEvent,
      advanceAppliedEvent,
      taxInvoiceEvent,
      manualEvent,
      makeEvent("DebitNotePosted", {
        ...commercialPayload("vat_registered", "accrual"),
        originalDocumentId: newUuidV7(),
        reasonCode: "pricing_correction",
      }),
    ];

    for (const event of events) {
      const globalPlan = buildPostingPlanEngine(event, accounts, FX, GLOBAL_POLICY);
      const thaiPlan = buildPostingPlanEngine(event, accounts, FX, THAI_POLICY);
      expect(globalPlan.lines).toEqual(thaiPlan.lines);
      expect(withoutEntryId(globalPlan)).toEqual({
        ...withoutEntryId(thaiPlan),
        sourceModule: "pack.global",
      });
      assertBalanced(globalPlan);
    }
  });

  test("BankTransactionPosted validation errors are preserved by the engine", () => {
    const accounts = makeAccounts();
    const base = {
      bankAccountId: newUuidV7(),
      glAccountId: newUuidV7(),
      txnDate: "2026-12-01",
      direction: "inbound" as const,
      currency: "USD",
      counterAccountId: newUuidV7(),
      fxRate: "1",
      fxRateType: "identity" as const,
      fxRateDate: "2026-12-01",
      fxRateSource: "system",
      memo: "validation",
    };

    expect(() =>
      buildPostingPlanEngine(
        makeEvent("BankTransactionPosted", { ...base, amountTx: "0", bankFeeTx: "0" }),
        accounts,
        FX,
        THAI_POLICY,
      ),
    ).toThrow("BankTransactionPosted amountTx must be positive");

    expect(() =>
      buildPostingPlanEngine(
        makeEvent("BankTransactionPosted", { ...base, amountTx: "100.00", bankFeeTx: "-1.00" }),
        accounts,
        FX,
        THAI_POLICY,
      ),
    ).toThrow("BankTransactionPosted bankFeeTx cannot be negative");

    expect(() =>
      buildPostingPlanEngine(
        makeEvent("BankTransactionPosted", {
          ...base,
          direction: "outbound",
          amountTx: "100.00",
          bankFeeTx: "100.00",
        }),
        accounts,
        FX,
        THAI_POLICY,
      ),
    ).toThrow("BankTransactionPosted bankFeeTx must be less than amountTx for outbound");
  });

  test("BankTransactionPosted posts the bank-fee expense line in both directions, gated on bankFeeTx > 0", () => {
    const accounts = makeAccounts();
    const base = {
      bankAccountId: newUuidV7(),
      glAccountId: newUuidV7(),
      txnDate: "2026-12-01",
      amountTx: "500.00",
      bankFeeTx: "20.00",
      currency: "USD",
      counterAccountId: newUuidV7(),
      fxRate: "1",
      fxRateType: "identity" as const,
      fxRateDate: "2026-12-01",
      fxRateSource: "system",
      memo: "bank fee",
    };

    for (const direction of ["inbound", "outbound"] as const) {
      const plan = buildPostingPlanEngine(
        makeEvent("BankTransactionPosted", { ...base, direction }),
        accounts,
        FX,
        THAI_POLICY,
      );
      const fee = taxLineFor(plan, accounts.BANK_FEES_EXPENSE);
      expect(fee).toBeDefined();
      expect(fee!.txCurrency).toBe("USD");
      expect(fee!.txDebit).toBe("20.00");
      expect(fee!.txCredit).toBe("0");
      expect(fee!.fxRate).toBe("1");
      expect(fee!.fxRateType).toBe("identity");
      expect(fee!.fxRateSource).toBe("system");
      expect(fee!.fxRateDate).toBe("2026-12-01");
      expect(fee!.baseDebit).toBe("20.00");
      expect(fee!.baseCredit).toBe("0");
      expect(fee!.isFunctionalAdjustment).toBe(false);
      assertBalanced(plan);

      // Zero fee -> no fee line under the gt(0) guard, entries still balance.
      const noFee = buildPostingPlanEngine(
        makeEvent("BankTransactionPosted", { ...base, direction, bankFeeTx: "0" }),
        accounts,
        FX,
        THAI_POLICY,
      );
      expect(taxLineFor(noFee, accounts.BANK_FEES_EXPENSE)).toBeUndefined();
      assertBalanced(noFee);
    }
  });

  // -------------------------------------------------------------------------
  // txLine-refactor regression pins: the engine's output must stay
  // byte-identical — rounding order, unconditional rounding of payload
  // amounts, and the hand-written computed-rate lines (Settlement "booking"
  // rates, clearing lots) must not be silently "helped" by the helper.
  // -------------------------------------------------------------------------

  const UUID_IN_JSON = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

  test("BankTransaction non-clearing counter lines keep the sum/difference of pre-rounded bases", () => {
    const accounts = makeAccounts();
    const counterAccountId = newUuidV7();
    const base = {
      bankAccountId: newUuidV7(),
      glAccountId: newUuidV7(),
      txnDate: "2026-12-01",
      currency: "THB",
      counterAccountId,
      fxRate: "1.004",
      fxRateType: "mid" as const,
      fxRateDate: "2026-12-01",
      fxRateSource: "system",
      memo: "rounding order trap",
    };

    // Inbound: counter base = r2(1.25*1.004) + r2(1.25*1.004) = 1.26 + 1.26 = 2.52,
    // NOT r2(2.50*1.004) = 2.51. A rate-derived helper would regress here.
    const inbound = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        ...base,
        direction: "inbound",
        amountTx: "1.25",
        bankFeeTx: "1.25",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const counterIn = inbound.lines.find((l) => l.accountId === counterAccountId)!;
    expect(counterIn.txCredit).toBe("2.50");
    expect(counterIn.baseCredit).toBe("2.52");
    // The converted bank-GL debit line keeps base = r2(amount * payload rate).
    const bankIn = inbound.lines.find((l) => l.accountId === base.glAccountId)!;
    expect(bankIn.txDebit).toBe("1.25");
    expect(bankIn.baseDebit).toBe("1.26");

    // Outbound: counter base = r2(2.50*1.004) - r2(1.25*1.004) = 2.51 - 1.26 = 1.25,
    // NOT r2(1.25*1.004) = 1.26.
    const outbound = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        ...base,
        direction: "outbound",
        amountTx: "2.50",
        bankFeeTx: "1.25",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const counterOut = outbound.lines.find((l) => l.accountId === counterAccountId)!;
    expect(counterOut.txDebit).toBe("1.25");
    expect(counterOut.baseDebit).toBe("1.25");
  });

  test("txLine rounds unconditionally: zero and negative payload amounts keep the inline-literal strings", () => {
    const accounts = makeAccounts();

    // AdvanceReceived builds its cash line from an unguarded sum: all-zero
    // amounts must still post "0.00" (a gt(0)-guarded helper would emit "0").
    const zeroAdv = buildPostingPlanEngine(
      makeEvent("AdvanceReceived", {
        documentId: newUuidV7(),
        docNumber: "ADV-ZERO",
        contactId: newUuidV7(),
        receiptDate: "2026-12-01",
        currency: "USD",
        fxRate: "1",
        netAdvanceTx: "0",
        vatAmountTx: "0",
        whtDeductedTx: "0",
        cashAccountId: accounts.CASH_DEFAULT,
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const cash = zeroAdv.lines.find((l) => l.accountId === accounts.CASH_DEFAULT)!;
    expect(cash.txDebit).toBe("0.00");
    expect(cash.baseDebit).toBe("0.00");
    const liability = taxLineFor(zeroAdv, accounts.ADVANCE_DEPOSIT_LIABILITY)!;
    expect(liability.txCredit).toBe("0.00");
    expect(liability.baseCredit).toBe("0.00");

    // Negative amounts pass through r2 verbatim (no sign flip, no "0").
    const neg = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", {
        ...commercialPayload("vat_registered", "accrual", "deductible", "-82.50", "-1000.00"),
        grandTotalTx: "-1082.50",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const negLine = neg.lines[1]!;
    expect(negLine.txCredit).toBe("-1000.00");
    expect(negLine.baseCredit).toBe("-1000.00");
  });

  test('Settlement booking-rate lines stay hand-written: computed fxRate at toFixed(10), source "booking"', () => {
    const accounts = makeAccounts();
    const plan = buildPostingPlanEngine(
      makeEvent("SettlementPosted", {
        paymentId: newUuidV7(),
        direction: "inbound",
        contactId: newUuidV7(),
        paymentDate: "2026-12-01",
        currency: "THB",
        grossAmountTx: "100.00",
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: "100.00",
        settlementFxRate: "0.02857142857142857",
        settlementFxType: "central_bank_buy",
        settlementFxDate: "2026-12-01",
        settlementFxSource: "bot_v2_api",
        cashAccountId: accounts.CASH_DEFAULT,
        allocations: [
          {
            documentId: newUuidV7(),
            allocatedDocCcy: "3.00",
            bookingFxRate: "0.02857142857142857",
            settlementFxRate: "0.02857142857142857",
            settledFunctionalCcy: "100.00",
            realizedFxGainLoss: "0.00",
          },
        ],
      }),
      accounts,
      FX,
      THAI_POLICY,
    );

    // AR credit: fxRate = totalBookedBase / totalAllocDocTx = 100/3, hand-written.
    const ar = plan.lines.find((l) => l.accountId === accounts.AR_CONTROL)!;
    expect(ar.fxRate).toBe("33.3333333333");
    expect(ar.fxRateSource).toBe("booking");
    expect(ar.fxRateType).toBe("central_bank_buy");
    expect(ar.txCredit).toBe("3.00");
    expect(ar.baseCredit).toBe("100.00");

    // Cash debit: converted payload-direct line at the settlement rate.
    const cash = plan.lines.find((l) => l.accountId === accounts.CASH_DEFAULT)!;
    expect(cash.txDebit).toBe("100.00");
    expect(cash.baseDebit).toBe("2.86");
    expect(cash.fxRateSource).toBe("bot_v2_api");
  });

  test("SettlementPosted: all six settlement-FX lines carry the payload quartet verbatim, both directions", () => {
    const accounts = makeAccounts();
    const base = {
      contactId: newUuidV7(),
      paymentDate: "2026-12-01",
      currency: "THB",
      grossAmountTx: "115.00",
      bankFeeTx: "10.00",
      whtDeductedTx: "5.00",
      netCashTx: "100.00",
      settlementFxRate: "2.00",
      settlementFxType: "execution" as const,
      settlementFxDate: "2026-12-01",
      settlementFxSource: "bot_v2_api",
      cashAccountId: accounts.CASH_DEFAULT,
    };
    const allocation = (settledFunctionalCcy: string) => ({
      documentId: newUuidV7(),
      allocatedDocCcy: "115.00",
      bookingFxRate: "2.00",
      settlementFxRate: "2.00",
      settledFunctionalCcy,
      realizedFxGainLoss: "0.00",
    });

    // Inbound: DR cash / DR bank fees / DR WHT receivable, all payload-direct.
    const inbound = buildPostingPlanEngine(
      makeEvent("SettlementPosted", {
        ...base,
        paymentId: newUuidV7(),
        direction: "inbound" as const,
        allocations: [allocation("230.00")],
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const cashIn = taxLineFor(inbound, accounts.CASH_DEFAULT)!;
    expect(cashIn.txDebit).toBe("100.00");
    expect(cashIn.txCredit).toBe("0");
    expect(cashIn.baseDebit).toBe("200.00");
    expect(cashIn.baseCredit).toBe("0");
    expect(cashIn.txCurrency).toBe("THB");
    expect(cashIn.fxRate).toBe("2.00");
    expect(cashIn.fxRateType).toBe("execution");
    expect(cashIn.fxRateSource).toBe("bot_v2_api");
    expect(cashIn.fxRateDate).toBe("2026-12-01");

    const feeIn = taxLineFor(inbound, accounts.BANK_FEES_EXPENSE)!;
    expect(feeIn.txDebit).toBe("10.00");
    expect(feeIn.baseDebit).toBe("20.00");
    expect(feeIn.fxRate).toBe("2.00");
    expect(feeIn.fxRateType).toBe("execution");
    expect(feeIn.fxRateSource).toBe("bot_v2_api");
    expect(feeIn.fxRateDate).toBe("2026-12-01");

    const whtIn = taxLineFor(inbound, accounts.WHT_RECEIVABLE)!;
    expect(whtIn.txDebit).toBe("5.00");
    expect(whtIn.baseDebit).toBe("10.00");
    expect(whtIn.fxRate).toBe("2.00");
    expect(whtIn.fxRateType).toBe("execution");
    expect(whtIn.fxRateSource).toBe("bot_v2_api");
    expect(whtIn.fxRateDate).toBe("2026-12-01");
    assertBalanced(inbound);

    // Outbound: DR bank fees / CR WHT payable / CR cash — same quartet verbatim.
    const outbound = buildPostingPlanEngine(
      makeEvent("SettlementPosted", {
        ...base,
        paymentId: newUuidV7(),
        direction: "outbound" as const,
        allocations: [allocation("190.00")],
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const feeOut = taxLineFor(outbound, accounts.BANK_FEES_EXPENSE)!;
    expect(feeOut.txDebit).toBe("10.00");
    expect(feeOut.baseDebit).toBe("20.00");
    expect(feeOut.fxRate).toBe("2.00");
    expect(feeOut.fxRateType).toBe("execution");
    expect(feeOut.fxRateSource).toBe("bot_v2_api");
    expect(feeOut.fxRateDate).toBe("2026-12-01");

    const whtOut = taxLineFor(outbound, accounts.WHT_PAYABLE)!;
    expect(whtOut.txDebit).toBe("0");
    expect(whtOut.txCredit).toBe("5.00");
    expect(whtOut.baseDebit).toBe("0");
    expect(whtOut.baseCredit).toBe("10.00");
    expect(whtOut.fxRate).toBe("2.00");
    expect(whtOut.fxRateType).toBe("execution");
    expect(whtOut.fxRateSource).toBe("bot_v2_api");
    expect(whtOut.fxRateDate).toBe("2026-12-01");

    const cashOut = taxLineFor(outbound, accounts.CASH_DEFAULT)!;
    expect(cashOut.txDebit).toBe("0");
    expect(cashOut.txCredit).toBe("100.00");
    expect(cashOut.baseDebit).toBe("0");
    expect(cashOut.baseCredit).toBe("200.00");
    expect(cashOut.fxRate).toBe("2.00");
    expect(cashOut.fxRateType).toBe("execution");
    expect(cashOut.fxRateSource).toBe("bot_v2_api");
    expect(cashOut.fxRateDate).toBe("2026-12-01");
    assertBalanced(outbound);

    // Zero fee/WHT -> the gt(0) guards skip those lines; cash + control still post.
    const noFeeWht = buildPostingPlanEngine(
      makeEvent("SettlementPosted", {
        ...base,
        paymentId: newUuidV7(),
        direction: "inbound" as const,
        grossAmountTx: "100.00",
        bankFeeTx: "0",
        whtDeductedTx: "0",
        allocations: [
          {
            documentId: newUuidV7(),
            allocatedDocCcy: "100.00",
            bookingFxRate: "2.00",
            settlementFxRate: "2.00",
            settledFunctionalCcy: "200.00",
            realizedFxGainLoss: "0.00",
          },
        ],
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    expect(taxLineFor(noFeeWht, accounts.BANK_FEES_EXPENSE)).toBeUndefined();
    expect(taxLineFor(noFeeWht, accounts.WHT_RECEIVABLE)).toBeUndefined();
    expect(taxLineFor(noFeeWht, accounts.CASH_DEFAULT)?.txDebit).toBe("100.00");
    assertBalanced(noFeeWht);
  });

  test("clearing-lot lines stay hand-written: computed fxRate, clearing_lot source, txnDate", () => {
    const accounts = makeAccounts();
    const plan = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        bankAccountId: newUuidV7(),
        glAccountId: newUuidV7(),
        txnDate: "2026-12-15",
        direction: "inbound",
        amountTx: "100.00",
        bankFeeTx: "0.00",
        currency: "THB",
        counterAccountId: newUuidV7(),
        fxRate: "0.02857142857142857",
        fxRateType: "execution",
        fxRateDate: "2026-12-01",
        fxRateSource: "system",
        memo: "clearing lot",
        clearsJournalLineId: newUuidV7(),
        clearedOriginalCurrency: "THB",
        clearedOriginalTxAmount: "3.00",
        clearedOriginalBaseAmount: "100.00",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const counter = plan.lines.find((l) => l.fxRateSource === "clearing_lot")!;
    expect(counter.txCurrency).toBe("THB");
    expect(counter.fxRate).toBe("33.3333333333");
    expect(counter.fxRateType).toBe("execution");
    expect(counter.fxRateDate).toBe("2026-12-15");
    expect(counter.txCredit).toBe("3.00");
    expect(counter.baseCredit).toBe("100.00");
  });

  // -------------------------------------------------------------------------
  // Mirror-branch dedupe regression pins: the BankTransactionPosted
  // inbound/outbound branches were collapsed onto three file-local helpers
  // (clearingLot, pushRealizedFx, counterLine). These pins assert the
  // per-direction realized-FX formulas and the DR/CR placement of every
  // shared sub-block in BOTH directions — a helper that swapped a side,
  // a formula, or a rounding order fails here.
  // -------------------------------------------------------------------------

  test("BankTransactionPosted clearing lot: outbound posts a DR lot line + per-direction realized-FX formula (gain and loss)", () => {
    const accounts = makeAccounts();
    const counterAccountId = newUuidV7();
    const glAccountId = newUuidV7();
    const base = {
      bankAccountId: newUuidV7(),
      glAccountId,
      txnDate: "2026-12-15",
      direction: "outbound" as const,
      amountTx: "100.00",
      bankFeeTx: "10.00",
      currency: "USD",
      counterAccountId,
      fxRate: "1",
      fxRateType: "identity" as const,
      fxRateDate: "2026-12-01",
      fxRateSource: "system",
      memo: "outbound clearing lot",
      clearsJournalLineId: newUuidV7(),
      clearedOriginalCurrency: "USD",
    };

    // Gain: realizedFx = clearedBase - (amountBase - feeBase) = 120 - 90 = +30.
    const gain = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        ...base,
        clearedOriginalTxAmount: "120.00",
        clearedOriginalBaseAmount: "120.00",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    // Outbound lot line is DR-side (mirror of the inbound CR pin above).
    const lotGain = gain.lines.find((l) => l.fxRateSource === "clearing_lot")!;
    expect(lotGain.accountId).toBe(counterAccountId);
    expect(lotGain.txCurrency).toBe("USD");
    expect(lotGain.txDebit).toBe("120.00");
    expect(lotGain.txCredit).toBe("0");
    expect(lotGain.baseDebit).toBe("120.00");
    expect(lotGain.baseCredit).toBe("0");
    // Cleared ccy === functional -> "1" / identity branch of the ternary.
    expect(lotGain.fxRate).toBe("1");
    expect(lotGain.fxRateType).toBe("identity");
    expect(lotGain.fxRateDate).toBe("2026-12-15");
    expect(lotGain.isFunctionalAdjustment).toBe(false);
    const gainLine = taxLineFor(gain, accounts.FX_GAIN_REALIZED)!;
    expect(gainLine.txDebit).toBe("0");
    expect(gainLine.txCredit).toBe("30.00");
    expect(gainLine.baseDebit).toBe("0");
    expect(gainLine.baseCredit).toBe("30.00");
    expect(gainLine.txCurrency).toBe("USD");
    expect(gainLine.fxRate).toBe("1");
    expect(gainLine.fxRateType).toBe("identity");
    expect(gainLine.fxRateSource).toBe("system");
    expect(gainLine.fxRateDate).toBe("2026-12-01");
    expect(gainLine.isFunctionalAdjustment).toBe(false);
    expect(taxLineFor(gain, accounts.FX_LOSS_REALIZED)).toBeUndefined();
    assertBalanced(gain);

    // Loss: realizedFx = 50 - 90 = -40 (the inbound formula would give
    // 100 + 10 - 50 = +60 — a swapped formula flips the account here).
    const loss = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        ...base,
        clearedOriginalTxAmount: "50.00",
        clearedOriginalBaseAmount: "50.00",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const lossLine = taxLineFor(loss, accounts.FX_LOSS_REALIZED)!;
    expect(lossLine.txDebit).toBe("40.00");
    expect(lossLine.txCredit).toBe("0");
    expect(lossLine.baseDebit).toBe("40.00");
    expect(lossLine.baseCredit).toBe("0");
    expect(taxLineFor(loss, accounts.FX_GAIN_REALIZED)).toBeUndefined();
    assertBalanced(loss);
  });

  test("BankTransactionPosted inbound clearing lot keeps the fee term in the realized-FX formula (loss, not gain)", () => {
    const accounts = makeAccounts();
    const counterAccountId = newUuidV7();
    const plan = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        bankAccountId: newUuidV7(),
        glAccountId: newUuidV7(),
        txnDate: "2026-12-15",
        direction: "inbound",
        amountTx: "100.00",
        bankFeeTx: "10.00",
        currency: "USD",
        counterAccountId,
        fxRate: "1",
        fxRateType: "identity",
        fxRateDate: "2026-12-01",
        fxRateSource: "system",
        memo: "inbound clearing lot loss",
        clearsJournalLineId: newUuidV7(),
        clearedOriginalCurrency: "USD",
        clearedOriginalTxAmount: "120.00",
        clearedOriginalBaseAmount: "115.00",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    // Inbound lot line stays CR-side.
    const lot = plan.lines.find((l) => l.fxRateSource === "clearing_lot")!;
    expect(lot.txDebit).toBe("0");
    expect(lot.txCredit).toBe("120.00");
    expect(lot.baseDebit).toBe("0");
    expect(lot.baseCredit).toBe("115.00");
    // realizedFx = 100 + 10 - 115 = -5 -> loss. Dropping the fee term would
    // post -15; using the outbound formula would post a +5 gain.
    const loss = taxLineFor(plan, accounts.FX_LOSS_REALIZED)!;
    expect(loss.txDebit).toBe("5.00");
    expect(loss.txCredit).toBe("0");
    expect(loss.baseDebit).toBe("5.00");
    expect(loss.baseCredit).toBe("0");
    expect(taxLineFor(plan, accounts.FX_GAIN_REALIZED)).toBeUndefined();
    assertBalanced(plan);
  });

  test("BankTransactionPosted non-clearing counter line: full field set, both directions, payload quartet verbatim", () => {
    const accounts = makeAccounts();
    const counterAccountId = newUuidV7();
    const QUARTET = {
      currency: "THB",
      fxRate: "2.5",
      fxRateType: "execution" as const,
      fxRateSource: "bot_v2_api",
      fxRateDate: "2026-11-15",
    };
    const base = {
      bankAccountId: newUuidV7(),
      glAccountId: newUuidV7(),
      txnDate: "2026-12-01",
      amountTx: "100.00",
      bankFeeTx: "20.00",
      counterAccountId,
      memo: "counter quartet",
      ...QUARTET,
    };

    const expectCounter = (
      line: JournalLinePlan,
      side: "debit" | "credit",
      tx: string,
      baseAmt: string,
    ) => {
      expect(line.accountId).toBe(counterAccountId);
      expect(line.txCurrency).toBe("THB");
      expect(line.fxRate).toBe("2.5");
      expect(line.fxRateType).toBe("execution");
      expect(line.fxRateSource).toBe("bot_v2_api");
      expect(line.fxRateDate).toBe("2026-11-15");
      if (side === "debit") {
        expect(line.txDebit).toBe(tx);
        expect(line.txCredit).toBe("0");
        expect(line.baseDebit).toBe(baseAmt);
        expect(line.baseCredit).toBe("0");
      } else {
        expect(line.txDebit).toBe("0");
        expect(line.txCredit).toBe(tx);
        expect(line.baseDebit).toBe("0");
        expect(line.baseCredit).toBe(baseAmt);
      }
      expect(line.isFunctionalAdjustment).toBe(false);
    };

    // Inbound: counter = amount + fee; base = sum of pre-rounded components.
    const inbound = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", { ...base, direction: "inbound" }),
      accounts,
      FX,
      THAI_POLICY,
    );
    expectCounter(taxLineFor(inbound, counterAccountId)!, "credit", "120.00", "300.00");
    assertBalanced(inbound);

    // Outbound: counter = amount - fee; base = difference of components.
    const outbound = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", { ...base, direction: "outbound" }),
      accounts,
      FX,
      THAI_POLICY,
    );
    expectCounter(taxLineFor(outbound, counterAccountId)!, "debit", "80.00", "200.00");
    assertBalanced(outbound);
  });

  test("SalesInvoicePosted pins the AR_CONTROL header + per-line credits (shared builder)", () => {
    const accounts = makeAccounts();
    const plan = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", commercialPayload("vat_registered", "accrual")),
      accounts,
      FX,
      GLOBAL_POLICY,
    );

    // Header: AR_CONTROL debit at grandTotalTx; payload fx fields verbatim.
    expect(plan.lines[0]!.accountId).toBe(accounts.AR_CONTROL);
    expect(plan.lines[0]!.txDebit).toBe("1082.50");
    expect(plan.lines[0]!.txCredit).toBe("0");
    expect(plan.lines[0]!.baseDebit).toBe("1082.50");
    expect(plan.lines[0]!.baseCredit).toBe("0");
    expect(plan.lines[0]!.fxRate).toBe("1");
    expect(plan.lines[0]!.fxRateSource).toBe("system");

    // One credit line per payload line at lineAmountTx.
    expect(plan.lines[1]!.txDebit).toBe("0");
    expect(plan.lines[1]!.txCredit).toBe("1000.00");
    expect(plan.lines[1]!.baseCredit).toBe("1000.00");

    // Accrual under the global policy -> direct VAT_OUTPUT credit, no deferral.
    expect(taxLineFor(plan, accounts.VAT_OUTPUT)?.txCredit).toBe("82.50");
    expect(plan.lines).toHaveLength(3);
    assertBalanced(plan);
  });

  // fxLine-collapse regression pins: the eleven payload-verbatim txLine call
  // sites now route through the shared `fxLine(p, accountId, side, amount)`
  // helper. These pins use a DISTINCTIVE (non-identity) fx quartet so a helper
  // that dropped, reordered, or hardcoded any quartet/currency field fails —
  // the existing identity-rate ("1"/"system") pins would not catch that.
  test("fxLine carries currency + fx quartet verbatim across all five payload-verbatim event types", () => {
    const accounts = makeAccounts();
    const QUARTET = {
      currency: "THB",
      fxRate: "2.5",
      fxRateType: "execution" as const,
      fxRateSource: "bot_v2_api",
      fxRateDate: "2026-11-15",
    };

    const expectVerbatim = (
      line: JournalLinePlan,
      accountId: string,
      side: "debit" | "credit",
      tx: string,
      base: string,
    ) => {
      expect(line.accountId).toBe(accountId);
      expect(line.txCurrency).toBe("THB");
      expect(line.fxRate).toBe("2.5");
      expect(line.fxRateType).toBe("execution");
      expect(line.fxRateSource).toBe("bot_v2_api");
      expect(line.fxRateDate).toBe("2026-11-15");
      if (side === "debit") {
        expect(line.txDebit).toBe(tx);
        expect(line.txCredit).toBe("0");
        expect(line.baseDebit).toBe(base);
        expect(line.baseCredit).toBe("0");
      } else {
        expect(line.txDebit).toBe("0");
        expect(line.txCredit).toBe(tx);
        expect(line.baseDebit).toBe("0");
        expect(line.baseCredit).toBe(base);
      }
      expect(line.isFunctionalAdjustment).toBe(false);
    };

    // SalesInvoicePosted: AR_CONTROL grand-total debit header (invoiceTxLines).
    const invoice = buildPostingPlanEngine(
      makeEvent("SalesInvoicePosted", {
        ...commercialPayload("vat_registered", "accrual"),
        ...QUARTET,
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    expectVerbatim(invoice.lines[0]!, accounts.AR_CONTROL, "debit", "1082.50", "2706.25");

    // DebitNotePosted: same shared AR_CONTROL header (invoiceTxLines).
    const note = buildPostingPlanEngine(
      makeEvent("DebitNotePosted", { ...notePayload("vat_registered", "accrual"), ...QUARTET }),
      accounts,
      FX,
      THAI_POLICY,
    );
    expectVerbatim(note.lines[0]!, accounts.AR_CONTROL, "debit", "1082.50", "2706.25");

    // PurchaseBillPosted: AP_CONTROL grand-total credit (last line).
    const bill = buildPostingPlanEngine(
      makeEvent("PurchaseBillPosted", {
        ...commercialPayload("vat_registered", "accrual"),
        ...QUARTET,
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    expectVerbatim(
      bill.lines[bill.lines.length - 1]!,
      accounts.AP_CONTROL,
      "credit",
      "1082.50",
      "2706.25",
    );

    // BankTransactionPosted inbound: Bank-GL debit (first line, no fee, no clearing).
    const glIn = newUuidV7();
    const bankIn = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        bankAccountId: newUuidV7(),
        glAccountId: glIn,
        txnDate: "2026-12-01",
        direction: "inbound",
        amountTx: "1000.00",
        bankFeeTx: "0.00",
        counterAccountId: newUuidV7(),
        memo: "inbound quartet",
        ...QUARTET,
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    expectVerbatim(bankIn.lines[0]!, glIn, "debit", "1000.00", "2500.00");

    // BankTransactionPosted outbound: Bank-GL credit (fxLine site).
    const glOut = newUuidV7();
    const bankOut = buildPostingPlanEngine(
      makeEvent("BankTransactionPosted", {
        bankAccountId: newUuidV7(),
        glAccountId: glOut,
        txnDate: "2026-12-01",
        direction: "outbound",
        amountTx: "1000.00",
        bankFeeTx: "0.00",
        counterAccountId: newUuidV7(),
        memo: "outbound quartet",
        ...QUARTET,
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    const glCreditOut = bankOut.lines.find((l) => l.accountId === glOut)!;
    expectVerbatim(glCreditOut, glOut, "credit", "1000.00", "2500.00");

    // CreditNotePosted: per-line debit (first) + AR_CONTROL credit (last).
    // taxTotalTx "0" + grandTotalTx == lineAmountTx keeps it to two fxLine
    // lines and balanced, isolating the collapsed sites.
    const creditPayload = {
      ...notePayload("vat_registered", "accrual"),
      ...QUARTET,
      taxTotalTx: "0",
      grandTotalTx: "1000.00",
    };
    const creditLineAccountId = creditPayload.lines[0]!.accountId;
    const credit = buildPostingPlanEngine(
      makeEvent("CreditNotePosted", creditPayload),
      accounts,
      FX,
      THAI_POLICY,
    );
    expect(credit.lines).toHaveLength(2);
    expectVerbatim(credit.lines[0]!, creditLineAccountId, "debit", "1000.00", "2500.00");
    expectVerbatim(credit.lines[1]!, accounts.AR_CONTROL, "credit", "1000.00", "2500.00");
  });

  test("converted lines keep the exact field order and shape (JSON pin)", () => {
    const accounts = makeAccounts();
    const plan = buildPostingPlanEngine(
      makeEvent("DebitNotePosted", {
        ...commercialPayload("vat_registered", "accrual"),
        originalDocumentId: newUuidV7(),
        reasonCode: "pricing_correction",
      }),
      accounts,
      FX,
      THAI_POLICY,
    );
    // Key order + every scalar pinned; random UUIDs (accounts map, line ids)
    // normalized — the pin guards shape/order, not id plumbing.
    const pin = JSON.stringify(plan.lines).replaceAll(UUID_IN_JSON, "<uuid>");
    expect(pin).toBe(
      '[{"accountId":"<uuid>","txCurrency":"USD","txDebit":"1082.50","txCredit":"0","fxRate":"1","fxRateType":"identity","fxRateSource":"system","fxRateDate":"2026-12-01","baseDebit":"1082.50","baseCredit":"0","isFunctionalAdjustment":false},' +
        '{"accountId":"<uuid>","txCurrency":"USD","txDebit":"0","txCredit":"1000.00","fxRate":"1","fxRateType":"identity","fxRateSource":"system","fxRateDate":"2026-12-01","baseDebit":"0","baseCredit":"1000.00","isFunctionalAdjustment":false},' +
        '{"accountId":"<uuid>","txCurrency":"USD","txDebit":"0","txCredit":"82.50","fxRate":"1","fxRateType":"identity","fxRateSource":"system","fxRateDate":"2026-12-01","baseDebit":"0","baseCredit":"82.50","isFunctionalAdjustment":false}]',
    );
  });
});
