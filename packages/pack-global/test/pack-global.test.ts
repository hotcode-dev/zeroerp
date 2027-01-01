import { describe, expect, test } from "bun:test";
import {
  newUuidV7,
  type OpsDomainEvent,
  type SystemAccountRole,
  SystemAccountRoleSchema,
} from "@zeroerp/contracts";
import type { PersistedTaxLineSnapshot, SystemAccountMap } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import {
  buildGlobalCoaTemplate,
  buildGlobalPostingPlan,
  computeGlobalDocumentTaxes,
  computeGlobalSettlementDeductions,
  computeGlobalTaxReminders,
  GLOBAL_STATUTORY_REPORTS,
  globalLocalizationPack,
} from "../src/index.ts";

function makeSystemAccountMap(): SystemAccountMap {
  const map = {} as Record<SystemAccountRole, string>;
  for (const role of SystemAccountRoleSchema.options) {
    map[role] = newUuidV7();
  }
  return map as SystemAccountMap;
}

function assertBalanced(plan: ReturnType<typeof buildGlobalPostingPlan>) {
  let baseDr = new Decimal(0);
  let baseCr = new Decimal(0);
  for (const l of plan.lines) {
    baseDr = baseDr.plus(l.baseDebit);
    baseCr = baseCr.plus(l.baseCredit);
  }
  expect(baseDr.toFixed(2)).toBe(baseCr.toFixed(2));
  expect(baseDr.gt(0)).toBe(true);
}

describe("@zeroerp/pack-global", () => {
  test("coaTemplate covers all 22 SystemAccountRoles and keeps unique codes", () => {
    const plan = buildGlobalCoaTemplate();
    const roles = new Set(plan.accounts.map((a) => a.systemRole).filter(Boolean));
    for (const role of SystemAccountRoleSchema.options) {
      expect(roles.has(role)).toBe(true);
    }
    const codes = plan.accounts.map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  test("computeGlobalDocumentTaxes: sales_tax outbound computes sales_tax_output and inbound is non-recoverable", () => {
    const out = computeGlobalDocumentTaxes(
      {
        docType: "invoice",
        taxRegime: "sales_tax",
        currency: "USD",
        functionalCurrency: "USD",
        fxRate: "1",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "1000.00",
            taxPoint: "accrual",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.0825",
          },
        ],
      },
      "2026-12-01",
    );
    expect(out.subtotalTx).toBe("1000.00");
    expect(out.taxTotalTx).toBe("82.50");
    expect(out.grandTotalTx).toBe("1082.50");
    expect(out.taxLines).toHaveLength(1);
    expect(out.taxLines[0]?.taxType).toBe("sales_tax_output");

    const inbound = computeGlobalDocumentTaxes(
      {
        docType: "bill",
        taxRegime: "sales_tax",
        currency: "USD",
        functionalCurrency: "USD",
        fxRate: "1",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "200.00",
            taxPoint: "accrual",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.0825",
          },
        ],
      },
      "2026-12-01",
    );
    expect(inbound.taxTotalTx).toBe("0.00");
    expect(inbound.grandTotalTx).toBe("200.00");
    expect(inbound.taxLines).toHaveLength(0);
  });

  test("computeGlobalDocumentTaxes: non_vat returns 0 tax and vat_registered handles output/input", () => {
    const nonVat = computeGlobalDocumentTaxes(
      {
        docType: "invoice",
        taxRegime: "non_vat",
        currency: "USD",
        functionalCurrency: "USD",
        fxRate: "1",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "500.00",
            taxPoint: "accrual",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.20",
          },
        ],
      },
      "2026-12-01",
    );
    expect(nonVat.taxTotalTx).toBe("0.00");
    expect(nonVat.taxLines).toHaveLength(0);

    const vatBill = computeGlobalDocumentTaxes(
      {
        docType: "bill",
        taxRegime: "vat_registered",
        currency: "EUR",
        functionalCurrency: "USD",
        fxRate: "1.10",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "100.00",
            taxPoint: "accrual",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.20",
          },
        ],
      },
      "2026-12-01",
    );
    expect(vatBill.taxTotalTx).toBe("20.00");
    expect(vatBill.taxLines[0]?.taxType).toBe("vat_input");
    expect(vatBill.taxLines[0]?.taxAmountBaseCcy).toBe("22.00");
  });

  test("computeGlobalDocumentTaxes: sales_tax and VAT branches emit field-identical tax lines via shared helper", () => {
    // sales_tax outbound: every field of the pushed line pinned, FX != 1.
    const sales = computeGlobalDocumentTaxes(
      {
        docType: "invoice",
        taxRegime: "sales_tax",
        currency: "USD",
        functionalCurrency: "EUR",
        fxRate: "1.10",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "1000.00",
            taxPoint: "accrual",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.0825",
          },
        ],
      },
      "2026-12-01",
    );
    expect(sales.taxTotalTx).toBe("82.50");
    expect(sales.taxLines).toEqual([
      {
        taxType: "sales_tax_output",
        taxRate: "0.082500",
        taxableBaseTx: "1000.00",
        taxAmountTx: "82.50",
        taxableBaseBaseCcy: "1100.00",
        taxAmountBaseCcy: "90.75",
      },
    ]);

    // vat_registered inbound non-deductible: same line shape via the shared helper.
    const vat = computeGlobalDocumentTaxes(
      {
        docType: "bill",
        taxRegime: "vat_registered",
        currency: "USD",
        functionalCurrency: "EUR",
        fxRate: "1.10",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "100.00",
            taxPoint: "accrual",
            taxDeductibility: "non_deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.20",
          },
        ],
      },
      "2026-12-01",
    );
    expect(vat.taxTotalTx).toBe("20.00");
    expect(vat.taxLines).toEqual([
      {
        taxType: "vat_non_deductible",
        taxRate: "0.200000",
        taxableBaseTx: "100.00",
        taxAmountTx: "20.00",
        taxableBaseBaseCcy: "110.00",
        taxAmountBaseCcy: "22.00",
      },
    ]);
  });

  test("computeGlobalDocumentTaxes: multiple lines accumulate taxTotal through the shared helper", () => {
    const out = computeGlobalDocumentTaxes(
      {
        docType: "invoice",
        taxRegime: "vat_registered",
        currency: "USD",
        functionalCurrency: "USD",
        fxRate: "1",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "100.00",
            taxPoint: "accrual",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.20",
          },
          {
            lineNo: 2,
            lineAmountTx: "50.00",
            taxPoint: "cash",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            explicitTaxRate: "0.10",
          },
        ],
      },
      "2026-12-01",
    );
    // 20.00 + 5.00 = 25.00; cash outbound line defers.
    expect(out.subtotalTx).toBe("150.00");
    expect(out.taxTotalTx).toBe("25.00");
    expect(out.grandTotalTx).toBe("175.00");
    expect(out.taxLines.map((l) => l.taxType)).toEqual(["vat_output", "vat_output_deferred"]);
  });

  test("computeGlobalSettlementDeductions returns zero WHT", () => {
    const res = computeGlobalSettlementDeductions(
      {
        direction: "outbound",
        taxRegime: "sales_tax",
        currency: "USD",
        functionalCurrency: "USD",
        counterpartyLegalType: "corporate",
        preVatSettledBaseTx: "1000.00",
        settlementFxRate: "1",
        taxBorneBy: "payee",
        isContinuousContract: false,
      },
      "2026-12-01",
    );
    expect(res.whtRate).toBe("0.000000");
    expect(res.whtAmountTx).toBe("0.00");
    expect(res.whtAmountBase).toBe("0.00");
  });

  test("buildGlobalPostingPlan posts balanced SalesInvoicePosted (sales_tax) and PurchaseBillPosted", () => {
    const accounts = makeSystemAccountMap();
    const orgId = newUuidV7();
    const entityId = newUuidV7();
    const actor = {
      type: "human" as const,
      userId: newUuidV7(),
      authSurface: "web_cookie" as const,
    };
    const fx = { functionalCurrency: "USD" as const, functionalScale: 2, rates: {} };

    const invEvent: OpsDomainEvent = {
      eventId: newUuidV7(),
      eventType: "SalesInvoicePosted",
      schemaVersion: 1,
      orgId,
      entityId,
      occurredAt: "2026-12-01T00:00:00Z",
      accountingDate: "2026-12-01",
      actor,
      correlationId: "corr-1",
      idempotencyKey: "idem-1",
      payload: {
        documentId: newUuidV7(),
        docNumber: "INV-2026-0001",
        contactId: newUuidV7(),
        issueDate: "2026-12-01",
        taxDate: "2026-12-01",
        currency: "USD",
        fxRate: "1",
        fxRateType: "identity",
        fxRateDate: "2026-12-01",
        fxRateSource: "system",
        subtotalTx: "1000.00",
        taxTotalTx: "82.50",
        grandTotalTx: "1082.50",
        taxRegime: "sales_tax",
        taxReportingAction: "normal",
        lines: [
          {
            lineNo: 1,
            description: "SaaS Subscription",
            accountId: newUuidV7(),
            quantity: "1",
            unitPriceTx: "1000.00",
            lineAmountTx: "1000.00",
            taxPoint: "cash",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      },
    };

    const invPlan = buildGlobalPostingPlan(invEvent, accounts, fx);
    assertBalanced(invPlan);
    expect(invPlan.sourceModule).toBe("pack.global");
    // Sales tax always posts to VAT_OUTPUT even if line.taxPoint === "cash"
    const taxLine = invPlan.lines.find((l) => l.accountId === accounts.VAT_OUTPUT);
    expect(taxLine?.baseCredit).toBe("82.50");

    const billEvent: OpsDomainEvent = {
      eventId: newUuidV7(),
      eventType: "PurchaseBillPosted",
      schemaVersion: 1,
      orgId,
      entityId,
      occurredAt: "2026-12-01T00:00:00Z",
      accountingDate: "2026-12-01",
      actor,
      correlationId: "corr-2",
      idempotencyKey: "idem-2",
      payload: {
        documentId: newUuidV7(),
        docNumber: "BILL-2026-0001",
        contactId: newUuidV7(),
        issueDate: "2026-12-01",
        taxDate: "2026-12-01",
        currency: "USD",
        fxRate: "1",
        fxRateType: "identity",
        fxRateDate: "2026-12-01",
        fxRateSource: "system",
        subtotalTx: "200.00",
        taxTotalTx: "0.00",
        grandTotalTx: "200.00",
        taxRegime: "sales_tax",
        taxReportingAction: "normal",
        lines: [
          {
            lineNo: 1,
            description: "Cloud Hosting",
            accountId: newUuidV7(),
            quantity: "1",
            unitPriceTx: "200.00",
            lineAmountTx: "200.00",
            taxPoint: "accrual",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      },
    };
    const billPlan = buildGlobalPostingPlan(billEvent, accounts, fx);
    assertBalanced(billPlan);
    expect(billPlan.lines.find((l) => l.accountId === accounts.VAT_INPUT)).toBeUndefined();
  });

  test("buildGlobalPostingPlan preserves global policy: regime-gated deferral, sales_tax absorption, EntryReversed guard", () => {
    const accounts = makeSystemAccountMap();
    const fx = { functionalCurrency: "USD" as const, functionalScale: 2, rates: {} };
    const base = {
      schemaVersion: 1,
      orgId: newUuidV7(),
      entityId: newUuidV7(),
      occurredAt: "2026-12-01T00:00:00Z",
      accountingDate: "2026-12-01",
      actor: {
        type: "human" as const,
        userId: newUuidV7(),
        authSurface: "web_cookie" as const,
      },
      correlationId: "corr-global-policy",
      idempotencyKey: "idem-global-policy",
    };
    const cashLine = {
      lineNo: 1,
      description: "Line 1",
      accountId: newUuidV7(),
      quantity: "1",
      unitPriceTx: "1000.00",
      lineAmountTx: "1000.00",
      taxPoint: "cash" as const,
      taxDeductibility: "deductible" as const,
      isReverseCharge: false,
      taxBorneBy: "payee" as const,
      isContinuousContract: false,
    };

    // CreditNotePosted fallback: sales_tax regime blocks deferral despite the cash line.
    const creditEvent: OpsDomainEvent = {
      ...base,
      eventId: newUuidV7(),
      eventType: "CreditNotePosted",
      payload: {
        documentId: newUuidV7(),
        docNumber: "CN-2026-0001",
        contactId: newUuidV7(),
        issueDate: "2026-12-01",
        taxDate: "2026-12-01",
        currency: "USD",
        fxRate: "1",
        fxRateType: "identity",
        fxRateDate: "2026-12-01",
        fxRateSource: "system",
        subtotalTx: "1000.00",
        taxTotalTx: "82.50",
        grandTotalTx: "1082.50",
        taxRegime: "sales_tax",
        taxReportingAction: "normal",
        originalDocumentId: newUuidV7(),
        reasonCode: "pricing_correction",
        lines: [cashLine],
      },
    };
    const creditPlan = buildGlobalPostingPlan(creditEvent, accounts, fx);
    expect(creditPlan.lines.find((l) => l.accountId === accounts.VAT_OUTPUT)?.baseDebit).toBe(
      "82.50",
    );
    expect(
      creditPlan.lines.find((l) => l.accountId === accounts.VAT_OUTPUT_DEFERRED),
    ).toBeUndefined();

    // PurchaseBillPosted: sales_tax regime absorbs tax into the single deductible line.
    const billEvent: OpsDomainEvent = {
      ...base,
      eventId: newUuidV7(),
      eventType: "PurchaseBillPosted",
      payload: {
        documentId: newUuidV7(),
        docNumber: "BILL-2026-0002",
        contactId: newUuidV7(),
        issueDate: "2026-12-01",
        taxDate: "2026-12-01",
        currency: "USD",
        fxRate: "1",
        fxRateType: "identity",
        fxRateDate: "2026-12-01",
        fxRateSource: "system",
        subtotalTx: "1000.00",
        taxTotalTx: "82.50",
        grandTotalTx: "1082.50",
        taxRegime: "sales_tax",
        taxReportingAction: "normal",
        lines: [{ ...cashLine, taxPoint: "accrual" as const }],
      },
    };
    const billPlan = buildGlobalPostingPlan(billEvent, accounts, fx);
    expect(billPlan.lines[0]?.txDebit).toBe("1082.50");
    expect(billPlan.lines.find((l) => l.accountId === accounts.VAT_INPUT)).toBeUndefined();
    expect(billPlan.lines.find((l) => l.accountId === accounts.VAT_INPUT_DEFERRED)).toBeUndefined();

    // EntryReversed guard message.
    const reverseEvent: OpsDomainEvent = {
      ...base,
      eventId: newUuidV7(),
      eventType: "EntryReversed",
      payload: {
        reversesEntryId: newUuidV7(),
        reason: "posted in error",
        orchestratorAuthorized: false,
      },
    };
    expect(() => buildGlobalPostingPlan(reverseEvent, accounts, fx)).toThrow(
      "EntryReversed is executed directly via LedgerPostingService.reverseEntry()",
    );
  });

  test("statutory reports export formula-safe CSV and XLSX, and reminders summarize sales_tax", async () => {
    const rows: PersistedTaxLineSnapshot[] = [
      {
        documentId: newUuidV7(),
        docNumber: "INV-001",
        taxMonth: "2026-12",
        taxPointDate: "2026-12-05",
        taxType: "sales_tax_output",
        taxRate: "0.082500",
        taxableBaseBaseCcy: "1000.00",
        taxAmountBaseCcy: "82.50",
        taxReportingAction: "normal",
        counterpartyName: "=EVIL() Corp",
      },
    ];
    const summary = GLOBAL_STATUTORY_REPORTS.find((r) => r.id === "global_tax_summary")!;
    const csv = summary.formatCsv(rows);
    expect(csv).toContain("'=EVIL() Corp");
    expect(csv).toContain("82.50");

    const xlsx = await summary.formatXlsx!(rows);
    expect(xlsx.byteLength).toBeGreaterThan(100);

    const reminders = computeGlobalTaxReminders({
      taxMonth: "2026-12",
      taxRegime: "sales_tax",
      snapshots: rows,
      deferredInputVatBase: "0.00",
      deferredInputVatDocCount: 0,
    });
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.code).toBe("SALES_TAX");
    expect(reminders[0]?.amountBase).toBe("82.50");
    // taxMonth 2026-12 + day 20 -> 20th of the following month.
    expect(reminders[0]?.dueDate).toBe("2027-01-20");
    expect(globalLocalizationPack.id).toBe("pack.global");
    expect(globalLocalizationPack.countryCode).toBe("XX");
  });

  test("amendments report keeps only prior-period amendment rows via the shared mapper", () => {
    const rows: PersistedTaxLineSnapshot[] = [
      {
        documentId: newUuidV7(),
        docNumber: "NORMAL-001",
        taxMonth: "2026-12",
        taxPointDate: "2026-12-05",
        taxType: "sales_tax_output",
        taxRate: "0.082500",
        taxableBaseBaseCcy: "1000.00",
        taxAmountBaseCcy: "82.50",
        taxReportingAction: "normal",
        counterpartyName: "Normal Client",
      },
      {
        documentId: newUuidV7(),
        docNumber: "AMEND-001",
        taxMonth: "2026-11",
        taxPointDate: "2026-11-20",
        taxType: "sales_tax_output",
        taxRate: "0.082500",
        taxableBaseBaseCcy: "500.00",
        taxAmountBaseCcy: "41.25",
        taxReportingAction: "prior_period_amendment",
        counterpartyName: "Amendment Client",
      },
    ];
    const amendments = GLOBAL_STATUTORY_REPORTS.find((r) => r.id === "amendments")!;
    const csv = amendments.formatCsv(rows);
    expect(csv).toContain("AMEND-001");
    expect(csv).toContain("Amendment Client");
    expect(csv).not.toContain("NORMAL-001");
  });
});
