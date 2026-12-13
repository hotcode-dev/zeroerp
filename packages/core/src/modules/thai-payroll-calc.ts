import type { DecimalString, FiscalDate } from "@zeroerp/contracts";
import Decimal from "decimal.js";

export interface PitBracket {
  /** Upper bound of this bracket in THB (`null` = unbounded top bracket). */
  readonly upTo: DecimalString | null;
  /** Marginal tax rate as decimal string (e.g. `"0.05"` for 5%). */
  readonly rate: DecimalString;
}

export interface ThaiPayrollTaxTable {
  readonly taxYear: number;
  readonly ssoFloor: DecimalString;
  readonly ssoCeiling: DecimalString;
  readonly ssoRate: DecimalString;
  readonly ssoAnnualAllowanceCap: DecimalString;
  readonly maxExpenseDeduction: DecimalString;
  readonly personalAllowance: DecimalString;
  readonly spouseAllowanceCap: DecimalString;
  readonly childAllowancePerChild: DecimalString;
  readonly parentAllowanceCap: DecimalString;
  readonly lifeInsuranceCap: DecimalString;
  readonly pvdAnnualAllowanceCap: DecimalString;
  readonly pvdGrossRatioCap: DecimalString;
  readonly pitBrackets: readonly PitBracket[];
}

const THAI_2026_PIT_BRACKETS: readonly PitBracket[] = [
  { upTo: "150000.00", rate: "0.00" },
  { upTo: "300000.00", rate: "0.05" },
  { upTo: "500000.00", rate: "0.10" },
  { upTo: "750000.00", rate: "0.15" },
  { upTo: "1000000.00", rate: "0.20" },
  { upTo: "2000000.00", rate: "0.25" },
  { upTo: "5000000.00", rate: "0.30" },
  { upTo: null, rate: "0.35" },
];

export const THAI_PAYROLL_TAX_TABLES: Readonly<Record<number, ThaiPayrollTaxTable>> = {
  2025: {
    taxYear: 2025,
    ssoFloor: "1650.00",
    ssoCeiling: "15000.00",
    ssoRate: "0.05",
    ssoAnnualAllowanceCap: "9000.00",
    maxExpenseDeduction: "100000.00",
    personalAllowance: "60000.00",
    spouseAllowanceCap: "60000.00",
    childAllowancePerChild: "30000.00",
    parentAllowanceCap: "120000.00",
    lifeInsuranceCap: "100000.00",
    pvdAnnualAllowanceCap: "500000.00",
    pvdGrossRatioCap: "0.15",
    pitBrackets: THAI_2026_PIT_BRACKETS,
  },
  2026: {
    taxYear: 2026,
    ssoFloor: "1650.00",
    ssoCeiling: "15000.00",
    ssoRate: "0.05",
    ssoAnnualAllowanceCap: "9000.00",
    maxExpenseDeduction: "100000.00",
    personalAllowance: "60000.00",
    spouseAllowanceCap: "60000.00",
    childAllowancePerChild: "30000.00",
    parentAllowanceCap: "120000.00",
    lifeInsuranceCap: "100000.00",
    pvdAnnualAllowanceCap: "500000.00",
    pvdGrossRatioCap: "0.15",
    pitBrackets: THAI_2026_PIT_BRACKETS,
  },
};

export function getThaiPayrollTaxTable(taxYear: number): ThaiPayrollTaxTable {
  const exact = THAI_PAYROLL_TAX_TABLES[taxYear];
  if (exact) return exact;
  const available = Object.keys(THAI_PAYROLL_TAX_TABLES)
    .map(Number)
    .sort((a, b) => b - a);
  const fallbackYear = available.find((y) => y <= taxYear) ?? 2026;
  return THAI_PAYROLL_TAX_TABLES[fallbackYear] ?? THAI_PAYROLL_TAX_TABLES[2026]!;
}

export class PayrollCalculationError extends Error {
  constructor(
    readonly code: "NEGATIVE_NET_PAY" | "INVALID_AMOUNT",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "PayrollCalculationError";
  }
}

export interface AnnualAllowancesInput {
  readonly spouse?: DecimalString;
  readonly children?: DecimalString;
  readonly parents?: DecimalString;
  readonly lifeInsurance?: DecimalString;
  readonly other?: DecimalString;
}

export interface PayrollLineCalcInput {
  readonly countryCode: string;
  readonly taxYear?: number;
  readonly baseSalaryMonthly: DecimalString;
  readonly allowances?: DecimalString;
  readonly overtime?: DecimalString;
  readonly bonus?: DecimalString;
  readonly ssoEnrolled: boolean;
  readonly ssoSection: "33" | "none";
  readonly pvdEmployeeRate: DecimalString;
  readonly pvdEmployerRate: DecimalString;
  readonly annualAllowances?: AnnualAllowancesInput;
}

export interface PayrollLineCalcResult {
  readonly baseSalary: DecimalString;
  readonly allowances: DecimalString;
  readonly overtime: DecimalString;
  readonly bonus: DecimalString;
  readonly grossPay: DecimalString;
  readonly assessableWage: DecimalString;
  readonly ssoEmployee: DecimalString;
  readonly ssoEmployer: DecimalString;
  readonly pvdEmployee: DecimalString;
  readonly pvdEmployer: DecimalString;
  readonly pnd1Wht: DecimalString;
  readonly netPay: DecimalString;
}

function d(val: DecimalString | number | undefined): Decimal {
  return new Decimal(val ?? "0");
}

function clampDecimal(val: Decimal, minVal: Decimal, maxVal: Decimal): Decimal {
  if (val.lt(minVal)) return minVal;
  if (val.gt(maxVal)) return maxVal;
  return val;
}

function round2(val: Decimal): Decimal {
  return val.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/**
 * Applies Thai progressive personal income tax (PIT) brackets to annual net taxable income.
 * Returns exact Decimal (caller rounds to 2 decimal places after monthly division).
 */
export function applyProgressivePitBrackets(
  netTaxableAnnual: Decimal,
  brackets: readonly PitBracket[],
): Decimal {
  if (netTaxableAnnual.lte(0)) return new Decimal(0);
  let prevBound = new Decimal(0);
  let totalTax = new Decimal(0);

  for (const bracket of brackets) {
    const rate = new Decimal(bracket.rate);
    if (bracket.upTo === null) {
      if (netTaxableAnnual.gt(prevBound)) {
        totalTax = totalTax.plus(netTaxableAnnual.minus(prevBound).mul(rate));
      }
      break;
    }
    const upper = new Decimal(bracket.upTo);
    if (netTaxableAnnual.lte(prevBound)) break;
    const slice = Decimal.min(netTaxableAnnual, upper).minus(prevBound);
    if (slice.gt(0)) {
      totalTax = totalTax.plus(slice.mul(rate));
    }
    prevBound = upper;
  }

  return totalTax;
}

/**
 * Pure `Decimal.js` monthly payroll calculator supporting:
 * - Thai SSF (Social Security Fund Section 33) floor/ceiling & nearest-baht rounding
 * - Provident Fund (PVD) employee & employer contributions with annual PIT caps
 * - Thai PND.1 (Section 40(1)) annualized progressive PIT + marginal bonus delta
 * - Non-Thai gross-to-net fallback (zero Thai statutory deductions)
 */
export function calculatePayrollLine(input: PayrollLineCalcInput): PayrollLineCalcResult {
  const baseSalary = round2(d(input.baseSalaryMonthly));
  const allowances = round2(d(input.allowances));
  const overtime = round2(d(input.overtime));
  const bonus = round2(d(input.bonus));

  if (baseSalary.lt(0) || allowances.lt(0) || overtime.lt(0) || bonus.lt(0)) {
    throw new PayrollCalculationError(
      "INVALID_AMOUNT",
      "Salary, allowances, overtime, and bonus must be non-negative.",
    );
  }

  const grossPay = round2(baseSalary.plus(allowances).plus(overtime).plus(bonus));
  const pvdEmployeeRate = d(input.pvdEmployeeRate);
  const pvdEmployerRate = d(input.pvdEmployerRate);
  const pvdEmployee = round2(baseSalary.mul(pvdEmployeeRate));
  const pvdEmployer = round2(baseSalary.mul(pvdEmployerRate));

  // Non-Thai entities: gross-to-net with zero Thai statutory deductions
  if (input.countryCode.toUpperCase() !== "TH") {
    const netPay = round2(grossPay.minus(pvdEmployee));
    if (netPay.lt(0)) {
      throw new PayrollCalculationError(
        "NEGATIVE_NET_PAY",
        `Computed net pay (${netPay.toFixed(2)}) is negative.`,
        { grossPay: grossPay.toFixed(2), netPay: netPay.toFixed(2) },
      );
    }
    return {
      baseSalary: baseSalary.toFixed(2),
      allowances: allowances.toFixed(2),
      overtime: overtime.toFixed(2),
      bonus: bonus.toFixed(2),
      grossPay: grossPay.toFixed(2),
      assessableWage: "0.00",
      ssoEmployee: "0.00",
      ssoEmployer: "0.00",
      pvdEmployee: pvdEmployee.toFixed(2),
      pvdEmployer: pvdEmployer.toFixed(2),
      pnd1Wht: "0.00",
      netPay: netPay.toFixed(2),
    };
  }

  const table = getThaiPayrollTaxTable(input.taxYear ?? 2026);

  // 1. Thai SSF (Section 33)
  let assessableWage = new Decimal(0);
  let ssoEmployee = new Decimal(0);
  let ssoEmployer = new Decimal(0);

  if (input.ssoEnrolled && input.ssoSection === "33" && grossPay.gt(0)) {
    assessableWage = round2(clampDecimal(grossPay, d(table.ssoFloor), d(table.ssoCeiling)));
    ssoEmployee = assessableWage.mul(d(table.ssoRate)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    ssoEmployer = ssoEmployee;
  }

  // 2. Thai PND.1 (Section 40(1) Annualized Method + Marginal Bonus Delta)
  const monthlyRegularTaxable = baseSalary.plus(allowances).plus(overtime);
  const annualRegularGross = monthlyRegularTaxable.mul(12);

  const annualSsfAllowance = Decimal.min(ssoEmployee.mul(12), d(table.ssoAnnualAllowanceCap));
  const cappedAnnualPvd = Decimal.min(
    pvdEmployee.mul(12),
    d(table.pvdAnnualAllowanceCap),
    annualRegularGross.mul(d(table.pvdGrossRatioCap)),
  );

  const cfg = input.annualAllowances ?? {};
  const spouseAllowance = Decimal.min(Decimal.max(d(cfg.spouse), 0), d(table.spouseAllowanceCap));
  const childrenAllowance = Decimal.max(d(cfg.children), 0);
  const parentsAllowance = Decimal.min(Decimal.max(d(cfg.parents), 0), d(table.parentAllowanceCap));
  const lifeInsuranceAllowance = Decimal.min(
    Decimal.max(d(cfg.lifeInsurance), 0),
    d(table.lifeInsuranceCap),
  );
  const otherAllowance = Decimal.max(d(cfg.other), 0);

  const totalAllowances = d(table.personalAllowance)
    .plus(annualSsfAllowance)
    .plus(cappedAnnualPvd)
    .plus(spouseAllowance)
    .plus(childrenAllowance)
    .plus(parentsAllowance)
    .plus(lifeInsuranceAllowance)
    .plus(otherAllowance);

  const computeAnnualTax = (annualGross: Decimal): Decimal => {
    const expenseDeduction = Decimal.min(annualGross.mul("0.50"), d(table.maxExpenseDeduction));
    const netTaxable = Decimal.max(0, annualGross.minus(expenseDeduction).minus(totalAllowances));
    return applyProgressivePitBrackets(netTaxable, table.pitBrackets);
  };

  const regularAnnualTax = computeAnnualTax(annualRegularGross);
  const regularMonthlyWht = regularAnnualTax.div(12);
  const bonusWht = bonus.gt(0)
    ? computeAnnualTax(annualRegularGross.plus(bonus)).minus(regularAnnualTax)
    : new Decimal(0);

  const pnd1Wht = round2(regularMonthlyWht.plus(bonusWht));

  // 3. Net Pay
  const netPay = round2(grossPay.minus(ssoEmployee).minus(pvdEmployee).minus(pnd1Wht));
  if (netPay.lt(0)) {
    throw new PayrollCalculationError(
      "NEGATIVE_NET_PAY",
      `Computed net pay (${netPay.toFixed(2)}) is negative.`,
      {
        grossPay: grossPay.toFixed(2),
        ssoEmployee: ssoEmployee.toFixed(2),
        pvdEmployee: pvdEmployee.toFixed(2),
        pnd1Wht: pnd1Wht.toFixed(2),
        netPay: netPay.toFixed(2),
      },
    );
  }

  return {
    baseSalary: baseSalary.toFixed(2),
    allowances: allowances.toFixed(2),
    overtime: overtime.toFixed(2),
    bonus: bonus.toFixed(2),
    grossPay: grossPay.toFixed(2),
    assessableWage: assessableWage.toFixed(2),
    ssoEmployee: ssoEmployee.toFixed(2),
    ssoEmployer: ssoEmployer.toFixed(2),
    pvdEmployee: pvdEmployee.toFixed(2),
    pvdEmployer: pvdEmployer.toFixed(2),
    pnd1Wht: pnd1Wht.toFixed(2),
    netPay: netPay.toFixed(2),
  };
}

export interface PayrollExportLine {
  readonly taxId13: string;
  readonly displayName: string;
  readonly grossPay: DecimalString;
  readonly assessableWage: DecimalString;
  readonly ssoEmployee: DecimalString;
  readonly ssoEmployer: DecimalString;
  readonly pnd1Wht: DecimalString;
}

function splitEmployeeName(displayName: string): {
  prefix: string;
  firstName: string;
  lastName: string;
} {
  const cleaned = displayName.trim().replace(/\s+/g, " ");
  const prefixes = ["นาย", "นางสาว", "นาง", "Mr.", "Mrs.", "Ms.", "Miss", "Dr."];
  let prefix = "";
  let rest = cleaned;
  for (const p of prefixes) {
    if (rest.startsWith(`${p} `) || (rest.startsWith(p) && /^[ก-๙]/.test(p))) {
      prefix = p;
      rest = rest.slice(p.length).trim();
      break;
    }
  }
  const parts = rest.split(" ");
  const firstName = parts[0] ?? cleaned;
  const lastName = parts.slice(1).join(" ");
  return { prefix, firstName, lastName };
}

function sanitizePipeField(val: string): string {
  return val.replace(/[|\r\n]/g, " ").trim();
}

function escapeCsvCell(val: string): string {
  const safe = val.replace(/\r?\n/g, " ");
  if (/[",]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Formats a `FiscalDate` (`YYYY-MM-DD`) as Thai Buddhist Era `DDMMYYYY` (year + 543).
 */
export function formatPayDateBeDdMmYyyy(payDate: FiscalDate): string {
  const [y, m, day] = payDate.split("-");
  const beYear = Number.parseInt(y ?? "2026", 10) + 543;
  return `${day ?? "01"}${m ?? "01"}${beYear}`;
}

/**
 * Formats Thai Revenue Department RD Prep PND.1 pipe-delimited `.txt` export:
 * - UTF-8 CRLF (`\r\n`), no header row
 * - Columns: `seq|taxId13|prefix|firstName|lastName|payDateBE(DDMMYYYY)|grossPay|pnd1Wht|taxCondition(1)`
 * - Strips `|` and newlines from all text fields
 */
export function formatPnd1RdPrepTxt(
  payDate: FiscalDate,
  lines: readonly PayrollExportLine[],
): string {
  const payDateBe = formatPayDateBeDdMmYyyy(payDate);
  const rows = lines.map((line, idx) => {
    const { prefix, firstName, lastName } = splitEmployeeName(line.displayName);
    return [
      String(idx + 1),
      sanitizePipeField(line.taxId13),
      sanitizePipeField(prefix),
      sanitizePipeField(firstName),
      sanitizePipeField(lastName),
      payDateBe,
      line.grossPay,
      line.pnd1Wht,
      "1",
    ].join("|");
  });
  return rows.length > 0 ? `${rows.join("\r\n")}\r\n` : "";
}

/**
 * Formats Thai Social Security Office สปส. 1-10 CSV export:
 * - UTF-8 BOM (`\uFEFF`)
 * - Columns: `taxId13,prefix,firstName,lastName,assessableWage,ssoEmployee,ssoEmployer`
 */
export function formatSso110Csv(lines: readonly PayrollExportLine[]): string {
  const header = "taxId13,prefix,firstName,lastName,assessableWage,ssoEmployee,ssoEmployer";
  const rows = lines
    .filter((line) => new Decimal(line.assessableWage).gt(0))
    .map((line) => {
      const { prefix, firstName, lastName } = splitEmployeeName(line.displayName);
      return [
        escapeCsvCell(line.taxId13),
        escapeCsvCell(prefix),
        escapeCsvCell(firstName),
        escapeCsvCell(lastName),
        line.assessableWage,
        line.ssoEmployee,
        line.ssoEmployer,
      ].join(",");
    });
  return `\uFEFF${[header, ...rows].join("\r\n")}\r\n`;
}
