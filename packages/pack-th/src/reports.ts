import {
  buildCsv,
  buildXlsx,
  csvCell,
  mapAmendmentRows,
  type PersistedTaxLineSnapshot,
  type StatutoryFilingMeta,
  type StatutoryReportDefinition,
  type StatutoryTextExport,
} from "@zeroerp/contracts/server";
import Decimal from "decimal.js";

export { csvCell };

function sanitizePipeCell(val: string | number | undefined | null): string {
  return String(val ?? "")
    .replace(/[|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveIso2CountryCode(
  raw: string | undefined,
  seq: string,
  docNumber: string,
  warnings: string[],
): string {
  const countryRaw = (raw ?? "").trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(countryRaw)) return countryRaw;
  warnings.push(
    `Row ${seq} (${docNumber}): missing or invalid 2-letter ISO country code; defaulted to 'XX'.`,
  );
  return "XX";
}

function toBuddhistEraDate(isoDate: string): string {
  const [yStr, mStr, dStr] = isoDate.split("-");
  const y = Number.parseInt(yStr ?? "", 10);
  if (!Number.isFinite(y) || !mStr || !dStr) return isoDate;
  return `${dStr.padStart(2, "0")}/${mStr.padStart(2, "0")}/${y + 543}`;
}

function toBuddhistEraMonth(taxMonth: string): string {
  const [yStr, mStr] = taxMonth.split("-");
  const y = Number.parseInt(yStr ?? "", 10);
  if (!Number.isFinite(y) || !mStr) return taxMonth;
  return `${mStr.padStart(2, "0")}/${y + 543}`;
}

const SECTION_70_INCOME_CODE_MAP: Readonly<Record<string, string>> = {
  foreign_service_pnd54: "40(2)",
  commission: "40(2)",
  royalty: "40(3)",
  interest: "40(4)",
  dividend: "40(4)",
  rent: "40(5)",
  professional: "40(6)",
  service_professional: "40(6)",
};

/**
 * Shared RD Prep skeleton for the Thai statutory forms (PND54/PP36): the
 * preamble and return block are byte-identical; only the row mappings and
 * the tax-ID warning tail differ. Warning strings are user-facing filing
 * guidance — do not reword.
 */
function rdPrepPreamble(
  rows: readonly PersistedTaxLineSnapshot[],
  meta: StatutoryFilingMeta | undefined,
  taxIdWarningTail: string,
): { warnings: string[]; payerTaxId: string; fallbackPeriod: string } {
  const warnings: string[] = [];
  const rawTaxId = (meta?.payerTaxId ?? "").replace(/\D/g, "");
  if (rows.length > 0 && rawTaxId.length !== 13) {
    warnings.push(
      `Payer Tax ID '${meta?.payerTaxId ?? ""}' is missing or not 13 digits; verify entity tax_id ${taxIdWarningTail}`,
    );
  }
  return {
    warnings,
    payerTaxId: sanitizePipeCell(rawTaxId || meta?.payerTaxId || ""),
    fallbackPeriod: meta?.taxMonth ? toBuddhistEraMonth(meta.taxMonth) : "",
  };
}

function rdPrepTextExport(lines: string[], warnings: string[]): StatutoryTextExport {
  return {
    content: lines.length > 0 ? `${lines.join("\r\n")}\r\n` : "",
    filenameSuffix: "rd-prep.txt",
    warnings,
  };
}

function formatPnd54RdPrepText(
  rows: readonly PersistedTaxLineSnapshot[],
  meta?: StatutoryFilingMeta,
): StatutoryTextExport {
  const pnd54Rows = rows.filter((r) => r.taxType === "wht_payable" && r.pndForm === "pnd54");
  const { warnings, payerTaxId, fallbackPeriod } = rdPrepPreamble(
    pnd54Rows,
    meta,
    "before uploading to RD Prep.",
  );

  const lines = pnd54Rows.map((r, idx) => {
    const seq = String(idx + 1);
    const filingPeriodBe = r.taxMonth ? toBuddhistEraMonth(r.taxMonth) : fallbackPeriod;
    const paymentDateBe = toBuddhistEraDate(r.taxPointDate);
    const recipientName = sanitizePipeCell(r.counterpartyName);

    const countryIso2 = resolveIso2CountryCode(r.counterpartyCountry, seq, r.docNumber, warnings);

    const mappedCode = r.whtIncomeType ? SECTION_70_INCOME_CODE_MAP[r.whtIncomeType] : undefined;
    const section70Code = mappedCode ?? "40(2)";
    if (!mappedCode) {
      warnings.push(
        `Row ${seq} (${r.docNumber}): unmapped whtIncomeType '${r.whtIncomeType ?? ""}'; defaulted to '40(2)'.`,
      );
    }

    const ratePct = new Decimal(r.taxRate)
      .mul(100)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2);
    const borneBy = mapTaxBorneByCode(r.taxBorneBy);
    const assessableThb = new Decimal(r.taxableBaseBaseCcy)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2);
    const whtThb = new Decimal(r.taxAmountBaseCcy)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2);

    return [
      seq,
      payerTaxId,
      filingPeriodBe,
      paymentDateBe,
      recipientName,
      countryIso2,
      section70Code,
      ratePct,
      borneBy,
      assessableThb,
      whtThb,
    ].join("|");
  });

  return rdPrepTextExport(lines, warnings);
}

function formatPp36RdPrepText(
  rows: readonly PersistedTaxLineSnapshot[],
  meta?: StatutoryFilingMeta,
): StatutoryTextExport {
  const pp36Rows = rows.filter((r) => r.taxType === "vat_reverse_charge");
  const { warnings, payerTaxId, fallbackPeriod } = rdPrepPreamble(
    pp36Rows,
    meta,
    "before filing PP36.",
  );

  const lines = pp36Rows.map((r, idx) => {
    const seq = String(idx + 1);
    const filingPeriodBe = r.taxMonth ? toBuddhistEraMonth(r.taxMonth) : fallbackPeriod;
    const paymentDateBe = toBuddhistEraDate(r.taxPointDate);
    const docNumber = sanitizePipeCell(r.docNumber);
    const vendorName = sanitizePipeCell(r.counterpartyName);

    const countryIso2 = resolveIso2CountryCode(r.counterpartyCountry, seq, r.docNumber, warnings);

    const currency = sanitizePipeCell(r.currency ?? "THB");
    const txAmt = new Decimal(r.taxableBaseTx ?? r.taxableBaseBaseCcy)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2);
    if (!r.fxRate) {
      warnings.push(`Row ${seq} (${r.docNumber}): missing fxRate; defaulted to '1.0000'.`);
    }
    const fxRate = new Decimal(r.fxRate ?? "1")
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      .toFixed(4);
    const vatThb = new Decimal(r.taxAmountBaseCcy)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2);

    return [
      seq,
      payerTaxId,
      filingPeriodBe,
      paymentDateBe,
      docNumber,
      vendorName,
      countryIso2,
      currency,
      txAmt,
      fxRate,
      vatThb,
    ].join("|");
  });

  return rdPrepTextExport(lines, warnings);
}

const PP30_HEADERS = [
  "seq",
  "tax_date",
  "tax_invoice_no",
  "status",
  "counterparty_name",
  "counterparty_tax_id",
  "counterparty_branch",
  "taxable_base_thb",
  "vat_amount_thb",
  "notes",
] as const;

function mapPp30Rows(rows: readonly PersistedTaxLineSnapshot[]): string[][] {
  return rows
    .filter((r) => r.taxType === "vat_output" || r.taxType === "vat_input")
    .map((r, idx) => {
      const isCancelled = r.taxDocumentStatus === "cancelled";
      return [
        String(idx + 1),
        r.taxPointDate,
        r.taxDocumentNo ?? r.docNumber,
        isCancelled ? "CANCELLED" : "ISSUED",
        r.counterpartyName,
        r.counterpartyTaxId ?? "",
        r.counterpartyBranch ?? "00000",
        // Thai Revenue Code §86/4: cancelled Tax Invoices MUST appear in chronological sequence with 0.00 amounts.
        isCancelled ? "0.00" : r.taxableBaseBaseCcy,
        isCancelled ? "0.00" : r.taxAmountBaseCcy,
        r.taxReportingAction === "prior_period_amendment" ? "AMENDMENT" : "",
      ];
    });
}

const PND_HEADERS = [
  "seq",
  "payment_date",
  "wht_cert_no",
  "counterparty_tax_id",
  "counterparty_branch",
  "counterparty_name",
  "income_type",
  "wht_rate_pct",
  "paid_base_thb",
  "wht_amount_thb",
  "tax_borne_by_code",
] as const;

function mapTaxBorneByCode(taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring"): string {
  if (taxBorneBy === "payer_recurring") return "2";
  if (taxBorneBy === "payer_one_time") return "3";
  return "1";
}

function mapPndRows(
  rows: readonly PersistedTaxLineSnapshot[],
  form: "pnd3" | "pnd53" | "pnd54",
): string[][] {
  return rows
    .filter((r) => r.taxType === "wht_payable" && r.pndForm === form)
    .map((r, idx) => [
      String(idx + 1),
      r.taxPointDate,
      r.taxDocumentNo ?? r.docNumber,
      r.counterpartyTaxId ?? "",
      r.counterpartyBranch ?? "00000",
      r.counterpartyName,
      r.whtIncomeType ?? "service_professional",
      new Decimal(r.taxRate).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      r.taxableBaseBaseCcy,
      r.taxAmountBaseCcy,
      mapTaxBorneByCode(r.taxBorneBy),
    ]);
}

const PP36_HEADERS = [
  "seq",
  "payment_date",
  "document_no",
  "vendor_name",
  "country_code",
  "currency",
  "tx_amount",
  "fx_rate",
  "base_thb",
  "reverse_charge_vat_thb",
] as const;

function mapPp36Rows(rows: readonly PersistedTaxLineSnapshot[]): string[][] {
  return rows
    .filter((r) => r.taxType === "vat_reverse_charge")
    .map((r, idx) => [
      String(idx + 1),
      r.taxPointDate,
      r.docNumber,
      r.counterpartyName,
      r.counterpartyCountry ?? "FOREIGN",
      r.currency ?? "THB",
      r.taxableBaseTx ?? r.taxableBaseBaseCcy,
      r.fxRate ?? "1.0000",
      r.taxableBaseBaseCcy,
      r.taxAmountBaseCcy,
    ]);
}

const AMENDMENT_HEADERS = [
  "seq",
  "tax_month",
  "tax_point_date",
  "doc_number",
  "tax_type",
  "counterparty_name",
  "taxable_base_thb",
  "tax_amount_thb",
] as const;

export const THAI_STATUTORY_REPORTS: readonly StatutoryReportDefinition[] = [
  {
    id: "pp30",
    titleEn: "PP30 Sales & Purchase VAT Report",
    titleLocal: "รายงานภาษีขาย / ภาษีซื้อ (ภ.พ. 30)",
    formatCsv: (rows) => buildCsv(PP30_HEADERS, mapPp30Rows(rows)),
    formatXlsx: (rows) => buildXlsx("PP30", PP30_HEADERS, mapPp30Rows(rows)),
  },
  {
    id: "pnd3",
    titleEn: "PND 3 Individual WHT Filing",
    titleLocal: "แบบแสดงรายการภาษีหัก ณ ที่จ่าย บุคคลธรรมดา (ภ.ง.ด. 3)",
    formatCsv: (rows) => buildCsv(PND_HEADERS, mapPndRows(rows, "pnd3")),
    formatXlsx: (rows) => buildXlsx("PND3", PND_HEADERS, mapPndRows(rows, "pnd3")),
  },
  {
    id: "pnd53",
    titleEn: "PND 53 Corporate WHT Filing",
    titleLocal: "แบบแสดงรายการภาษีหัก ณ ที่จ่าย นิติบุคคล (ภ.ง.ด. 53)",
    formatCsv: (rows) => buildCsv(PND_HEADERS, mapPndRows(rows, "pnd53")),
    formatXlsx: (rows) => buildXlsx("PND53", PND_HEADERS, mapPndRows(rows, "pnd53")),
  },
  {
    id: "pnd54",
    titleEn: "PND 54 Foreign Corporate WHT Filing",
    titleLocal: "แบบแสดงรายการภาษีหัก ณ ที่จ่าย บริษัทต่างประเทศ (ภ.ง.ด. 54)",
    formatCsv: (rows) => buildCsv(PND_HEADERS, mapPndRows(rows, "pnd54")),
    formatXlsx: (rows) => buildXlsx("PND54", PND_HEADERS, mapPndRows(rows, "pnd54")),
    formatText: (rows, meta) => formatPnd54RdPrepText(rows, meta),
  },
  {
    id: "pp36",
    titleEn: "PP36 Reverse-Charge Foreign Services VAT Summary",
    titleLocal: "สรุปภาษีมูลค่าเพิ่มบริการต่างประเทศ (ภ.พ. 36)",
    formatCsv: (rows) => buildCsv(PP36_HEADERS, mapPp36Rows(rows)),
    formatXlsx: (rows) => buildXlsx("PP36", PP36_HEADERS, mapPp36Rows(rows)),
    formatText: (rows, meta) => formatPp36RdPrepText(rows, meta),
  },
  {
    id: "amendments",
    titleEn: "Prior-Period Tax Amendment Diff",
    titleLocal: "รายงานปรับปรุงภาษีย้อนหลัง",
    formatCsv: (rows) => buildCsv(AMENDMENT_HEADERS, mapAmendmentRows(rows)),
    formatXlsx: (rows) => buildXlsx("Amendments", AMENDMENT_HEADERS, mapAmendmentRows(rows)),
  },
];
