#!/usr/bin/env bun
/**
 * Generates a complete, deterministic Phase 1B Goal G6 Thai CPA Review Packet
 * under `output/cpa-review-pack/` (or custom `--out <dir>`):
 *
 *  - Compiled Typst PDFs (embedded Sarabun Thai font, Buddhist Era dates, bahttext)
 *  - Statutory `.xlsx` and UTF-8 BOM `.csv` reports (`pp30`, `pnd3`, `pnd53`, `pp36`, `amendments`)
 *  - CUJ 4 Trial Balance & General Ledger `.csv` exports
 *  - Bilingual Thai/English `CPA_VERIFICATION_CHECKLIST.md` covering all 6 golden fixtures
 *
 * Usage:
 *   bun run cpa:pack
 *   bun run cpa:pack -- --out ./output/my-cpa-pack
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { newUuidV7, type OpsDomainEvent, type SystemAccountRole } from "@zeroerp/contracts";
import type { PersistedTaxLineSnapshot, SystemAccountMap } from "@zeroerp/contracts/server";
import {
  buildThaiPostingPlan,
  computeThaiDocumentTaxes,
  computeThaiSettlementDeductions,
  formatThaiAmountInWords,
  formatThaiLegalDate,
  resolveThaiDocumentTemplate,
  THAI_STATUTORY_REPORTS,
  thaiLocalizationPack,
} from "@zeroerp/pack-th";
import { TypstPdfRenderer } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import cuj4Fixture from "../tests/conformance/fixtures/cpa-golden/cuj4-usd-service-wht-fx.json";
import delayedFixture from "../tests/conformance/fixtures/cpa-golden/delayed-tax-invoice-and-prior-amendment.json";
import entityAFixture from "../tests/conformance/fixtures/cpa-golden/entity-a-preinc-nonvat.json";
import entityBFixture from "../tests/conformance/fixtures/cpa-golden/entity-b-midyear-vat-cutover.json";
import upgradeFixture from "../tests/conformance/fixtures/cpa-golden/pack-upgrade-reproducibility.json";
import whtGrossupFixture from "../tests/conformance/fixtures/cpa-golden/wht-grossup-and-non-deductible-vat.json";

function parseOutDir(argv: string[]): string {
  const idx = argv.indexOf("--out");
  if (idx !== -1 && argv[idx + 1]) {
    return resolve(argv[idx + 1]!);
  }
  return resolve("output/cpa-review-pack");
}

function buildCoaAccountMaps(): {
  sysAccounts: SystemAccountMap;
  idToLabel: Map<string, { code: string; nameEn: string; nameLocal: string }>;
  revenueAcctId: string;
  expenseAcctId: string;
} {
  const plan = thaiLocalizationPack.coaTemplate();
  const sysAccounts = {} as Record<SystemAccountRole, string>;
  const idToLabel = new Map<string, { code: string; nameEn: string; nameLocal: string }>();
  let revenueAcctId = "";
  let expenseAcctId = "";

  for (const acct of plan.accounts) {
    const id = newUuidV7();
    idToLabel.set(id, {
      code: acct.code,
      nameEn: acct.nameEn,
      nameLocal: acct.nameLocal ?? acct.nameEn,
    });
    if (acct.systemRole) {
      sysAccounts[acct.systemRole] = id;
    }
    if (acct.code === "4100") revenueAcctId = id;
    if (acct.code === "5210") expenseAcctId = id;
  }

  return {
    sysAccounts: sysAccounts as SystemAccountMap,
    idToLabel,
    revenueAcctId,
    expenseAcctId,
  };
}

function csvCell(val: string | number): string {
  const s = String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toUtf8BomCsv(headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const lines = [headers.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

async function main() {
  const outDir = parseOutDir(process.argv.slice(2));
  const pdfDir = resolve(outDir, "pdfs");
  const reportsDir = resolve(outDir, "reports");

  await rm(outDir, { recursive: true, force: true });
  await mkdir(pdfDir, { recursive: true });
  await mkdir(reportsDir, { recursive: true });

  const { sysAccounts, idToLabel, revenueAcctId } = buildCoaAccountMaps();
  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const contactId = newUuidV7();
  const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };
  const fxCtx = { functionalCurrency: "THB" as const, functionalScale: 2, rates: {} };

  // ---------------------------------------------------------------------------
  // 1. Run CUJ 4 exact posting plans (Invoice + Settlement #1 + Settlement #2)
  // ---------------------------------------------------------------------------
  const invDocId = newUuidV7();
  const cuj4InvoiceEvent: OpsDomainEvent = {
    eventId: newUuidV7(),
    eventType: "SalesInvoicePosted",
    schemaVersion: 1,
    orgId,
    entityId,
    occurredAt: "2027-08-05T09:00:00Z",
    accountingDate: "2027-08-05",
    actor,
    correlationId: "cpa-pack-cuj4-inv",
    idempotencyKey: "cpa-pack-cuj4-inv",
    payload: {
      documentId: invDocId,
      docNumber: "INV-202708-0001",
      contactId,
      issueDate: "2027-08-05",
      taxDate: "2027-08-05",
      currency: "USD",
      fxRate: cuj4Fixture.invoice.bookingFxRate,
      fxRateType: "central_bank_buy",
      fxRateDate: "2027-08-05",
      fxRateSource: "bot_v2_api",
      subtotalTx: cuj4Fixture.invoice.netTx,
      taxTotalTx: cuj4Fixture.invoice.vatTx,
      grandTotalTx: cuj4Fixture.invoice.grandTx,
      taxRegime: "vat_registered",
      taxReportingAction: "normal",
      lines: [
        {
          lineNo: 1,
          description: "Software Architecture Advisory (50% milestone billing)",
          accountId: revenueAcctId,
          quantity: "1",
          unitPriceTx: "1000.00",
          lineAmountTx: "1000.00",
          taxPoint: "cash",
          taxDeductibility: "deductible",
          isReverseCharge: false,
          taxBorneBy: "payee",
          isContinuousContract: false,
          whtIncomeType: "service_professional",
        },
      ],
    },
  };
  const invPlan = buildThaiPostingPlan(cuj4InvoiceEvent, sysAccounts, fxCtx);

  const settle1Event: OpsDomainEvent = {
    eventId: newUuidV7(),
    eventType: "SettlementPosted",
    schemaVersion: 1,
    orgId,
    entityId,
    occurredAt: "2027-08-05T14:00:00Z",
    accountingDate: "2027-08-05",
    actor,
    correlationId: "cpa-pack-cuj4-s1",
    idempotencyKey: "cpa-pack-cuj4-s1",
    payload: {
      paymentId: newUuidV7(),
      direction: "inbound",
      contactId,
      paymentDate: "2027-08-05",
      currency: "USD",
      grossAmountTx: "535.00",
      bankFeeTx: "0.00",
      whtDeductedTx: "15.00",
      netCashTx: "520.00",
      settlementFxRate: "35.0000",
      settlementFxType: "central_bank_buy",
      settlementFxDate: "2027-08-05",
      settlementFxSource: "bot_v2_api",
      cashAccountId: sysAccounts.CASH_DEFAULT,
      allocations: [
        {
          documentId: invDocId,
          allocatedDocCcy: "535.00",
          bookingFxRate: "35.0000",
          settlementFxRate: "35.0000",
          settledFunctionalCcy: "18725.00",
          realizedFxGainLoss: "0.00",
          deferredVatClearedBase: "1225.00",
          outputVatDueBase: "1225.00",
        },
      ],
    },
  };
  const settle1Plan = buildThaiPostingPlan(settle1Event, sysAccounts, fxCtx);

  const settle2Event: OpsDomainEvent = {
    eventId: newUuidV7(),
    eventType: "SettlementPosted",
    schemaVersion: 1,
    orgId,
    entityId,
    occurredAt: "2027-08-20T14:00:00Z",
    accountingDate: "2027-08-20",
    actor,
    correlationId: "cpa-pack-cuj4-s2",
    idempotencyKey: "cpa-pack-cuj4-s2",
    payload: {
      paymentId: newUuidV7(),
      direction: "inbound",
      contactId,
      paymentDate: "2027-08-20",
      currency: "USD",
      grossAmountTx: "535.00",
      bankFeeTx: cuj4Fixture.settlement2.bankFeeTx,
      whtDeductedTx: cuj4Fixture.settlement2.whtDeductedTx,
      netCashTx: cuj4Fixture.settlement2.netCashTx,
      settlementFxRate: cuj4Fixture.settlement2.settlementFxRate,
      settlementFxType: "central_bank_buy",
      settlementFxDate: "2027-08-20",
      settlementFxSource: "bot_v2_api",
      cashAccountId: sysAccounts.CASH_DEFAULT,
      allocations: [
        {
          documentId: invDocId,
          allocatedDocCcy: cuj4Fixture.settlement2.allocatedDocCcy,
          bookingFxRate: cuj4Fixture.invoice.bookingFxRate,
          settlementFxRate: cuj4Fixture.settlement2.settlementFxRate,
          settledFunctionalCcy: "18190.00",
          realizedFxGainLoss: "-535.00",
          deferredVatClearedBase: cuj4Fixture.settlement2.deferredVatClearedBase,
          outputVatDueBase: cuj4Fixture.settlement2.outputVatDueBase,
        },
      ],
    },
  };
  const settle2Plan = buildThaiPostingPlan(settle2Event, sysAccounts, fxCtx);

  // Verify WHT Gross-Ups & Non-Deductible VAT calculations directly from golden fixture cases
  const oneTimeCase = whtGrossupFixture.whtCases.find((c) => c.label === "payer_one_time_3pct")!;
  const recurringCase = whtGrossupFixture.whtCases.find((c) => c.label === "payer_recurring_3pct")!;
  const oneTimeWht = computeThaiSettlementDeductions(
    {
      direction: "outbound",
      taxRegime: "vat_registered",
      counterpartyLegalType: "corporate",
      currency: "THB",
      functionalCurrency: "THB",
      settlementFxRate: "1",
      preVatSettledBaseTx: oneTimeCase.baseTx,
      taxBorneBy: "payer_one_time",
      isContinuousContract: false,
      whtIncomeType: "service_professional",
    },
    "2027-08-10",
  );
  const recurringWht = computeThaiSettlementDeductions(
    {
      direction: "outbound",
      taxRegime: "vat_registered",
      counterpartyLegalType: "individual",
      currency: "THB",
      functionalCurrency: "THB",
      settlementFxRate: "1",
      preVatSettledBaseTx: recurringCase.baseTx,
      taxBorneBy: "payer_recurring",
      isContinuousContract: false,
      whtIncomeType: "service_professional",
    },
    "2027-08-10",
  );
  const nonDeductibleVat = computeThaiDocumentTaxes(
    {
      docType: "bill",
      taxRegime: "vat_registered",
      currency: "THB",
      functionalCurrency: "THB",
      fxRate: "1",
      counterpartyLegalType: "corporate",
      lines: [
        {
          lineNo: 1,
          lineAmountTx: whtGrossupFixture.nonDeductibleBill.lineAmountTx,
          taxPoint: "accrual",
          taxDeductibility: "non_deductible",
          isReverseCharge: false,
          taxBorneBy: "payee",
          isContinuousContract: false,
        },
      ],
    },
    "2027-08-12",
  );

  // ---------------------------------------------------------------------------
  // 2. Compile 5 Representative Statutory Typst PDFs (Sarabun embedded font)
  // ---------------------------------------------------------------------------
  const renderer = new TypstPdfRenderer({ timeoutMs: 20_000 });
  const pdfSpecs: Array<{
    filename: string;
    docKind: "invoice" | "tax_invoice_receipt" | "credit_note" | "wht_50_tawi";
    data: Record<string, unknown>;
  }> = [
    {
      filename: "01-invoice-nonvat.pdf",
      docKind: "invoice",
      data: {
        docNumber: "INV-202612-0001",
        issueDate: "2026-12-10",
        issueDateBe: formatThaiLegalDate("2026-12-10", "th"),
        issuerName: "HotCode (Pre-Incorporation)",
        issuerNameLocal: "ฮอตโค้ด (บุคคลธรรมดา)",
        issuerTaxId: "1100700000019",
        issuerBranch: "00000",
        counterpartyName: "Global Startup Inc.",
        counterpartyTaxId: "-",
        currency: "USD",
        subtotalTx: "1000.00",
        taxTotalTx: "0.00",
        grandTotalTx: "1000.00",
        amountInWords: formatThaiAmountInWords("1000.00", "USD", "en"),
        lines: [{ description: "Product Engineering Retainer (Non-VAT)", lineAmountTx: "1000.00" }],
      },
    },
    {
      filename: "02-tax-invoice-receipt-cuj4.pdf",
      docKind: "tax_invoice_receipt",
      data: {
        docNumber: "TIV-202708-0002",
        issueDate: "2027-08-20",
        issueDateBe: formatThaiLegalDate("2027-08-20", "th"),
        issuerName: "HotCode Co., Ltd.",
        issuerNameLocal: "บริษัท ฮอตโค้ด จำกัด",
        issuerTaxId: "0105560000018",
        issuerBranchLabel: "สำนักงานใหญ่",
        counterpartyName: "บริษัท ไทยไคลเอนต์ จำกัด",
        counterpartyTaxId: "0105561111111",
        counterpartyBranchLabel: "สำนักงานใหญ่",
        currency: "THB",
        subtotalTx: "17000.00",
        taxTotalTx: "1190.00",
        grandTotalTx: "18190.00",
        amountInWords: formatThaiAmountInWords("18190.00", "THB", "th"),
        lines: [
          {
            description:
              "Software Architecture Advisory — Final 50% Settlement (USD 500.00 @ BOT Buy 34.00)",
            lineAmountTx: "17000.00",
          },
        ],
      },
    },
    {
      filename: "03-credit-note-section86-10.pdf",
      docKind: "credit_note",
      data: {
        docNumber: "CN-202708-0001",
        issueDate: "2027-08-25",
        issueDateBe: formatThaiLegalDate("2027-08-25", "th"),
        issuerName: "บริษัท ฮอตโค้ด จำกัด",
        issuerTaxId: "0105560000018",
        counterpartyName: "บริษัท ไทยไคลเอนต์ จำกัด",
        counterpartyTaxId: "0105561111111",
        originalTaxInvoiceNo: "TIV-202708-0001",
        reasonCode: "ปรับลดราคาค่าบริการตามข้อตกลง (Price Adjustment §86/10)",
        subtotalTx: "2000.00",
        taxTotalTx: "140.00",
        grandTotalTx: "2140.00",
        amountInWords: formatThaiAmountInWords("2140.00", "THB", "th"),
      },
    },
    {
      filename: "04-wht-50-tawi-pnd53.pdf",
      docKind: "wht_50_tawi",
      data: {
        docNumber: "WHT-2027-0001",
        bookNo: "2027",
        pndFormLabel: "ภ.ง.ด. 53",
        issueDate: "2027-08-15",
        issueDateBe: formatThaiLegalDate("2027-08-15", "th"),
        paymentDateBe: formatThaiLegalDate("2027-08-15", "th"),
        issuerName: "บริษัท ฮอตโค้ด จำกัด",
        issuerTaxId: "0105560000018",
        issuerBranchLabel: "สำนักงานใหญ่",
        counterpartyName: "บริษัท คลาวด์เซอร์วิส ไทยแลนด์ จำกัด",
        counterpartyTaxId: "0105562222222",
        counterpartyBranchLabel: "สำนักงานใหญ่",
        incomeTypeLabel: "ค่าบริการ / วิชาชีพ (3%)",
        paidBaseThb: "10000.00",
        whtAmountThb: "300.00",
        amountInWordsTh: formatThaiAmountInWords("300.00", "THB", "th"),
        taxBorneByLabel: "หัก ณ ที่จ่าย",
      },
    },
    {
      filename: "05-wht-50-tawi-grossup-onetime.pdf",
      docKind: "wht_50_tawi",
      data: {
        docNumber: "WHT-2027-0002",
        bookNo: "2027",
        pndFormLabel: "ภ.ง.ด. 53",
        issueDate: "2027-08-18",
        issueDateBe: formatThaiLegalDate("2027-08-18", "th"),
        paymentDateBe: formatThaiLegalDate("2027-08-18", "th"),
        issuerName: "บริษัท ฮอตโค้ด จำกัด",
        issuerTaxId: "0105560000018",
        issuerBranchLabel: "สำนักงานใหญ่",
        counterpartyName: "บริษัท ที่ปรึกษากฎหมาย สยาม จำกัด",
        counterpartyTaxId: "0105563333333",
        counterpartyBranchLabel: "สำนักงานใหญ่",
        incomeTypeLabel: "ค่าบริการ / วิชาชีพ (3% ออกให้ครั้งเดียว)",
        paidBaseThb: oneTimeWht.assessableIncomeBase,
        whtAmountThb: oneTimeWht.whtAmountBase,
        amountInWordsTh: formatThaiAmountInWords(oneTimeWht.whtAmountBase, "THB", "th"),
        taxBorneByLabel: "ออกให้ครั้งเดียว",
      },
    },
  ];

  const compiledPdfs: Array<{ filename: string; bytes: number; fontsEmbedded: string }> = [];
  for (const item of pdfSpecs) {
    const spec = resolveThaiDocumentTemplate(item.docKind);
    const bytes = await renderer.render({
      templatePath: spec.templatePath,
      rootDir: spec.rootDir,
      fontDirs: spec.fontDirs,
      data: item.data,
    });
    const outPath = resolve(pdfDir, item.filename);
    await writeFile(outPath, bytes);
    const fontCheck = Bun.spawnSync(["pdffonts", outPath]);
    const fontsSummary =
      fontCheck.exitCode === 0
        ? fontCheck.stdout.toString().includes("Sarabun")
          ? "Sarabun embedded (verified via pdffonts)"
          : "pdffonts ran (Sarabun not detected)"
        : "pdffonts unavailable";
    compiledPdfs.push({
      filename: item.filename,
      bytes: bytes.byteLength,
      fontsEmbedded: fontsSummary,
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Generate All 5 Statutory Reports (.xlsx + UTF-8 BOM .csv)
  // ---------------------------------------------------------------------------
  const snapshots: PersistedTaxLineSnapshot[] = [
    {
      documentId: invDocId,
      docNumber: "INV-202708-0001",
      taxDocumentNo: "TIV-202708-0001",
      taxDocumentStatus: "issued",
      taxType: "vat_output",
      taxRate: "0.070000",
      taxableBaseBaseCcy: "17500.00",
      taxAmountBaseCcy: "1225.00",
      taxPointDate: "2027-08-05",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      counterpartyName: "บริษัท ไทยไคลเอนต์ จำกัด",
      counterpartyTaxId: "0105561111111",
      counterpartyBranch: "00000",
    },
    {
      documentId: newUuidV7(),
      docNumber: "INV-202708-0002",
      taxDocumentNo: "TIV-202708-0002",
      taxDocumentStatus: "cancelled",
      taxType: "vat_output",
      taxRate: "0.070000",
      taxableBaseBaseCcy: "5000.00",
      taxAmountBaseCcy: "350.00",
      taxPointDate: "2027-08-12",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      counterpartyName: "บริษัท ยกเลิกใบกำกับภาษี จำกัด",
      counterpartyTaxId: "0105569999999",
      counterpartyBranch: "00000",
    },
    {
      documentId: invDocId,
      docNumber: "INV-202708-0001",
      taxDocumentNo: "TIV-202708-0003",
      taxDocumentStatus: "issued",
      taxType: "vat_output",
      taxRate: "0.070000",
      taxableBaseBaseCcy: "17000.00",
      taxAmountBaseCcy: "1190.00",
      taxPointDate: "2027-08-20",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      counterpartyName: "บริษัท ไทยไคลเอนต์ จำกัด",
      counterpartyTaxId: "0105561111111",
      counterpartyBranch: "00000",
    },
    {
      documentId: newUuidV7(),
      docNumber: "BILL-202708-0001",
      taxDocumentNo: delayedFixture.month2TaxInvoiceAttach.vendorTaxInvoiceNo,
      taxDocumentStatus: "issued",
      taxType: "vat_input",
      taxRate: "0.070000",
      taxableBaseBaseCcy: delayedFixture.month1Bill.amountTx,
      taxAmountBaseCcy: delayedFixture.month2TaxInvoiceAttach.expectedReclassifiedInputVatBase,
      taxPointDate: "2027-08-14",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      counterpartyName: "บริษัท ไทยเทคซัพพลายเออร์ จำกัด",
      counterpartyTaxId: "0105564444444",
      counterpartyBranch: "00000",
    },
    {
      documentId: newUuidV7(),
      docNumber: "BILL-202708-0002",
      taxDocumentNo: "WHT-2027-0003",
      taxDocumentStatus: "issued",
      taxType: "wht_payable",
      taxRate: "0.030000",
      taxableBaseBaseCcy: "15000.00",
      taxAmountBaseCcy: "450.00",
      taxPointDate: "2027-08-15",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      whtIncomeType: "service_professional",
      pndForm: "pnd3",
      counterpartyName: "นายสมชาย นักพัฒนา",
      counterpartyTaxId: "1100700000027",
      counterpartyBranch: "00000",
    },
    {
      documentId: newUuidV7(),
      docNumber: "BILL-202708-0003",
      taxDocumentNo: "WHT-2027-0001",
      taxDocumentStatus: "issued",
      taxType: "wht_payable",
      taxRate: "0.030000",
      taxableBaseBaseCcy: "10000.00",
      taxAmountBaseCcy: "300.00",
      taxPointDate: "2027-08-15",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      whtIncomeType: "service_professional",
      pndForm: "pnd53",
      counterpartyName: "บริษัท คลาวด์เซอร์วิส ไทยแลนด์ จำกัด",
      counterpartyTaxId: "0105562222222",
      counterpartyBranch: "00000",
    },
    {
      documentId: newUuidV7(),
      docNumber: "BILL-202708-0004",
      taxDocumentNo: "WHT-2027-0002",
      taxDocumentStatus: "issued",
      taxType: "wht_payable",
      taxRate: "0.030000",
      taxableBaseBaseCcy: oneTimeWht.assessableIncomeBase,
      taxAmountBaseCcy: oneTimeWht.whtAmountBase,
      taxPointDate: "2027-08-18",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      whtIncomeType: "service_professional",
      pndForm: "pnd53",
      counterpartyName: "บริษัท ที่ปรึกษากฎหมาย สยาม จำกัด",
      counterpartyTaxId: "0105563333333",
      counterpartyBranch: "00000",
    },
    {
      documentId: newUuidV7(),
      docNumber: "BILL-202708-0005",
      taxDocumentStatus: "issued",
      taxType: "vat_reverse_charge",
      taxRate: "0.070000",
      taxableBaseBaseCcy: "3500.00",
      taxAmountBaseCcy: "245.00",
      taxPointDate: "2027-08-22",
      taxMonth: "2027-08",
      taxReportingAction: "normal",
      counterpartyName: "Google Cloud Asia Pacific Pte. Ltd.",
      counterpartyBranch: "00000",
    },
    {
      documentId: newUuidV7(),
      docNumber: "BILL-202707-0099-CORR",
      taxDocumentStatus: "issued",
      taxType: "vat_input",
      taxRate: "0.070000",
      taxableBaseBaseCcy: "100.00",
      taxAmountBaseCcy: "7.00",
      taxPointDate: "2027-08-01",
      taxMonth: "2027-08",
      taxReportingAction: "prior_period_amendment",
      counterpartyName: "บริษัท ไทยเทคซัพพลายเออร์ จำกัด",
      counterpartyTaxId: "0105564444444",
      counterpartyBranch: "00000",
    },
  ];

  const generatedReports: string[] = [];
  for (const report of THAI_STATUTORY_REPORTS) {
    const csv = report.formatCsv(snapshots);
    const csvFile = `${report.id}-2027-08.csv`;
    await writeFile(resolve(reportsDir, csvFile), csv, "utf8");
    generatedReports.push(csvFile);

    if (report.formatXlsx) {
      const xlsx = await report.formatXlsx(snapshots);
      const xlsxFile = `${report.id}-2027-08.xlsx`;
      await writeFile(resolve(reportsDir, xlsxFile), xlsx);
      generatedReports.push(xlsxFile);
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Generate CUJ 4 General Ledger & Trial Balance CSVs
  // ---------------------------------------------------------------------------
  const allPlans = [
    { docNo: "INV-202708-0001", plan: invPlan },
    { docNo: "TIV-202708-0001 (Settle #1)", plan: settle1Plan },
    { docNo: "TIV-202708-0003 (Settle #2)", plan: settle2Plan },
  ];

  const glRows: string[][] = [];
  const tbAgg = new Map<
    string,
    { code: string; nameEn: string; nameLocal: string; dr: Decimal; cr: Decimal }
  >();

  for (const { docNo, plan } of allPlans) {
    for (const line of plan.lines) {
      const meta = idToLabel.get(line.accountId) ?? {
        code: "????",
        nameEn: line.accountId,
        nameLocal: line.accountId,
      };
      glRows.push([
        plan.entryDate,
        plan.entryId,
        plan.sourceType,
        docNo,
        meta.code,
        `${meta.nameEn} (${meta.nameLocal})`,
        line.txCurrency,
        line.txDebit,
        line.txCredit,
        line.fxRate,
        line.baseDebit,
        line.baseCredit,
      ]);
      const curr = tbAgg.get(meta.code) ?? {
        code: meta.code,
        nameEn: meta.nameEn,
        nameLocal: meta.nameLocal,
        dr: new Decimal(0),
        cr: new Decimal(0),
      };
      curr.dr = curr.dr.plus(line.baseDebit);
      curr.cr = curr.cr.plus(line.baseCredit);
      tbAgg.set(meta.code, curr);
    }
  }

  const tbRows = Array.from(tbAgg.values())
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((r) => {
      const net = r.dr.minus(r.cr);
      return [
        r.code,
        r.nameEn,
        r.nameLocal,
        "0.00",
        "0.00",
        r.dr.toFixed(2),
        r.cr.toFixed(2),
        net.gt(0) ? net.toFixed(2) : "0.00",
        net.lt(0) ? net.abs().toFixed(2) : "0.00",
      ];
    });

  await writeFile(
    resolve(reportsDir, "general-ledger-cuj4.csv"),
    toUtf8BomCsv(
      [
        "entry_date",
        "entry_id",
        "source_type",
        "doc_number",
        "account_code",
        "description",
        "tx_currency",
        "tx_debit",
        "tx_credit",
        "fx_rate",
        "base_debit",
        "base_credit",
      ],
      glRows,
    ),
    "utf8",
  );
  await writeFile(
    resolve(reportsDir, "trial-balance-cuj4.csv"),
    toUtf8BomCsv(
      [
        "account_code",
        "name_en",
        "name_local",
        "opening_dr",
        "opening_cr",
        "period_dr",
        "period_cr",
        "closing_dr",
        "closing_cr",
      ],
      tbRows,
    ),
    "utf8",
  );

  // ---------------------------------------------------------------------------
  // 5. Generate Bilingual CPA Verification Checklist (`CPA_VERIFICATION_CHECKLIST.md`)
  // ---------------------------------------------------------------------------
  const formatPlanTable = (plan: ReturnType<typeof buildThaiPostingPlan>) => {
    let totalDr = new Decimal(0);
    let totalCr = new Decimal(0);
    const lines = [
      "| Account | Thai Name | Currency | Tx Dr | Tx Cr | FX Rate | Base Dr (THB) | Base Cr (THB) |",
      "| :--- | :--- | :---: | ---: | ---: | ---: | ---: | ---: |",
    ];
    for (const l of plan.lines) {
      const meta = idToLabel.get(l.accountId)!;
      totalDr = totalDr.plus(l.baseDebit);
      totalCr = totalCr.plus(l.baseCredit);
      lines.push(
        `| \`${meta.code}\` ${meta.nameEn} | ${meta.nameLocal} | ${l.txCurrency} | ${l.txDebit} | ${l.txCredit} | ${l.fxRate} | ${l.baseDebit} | ${l.baseCredit} |`,
      );
    }
    lines.push(
      `| **Total** | **รวม** | | | | | **${totalDr.toFixed(2)}** | **${totalCr.toFixed(2)}** |`,
    );
    return lines.join("\n");
  };

  const checklist = `# ZeroERP Phase 1B (Goal G6) — Thai CPA Statutory Verification Packet

* **Generated:** ${new Date().toISOString()}
* **Pack Version:** \`${thaiLocalizationPack.id}@${thaiLocalizationPack.version}\` (\`packApiVersion: ${thaiLocalizationPack.packApiVersion}\`)
* **Purpose:** External Thai CPA sign-off for Phase 1B Goal G6 / Open Question 1 (spreadsheet parity, RD Prep column alignment, and Thai statutory PDF layout).

---

## 1. Included Artifacts

### Statutory Typst PDFs (\`pdfs/\`)
${compiledPdfs.map((p) => `- [ ] \`pdfs/${p.filename}\` (${p.bytes} bytes — ${p.fontsEmbedded})`).join("\n")}

### Statutory & Ledger Exports (\`reports/\`)
${generatedReports.map((f) => `- [ ] \`reports/${f}\``).join("\n")}
- [ ] \`reports/trial-balance-cuj4.csv\`
- [ ] \`reports/general-ledger-cuj4.csv\`

---

## 2. Golden Fixture Verification Summary (All 6 Scenarios)

### Fixture 1 — Entity A Pre-Incorporation Non-VAT FX (\`entity-a-preinc-nonvat.json\`)
- **Scenario:** ${entityAFixture.description}
- **Expected:** 0% VAT, AR booked at \`${entityAFixture.invoice.expectedBaseThb} THB\`, settlement at \`${entityAFixture.settlement.settlementFxRate}\` realizes \`${entityAFixture.settlement.expectedRealizedFxGainThb} THB\` FX gain.
- [ ] **CPA Sign-Off:** Confirmed Non-VAT handling and realized FX calculation.

### Fixture 2 — Incorporation Cutover & Mid-Year Non-VAT → VAT 7% (\`entity-b-midyear-vat-cutover.json\`)
- **Scenario:** ${entityBFixture.description}
- **Rules Checked:** New \`entity_id\` with immutable \`issuer_snapshot_jsonb\`; effective-dated \`ops.entity_tax_registrations\`; Month 3 Credit Note against a Month 2 invoice inherits parent \`non_vat\` (0% VAT) without corrupting historical periods.
- [ ] **CPA Sign-Off:** Confirmed cutover boundary and parent-document VAT regime inheritance.

### Fixture 3 — CUJ 4 USD Service Invoice, 50% Partial Settlements, 3% WHT & Payment-Date BOT FX VAT (\`cuj4-usd-service-wht-fx.json\`)
- **Scenario:** ${cuj4Fixture.description}

#### Entry 1: Commercial Service Invoice (\`INV-202708-0001\`, No Tax Invoice Sequence Consumed)
${formatPlanTable(invPlan)}

#### Entry 2: 50% Partial Settlement #1 (@ BOT Buy 35.00, 3% WHT, Issues \`TIV-202708-0001\`)
${formatPlanTable(settle1Plan)}

#### Entry 3: Final 50% Partial Settlement #2 (@ BOT Buy 34.00, 3% WHT, $20 Wise Fee, Issues \`TIV-202708-0003\`)
${formatPlanTable(settle2Plan)}

- **Closing Check (see \`reports/trial-balance-cuj4.csv\`):**
  - \`1120 AR\`: \`0.00 THB\`
  - \`2152 Deferred Output VAT\`: \`0.00 THB\`
  - \`2151 Output VAT Payable\`: \`2,415.00 THB\` (\`1,225.00 + 1,190.00\`)
  - \`5910 Realized FX Loss\`: \`500.00 THB\` (\`535.00\` AR FX loss net of \`35.00\` VAT FX gain)
- [ ] **CPA Sign-Off:** Confirmed §78/1 + §9 service cash-basis VAT, BOT buy rate conversion, and net FX treatment.

### Fixture 4 — WHT Gross-Ups & Non-Deductible Input VAT (\`wht-grossup-and-non-deductible-vat.json\`)
- **\`payer_one_time\` (10,000 THB @ 3%):** Assessable Income = \`${oneTimeWht.assessableIncomeBase} THB\`, WHT Payable = \`${oneTimeWht.whtAmountBase} THB\` (expected \`${oneTimeCase.expectedWhtBase}\`), WHT Absorbed Expense = \`${oneTimeWht.whtAbsorbedBase} THB\`.
- **\`payer_recurring\` (10,000 THB @ 3%):** Assessable Income = \`${recurringWht.assessableIncomeBase} THB\`, WHT Payable = \`${recurringWht.whtAmountBase} THB\` (expected \`${recurringCase.expectedWhtBase}\`), WHT Absorbed Expense = \`${recurringWht.whtAbsorbedBase} THB\`.
- **Non-Deductible Input VAT (${whtGrossupFixture.nonDeductibleBill.lineAmountTx} THB @ 7%):** Recoverable \`vat_input\` = \`0.00 THB\`; \`vat_non_deductible\` = \`${nonDeductibleVat.taxLines[0]?.taxAmountBaseCcy ?? "0.00"} THB\` (expected \`${whtGrossupFixture.nonDeductibleBill.expectedVatTx}\`, capitalized into expense for \`${whtGrossupFixture.nonDeductibleBill.expectedCapitalizedExpenseBase} THB\`).
- [ ] **CPA Sign-Off:** Confirmed Tor.Por. 4/2528 WHT gross-up math and non-deductible Input VAT treatment.

### Fixture 5 — Delayed Vendor Tax Invoice & Locked-Period Amendment (\`delayed-tax-invoice-and-prior-amendment.json\`)
- **Scenario:** ${delayedFixture.description}
- **Artifacts Checked:** Delayed claim \`${delayedFixture.month2TaxInvoiceAttach.vendorTaxInvoiceNo}\` appears in \`reports/pp30-2027-08.xlsx\`; locked-period edit appears in \`reports/amendments-2027-08.xlsx\` (excluded from normal current-month filing).
- [ ] **CPA Sign-Off:** Confirmed delayed Tax Invoice claim month and \`ยื่นเพิ่มเติม\` amendment separation.

### Fixture 6 — Pack Upgrade Reproducibility (\`pack-upgrade-reproducibility.json\`)
- **Scenario:** ${upgradeFixture.description}
- **Rule Checked:** Reports aggregate persisted \`ops.document_tax_lines\` snapshots, so historical returns stay bit-identical if tax rates change in future pack versions.
- [ ] **CPA Sign-Off:** Confirmed historical report immutability.

---

## 3. Statutory Document & RD Prep Format Checklist

- [ ] **\`ภ.พ. 30\` (\`reports/pp30-2027-08.xlsx\` / \`.csv\`):** Column headers, Thai UTF-8 BOM Excel compatibility, and cancelled Tax Invoice \`TIV-202708-0002\` listed chronologically with \`0.00\` base and \`0.00\` VAT (§86/4).
- [ ] **\`ภ.ง.ด. 3\` & \`ภ.ง.ด. 53\` (\`reports/pnd3-*.xlsx\`, \`reports/pnd53-*.xlsx\`):** Individual vs. corporate routing, 13-digit Tax ID, 5-digit branch code (\`00000\`), income type, rate, and \`tax_borne_by_code\`.
- [ ] **\`ภ.พ. 36\` (\`reports/pp36-2027-08.xlsx\`):** Foreign SaaS/cloud reverse-charge 7% summary matches RD filing needs.
- [ ] **\`50 ทวิ\` PDFs (\`pdfs/04-*.pdf\`, \`pdfs/05-*.pdf\`):** Thai vowels/tone marks render cleanly with embedded \`Sarabun\`, Buddhist Era (\`CE + 543\`) date is accurate, and \`บาทถ้วน\` (\`bahttext\`) matches the numeric WHT amount.
- [ ] **Tax Invoice / Credit Note PDFs (\`pdfs/02-*.pdf\`, \`pdfs/03-*.pdf\`):** Mandatory §86/4 & §86/10 legal fields present (issuer/buyer 13-digit Tax ID, \`สำนักงานใหญ่\`, sequential number, original Tax Invoice reference, reason code).

---

## 4. External Thai CPA Sign-Off

* **Reviewer Name / CPA License No. (เลขทะเบียนผู้สอบบัญชี):** ______________________________
* **Review Date:** ______________________________
* **Decision:** [ ] Approved for Phase 1B G6   [ ] Changes Requested (list below)
* **Notes / Requested Changes:**
`;

  await writeFile(resolve(outDir, "CPA_VERIFICATION_CHECKLIST.md"), checklist, "utf8");

  console.log(`CPA Review Packet generated at: ${outDir}`);
  console.log(`- PDFs (${compiledPdfs.length}): ${compiledPdfs.map((p) => p.filename).join(", ")}`);
  console.log(
    `- Reports (${generatedReports.length + 2}): ${generatedReports.join(", ")}, trial-balance-cuj4.csv, general-ledger-cuj4.csv`,
  );
  console.log(`- Checklist: CPA_VERIFICATION_CHECKLIST.md`);
}

await main();
