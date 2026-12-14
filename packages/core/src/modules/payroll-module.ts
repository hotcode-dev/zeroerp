import { resolve } from "node:path";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  isValidThaiTaxId,
  type UUIDv7,
  UuidSchema,
} from "@zeroerp/contracts";
import {
  createModuleRouter,
  defineModule,
  defineTier1Screen,
  jsonResponse,
} from "@zeroerp/module-sdk";
import Decimal from "decimal.js";
import { z } from "zod";
import type { PeopleModuleService } from "./people-module.ts";
import {
  calculatePayrollLine,
  formatPnd1RdPrepTxt,
  formatSso110Csv,
  PayrollCalculationError,
} from "./thai-payroll-calc.ts";

export const PAYROLL_COMPENSATION_RECORD_TYPE = "payroll_compensation";
export const PAYROLL_RUN_RECORD_TYPE = "payroll_run";

const PERIOD_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_EMPLOYEES_PER_RUN = 200;

const emptyToUndefined = (val: unknown) =>
  val === null || (typeof val === "string" && val.trim() === "") ? undefined : val;

const RateDecimalSchema = DecimalStringSchema.refine((v) => {
  const n = new Decimal(v);
  return n.gte(0) && n.lte("0.15");
}, "PVD rate must be between 0 and 0.15");

const NonNegativeDecimalSchema = DecimalStringSchema.refine(
  (v) => new Decimal(v).gte(0),
  "Amount must be non-negative",
);

export const PayrollConfigSchema = z.object({
  salaryExpenseAccountCode: z.string().trim().min(1).default("5240"),
  employerSsoExpenseAccountCode: z.string().trim().min(1).default("5245"),
  employerPvdExpenseAccountCode: z.string().trim().min(1).default("5246"),
  whtPayableAccountCode: z.string().trim().min(1).default("2155"),
  ssoPayableAccountCode: z.string().trim().min(1).default("2160"),
  accruedPayrollPayableAccountCode: z.string().trim().min(1).default("2165"),
  pvdPayableAccountCode: z.string().trim().min(1).default("2166"),
});

export type PayrollModuleConfig = z.infer<typeof PayrollConfigSchema>;

export const AnnualAllowancesSchema = z
  .object({
    spouse: NonNegativeDecimalSchema.default("0.00"),
    children: NonNegativeDecimalSchema.default("0.00"),
    parents: NonNegativeDecimalSchema.default("0.00"),
    lifeInsurance: NonNegativeDecimalSchema.default("0.00"),
    other: NonNegativeDecimalSchema.default("0.00"),
  })
  .default({
    spouse: "0.00",
    children: "0.00",
    parents: "0.00",
    lifeInsurance: "0.00",
    other: "0.00",
  });

export const PayrollCompensationSchema = z.object({
  userId: UuidSchema,
  baseSalaryMonthly: NonNegativeDecimalSchema,
  currency: CurrencyCodeSchema.default("THB"),
  taxId13: z
    .string()
    .trim()
    .refine(
      isValidThaiTaxId,
      "Invalid 13-digit Thai Tax ID / National ID (Mod-11 checksum failed)",
    ),
  ssoEnrolled: z.boolean().default(true),
  ssoSection: z.enum(["33", "none"]).default("33"),
  pvdEmployeeRate: RateDecimalSchema.default("0.00"),
  pvdEmployerRate: RateDecimalSchema.default("0.00"),
  annualAllowances: AnnualAllowancesSchema,
  isActive: z.boolean().default(true),
});

export type PayrollCompensationData = z.infer<typeof PayrollCompensationSchema>;

export const PayrollRunLineSchema = z.object({
  userId: UuidSchema,
  employeeCode: z.string().default(""),
  displayName: z.string().min(1),
  taxId13: z.string().min(1),
  bankName: z.string().default(""),
  bankAccountNo: z.string().default(""),
  currency: CurrencyCodeSchema.default("THB"),
  baseSalary: DecimalStringSchema,
  allowances: DecimalStringSchema,
  overtime: DecimalStringSchema,
  bonus: DecimalStringSchema,
  grossPay: DecimalStringSchema,
  assessableWage: DecimalStringSchema,
  ssoEmployee: DecimalStringSchema,
  ssoEmployer: DecimalStringSchema,
  pvdEmployee: DecimalStringSchema,
  pvdEmployer: DecimalStringSchema,
  pnd1Wht: DecimalStringSchema,
  netPay: DecimalStringSchema,
});

export type PayrollRunLine = z.infer<typeof PayrollRunLineSchema>;

export const PayrollRunSchema = z.object({
  periodMonth: z.string().regex(PERIOD_MONTH_RE, "Expected YYYY-MM period month"),
  payDate: FiscalDateSchema,
  currency: CurrencyCodeSchema.default("THB"),
  revision: z.number().int().positive().default(1),
  status: z.enum(["draft", "calculated", "staged"]).default("draft"),
  draftId: z.preprocess(emptyToUndefined, UuidSchema.optional()).nullable().default(null),
  employeeCount: z.number().int().nonnegative().default(0),
  totalGross: DecimalStringSchema.default("0.00"),
  totalSsoEmployee: DecimalStringSchema.default("0.00"),
  totalSsoEmployer: DecimalStringSchema.default("0.00"),
  totalPvdEmployee: DecimalStringSchema.default("0.00"),
  totalPvdEmployer: DecimalStringSchema.default("0.00"),
  totalPnd1Wht: DecimalStringSchema.default("0.00"),
  totalNetPay: DecimalStringSchema.default("0.00"),
  lines: z.array(PayrollRunLineSchema).default([]),
});

export type PayrollRunData = z.infer<typeof PayrollRunSchema>;

const CreateCompensationInputSchema = z.object({
  userId: UuidSchema,
  baseSalaryMonthly: NonNegativeDecimalSchema,
  currency: CurrencyCodeSchema.default("THB"),
  taxId13: z
    .string()
    .trim()
    .refine(
      isValidThaiTaxId,
      "Invalid 13-digit Thai Tax ID / National ID (Mod-11 checksum failed)",
    ),
  ssoEnrolled: z.boolean().default(true),
  ssoSection: z.enum(["33", "none"]).default("33"),
  pvdEmployeeRate: RateDecimalSchema.default("0.00"),
  pvdEmployerRate: RateDecimalSchema.default("0.00"),
  annualAllowances: AnnualAllowancesSchema.optional(),
  isActive: z.boolean().default(true),
});

const PatchCompensationInputSchema = z.object({
  baseSalaryMonthly: NonNegativeDecimalSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  taxId13: z
    .string()
    .trim()
    .refine(isValidThaiTaxId, "Invalid 13-digit Thai Tax ID / National ID (Mod-11 checksum failed)")
    .optional(),
  ssoEnrolled: z.boolean().optional(),
  ssoSection: z.enum(["33", "none"]).optional(),
  pvdEmployeeRate: RateDecimalSchema.optional(),
  pvdEmployerRate: RateDecimalSchema.optional(),
  annualAllowances: AnnualAllowancesSchema.optional(),
  isActive: z.boolean().optional(),
});

const CreateRunInputSchema = z.object({
  periodMonth: z.string().regex(PERIOD_MONTH_RE, "Expected YYYY-MM period month"),
  payDate: FiscalDateSchema,
  currency: CurrencyCodeSchema.optional(),
});

const CalculateRunInputSchema = z
  .object({
    adjustments: z
      .array(
        z.object({
          userId: UuidSchema,
          allowances: NonNegativeDecimalSchema.optional(),
          overtime: NonNegativeDecimalSchema.optional(),
          bonus: NonNegativeDecimalSchema.optional(),
        }),
      )
      .optional(),
  })
  .default({});

function resolveModuleConfig(raw?: Record<string, unknown>): PayrollModuleConfig {
  return PayrollConfigSchema.parse(raw ?? {});
}

function getCountryCode(raw?: Record<string, unknown>): string {
  return typeof raw?.countryCode === "string" && raw.countryCode.trim() !== ""
    ? raw.countryCode.trim().toUpperCase()
    : "TH";
}

function getDefaultCurrency(raw?: Record<string, unknown>): string {
  return typeof raw?.baseCurrency === "string" && /^[A-Z]{3}$/.test(raw.baseCurrency)
    ? raw.baseCurrency
    : "THB";
}

function toRunSummaryRow(row: {
  id: UUIDv7;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}) {
  const parsed = PayrollRunSchema.parse(row.data);
  return {
    id: row.id,
    periodMonth: parsed.periodMonth,
    payDate: parsed.payDate,
    currency: parsed.currency,
    revision: parsed.revision,
    status: parsed.status,
    draftId: parsed.draftId ?? null,
    employeeCount: parsed.employeeCount,
    totalGross: parsed.totalGross,
    totalSsoEmployee: parsed.totalSsoEmployee,
    totalSsoEmployer: parsed.totalSsoEmployer,
    totalPvdEmployee: parsed.totalPvdEmployee,
    totalPvdEmployer: parsed.totalPvdEmployer,
    totalPnd1Wht: parsed.totalPnd1Wht,
    totalNetPay: parsed.totalNetPay,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Tier-1 Declarative UI Screens
// ---------------------------------------------------------------------------

const myPayslipsScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "my-payslips",
  titleEn: "My Payslips",
  titleLocal: "สลิปเงินเดือนของฉัน",
  descriptionEn: "View your monthly pay history and download official PDF payslips.",
  descriptionLocal: "ดูประวัติเงินเดือนรายเดือนและดาวน์โหลดสลิปเงินเดือนรูปแบบ PDF",
  permission: "ext.payroll:read:own",
  blocks: [
    {
      type: "summary_cards",
      id: "my-payslips-summary",
      sourcePath: "/my-payslips/summary",
      cards: [
        {
          key: "payslipCount",
          labelEn: "Available Payslips",
          labelLocal: "สลิปเงินเดือนที่มี",
          format: "integer",
        },
        {
          key: "latestPeriodMonth",
          labelEn: "Latest Period",
          labelLocal: "งวดล่าสุด",
          format: "badge",
        },
        {
          key: "latestNetPay",
          labelEn: "Latest Net Pay",
          labelLocal: "เงินได้สุทธิล่าสุด",
          format: "currency",
          currencyKey: "currency",
        },
      ],
    },
    {
      type: "table",
      id: "my-payslips-table",
      titleEn: "Monthly Payslips",
      titleLocal: "รายการสลิปเงินเดือน",
      sourcePath: "/my-payslips",
      idKey: "runId",
      emptyMessageEn: "No staged payslips available yet.",
      emptyMessageLocal: "ยังไม่มีสลิปเงินเดือนที่พร้อมให้ดาวน์โหลด",
      columns: [
        { key: "periodMonth", labelEn: "Period", labelLocal: "งวดเดือน", format: "text" },
        { key: "payDate", labelEn: "Pay Date", labelLocal: "วันที่จ่าย", format: "date" },
        {
          key: "grossPay",
          labelEn: "Gross Pay",
          labelLocal: "รายได้รวม",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        {
          key: "ssoEmployee",
          labelEn: "SSF",
          labelLocal: "ประกันสังคม",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        {
          key: "pnd1Wht",
          labelEn: "PND.1 WHT",
          labelLocal: "ภาษีหัก ณ ที่จ่าย",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        {
          key: "netPay",
          labelEn: "Net Pay",
          labelLocal: "เงินได้สุทธิ",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
      ],
      rowActions: [
        {
          id: "download-pdf",
          labelEn: "Download PDF",
          labelLocal: "ดาวน์โหลด PDF",
          method: "GET",
          download: true,
          pathTemplate: "/my-payslips/:runId/pdf",
          permission: "ext.payroll:read:own",
          variant: "outline",
        },
      ],
    },
  ],
});

const payrollRunsScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "runs",
  titleEn: "Payroll Runs",
  titleLocal: "รอบการจ่ายเงินเดือน",
  descriptionEn:
    "Calculate monthly Thai SSF (Section 33) and PND.1 withholding, stage balanced journals, and export statutory filing files.",
  descriptionLocal:
    "คำนวณประกันสังคม (ม.33) และ ภ.ง.ด.1 รายเดือน ส่งรายการบันทึกบัญชี และส่งออกไฟล์ยื่นภาษี/สปส.",
  permission: "ext.payroll:read:all",
  blocks: [
    {
      type: "summary_cards",
      id: "payroll-summary",
      sourcePath: "/summary",
      cards: [
        {
          key: "activeCompensationCount",
          labelEn: "Enrolled Employees",
          labelLocal: "พนักงานในระบบเงินเดือน",
          format: "integer",
        },
        {
          key: "totalRuns",
          labelEn: "Payroll Runs",
          labelLocal: "รอบเงินเดือนทั้งหมด",
          format: "integer",
        },
        {
          key: "latestTotalNetPay",
          labelEn: "Latest Net Payroll",
          labelLocal: "ยอดสุทธิรอบล่าสุด",
          format: "currency",
          currencyKey: "currency",
        },
      ],
    },
    {
      type: "table",
      id: "payroll-runs-table",
      titleEn: "Monthly Payroll Runs",
      titleLocal: "รายการรอบการจ่ายเงินเดือน",
      sourcePath: "/runs",
      idKey: "id",
      emptyMessageEn: "No payroll runs yet. Create a monthly payroll run to get started.",
      emptyMessageLocal: "ยังไม่มีรอบการจ่ายเงินเดือน เริ่มสร้างรอบแรกของคุณ",
      columns: [
        { key: "periodMonth", labelEn: "Period", labelLocal: "งวดเดือน", format: "text" },
        { key: "payDate", labelEn: "Pay Date", labelLocal: "วันที่จ่าย", format: "date" },
        {
          key: "employeeCount",
          labelEn: "Employees",
          labelLocal: "จำนวนพนักงาน",
          format: "integer",
          align: "right",
        },
        {
          key: "totalGross",
          labelEn: "Total Gross",
          labelLocal: "รายได้รวม",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        {
          key: "totalPnd1Wht",
          labelEn: "PND.1 WHT",
          labelLocal: "ภ.ง.ด.1",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        {
          key: "totalNetPay",
          labelEn: "Net Pay",
          labelLocal: "ยอดสุทธิ",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        { key: "status", labelEn: "Status", labelLocal: "สถานะ", format: "badge" },
      ],
      createForm: {
        buttonLabelEn: "New Payroll Run",
        buttonLabelLocal: "สร้างรอบเงินเดือน",
        titleEn: "Create Monthly Payroll Run",
        titleLocal: "สร้างรอบการจ่ายเงินเดือนประจำเดือน",
        submitPath: "/runs",
        permission: "ext.payroll:manage:all",
        fields: [
          {
            name: "periodMonth",
            labelEn: "Period Month (YYYY-MM)",
            labelLocal: "งวดเดือน (YYYY-MM)",
            type: "text",
            required: true,
            placeholder: "2026-12",
          },
          {
            name: "payDate",
            labelEn: "Pay Date",
            labelLocal: "วันที่จ่ายเงินเดือน",
            type: "date",
            required: true,
          },
        ],
      },
      rowActions: [
        {
          id: "calculate",
          labelEn: "Calculate",
          labelLocal: "คำนวณ",
          method: "POST",
          pathTemplate: "/runs/:id/calculate",
          permission: "ext.payroll:manage:all",
          variant: "secondary",
          visibleWhen: { field: "status", equals: "draft" },
        },
        {
          id: "approve",
          labelEn: "Approve & Stage Journal",
          labelLocal: "อนุมัติและส่งบันทึกบัญชี",
          method: "POST",
          pathTemplate: "/runs/:id/approve",
          permission: "ext.payroll:approve:all",
          variant: "default",
          confirmEn: "Approve this payroll run and stage the balanced journal draft?",
          confirmLocal: "ยืนยันการอนุมัติรอบเงินเดือนและส่งรายการบันทึกบัญชี?",
          visibleWhen: { field: "status", equals: "calculated" },
        },
        {
          id: "export-pnd1",
          labelEn: "Export PND.1",
          labelLocal: "ส่งออก ภ.ง.ด.1",
          method: "GET",
          download: true,
          pathTemplate: "/runs/:id/export/pnd1-rdprep",
          permission: "ext.payroll:read:all",
          variant: "outline",
          visibleWhen: { field: "status", equals: "staged" },
        },
        {
          id: "export-sso110",
          labelEn: "Export SSF 1-10",
          labelLocal: "ส่งออก สปส. 1-10",
          method: "GET",
          download: true,
          pathTemplate: "/runs/:id/export/sso-110",
          permission: "ext.payroll:read:all",
          variant: "outline",
          visibleWhen: { field: "status", equals: "staged" },
        },
      ],
    },
  ],
});

const compensationScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "compensation",
  titleEn: "Employee Compensation",
  titleLocal: "ข้อมูลเงินเดือนและสิทธิลดหย่อน",
  descriptionEn:
    "Configure monthly base salary, Thai National/Tax ID, Social Security (Section 33), and Provident Fund rates.",
  descriptionLocal: "ตั้งค่าเงินเดือนพื้นฐาน เลขประจำตัวผู้เสียภาษี ประกันสังคม (ม.33) และอัตรากองทุนสำรองเลี้ยงชีพ",
  permission: "ext.payroll:read:all",
  blocks: [
    {
      type: "table",
      id: "compensation-table",
      titleEn: "Compensation Profiles",
      titleLocal: "โปรไฟล์เงินเดือนพนักงาน",
      sourcePath: "/compensation",
      idKey: "id",
      emptyMessageEn: "No compensation profiles configured yet.",
      emptyMessageLocal: "ยังไม่มีข้อมูลเงินเดือนพนักงาน",
      columns: [
        { key: "displayName", labelEn: "Employee", labelLocal: "พนักงาน", format: "text" },
        { key: "employeeCode", labelEn: "Code", labelLocal: "รหัส", format: "text" },
        {
          key: "baseSalaryMonthly",
          labelEn: "Base Salary",
          labelLocal: "เงินเดือนพื้นฐาน",
          format: "currency",
          currencyKey: "currency",
          align: "right",
        },
        { key: "ssoSection", labelEn: "SSF Section", labelLocal: "ประกันสังคม", format: "badge" },
        {
          key: "pvdEmployeeRate",
          labelEn: "PVD (Emp)",
          labelLocal: "กสช. (พนง.)",
          format: "decimal",
          align: "right",
        },
        { key: "statusLabel", labelEn: "Status", labelLocal: "สถานะ", format: "badge" },
      ],
      createForm: {
        buttonLabelEn: "Add Compensation",
        buttonLabelLocal: "เพิ่มข้อมูลเงินเดือน",
        titleEn: "Create Compensation Profile",
        titleLocal: "สร้างโปรไฟล์เงินเดือนพนักงาน",
        submitPath: "/compensation",
        permission: "ext.payroll:manage:all",
        fields: [
          {
            name: "userId",
            labelEn: "User ID (UUID)",
            labelLocal: "รหัสผู้ใช้ (UUID)",
            type: "text",
            required: true,
          },
          {
            name: "baseSalaryMonthly",
            labelEn: "Monthly Base Salary",
            labelLocal: "เงินเดือนพื้นฐานรายเดือน",
            type: "decimal",
            required: true,
            placeholder: "45000.00",
          },
          {
            name: "currency",
            labelEn: "Currency",
            labelLocal: "สกุลเงิน",
            type: "currency",
            required: true,
            defaultValue: "THB",
          },
          {
            name: "taxId13",
            labelEn: "Thai National / Tax ID (13 digits)",
            labelLocal: "เลขประจำตัวประชาชน / ผู้เสียภาษี (13 หลัก)",
            type: "text",
            required: true,
            placeholder: "1100700000001",
          },
          {
            name: "ssoEnrolled",
            labelEn: "Enrolled in Social Security (SSF)",
            labelLocal: "ขึ้นทะเบียนประกันสังคม",
            type: "boolean",
            defaultValue: true,
          },
          {
            name: "ssoSection",
            labelEn: "SSF Section",
            labelLocal: "มาตราประกันสังคม",
            type: "select",
            defaultValue: "33",
            options: [
              { value: "33", labelEn: "Section 33 (Employee)", labelLocal: "มาตรา 33 (ลูกจ้าง)" },
              { value: "none", labelEn: "Not Enrolled", labelLocal: "ไม่ขึ้นทะเบียน" },
            ],
          },
          {
            name: "pvdEmployeeRate",
            labelEn: "PVD Employee Rate (0 - 0.15)",
            labelLocal: "อัตรา กสช. พนักงาน (0 - 0.15)",
            type: "decimal",
            defaultValue: "0.00",
          },
          {
            name: "pvdEmployerRate",
            labelEn: "PVD Employer Rate (0 - 0.15)",
            labelLocal: "อัตรา กสช. นายจ้าง (0 - 0.15)",
            type: "decimal",
            defaultValue: "0.00",
          },
        ],
      },
    },
  ],
});

// ---------------------------------------------------------------------------
// Module Definition
// ---------------------------------------------------------------------------

export const payrollModule = defineModule({
  moduleApiVersion: 1,
  id: "ext.payroll",
  description:
    "Employee compensation, monthly payroll runs, statutory tax/SSO calculations, PDF payslips, and journal staging.",
  translations: {
    th: {
      "module.description":
        "จัดการเงินเดือนพนักงาน รอบจ่ายเงินเดือนรายเดือน คำนวณภาษี/ประกันสังคม สลิปเงินเดือน PDF และร่างบันทึกบัญชี",
    },
  },
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "feature",
  builtin: false,
  requires: {
    "ext.people": "^0.1.0",
  },
  configSchema: PayrollConfigSchema,
  recordSchemas: {
    [PAYROLL_COMPENSATION_RECORD_TYPE]: {
      currentVersion: 1,
      schema: PayrollCompensationSchema,
    },
    [PAYROLL_RUN_RECORD_TYPE]: {
      currentVersion: 1,
      schema: PayrollRunSchema,
    },
  },
  permissions: [
    {
      key: "ext.payroll:read:own",
      labelEn: "View own payslips",
      labelLocal: "ดูสลิปเงินเดือนของตนเอง",
      descriptionEn: "View and download your own monthly PDF payslips in the Employee Portal.",
      scope: "own",
    },
    {
      key: "ext.payroll:read:all",
      labelEn: "View payroll runs & compensation",
      labelLocal: "ดูรอบเงินเดือนและข้อมูลค่าตอบแทน",
      descriptionEn:
        "View all employee compensation profiles, payroll runs, and statutory exports.",
      scope: "entity",
    },
    {
      key: "ext.payroll:manage:all",
      labelEn: "Manage compensation & calculate payroll",
      labelLocal: "จัดการข้อมูลเงินเดือนและคำนวณรอบเงินเดือน",
      descriptionEn:
        "Create and edit compensation profiles, create payroll runs, run calculations, and reopen rejected runs.",
      scope: "entity",
    },
    {
      key: "ext.payroll:approve:all",
      labelEn: "Approve payroll & stage journal",
      labelLocal: "อนุมัติรอบเงินเดือนและส่งรายการบันทึกบัญชี",
      descriptionEn: "Approve calculated payroll runs and stage balanced core.journal drafts.",
      scope: "entity",
    },
  ],
  defaultRoleGrants: {
    employee: ["ext.payroll:read:own"],
    accountant: ["ext.payroll:read:all", "ext.payroll:manage:all"],
    admin: ["ext.payroll:read:all", "ext.payroll:manage:all", "ext.payroll:approve:all"],
  },
  ui: {
    navItems: [
      {
        id: "my-payslips",
        labelEn: "My Payslips",
        labelLocal: "สลิปเงินเดือนของฉัน",
        href: "/modules/ext.payroll/my-payslips",
        permission: "ext.payroll:read:own",
        surface: "employee",
      },
      {
        id: "runs",
        labelEn: "Payroll Runs",
        labelLocal: "รอบเงินเดือน",
        href: "/modules/ext.payroll/runs",
        permission: "ext.payroll:read:all",
        surface: "erp",
      },
      {
        id: "compensation",
        labelEn: "Compensation",
        labelLocal: "ข้อมูลเงินเดือน",
        href: "/modules/ext.payroll/compensation",
        permission: "ext.payroll:read:all",
        surface: "erp",
      },
    ],
    tier1Schemas: [myPayslipsScreen, payrollRunsScreen, compensationScreen],
  },
  registerRoutes(ctx) {
    const peopleService = (() => {
      try {
        return ctx.modules.getService<PeopleModuleService>("ext.people");
      } catch {
        return null;
      }
    })();

    const modConfig = resolveModuleConfig(ctx.config);
    const countryCode = getCountryCode(ctx.config);
    const defaultCurrency = getDefaultCurrency(ctx.config);

    return createModuleRouter(ctx, [
      // ---------------------------------------------------------------------
      // Compensation Profiles
      // ---------------------------------------------------------------------
      {
        method: "GET",
        path: "/compensation",
        permission: "ext.payroll:read:all",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: PAYROLL_COMPENSATION_RECORD_TYPE,
            limit: MAX_EMPLOYEES_PER_RUN,
          });
          const items = await Promise.all(
            rows.map(async (row) => {
              const parsed = PayrollCompensationSchema.parse(row.data);
              const profile = peopleService
                ? await peopleService.getProfileByUserId(parsed.userId).catch(() => null)
                : null;
              return {
                id: row.id,
                ...parsed,
                displayName: profile?.displayName ?? parsed.userId,
                employeeCode: profile?.employeeCode ?? "",
                bankName: profile?.bankName ?? "",
                bankAccountNo: profile?.bankAccountNo ?? "",
                statusLabel: parsed.isActive ? "active" : "inactive",
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
              };
            }),
          );
          return jsonResponse({ items });
        },
      },
      {
        method: "POST",
        path: "/compensation",
        permission: "ext.payroll:manage:all",
        async handler({ request }) {
          const body = await request.json().catch(() => null);
          const parsed = CreateCompensationInputSchema.safeParse(body);
          if (!parsed.success) {
            return jsonResponse(
              {
                code: "VALIDATION_ERROR",
                message: "Invalid compensation profile payload.",
                issues: parsed.error.issues,
              },
              400,
            );
          }
          const data: PayrollCompensationData = PayrollCompensationSchema.parse({
            ...parsed.data,
            annualAllowances: parsed.data.annualAllowances ?? {},
          });
          try {
            const stored = await ctx.storage.put({
              recordType: PAYROLL_COMPENSATION_RECORD_TYPE,
              schemaVersion: 1,
              uniqueKey: data.userId,
              sortKey: data.userId,
              data,
            });
            return jsonResponse(
              {
                id: stored.id,
                ...data,
                createdAt: stored.createdAt,
                updatedAt: stored.updatedAt,
              },
              201,
            );
          } catch (err) {
            return jsonResponse(
              {
                code: "DUPLICATE_COMPENSATION",
                message:
                  err instanceof Error ? err.message : "Compensation profile already exists.",
              },
              409,
            );
          }
        },
      },
      {
        method: "PATCH",
        path: "/compensation/:id",
        permission: "ext.payroll:manage:all",
        async handler({ request, params }) {
          const existing = await ctx.storage.get(PAYROLL_COMPENSATION_RECORD_TYPE, params.id!);
          if (!existing) {
            return jsonResponse(
              { code: "NOT_FOUND", message: "Compensation profile not found." },
              404,
            );
          }
          const body = await request.json().catch(() => null);
          const parsed = PatchCompensationInputSchema.safeParse(body);
          if (!parsed.success) {
            return jsonResponse(
              {
                code: "VALIDATION_ERROR",
                message: "Invalid compensation update payload.",
                issues: parsed.error.issues,
              },
              400,
            );
          }
          const prev = PayrollCompensationSchema.parse(existing.data);
          const next = PayrollCompensationSchema.parse({
            ...prev,
            ...parsed.data,
            annualAllowances: parsed.data.annualAllowances
              ? { ...prev.annualAllowances, ...parsed.data.annualAllowances }
              : prev.annualAllowances,
          });
          const updated = await ctx.storage.put({
            recordType: PAYROLL_COMPENSATION_RECORD_TYPE,
            recordId: existing.id,
            schemaVersion: 1,
            uniqueKey: next.userId,
            sortKey: next.userId,
            data: next,
          });
          return jsonResponse({
            id: updated.id,
            ...next,
            createdAt: updated.createdAt,
            updatedAt: updated.updatedAt,
          });
        },
      },

      // ---------------------------------------------------------------------
      // Payroll Runs & Summary
      // ---------------------------------------------------------------------
      {
        method: "GET",
        path: "/summary",
        permission: "ext.payroll:read:all",
        async handler() {
          const [comps, runs] = await Promise.all([
            ctx.storage.list({
              recordType: PAYROLL_COMPENSATION_RECORD_TYPE,
              limit: MAX_EMPLOYEES_PER_RUN,
            }),
            ctx.storage.list({
              recordType: PAYROLL_RUN_RECORD_TYPE,
              limit: 200,
            }),
          ]);
          const activeCompensationCount = comps.filter(
            (r) => PayrollCompensationSchema.parse(r.data).isActive,
          ).length;
          const sortedRuns = runs
            .map((r) => PayrollRunSchema.parse(r.data))
            .sort((a, b) => b.periodMonth.localeCompare(a.periodMonth));
          const latest = sortedRuns[0];
          return jsonResponse({
            activeCompensationCount,
            totalRuns: sortedRuns.length,
            latestPeriodMonth: latest?.periodMonth ?? "—",
            latestTotalNetPay: latest?.totalNetPay ?? "0.00",
            currency: latest?.currency ?? defaultCurrency,
          });
        },
      },
      {
        method: "GET",
        path: "/runs",
        permission: "ext.payroll:read:all",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: PAYROLL_RUN_RECORD_TYPE,
            limit: 200,
          });
          const items = rows
            .map((row) => toRunSummaryRow(row))
            .sort((a, b) => b.periodMonth.localeCompare(a.periodMonth));
          return jsonResponse({ items });
        },
      },
      {
        method: "GET",
        path: "/runs/:id",
        permission: "ext.payroll:read:all",
        async handler({ params }) {
          const row = await ctx.storage.get(PAYROLL_RUN_RECORD_TYPE, params.id!);
          if (!row) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payroll run not found." }, 404);
          }
          const parsed = PayrollRunSchema.parse(row.data);
          return jsonResponse({
            id: row.id,
            ...parsed,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          });
        },
      },
      {
        method: "POST",
        path: "/runs",
        permission: "ext.payroll:manage:all",
        async handler({ request }) {
          const body = await request.json().catch(() => null);
          const parsed = CreateRunInputSchema.safeParse(body);
          if (!parsed.success) {
            return jsonResponse(
              {
                code: "VALIDATION_ERROR",
                message: "Invalid payroll run payload.",
                issues: parsed.error.issues,
              },
              400,
            );
          }
          const runData = PayrollRunSchema.parse({
            periodMonth: parsed.data.periodMonth,
            payDate: parsed.data.payDate,
            currency: parsed.data.currency ?? defaultCurrency,
            revision: 1,
            status: "draft",
            draftId: null,
            lines: [],
          });
          try {
            const stored = await ctx.storage.put({
              recordType: PAYROLL_RUN_RECORD_TYPE,
              schemaVersion: 1,
              uniqueKey: runData.periodMonth,
              sortKey: runData.periodMonth,
              data: runData,
            });
            return jsonResponse(
              {
                id: stored.id,
                ...runData,
                createdAt: stored.createdAt,
                updatedAt: stored.updatedAt,
              },
              201,
            );
          } catch (err) {
            return jsonResponse(
              {
                code: "DUPLICATE_PAYROLL_RUN",
                message:
                  err instanceof Error
                    ? err.message
                    : "Payroll run for this period already exists.",
              },
              409,
            );
          }
        },
      },
      {
        method: "POST",
        path: "/runs/:id/calculate",
        permission: "ext.payroll:manage:all",
        async handler({ request, params }) {
          const row = await ctx.storage.get(PAYROLL_RUN_RECORD_TYPE, params.id!);
          if (!row) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payroll run not found." }, 404);
          }
          const run = PayrollRunSchema.parse(row.data);
          if (run.status === "staged") {
            return jsonResponse(
              {
                code: "INVALID_RUN_STATE",
                message:
                  "Cannot recalculate a staged payroll run. Reopen after rejecting its draft.",
              },
              409,
            );
          }

          const rawBody = await request.text().catch(() => "");
          const parsedBody = CalculateRunInputSchema.safeParse(rawBody ? JSON.parse(rawBody) : {});
          if (!parsedBody.success) {
            return jsonResponse(
              {
                code: "VALIDATION_ERROR",
                message: "Invalid calculation adjustments payload.",
                issues: parsedBody.error.issues,
              },
              400,
            );
          }

          const adjByUser = new Map((parsedBody.data.adjustments ?? []).map((a) => [a.userId, a]));

          const compRows = await ctx.storage.list({
            recordType: PAYROLL_COMPENSATION_RECORD_TYPE,
            limit: MAX_EMPLOYEES_PER_RUN + 1,
          });
          const activeComps = compRows
            .map((r) => PayrollCompensationSchema.parse(r.data))
            .filter((c) => c.isActive);

          if (activeComps.length > MAX_EMPLOYEES_PER_RUN) {
            return jsonResponse(
              {
                code: "PAYROLL_LIMIT_EXCEEDED",
                message: `Payroll runs support up to ${MAX_EMPLOYEES_PER_RUN} active employees.`,
              },
              422,
            );
          }

          const taxYear = Number.parseInt(run.periodMonth.slice(0, 4), 10) || 2026;
          const lines: PayrollRunLine[] = [];

          let totalGross = new Decimal(0);
          let totalSsoEmployee = new Decimal(0);
          let totalSsoEmployer = new Decimal(0);
          let totalPvdEmployee = new Decimal(0);
          let totalPvdEmployer = new Decimal(0);
          let totalPnd1Wht = new Decimal(0);
          let totalNetPay = new Decimal(0);

          try {
            for (const comp of activeComps) {
              const adj = adjByUser.get(comp.userId);
              const calc = calculatePayrollLine({
                countryCode,
                taxYear,
                baseSalaryMonthly: comp.baseSalaryMonthly,
                allowances: adj?.allowances ?? "0.00",
                overtime: adj?.overtime ?? "0.00",
                bonus: adj?.bonus ?? "0.00",
                ssoEnrolled: comp.ssoEnrolled,
                ssoSection: comp.ssoSection,
                pvdEmployeeRate: comp.pvdEmployeeRate,
                pvdEmployerRate: comp.pvdEmployerRate,
                annualAllowances: comp.annualAllowances,
              });

              const profile = peopleService
                ? await peopleService.getProfileByUserId(comp.userId).catch(() => null)
                : null;

              const line: PayrollRunLine = {
                userId: comp.userId,
                employeeCode: profile?.employeeCode ?? "",
                displayName: profile?.displayName ?? comp.userId,
                taxId13: comp.taxId13,
                bankName: profile?.bankName ?? "",
                bankAccountNo: profile?.bankAccountNo ?? "",
                currency: comp.currency,
                ...calc,
              };
              lines.push(line);

              totalGross = totalGross.plus(calc.grossPay);
              totalSsoEmployee = totalSsoEmployee.plus(calc.ssoEmployee);
              totalSsoEmployer = totalSsoEmployer.plus(calc.ssoEmployer);
              totalPvdEmployee = totalPvdEmployee.plus(calc.pvdEmployee);
              totalPvdEmployer = totalPvdEmployer.plus(calc.pvdEmployer);
              totalPnd1Wht = totalPnd1Wht.plus(calc.pnd1Wht);
              totalNetPay = totalNetPay.plus(calc.netPay);
            }
          } catch (err) {
            if (err instanceof PayrollCalculationError) {
              return jsonResponse(
                { code: err.code, message: err.message, details: err.details },
                422,
              );
            }
            throw err;
          }

          const nextRun: PayrollRunData = {
            ...run,
            status: "calculated",
            employeeCount: lines.length,
            totalGross: totalGross.toFixed(2),
            totalSsoEmployee: totalSsoEmployee.toFixed(2),
            totalSsoEmployer: totalSsoEmployer.toFixed(2),
            totalPvdEmployee: totalPvdEmployee.toFixed(2),
            totalPvdEmployer: totalPvdEmployer.toFixed(2),
            totalPnd1Wht: totalPnd1Wht.toFixed(2),
            totalNetPay: totalNetPay.toFixed(2),
            lines,
          };

          const saved = await ctx.storage.put({
            recordType: PAYROLL_RUN_RECORD_TYPE,
            recordId: row.id,
            schemaVersion: 1,
            uniqueKey: nextRun.periodMonth,
            sortKey: nextRun.periodMonth,
            data: nextRun,
          });

          return jsonResponse({
            id: saved.id,
            ...nextRun,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
          });
        },
      },
      {
        method: "POST",
        path: "/runs/:id/reopen",
        permission: "ext.payroll:manage:all",
        async handler({ params }) {
          const row = await ctx.storage.get(PAYROLL_RUN_RECORD_TYPE, params.id!);
          if (!row) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payroll run not found." }, 404);
          }
          const run = PayrollRunSchema.parse(row.data);
          if (run.status !== "staged" || !run.draftId) {
            return jsonResponse(
              {
                code: "INVALID_RUN_STATE",
                message: "Only staged payroll runs with a rejected draft can be reopened.",
              },
              409,
            );
          }

          if (!ctx.drafts?.getDraft) {
            return jsonResponse(
              { code: "UNAVAILABLE", message: "Draft inspection port is unavailable." },
              503,
            );
          }
          const draft = await ctx.drafts.getDraft(run.draftId);
          if (!draft || draft.status !== "rejected") {
            return jsonResponse(
              {
                code: "DRAFT_NOT_REJECTED",
                message:
                  "The linked journal draft must be rejected before reopening this payroll run.",
              },
              409,
            );
          }

          const reopened: PayrollRunData = {
            ...run,
            status: "draft",
            revision: run.revision + 1,
            draftId: null,
          };

          const saved = await ctx.storage.put({
            recordType: PAYROLL_RUN_RECORD_TYPE,
            recordId: row.id,
            schemaVersion: 1,
            uniqueKey: reopened.periodMonth,
            sortKey: reopened.periodMonth,
            data: reopened,
          });

          return jsonResponse({
            id: saved.id,
            ...reopened,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
          });
        },
      },
      {
        method: "POST",
        path: "/runs/:id/approve",
        permission: "ext.payroll:approve:all",
        async handler({ params }) {
          if (!ctx.drafts) {
            return jsonResponse(
              { code: "UNAVAILABLE", message: "Draft staging port is unavailable." },
              503,
            );
          }
          const row = await ctx.storage.get(PAYROLL_RUN_RECORD_TYPE, params.id!);
          if (!row) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payroll run not found." }, 404);
          }
          const run = PayrollRunSchema.parse(row.data);
          if (run.status !== "calculated") {
            return jsonResponse(
              {
                code: "INVALID_RUN_STATE",
                message: "Payroll run must be in 'calculated' status before approval.",
              },
              409,
            );
          }
          if (run.lines.length === 0 || new Decimal(run.totalGross).lte(0)) {
            return jsonResponse(
              {
                code: "EMPTY_PAYROLL_RUN",
                message: "Cannot stage a payroll journal with zero gross pay.",
              },
              422,
            );
          }

          const totalGross = new Decimal(run.totalGross);
          const totalSsoEmployee = new Decimal(run.totalSsoEmployee);
          const totalSsoEmployer = new Decimal(run.totalSsoEmployer);
          const totalPvdEmployee = new Decimal(run.totalPvdEmployee);
          const totalPvdEmployer = new Decimal(run.totalPvdEmployer);
          const totalPnd1Wht = new Decimal(run.totalPnd1Wht);
          const totalNetPay = new Decimal(run.totalNetPay);

          const totalSsoPayable = totalSsoEmployee.plus(totalSsoEmployer);
          const totalPvdPayable = totalPvdEmployee.plus(totalPvdEmployer);

          const journalLines: Array<{
            accountCode: string;
            description: string;
            debit: string;
            credit: string;
            currency: string;
          }> = [];

          journalLines.push({
            accountCode: modConfig.salaryExpenseAccountCode,
            description: `Salaries & Wages Expense (${run.periodMonth})`,
            debit: totalGross.toFixed(2),
            credit: "0.00",
            currency: run.currency,
          });
          if (totalSsoEmployer.gt(0)) {
            journalLines.push({
              accountCode: modConfig.employerSsoExpenseAccountCode,
              description: `Employer Social Security Expense (${run.periodMonth})`,
              debit: totalSsoEmployer.toFixed(2),
              credit: "0.00",
              currency: run.currency,
            });
          }
          if (totalPvdEmployer.gt(0)) {
            journalLines.push({
              accountCode: modConfig.employerPvdExpenseAccountCode,
              description: `Employer Provident Fund Expense (${run.periodMonth})`,
              debit: totalPvdEmployer.toFixed(2),
              credit: "0.00",
              currency: run.currency,
            });
          }
          if (totalPnd1Wht.gt(0)) {
            journalLines.push({
              accountCode: modConfig.whtPayableAccountCode,
              description: `PND.1 Withholding Tax Payable (${run.periodMonth})`,
              debit: "0.00",
              credit: totalPnd1Wht.toFixed(2),
              currency: run.currency,
            });
          }
          if (totalSsoPayable.gt(0)) {
            journalLines.push({
              accountCode: modConfig.ssoPayableAccountCode,
              description: `Social Security Payable (${run.periodMonth})`,
              debit: "0.00",
              credit: totalSsoPayable.toFixed(2),
              currency: run.currency,
            });
          }
          if (totalNetPay.gt(0)) {
            journalLines.push({
              accountCode: modConfig.accruedPayrollPayableAccountCode,
              description: `Accrued Net Payroll Payable (${run.periodMonth})`,
              debit: "0.00",
              credit: totalNetPay.toFixed(2),
              currency: run.currency,
            });
          }
          if (totalPvdPayable.gt(0)) {
            journalLines.push({
              accountCode: modConfig.pvdPayableAccountCode,
              description: `Provident Fund Payable (${run.periodMonth})`,
              debit: "0.00",
              credit: totalPvdPayable.toFixed(2),
              currency: run.currency,
            });
          }

          // Verify all required COA codes exist on the entity when ledger port is provided
          if (ctx.ledger) {
            const existingCodes = new Set(await ctx.ledger.listAccountCodes());
            const missingCodes = Array.from(new Set(journalLines.map((l) => l.accountCode))).filter(
              (code) => !existingCodes.has(code),
            );
            if (missingCodes.length > 0) {
              return jsonResponse(
                {
                  code: "MISSING_PAYROLL_ACCOUNTS",
                  message: `Missing required payroll COA account(s): ${missingCodes.join(", ")}.`,
                  missingAccounts: missingCodes,
                },
                422,
              );
            }
          }

          // Strict double-entry invariant check before staging
          const totalDR = journalLines.reduce((acc, l) => acc.plus(l.debit), new Decimal(0));
          const totalCR = journalLines.reduce((acc, l) => acc.plus(l.credit), new Decimal(0));
          if (!totalDR.equals(totalCR)) {
            return jsonResponse(
              {
                code: "UNBALANCED_PAYROLL_JOURNAL",
                message: `Payroll journal unbalanced: DR ${totalDR.toFixed(2)} != CR ${totalCR.toFixed(2)}.`,
              },
              422,
            );
          }

          const draft = await ctx.drafts.stageDraft({
            kind: "core.journal",
            idempotencyKey: `payroll:${run.periodMonth}:rev${run.revision}`,
            payload: {
              entryDate: run.payDate,
              entryType: "standard",
              currency: run.currency,
              memo: `Monthly Payroll ${run.periodMonth} (rev ${run.revision}, ${run.employeeCount} employees)`,
              payrollRunId: row.id,
              periodMonth: run.periodMonth,
              revision: run.revision,
              lines: journalLines,
            },
          });

          const stagedRun: PayrollRunData = {
            ...run,
            status: "staged",
            draftId: draft.id,
          };

          const saved = await ctx.storage.put({
            recordType: PAYROLL_RUN_RECORD_TYPE,
            recordId: row.id,
            schemaVersion: 1,
            uniqueKey: stagedRun.periodMonth,
            sortKey: stagedRun.periodMonth,
            data: stagedRun,
          });

          return jsonResponse({
            id: saved.id,
            ...stagedRun,
            draft,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
          });
        },
      },

      // ---------------------------------------------------------------------
      // Statutory Exports (RD Prep PND.1 & สปส. 1-10 CSV)
      // ---------------------------------------------------------------------
      {
        method: "GET",
        path: "/runs/:id/export/pnd1-rdprep",
        permission: "ext.payroll:read:all",
        async handler({ params }) {
          const row = await ctx.storage.get(PAYROLL_RUN_RECORD_TYPE, params.id!);
          if (!row) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payroll run not found." }, 404);
          }
          const run = PayrollRunSchema.parse(row.data);
          if (run.status === "draft") {
            return jsonResponse(
              { code: "INVALID_RUN_STATE", message: "Calculate payroll before exporting PND.1." },
              409,
            );
          }
          const txt = formatPnd1RdPrepTxt(run.payDate, run.lines);
          return new Response(txt, {
            status: 200,
            headers: {
              "content-type": "text/plain; charset=utf-8",
              "content-disposition": `attachment; filename="pnd1-${run.periodMonth}.txt"`,
            },
          });
        },
      },
      {
        method: "GET",
        path: "/runs/:id/export/sso-110",
        permission: "ext.payroll:read:all",
        async handler({ params }) {
          const row = await ctx.storage.get(PAYROLL_RUN_RECORD_TYPE, params.id!);
          if (!row) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payroll run not found." }, 404);
          }
          const run = PayrollRunSchema.parse(row.data);
          if (run.status === "draft") {
            return jsonResponse(
              {
                code: "INVALID_RUN_STATE",
                message: "Calculate payroll before exporting SSF 1-10.",
              },
              409,
            );
          }
          const csv = formatSso110Csv(run.lines);
          return new Response(csv, {
            status: 200,
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition": `attachment; filename="sso-110-${run.periodMonth}.csv"`,
            },
          });
        },
      },

      // ---------------------------------------------------------------------
      // Employee Portal: My Payslips (strictly scoped to ctx.principal.userId)
      // ---------------------------------------------------------------------
      {
        method: "GET",
        path: "/my-payslips/summary",
        permission: "ext.payroll:read:own",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: PAYROLL_RUN_RECORD_TYPE,
            limit: 24,
          });
          const mySlips = rows
            .map((r) => ({ id: r.id, run: PayrollRunSchema.parse(r.data) }))
            .filter(({ run }) => run.status === "staged")
            .map(({ id, run }) => {
              const mine = run.lines.find((l) => l.userId === ctx.principal.userId);
              return mine ? { runId: id, periodMonth: run.periodMonth, line: mine } : null;
            })
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .sort((a, b) => b.periodMonth.localeCompare(a.periodMonth));

          const latest = mySlips[0];
          return jsonResponse({
            payslipCount: mySlips.length,
            latestPeriodMonth: latest?.periodMonth ?? "—",
            latestNetPay: latest?.line.netPay ?? "0.00",
            currency: latest?.line.currency ?? defaultCurrency,
          });
        },
      },
      {
        method: "GET",
        path: "/my-payslips",
        permission: "ext.payroll:read:own",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: PAYROLL_RUN_RECORD_TYPE,
            limit: 24,
          });
          const items = rows
            .map((r) => ({ id: r.id, run: PayrollRunSchema.parse(r.data) }))
            .filter(({ run }) => run.status === "staged")
            .map(({ id, run }) => {
              const mine = run.lines.find((l) => l.userId === ctx.principal.userId);
              if (!mine) return null;
              return {
                runId: id,
                periodMonth: run.periodMonth,
                payDate: run.payDate,
                currency: mine.currency,
                baseSalary: mine.baseSalary,
                allowances: mine.allowances,
                overtime: mine.overtime,
                bonus: mine.bonus,
                grossPay: mine.grossPay,
                ssoEmployee: mine.ssoEmployee,
                pvdEmployee: mine.pvdEmployee,
                pnd1Wht: mine.pnd1Wht,
                netPay: mine.netPay,
              };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .sort((a, b) => b.periodMonth.localeCompare(a.periodMonth));

          return jsonResponse({ items });
        },
      },
      {
        method: "GET",
        path: "/my-payslips/:runId/pdf",
        permission: "ext.payroll:read:own",
        async handler({ params }) {
          if (!ctx.pdfRenderer) {
            return jsonResponse(
              { code: "PDF_RENDERER_UNAVAILABLE", message: "PDF renderer is not configured." },
              503,
            );
          }
          const row = await ctx.storage.get(PAYROLL_RUN_RECORD_TYPE, params.runId!);
          if (!row) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payslip not found." }, 404);
          }
          const run = PayrollRunSchema.parse(row.data);
          if (run.status !== "staged") {
            return jsonResponse({ code: "NOT_FOUND", message: "Payslip not found." }, 404);
          }
          const mine = run.lines.find((l) => l.userId === ctx.principal.userId);
          if (!mine) {
            return jsonResponse({ code: "NOT_FOUND", message: "Payslip not found." }, 404);
          }

          const templatePath =
            typeof ctx.config?.payslipTemplatePath === "string"
              ? ctx.config.payslipTemplatePath
              : resolve(process.cwd(), "packages/runtime/templates/payslip.typ");
          const rootDir =
            typeof ctx.config?.payslipRootDir === "string"
              ? ctx.config.payslipRootDir
              : resolve(process.cwd(), "packages/runtime/templates");
          const fontDirs = Array.isArray(ctx.config?.payslipFontDirs)
            ? (ctx.config.payslipFontDirs as string[])
            : [resolve(process.cwd(), "packages/pack-th/fonts")];

          const entityLegalName =
            typeof ctx.config?.entityLegalName === "string" && ctx.config.entityLegalName
              ? ctx.config.entityLegalName
              : "ZeroERP Employer";
          const entityTaxId =
            typeof ctx.config?.entityTaxId === "string" ? ctx.config.entityTaxId : "";

          const totalDeductions = new Decimal(mine.ssoEmployee)
            .plus(mine.pvdEmployee)
            .plus(mine.pnd1Wht)
            .toFixed(2);

          const pdfBytes = await ctx.pdfRenderer.render({
            templatePath,
            rootDir,
            fontDirs,
            data: {
              employerName: entityLegalName,
              employerTaxId: entityTaxId,
              periodMonth: run.periodMonth,
              payDate: run.payDate,
              employeeName: mine.displayName,
              employeeCode: mine.employeeCode || "-",
              currency: mine.currency,
              baseSalary: mine.baseSalary,
              allowances: mine.allowances,
              overtime: mine.overtime,
              bonus: mine.bonus,
              grossPay: mine.grossPay,
              ssoEmployee: mine.ssoEmployee,
              pvdEmployee: mine.pvdEmployee,
              pnd1Wht: mine.pnd1Wht,
              totalDeductions,
              netPay: mine.netPay,
              bankName: mine.bankName || "-",
              bankAccountNo: mine.bankAccountNo || "-",
            },
          });

          return new Response(Buffer.from(pdfBytes), {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              "content-disposition": `attachment; filename="payslip-${run.periodMonth}.pdf"`,
            },
          });
        },
      },
    ]);
  },

  registerMcpTools(ctx) {
    return [
      {
        name: "list_payroll_runs",
        description:
          "List monthly payroll runs with aggregate totals only (no individual salaries or national IDs).",
        inputSchema: z.object({
          limit: z.number().int().min(1).max(50).default(12),
        }),
        readOnly: true,
        async execute(rawArgs) {
          const { limit } = z
            .object({ limit: z.number().int().min(1).max(50).default(12) })
            .parse(rawArgs);
          if (!ctx.storage) {
            return { markdown: "Module storage is unavailable for `ext.payroll`." };
          }
          const rows = await ctx.storage.list({ recordType: PAYROLL_RUN_RECORD_TYPE, limit });
          if (rows.length === 0) {
            return { markdown: "No payroll runs found for this entity." };
          }
          const sorted = rows
            .map((r) => PayrollRunSchema.parse(r.data))
            .sort((a, b) => b.periodMonth.localeCompare(a.periodMonth));
          const lines = sorted.map(
            (r) =>
              `- **${r.periodMonth}** (${r.status}, rev ${r.revision}): ${r.employeeCount} employees | Gross ${r.totalGross} ${r.currency} | SSF Emp ${r.totalSsoEmployee} | PND.1 ${r.totalPnd1Wht} | Net ${r.totalNetPay} ${r.currency}`,
          );
          return { markdown: `### Payroll Runs\n${lines.join("\n")}` };
        },
      },
      {
        name: "get_payroll_summary",
        description:
          "Return aggregate payroll totals across runs for the current entity (zero PII or individual salaries).",
        inputSchema: z.object({}),
        readOnly: true,
        async execute() {
          if (!ctx.storage) {
            return { markdown: "Module storage is unavailable for `ext.payroll`." };
          }
          const rows = await ctx.storage.list({ recordType: PAYROLL_RUN_RECORD_TYPE, limit: 100 });
          const runs = rows.map((r) => PayrollRunSchema.parse(r.data));
          const totalGross = runs.reduce((acc, r) => acc.plus(r.totalGross), new Decimal(0));
          const totalNet = runs.reduce((acc, r) => acc.plus(r.totalNetPay), new Decimal(0));
          const totalPnd1 = runs.reduce((acc, r) => acc.plus(r.totalPnd1Wht), new Decimal(0));
          const totalSso = runs.reduce(
            (acc, r) => acc.plus(r.totalSsoEmployee).plus(r.totalSsoEmployer),
            new Decimal(0),
          );
          const currency = runs[0]?.currency ?? "THB";
          return {
            markdown: [
              "### Payroll Summary (Aggregate Only)",
              `- Total Runs: ${runs.length}`,
              `- Cumulative Gross: ${totalGross.toFixed(2)} ${currency}`,
              `- Cumulative PND.1 WHT: ${totalPnd1.toFixed(2)} ${currency}`,
              `- Cumulative SSF (Emp + Er): ${totalSso.toFixed(2)} ${currency}`,
              `- Cumulative Net Pay: ${totalNet.toFixed(2)} ${currency}`,
            ].join("\n"),
          };
        },
      },
    ];
  },

  registerCliCommands() {
    return [
      {
        name: "list-runs",
        description: "List monthly payroll runs (aggregate totals only)",
        argsSchema: z.object({ limit: z.number().int().min(1).max(100).default(24) }),
        async run(args, ctx) {
          const limit = typeof args.limit === "number" ? args.limit : 24;
          const rows = await ctx.storage.list({ recordType: PAYROLL_RUN_RECORD_TYPE, limit });
          return rows
            .map((r) => toRunSummaryRow(r))
            .sort((a, b) => b.periodMonth.localeCompare(a.periodMonth));
        },
      },
    ];
  },

  skills: [
    {
      id: "payroll-assistant",
      name: "Thai Payroll & Statutory Reporting",
      description: "Inspect aggregate monthly payroll runs, SSF totals, and PND.1 WHT obligations.",
      instructionsMarkdown: [
        "Use `list_payroll_runs` and `get_payroll_summary` to inspect aggregate monthly payroll totals.",
        "These tools intentionally omit individual employee salaries and national IDs.",
        "Never attempt to post payroll journals directly; human approval is required in Drafts Inbox.",
      ].join("\n"),
    },
  ],
});
