import { describe, expect, test } from "bun:test";
import { newUuidV7, type OpsDomainEvent } from "@zeroerp/contracts";
import type { PersistedTaxLineSnapshot, SystemAccountMap } from "@zeroerp/contracts/server";
import Decimal from "decimal.js";
import { botFxRateProvider } from "../src/bot-fx.ts";
import { buildThaiCoaTemplate } from "../src/coa.ts";
import {
  formatThaiAmountInWords,
  formatThaiBranchCode,
  formatThaiLegalDate,
} from "../src/formatters.ts";
import { computeThaiTaxReminders, thaiLocalizationPack } from "../src/index.ts";
import { computeEmvCrc16, parseThaiMiniQrPayload } from "../src/mini-qr.ts";
import { buildThaiPostingPlan } from "../src/posting-rules.ts";
import { THAI_STATUTORY_REPORTS } from "../src/reports.ts";
import { isValidThaiTaxId, ThaiBranchCodeSchema } from "../src/schemas.ts";
import {
  computeThaiDocumentTaxes,
  computeThaiSettlementDeductions,
} from "../src/tax-calculator.ts";

describe("@zeroerp/pack-th unit suite", () => {
  test("validates 13-digit Thai Tax ID Mod-11 checksum and 5-digit branch code", () => {
    // 0105560000018 -> weighted sum = 0*13+1*12+0*11+5*10+5*9+6*8+0+0+0+0+0+1*2 = 157; 157%11=3; (11-3)%10=8
    expect(isValidThaiTaxId("0105560000018")).toBe(true);
    expect(isValidThaiTaxId("0105560000019")).toBe(false);
    expect(isValidThaiTaxId("12345")).toBe(false);
    expect(ThaiBranchCodeSchema.safeParse("00000").success).toBe(true);
    expect(ThaiBranchCodeSchema.safeParse("0001").success).toBe(false);
  });

  test("parses BOT EMVCo PromptPay Mini-QR TLV tags and verifies leading-zero CRC-16", () => {
    const inner = "00060000010103004021520261208ABC1234";
    const body = `00${String(inner.length).padStart(2, "0")}${inner}5102TH6304`;
    const crc = computeEmvCrc16(body);
    expect(crc).toHaveLength(4);

    const parsed = parseThaiMiniQrPayload(`${body}${crc}`);
    expect(parsed).toEqual({
      sendingBank: "004",
      transRef: "20261208ABC1234",
      countryCode: "TH",
      crcValid: true,
    });

    // Tampered CRC fails crcValid
    const tampered = parseThaiMiniQrPayload(`${body}FFFF`);
    expect(tampered?.crcValid).toBe(false);
  });

  test("formats Buddhist Era date, Thai bahttext, and Head Office branch code", () => {
    expect(formatThaiLegalDate("2026-12-08", "th")).toBe("8 ธันวาคม 2569");
    expect(formatThaiLegalDate("2026-12-08", "en")).toBe("2026-12-08");
    expect(formatThaiAmountInWords("10309.00", "THB", "th")).toContain("บาทถ้วน");
    expect(formatThaiBranchCode("00000", "th")).toBe("สำนักงานใหญ่");
    expect(formatThaiBranchCode("00000", "en")).toBe("Head Office");
    expect(formatThaiBranchCode("00001", "th")).toBe("สาขาที่ 00001");
  });

  test("computes Thai WHT payee, payer_one_time (309.00), payer_recurring (309.28), threshold & continuous contract", () => {
    const baseCtx = {
      direction: "outbound" as const,
      taxRegime: "vat_registered" as const,
      counterpartyLegalType: "corporate" as const,
      currency: "THB",
      functionalCurrency: "THB",
      settlementFxRate: "1",
      preVatSettledBaseTx: "10000.00",
      isContinuousContract: false,
      whtIncomeType: "service_professional",
    };

    const payee = computeThaiSettlementDeductions(
      { ...baseCtx, taxBorneBy: "payee" },
      "2026-12-08",
    );
    expect(payee.whtAmountBase).toBe("300.00");
    expect(payee.whtAbsorbedBase).toBe("0.00");
    expect(payee.pndForm).toBe("pnd53");

    const oneTime = computeThaiSettlementDeductions(
      { ...baseCtx, taxBorneBy: "payer_one_time" },
      "2026-12-08",
    );
    expect(oneTime.assessableIncomeBase).toBe("10300.00");
    expect(oneTime.whtAmountBase).toBe("309.00");
    expect(oneTime.whtAbsorbedBase).toBe("309.00");

    const recurring = computeThaiSettlementDeductions(
      { ...baseCtx, taxBorneBy: "payer_recurring" },
      "2026-12-08",
    );
    expect(recurring.assessableIncomeBase).toBe("10309.28");
    expect(recurring.whtAmountBase).toBe("309.28");
    expect(recurring.whtAbsorbedBase).toBe("309.28");

    // Below 1,000 THB skipped unless continuous contract
    const small = computeThaiSettlementDeductions(
      {
        ...baseCtx,
        preVatSettledBaseTx: "690.00",
        taxBorneBy: "payee",
        isContinuousContract: false,
      },
      "2026-12-08",
    );
    expect(small.whtAmountBase).toBe("0.00");

    const smallCont = computeThaiSettlementDeductions(
      {
        ...baseCtx,
        preVatSettledBaseTx: "690.00",
        taxBorneBy: "payee",
        isContinuousContract: true,
      },
      "2026-12-08",
    );
    expect(smallCont.whtAmountBase).toBe("20.70");
  });

  test("CUJ 4 exact settlement #2 balances to 19,915.00 DR = 19,915.00 CR with payment-date BOT buy rate VAT", () => {
    const coa = buildThaiCoaTemplate();
    expect(coa.accounts.length).toBe(32);
    expect(coa.accounts.find((a) => a.code === "1119")?.systemRole).toBe("PAYOUT_CLEARING");
    expect(thaiLocalizationPack.resolveDefaultFxRateType?.("ar")).toBe("central_bank_buy");
    expect(thaiLocalizationPack.resolveDefaultFxRateType?.("ap")).toBe("central_bank_sell");
    expect(thaiLocalizationPack.whtMatchRates).toEqual(["0.01", "0.02", "0.03", "0.05"]);

    const accounts = {} as Record<string, string>;
    for (const a of coa.accounts) {
      if (a.systemRole) accounts[a.systemRole] = newUuidV7();
    }

    const event: OpsDomainEvent = {
      eventId: newUuidV7(),
      eventType: "SettlementPosted",
      schemaVersion: 1,
      orgId: newUuidV7(),
      entityId: newUuidV7(),
      occurredAt: "2026-12-15T00:00:00Z",
      accountingDate: "2026-12-15",
      actor: { type: "human", userId: newUuidV7(), authSurface: "web_cookie" },
      correlationId: "cuj4",
      idempotencyKey: "cuj4-settle-2",
      payload: {
        paymentId: newUuidV7(),
        direction: "inbound",
        contactId: newUuidV7(),
        paymentDate: "2026-12-15",
        currency: "USD",
        grossAmountTx: "535.00",
        bankFeeTx: "20.00",
        whtDeductedTx: "15.00",
        netCashTx: "500.00",
        settlementFxRate: "34.00",
        settlementFxType: "central_bank_buy",
        settlementFxDate: "2026-12-15",
        settlementFxSource: "bot_v2_api",
        cashAccountId: accounts.CASH_DEFAULT!,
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
      },
    };

    const plan = buildThaiPostingPlan(event, accounts as unknown as SystemAccountMap, {
      functionalCurrency: "THB",
      functionalScale: 2,
      rates: {},
    });

    const sumDr = plan.lines.reduce((acc, l) => acc.plus(l.baseDebit), new Decimal(0));
    const sumCr = plan.lines.reduce((acc, l) => acc.plus(l.baseCredit), new Decimal(0));
    expect(sumDr.toFixed(2)).toBe("19915.00");
    expect(sumCr.toFixed(2)).toBe("19915.00");
  });

  test("buildThaiPostingPlan preserves Thai policy: cash-line deferral without regime gate, sales_tax VAT input line, generic EntryReversed error", () => {
    const coa = buildThaiCoaTemplate();
    const accounts = {} as Record<string, string>;
    for (const a of coa.accounts) {
      if (a.systemRole) accounts[a.systemRole] = newUuidV7();
    }
    const acctMap = accounts as unknown as SystemAccountMap;
    const fx = { functionalCurrency: "THB" as const, functionalScale: 2, rates: {} };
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
      correlationId: "corr-thai-policy",
      idempotencyKey: "idem-thai-policy",
    };

    // SalesInvoicePosted under non_vat with a cash line: Thai policy defers
    // output VAT on the cash line alone — no vat_registered regime gate.
    const invoiceEvent: OpsDomainEvent = {
      ...base,
      eventId: newUuidV7(),
      eventType: "SalesInvoicePosted",
      payload: {
        documentId: newUuidV7(),
        docNumber: "INV-TH-0001",
        contactId: newUuidV7(),
        issueDate: "2026-12-01",
        taxDate: "2026-12-01",
        currency: "THB",
        fxRate: "1",
        fxRateType: "identity",
        fxRateDate: "2026-12-01",
        fxRateSource: "system",
        subtotalTx: "1000.00",
        taxTotalTx: "82.50",
        grandTotalTx: "1082.50",
        taxRegime: "non_vat",
        taxReportingAction: "normal",
        lines: [
          {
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
          },
        ],
      },
    };
    const invoicePlan = buildThaiPostingPlan(invoiceEvent, acctMap, fx);
    expect(
      invoicePlan.lines.find((l) => l.accountId === acctMap.VAT_OUTPUT_DEFERRED)?.baseCredit,
    ).toBe("82.50");
    expect(invoicePlan.lines.find((l) => l.accountId === acctMap.VAT_OUTPUT)).toBeUndefined();

    // PurchaseBillPosted sales_tax deductible single line: posts a VAT input
    // line (no regime-based absorption).
    const billEvent: OpsDomainEvent = {
      ...base,
      eventId: newUuidV7(),
      eventType: "PurchaseBillPosted",
      payload: {
        documentId: newUuidV7(),
        docNumber: "BILL-TH-0001",
        contactId: newUuidV7(),
        issueDate: "2026-12-01",
        taxDate: "2026-12-01",
        currency: "THB",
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
            description: "Line 1",
            accountId: newUuidV7(),
            quantity: "1",
            unitPriceTx: "1000.00",
            lineAmountTx: "1000.00",
            taxPoint: "accrual" as const,
            taxDeductibility: "deductible" as const,
            isReverseCharge: false,
            taxBorneBy: "payee" as const,
            isContinuousContract: false,
          },
        ],
      },
    };
    const billPlan = buildThaiPostingPlan(billEvent, acctMap, fx);
    expect(billPlan.lines[0]?.txDebit).toBe("1000.00");
    expect(billPlan.lines.find((l) => l.accountId === acctMap.VAT_INPUT)?.txDebit).toBe("82.50");

    // EntryReversed falls through to the generic unsupported-event error.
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
    expect(() => buildThaiPostingPlan(reverseEvent, acctMap, fx)).toThrow(
      "Unsupported OpsDomainEvent type in Milestone 1A.2: EntryReversed",
    );
  });

  test("parses BOT daily CSV rates and computes Non-VAT 0% taxes", () => {
    const rates = botFxRateProvider.parseRatesCsv(
      "date,currency,buying_transfer,selling\n2026-12-08,USD,34.1250,34.4850\n",
    );
    expect(rates).toHaveLength(2);
    expect(rates[0]?.rateType).toBe("central_bank_buy");

    const nonVat = computeThaiDocumentTaxes(
      {
        docType: "invoice",
        taxRegime: "non_vat",
        currency: "USD",
        functionalCurrency: "THB",
        fxRate: "35.00",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: "1000.00",
            taxPoint: "cash",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      },
      "2026-12-08",
    );
    expect(nonVat.taxTotalTx).toBe("0.00");
    expect(nonVat.grandTotalTx).toBe("1000.00");
  });

  test("computeThaiDocumentTaxes emits exact statutory tax-line fields for every VAT branch (single-source tax-line regression guard)", () => {
    type TaxCtx = Parameters<typeof computeThaiDocumentTaxes>[0];
    type TaxCtxLine = TaxCtx["lines"][number];
    const baseLine: TaxCtxLine = {
      lineNo: 1,
      lineAmountTx: "1000.00",
      taxPoint: "accrual",
      taxDeductibility: "deductible",
      isReverseCharge: false,
      taxBorneBy: "payee",
      isContinuousContract: false,
    };
    const mkCtx = (docType: TaxCtx["docType"], lines: TaxCtxLine[]): TaxCtx => ({
      docType,
      taxRegime: "vat_registered",
      currency: "USD",
      functionalCurrency: "THB",
      fxRate: "35.00",
      counterpartyLegalType: "corporate",
      lines,
    });
    const run = (docType: TaxCtx["docType"], lineOverrides: Partial<TaxCtxLine> = {}) =>
      computeThaiDocumentTaxes(mkCtx(docType, [{ ...baseLine, ...lineOverrides }]), "2026-12-08");

    // Sales arm (invoice): vat_output, all 6 statutory fields exact; VAT rolls into totals.
    const output = run("invoice");
    expect(output.taxLines).toHaveLength(1);
    expect(output.taxLines[0]).toEqual({
      taxType: "vat_output",
      taxRate: "0.07",
      taxableBaseTx: "1000.00",
      taxAmountTx: "70.00",
      taxableBaseBaseCcy: "35000.00",
      taxAmountBaseCcy: "2450.00",
    });
    expect(output.taxTotalTx).toBe("70.00");
    expect(output.grandTotalTx).toBe("1070.00");

    // Cash tax point on a sales doc defers output VAT.
    expect(run("invoice", { taxPoint: "cash" }).taxLines[0]?.taxType).toBe("vat_output_deferred");

    // Purchase arm (bill): vat_input, same field shape, VAT rolls into totals.
    const input = run("bill");
    expect(input.taxLines[0]).toEqual({
      taxType: "vat_input",
      taxRate: "0.07",
      taxableBaseTx: "1000.00",
      taxAmountTx: "70.00",
      taxableBaseBaseCcy: "35000.00",
      taxAmountBaseCcy: "2450.00",
    });
    expect(input.taxTotalTx).toBe("70.00");

    // Cash tax point on a purchase doc defers input VAT; non_deductible wins over cash.
    expect(run("bill", { taxPoint: "cash" }).taxLines[0]?.taxType).toBe("vat_input_deferred");
    expect(
      run("bill", { taxDeductibility: "non_deductible", taxPoint: "cash" }).taxLines[0]?.taxType,
    ).toBe("vat_non_deductible");

    // Reverse charge on bill/receipt: vat_reverse_charge line, but it does NOT roll into taxTotalTx.
    for (const docType of ["bill", "receipt"] as const) {
      const rc = run(docType, { isReverseCharge: true });
      expect(rc.taxLines).toEqual([
        {
          taxType: "vat_reverse_charge",
          taxRate: "0.07",
          taxableBaseTx: "1000.00",
          taxAmountTx: "70.00",
          taxableBaseBaseCcy: "35000.00",
          taxAmountBaseCcy: "2450.00",
        },
      ]);
      expect(rc.taxTotalTx).toBe("0.00");
      expect(rc.grandTotalTx).toBe("1000.00");
    }
    // Reverse-charge gate: invoice docs are sales docs, so the flag is ignored there.
    expect(run("invoice", { isReverseCharge: true }).taxLines[0]?.taxType).toBe("vat_output");

    // Exempt lines emit no tax line at all (continue semantics preserved).
    const exempt = run("bill", { taxDeductibility: "exempt" });
    expect(exempt.taxLines).toHaveLength(0);
    expect(exempt.taxTotalTx).toBe("0.00");
    expect(exempt.grandTotalTx).toBe("1000.00");

    // Multi-line docs accumulate VAT across the single-source push path.
    const multi = computeThaiDocumentTaxes(
      mkCtx("invoice", [
        { ...baseLine, lineNo: 1 },
        { ...baseLine, lineNo: 2, lineAmountTx: "500.00" },
      ]),
      "2026-12-08",
    );
    expect(multi.taxLines).toHaveLength(2);
    expect(multi.taxTotalTx).toBe("105.00");
    expect(multi.grandTotalTx).toBe("1605.00");
  });

  test("pnd54 and pp36 formatText emit RD Prep pipe-delimited files with BE dates, sanitization, and warnings", () => {
    const pnd54 = THAI_STATUTORY_REPORTS.find((r) => r.id === "pnd54")!;
    const pp36 = THAI_STATUTORY_REPORTS.find((r) => r.id === "pp36")!;

    const pnd54Res = pnd54.formatText!(
      [
        {
          documentId: "01950000-0000-7000-8000-000000000001",
          docNumber: "BILL-2026-0001",
          taxType: "wht_payable",
          pndForm: "pnd54",
          taxRate: "0.150000",
          taxableBaseBaseCcy: "35000.00",
          taxAmountBaseCcy: "5250.00",
          taxPointDate: "2026-12-15",
          taxMonth: "2026-12",
          taxReportingAction: "normal",
          taxBorneBy: "payee",
          whtIncomeType: "foreign_service_pnd54",
          counterpartyName: "AWS | Cloud\nServices",
          counterpartyCountry: "us",
        },
      ],
      {
        payerTaxId: "0105566012345",
        payerBranch: "00000",
        payerLegalName: "ZeroERP Co., Ltd.",
        taxMonth: "2026-12",
      },
    );

    expect(pnd54Res.warnings).toHaveLength(0);
    expect(pnd54Res.content.startsWith("\uFEFF")).toBe(false);
    expect(pnd54Res.content).toBe(
      "1|0105566012345|12/2569|15/12/2569|AWS Cloud Services|US|40(2)|15.00|1|35000.00|5250.00\r\n",
    );

    // Missing Tax ID, missing country, unmapped income type emit warnings
    const pnd54Warn = pnd54.formatText!(
      [
        {
          documentId: "01950000-0000-7000-8000-000000000002",
          docNumber: "BILL-2026-0002",
          taxType: "wht_payable",
          pndForm: "pnd54",
          taxRate: "0.150000",
          taxableBaseBaseCcy: "10000.00",
          taxAmountBaseCcy: "1500.00",
          taxPointDate: "2026-12-20",
          taxMonth: "2026-12",
          taxReportingAction: "normal",
          counterpartyName: "Foreign Vendor",
        },
      ],
      { taxMonth: "2026-12" },
    );
    expect(pnd54Warn.warnings.length).toBeGreaterThanOrEqual(3);
    expect(pnd54Warn.content).toContain("|XX|40(2)|");

    const pp36Res = pp36.formatText!(
      [
        {
          documentId: "01950000-0000-7000-8000-000000000003",
          docNumber: "BILL-2026-0003",
          taxType: "vat_reverse_charge",
          taxRate: "0.070000",
          currency: "USD",
          taxableBaseTx: "1000.00",
          fxRate: "35.1250",
          taxableBaseBaseCcy: "35125.00",
          taxAmountBaseCcy: "2458.75",
          taxPointDate: "2026-12-18",
          taxMonth: "2026-12",
          taxReportingAction: "normal",
          counterpartyName: "GitHub Inc.",
          counterpartyCountry: "US",
        },
      ],
      { payerTaxId: "0105566012345", taxMonth: "2026-12" },
    );
    expect(pp36Res.warnings).toHaveLength(0);
    expect(pp36Res.content).toBe(
      "1|0105566012345|12/2569|18/12/2569|BILL-2026-0003|GitHub Inc.|US|USD|1000.00|35.1250|2458.75\r\n",
    );
  });

  test("RD Prep shared helpers keep per-form Tax-ID warning tails, empty-file shape, CRLF joins, and unmapped-code default byte-exact", () => {
    const pnd54 = THAI_STATUTORY_REPORTS.find((r) => r.id === "pnd54")!;
    const pp36 = THAI_STATUTORY_REPORTS.find((r) => r.id === "pp36")!;

    const pndRow = (docNumber: string, whtIncomeType?: string): PersistedTaxLineSnapshot => ({
      documentId: "01950000-0000-7000-8000-0000000000A1",
      docNumber,
      taxType: "wht_payable",
      pndForm: "pnd54",
      taxRate: "0.150000",
      taxableBaseBaseCcy: "1000.00",
      taxAmountBaseCcy: "150.00",
      taxPointDate: "2026-12-15",
      taxMonth: "2026-12",
      taxReportingAction: "normal",
      taxBorneBy: "payee",
      whtIncomeType: whtIncomeType ?? "foreign_service_pnd54",
      counterpartyName: "Foreign Co.",
      counterpartyCountry: "US",
    });
    const pp36Row = (docNumber: string): PersistedTaxLineSnapshot => ({
      documentId: "01950000-0000-7000-8000-0000000000A2",
      docNumber,
      taxType: "vat_reverse_charge",
      taxRate: "0.070000",
      currency: "USD",
      taxableBaseTx: "1000.00",
      fxRate: "35.0000",
      taxableBaseBaseCcy: "35000.00",
      taxAmountBaseCcy: "2450.00",
      taxPointDate: "2026-12-18",
      taxMonth: "2026-12",
      taxReportingAction: "normal",
      counterpartyName: "GitHub Inc.",
      counterpartyCountry: "US",
    });

    // Preamble: the tax-ID warning tail is form-specific and must stay byte-exact.
    expect(pnd54.formatText!([pndRow("BILL-W1")], { taxMonth: "2026-12" }).warnings).toEqual([
      "Payer Tax ID '' is missing or not 13 digits; verify entity tax_id before uploading to RD Prep.",
    ]);
    expect(
      pnd54.formatText!([pndRow("BILL-W2")], { payerTaxId: "12345", taxMonth: "2026-12" }).warnings,
    ).toEqual([
      "Payer Tax ID '12345' is missing or not 13 digits; verify entity tax_id before uploading to RD Prep.",
    ]);
    expect(pp36.formatText!([pp36Row("BILL-W3")], { taxMonth: "2026-12" }).warnings).toEqual([
      "Payer Tax ID '' is missing or not 13 digits; verify entity tax_id before filing PP36.",
    ]);

    // Export builder: no rows -> empty content, fixed suffix; the tax-ID warning
    // is gated on rows.length > 0, so an invalid/absent tax ID stays silent.
    expect(pnd54.formatText!([])).toEqual({
      content: "",
      filenameSuffix: "rd-prep.txt",
      warnings: [],
    });
    expect(pp36.formatText!([])).toEqual({
      content: "",
      filenameSuffix: "rd-prep.txt",
      warnings: [],
    });

    // Export builder: multi-row CRLF join with trailing CRLF, suffix unchanged.
    const pnd54Two = pnd54.formatText!(
      [pndRow("BILL-M1"), { ...pndRow("BILL-M2"), counterpartyName: "Other Co." }],
      { payerTaxId: "0105566012345", taxMonth: "2026-12" },
    );
    expect(pnd54Two.warnings).toEqual([]);
    expect(pnd54Two.content).toBe(
      "1|0105566012345|12/2569|15/12/2569|Foreign Co.|US|40(2)|15.00|1|1000.00|150.00\r\n" +
        "2|0105566012345|12/2569|15/12/2569|Other Co.|US|40(2)|15.00|1|1000.00|150.00\r\n",
    );

    // Dead-reassignment removal: unmapped whtIncomeType still defaults to 40(2)
    // via the initializer, with the byte-exact row warning.
    const pnd54Unmapped = pnd54.formatText!([pndRow("BILL-U1", "crypto_gain")], {
      payerTaxId: "0105566012345",
      taxMonth: "2026-12",
    });
    expect(pnd54Unmapped.warnings).toEqual([
      "Row 1 (BILL-U1): unmapped whtIncomeType 'crypto_gain'; defaulted to '40(2)'.",
    ]);
    expect(pnd54Unmapped.content).toContain("|40(2)|15.00|");
  });

  test("ISO-2 country resolution trims/uppercases valid codes and defaults invalid ones to XX with a row warning (pnd54 + pp36)", () => {
    const pnd54 = THAI_STATUTORY_REPORTS.find((r) => r.id === "pnd54")!;
    const pp36 = THAI_STATUTORY_REPORTS.find((r) => r.id === "pp36")!;

    // Whitespace-padded lowercase code normalizes to ISO-2 without warnings (pnd54)
    const pnd54Trim = pnd54.formatText!(
      [
        {
          documentId: "01950000-0000-7000-8000-000000000001",
          docNumber: "BILL-COUNTRY-TRIM",
          taxType: "wht_payable",
          pndForm: "pnd54",
          taxRate: "0.150000",
          taxableBaseBaseCcy: "1000.00",
          taxAmountBaseCcy: "150.00",
          taxPointDate: "2026-12-15",
          taxMonth: "2026-12",
          taxReportingAction: "normal",
          taxBorneBy: "payee",
          whtIncomeType: "foreign_service_pnd54",
          counterpartyName: "Trim Co.",
          counterpartyCountry: " sg ",
        },
      ],
      { payerTaxId: "0105566012345", taxMonth: "2026-12" },
    );
    expect(pnd54Trim.warnings).toHaveLength(0);
    expect(pnd54Trim.content).toContain("|SG|40(2)|");

    // 3-letter code is invalid -> XX + exact per-row warning (pnd54)
    const pnd54Bad = pnd54.formatText!(
      [
        {
          documentId: "01950000-0000-7000-8000-000000000002",
          docNumber: "BILL-COUNTRY-BAD",
          taxType: "wht_payable",
          pndForm: "pnd54",
          taxRate: "0.150000",
          taxableBaseBaseCcy: "1000.00",
          taxAmountBaseCcy: "150.00",
          taxPointDate: "2026-12-15",
          taxMonth: "2026-12",
          taxReportingAction: "normal",
          taxBorneBy: "payee",
          whtIncomeType: "foreign_service_pnd54",
          counterpartyName: "Bad Code Co.",
          counterpartyCountry: "SGP",
        },
      ],
      { payerTaxId: "0105566012345", taxMonth: "2026-12" },
    );
    expect(pnd54Bad.warnings).toEqual([
      "Row 1 (BILL-COUNTRY-BAD): missing or invalid 2-letter ISO country code; defaulted to 'XX'.",
    ]);
    expect(pnd54Bad.content).toContain("|XX|40(2)|");

    // Whitespace-padded lowercase code normalizes without warnings (pp36)
    const pp36Trim = pp36.formatText!(
      [
        {
          documentId: "01950000-0000-7000-8000-000000000003",
          docNumber: "BILL-COUNTRY-TRIM",
          taxType: "vat_reverse_charge",
          taxRate: "0.070000",
          currency: "MYR",
          taxableBaseTx: "1000.00",
          fxRate: "15.0000",
          taxableBaseBaseCcy: "15000.00",
          taxAmountBaseCcy: "1050.00",
          taxPointDate: "2026-12-18",
          taxMonth: "2026-12",
          taxReportingAction: "normal",
          counterpartyName: "Trim Co.",
          counterpartyCountry: " my ",
        },
      ],
      { payerTaxId: "0105566012345", taxMonth: "2026-12" },
    );
    expect(pp36Trim.warnings).toHaveLength(0);
    expect(pp36Trim.content).toContain("|MY|MYR|");

    // Missing country defaults to XX with the exact per-row warning (pp36)
    const pp36Missing = pp36.formatText!(
      [
        {
          documentId: "01950000-0000-7000-8000-000000000004",
          docNumber: "BILL-COUNTRY-MISSING",
          taxType: "vat_reverse_charge",
          taxRate: "0.070000",
          currency: "MYR",
          taxableBaseTx: "1000.00",
          fxRate: "15.0000",
          taxableBaseBaseCcy: "15000.00",
          taxAmountBaseCcy: "1050.00",
          taxPointDate: "2026-12-18",
          taxMonth: "2026-12",
          taxReportingAction: "normal",
          counterpartyName: "No Country Co.",
        },
      ],
      { payerTaxId: "0105566012345", taxMonth: "2026-12" },
    );
    expect(pp36Missing.warnings).toEqual([
      "Row 1 (BILL-COUNTRY-MISSING): missing or invalid 2-letter ISO country code; defaulted to 'XX'.",
    ]);
    expect(pp36Missing.content).toContain("|XX|MYR|");
  });

  test("amendments report keeps only prior-period amendment rows via the shared mapper", () => {
    const amendments = THAI_STATUTORY_REPORTS.find((r) => r.id === "amendments")!;
    const csv = amendments.formatCsv([
      {
        documentId: "01950000-0000-7000-8000-000000000001",
        docNumber: "NORMAL-001",
        taxType: "vat_output",
        taxRate: "0.070000",
        taxableBaseBaseCcy: "1000.00",
        taxAmountBaseCcy: "70.00",
        taxPointDate: "2026-12-05",
        taxMonth: "2026-12",
        taxReportingAction: "normal",
        counterpartyName: "Normal Client",
      },
      {
        documentId: "01950000-0000-7000-8000-000000000002",
        docNumber: "AMEND-001",
        taxType: "vat_output",
        taxRate: "0.070000",
        taxableBaseBaseCcy: "500.00",
        taxAmountBaseCcy: "35.00",
        taxPointDate: "2026-11-20",
        taxMonth: "2026-11",
        taxReportingAction: "prior_period_amendment",
        counterpartyName: "Amendment Client",
      },
    ]);
    expect(csv).toContain("AMEND-001");
    expect(csv).toContain("Amendment Client");
    expect(csv).not.toContain("NORMAL-001");
  });

  test("computeThaiTaxReminders derives PP 30 / PP 36 / WHT due dates from the following month", () => {
    const snapshots: PersistedTaxLineSnapshot[] = [
      {
        documentId: newUuidV7(),
        docNumber: "INV-TH-001",
        taxMonth: "2026-12",
        taxPointDate: "2026-12-05",
        taxType: "vat_output",
        taxRate: "0.070000",
        taxableBaseBaseCcy: "1000.00",
        taxAmountBaseCcy: "70.00",
        taxReportingAction: "normal",
        counterpartyName: "Client A",
      },
      {
        documentId: newUuidV7(),
        docNumber: "INV-TH-002",
        taxMonth: "2026-12",
        taxPointDate: "2026-12-06",
        taxType: "vat_reverse_charge",
        taxRate: "0.070000",
        taxableBaseBaseCcy: "500.00",
        taxAmountBaseCcy: "35.00",
        taxReportingAction: "normal",
        counterpartyName: "Foreign Co",
      },
    ];
    const reminders = computeThaiTaxReminders({
      taxRegime: "vat_registered",
      taxMonth: "2026-12",
      snapshots,
      deferredInputVatDocCount: 0,
      deferredInputVatBase: "0.00",
    });
    // PP 30 is due the 23rd; PP 36 / WHT the 15th — both in the month after taxMonth.
    expect(reminders.find((r) => r.id === "pp30")?.dueDate).toBe("2027-01-23");
    expect(reminders.find((r) => r.id === "pp36")?.dueDate).toBe("2027-01-15");
    // No WHT rows -> the fallback PND reminder also uses the 15th.
    expect(reminders.find((r) => r.id === "pnd_wht")?.dueDate).toBe("2027-01-15");
  });
});
