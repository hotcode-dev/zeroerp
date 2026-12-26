import { newUuidV7, type TaxRegime } from "@zeroerp/contracts";
import type { CoaSeedPlan } from "@zeroerp/contracts/server";
import type pg from "pg";

export type DefaultCoaPackId = "pack.th" | "pack.global";

/**
 * Default Chart of Accounts templates mirrored from `@zeroerp/pack-th` and `@zeroerp/pack-global`
 * so `@zeroerp/db` bootstrap/seed utilities can seed `ledger.accounts` and
 * `ledger.entity_system_accounts` without violating layer dependency boundaries.
 */
export function getDefaultCoaPlan(packId: DefaultCoaPackId): CoaSeedPlan {
  if (packId === "pack.th") {
    return {
      accounts: [
        {
          code: "1110",
          nameEn: "Cash & Bank",
          nameLocal: "เงินสดและเงินฝากธนาคาร",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "CASH_DEFAULT",
        },
        {
          code: "1119",
          nameEn: "Cash in Transit",
          nameLocal: "เงินระหว่างโอน",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "PAYOUT_CLEARING",
        },
        {
          code: "1120",
          nameEn: "Accounts Receivable",
          nameLocal: "ลูกหนี้การค้า",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "AR_CONTROL",
        },
        {
          code: "1130",
          nameEn: "Vendor Advances",
          nameLocal: "เงินมัดจำจ่ายล่วงหน้า",
          accountType: "asset",
          normalBalance: "debit",
          systemRole: "VENDOR_ADVANCES",
        },
        {
          code: "1151",
          nameEn: "Input VAT",
          nameLocal: "ภาษีซื้อ",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "VAT_INPUT",
          inactiveInNonVat: true,
        },
        {
          code: "1152",
          nameEn: "Deferred Input VAT",
          nameLocal: "ภาษีซื้อยังไม่ถึงกำหนด",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "VAT_INPUT_DEFERRED",
          inactiveInNonVat: true,
        },
        {
          code: "1155",
          nameEn: "Withholding Tax Receivable",
          nameLocal: "ภาษีเงินได้ถูกหัก ณ ที่จ่าย",
          accountType: "asset",
          normalBalance: "debit",
          isControlAccount: true,
          systemRole: "WHT_RECEIVABLE",
        },
        {
          code: "2110",
          nameEn: "Accounts Payable",
          nameLocal: "เจ้าหนี้การค้า",
          accountType: "liability",
          normalBalance: "credit",
          isControlAccount: true,
          systemRole: "AP_CONTROL",
        },
        {
          code: "2120",
          nameEn: "Customer Advance Deposits",
          nameLocal: "เงินรับล่วงหน้าจากลูกค้า",
          accountType: "liability",
          normalBalance: "credit",
          systemRole: "ADVANCE_DEPOSIT_LIABILITY",
        },
        {
          code: "2151",
          nameEn: "Output VAT Payable",
          nameLocal: "ภาษีขาย",
          accountType: "liability",
          normalBalance: "credit",
          isControlAccount: true,
          systemRole: "VAT_OUTPUT",
          inactiveInNonVat: true,
        },
        {
          code: "2152",
          nameEn: "Deferred Output VAT",
          nameLocal: "ภาษีขายยังไม่ถึงกำหนด",
          accountType: "liability",
          normalBalance: "credit",
          isControlAccount: true,
          systemRole: "VAT_OUTPUT_DEFERRED",
          inactiveInNonVat: true,
        },
        {
          code: "2155",
          nameEn: "Withholding Tax Payable",
          nameLocal: "ภาษีเงินได้หัก ณ ที่จ่ายค้างจ่าย",
          accountType: "liability",
          normalBalance: "credit",
          isControlAccount: true,
          systemRole: "WHT_PAYABLE",
        },
        {
          code: "2160",
          nameEn: "Social Security Payable",
          nameLocal: "เงินสมทบประกันสังคมค้างจ่าย",
          accountType: "liability",
          normalBalance: "credit",
        },
        {
          code: "2165",
          nameEn: "Accrued Net Payroll Payable",
          nameLocal: "เงินเดือนค้างจ่าย",
          accountType: "liability",
          normalBalance: "credit",
        },
        {
          code: "2166",
          nameEn: "Provident Fund Payable",
          nameLocal: "กองทุนสำรองเลี้ยงชีพค้างจ่าย",
          accountType: "liability",
          normalBalance: "credit",
        },
        {
          code: "3100",
          nameEn: "Owner / Share Capital",
          nameLocal: "ทุนเรือนหุ้น / ทุนเจ้าของกิจการ",
          accountType: "equity",
          normalBalance: "credit",
          systemRole: "OWNER_EQUITY",
        },
        {
          code: "3200",
          nameEn: "Retained Earnings",
          nameLocal: "กำไรสะสม",
          accountType: "equity",
          normalBalance: "credit",
          systemRole: "RETAINED_EARNINGS",
        },
        {
          code: "3900",
          nameEn: "Opening Balance Equity",
          nameLocal: "ยอดยกมาเริ่มต้น",
          accountType: "equity",
          normalBalance: "credit",
          systemRole: "OPENING_BALANCE_EQUITY",
        },
        {
          code: "4100",
          nameEn: "Service Revenue",
          nameLocal: "รายได้จากการให้บริการ",
          accountType: "revenue",
          normalBalance: "credit",
        },
        {
          code: "4200",
          nameEn: "Goods Sales Revenue",
          nameLocal: "รายได้จากการขายสินค้า",
          accountType: "revenue",
          normalBalance: "credit",
        },
        {
          code: "4910",
          nameEn: "Realized FX Gain",
          nameLocal: "กำไรจากอัตราแลกเปลี่ยนที่เกิดขึ้นจริง",
          accountType: "revenue",
          normalBalance: "credit",
          systemRole: "FX_GAIN_REALIZED",
        },
        {
          code: "4920",
          nameEn: "Unrealized FX Gain",
          nameLocal: "กำไรจากอัตราแลกเปลี่ยนที่ยังไม่เกิดขึ้นจริง",
          accountType: "revenue",
          normalBalance: "credit",
          systemRole: "FX_GAIN_UNREALIZED",
        },
        {
          code: "5100",
          nameEn: "Cost of Services & Software",
          nameLocal: "ต้นทุนบริการและซอฟต์แวร์",
          accountType: "expense",
          normalBalance: "debit",
        },
        {
          code: "5210",
          nameEn: "Operating Expenses",
          nameLocal: "ค่าใช้จ่ายในการดำเนินงาน",
          accountType: "expense",
          normalBalance: "debit",
        },
        {
          code: "5220",
          nameEn: "Bank & Transfer Fees",
          nameLocal: "ค่าธรรมเนียมธนาคาร",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "BANK_FEES_EXPENSE",
        },
        {
          code: "5230",
          nameEn: "Withholding Tax Absorbed Expense",
          nameLocal: "ค่าภาษีหัก ณ ที่จ่ายออกให้",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "WHT_ABSORBED_EXPENSE",
        },
        {
          code: "5240",
          nameEn: "Salaries & Wages Expense",
          nameLocal: "เงินเดือนและค่าจ้าง",
          accountType: "expense",
          normalBalance: "debit",
        },
        {
          code: "5245",
          nameEn: "Employer Social Security Expense",
          nameLocal: "เงินสมทบประกันสังคมส่วนนายจ้าง",
          accountType: "expense",
          normalBalance: "debit",
        },
        {
          code: "5246",
          nameEn: "Employer Provident Fund Expense",
          nameLocal: "เงินสมทบกองทุนสำรองเลี้ยงชีพส่วนนายจ้าง",
          accountType: "expense",
          normalBalance: "debit",
        },
        {
          code: "5910",
          nameEn: "Realized FX Loss",
          nameLocal: "ขาดทุนจากอัตราแลกเปลี่ยนที่เกิดขึ้นจริง",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "FX_LOSS_REALIZED",
        },
        {
          code: "5920",
          nameEn: "Unrealized FX Loss",
          nameLocal: "ขาดทุนจากอัตราแลกเปลี่ยนที่ยังไม่เกิดขึ้นจริง",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "FX_LOSS_UNREALIZED",
        },
        {
          code: "5990",
          nameEn: "Rounding Variance",
          nameLocal: "ผลต่างจากการปัดเศษ",
          accountType: "expense",
          normalBalance: "debit",
          systemRole: "ROUNDING_VARIANCE",
        },
      ],
    };
  }

  return {
    accounts: [
      {
        code: "1010",
        nameEn: "Cash & Bank (Default)",
        accountType: "asset",
        normalBalance: "debit",
        systemRole: "CASH_DEFAULT",
      },
      {
        code: "1020",
        nameEn: "Payout Clearing / Transit",
        accountType: "asset",
        normalBalance: "debit",
        systemRole: "PAYOUT_CLEARING",
      },
      {
        code: "1100",
        nameEn: "Accounts Receivable",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "AR_CONTROL",
      },
      {
        code: "1200",
        nameEn: "Vendor Advances & Deposits",
        accountType: "asset",
        normalBalance: "debit",
        systemRole: "VENDOR_ADVANCES",
      },
      {
        code: "1300",
        nameEn: "Input VAT Receivable",
        accountType: "asset",
        normalBalance: "debit",
        systemRole: "VAT_INPUT",
        inactiveInNonVat: true,
      },
      {
        code: "1310",
        nameEn: "Deferred Input VAT",
        accountType: "asset",
        normalBalance: "debit",
        systemRole: "VAT_INPUT_DEFERRED",
        inactiveInNonVat: true,
      },
      {
        code: "1320",
        nameEn: "Withholding Tax Receivable",
        accountType: "asset",
        normalBalance: "debit",
        systemRole: "WHT_RECEIVABLE",
      },
      {
        code: "2000",
        nameEn: "Accounts Payable",
        accountType: "liability",
        normalBalance: "credit",
        isControlAccount: true,
        systemRole: "AP_CONTROL",
      },
      {
        code: "2100",
        nameEn: "Customer Advances & Unearned Revenue",
        accountType: "liability",
        normalBalance: "credit",
        systemRole: "ADVANCE_DEPOSIT_LIABILITY",
      },
      {
        code: "2200",
        nameEn: "Sales Tax / Output VAT Payable",
        accountType: "liability",
        normalBalance: "credit",
        systemRole: "VAT_OUTPUT",
        inactiveInNonVat: true,
      },
      {
        code: "2210",
        nameEn: "Deferred Output VAT",
        accountType: "liability",
        normalBalance: "credit",
        systemRole: "VAT_OUTPUT_DEFERRED",
        inactiveInNonVat: true,
      },
      {
        code: "2300",
        nameEn: "Withholding Tax Payable",
        accountType: "liability",
        normalBalance: "credit",
        systemRole: "WHT_PAYABLE",
      },
      {
        code: "3000",
        nameEn: "Owner Equity / Share Capital",
        accountType: "equity",
        normalBalance: "credit",
        systemRole: "OWNER_EQUITY",
      },
      {
        code: "3100",
        nameEn: "Retained Earnings",
        accountType: "equity",
        normalBalance: "credit",
        systemRole: "RETAINED_EARNINGS",
      },
      {
        code: "3900",
        nameEn: "Opening Balance Equity",
        accountType: "equity",
        normalBalance: "credit",
        systemRole: "OPENING_BALANCE_EQUITY",
      },
      {
        code: "4000",
        nameEn: "Operating Revenue",
        accountType: "revenue",
        normalBalance: "credit",
      },
      {
        code: "4910",
        nameEn: "Realized Foreign Exchange Gain",
        accountType: "revenue",
        normalBalance: "credit",
        systemRole: "FX_GAIN_REALIZED",
      },
      {
        code: "4920",
        nameEn: "Unrealized Foreign Exchange Gain",
        accountType: "revenue",
        normalBalance: "credit",
        systemRole: "FX_GAIN_UNREALIZED",
      },
      {
        code: "5000",
        nameEn: "Cost of Goods & Services",
        accountType: "expense",
        normalBalance: "debit",
      },
      {
        code: "5100",
        nameEn: "Operating Expenses",
        accountType: "expense",
        normalBalance: "debit",
      },
      {
        code: "5200",
        nameEn: "Bank & Payment Processing Fees",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "BANK_FEES_EXPENSE",
      },
      {
        code: "5300",
        nameEn: "Absorbed Withholding Tax Expense",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "WHT_ABSORBED_EXPENSE",
      },
      {
        code: "5910",
        nameEn: "Realized Foreign Exchange Loss",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "FX_LOSS_REALIZED",
      },
      {
        code: "5920",
        nameEn: "Unrealized Foreign Exchange Loss",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "FX_LOSS_UNREALIZED",
      },
      {
        code: "5990",
        nameEn: "Rounding Variance",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "ROUNDING_VARIANCE",
      },
    ],
  };
}

/**
 * Idempotently seeds `ledger.accounts` and `ledger.entity_system_accounts` for a freshly created
 * or previously unseeded entity using a `pg.Client` inside an active transaction.
 */
export async function seedDefaultCoa(
  client: pg.Client,
  input: {
    orgId: string;
    entityId: string;
    packId: DefaultCoaPackId;
    taxRegime?: TaxRegime;
  },
): Promise<Record<string, string>> {
  const regime: TaxRegime = input.taxRegime ?? "non_vat";
  const plan = getDefaultCoaPlan(input.packId);
  const codeToId: Record<string, string> = {};

  for (const acct of plan.accounts) {
    const existing = await client.query<{ id: string; is_control_account: boolean }>(
      "SELECT id, is_control_account FROM ledger.accounts WHERE entity_id = $1 AND code = $2",
      [input.entityId, acct.code],
    );

    const id = existing.rows[0]?.id ?? newUuidV7();
    const keepActiveForSalesTax = regime === "sales_tax" && acct.systemRole === "VAT_OUTPUT";
    const isActive =
      !(acct.inactiveInNonVat && regime !== "vat_registered") || keepActiveForSalesTax;

    if (!existing.rows[0]) {
      await client.query(
        `INSERT INTO ledger.accounts
          (id, org_id, entity_id, code, name_en, name_local, account_type, normal_balance, is_control_account, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          input.orgId,
          input.entityId,
          acct.code,
          acct.nameEn,
          acct.nameLocal ?? null,
          acct.accountType,
          acct.normalBalance,
          acct.isControlAccount ?? false,
          isActive,
        ],
      );
    } else if (acct.isControlAccount && !existing.rows[0].is_control_account) {
      await client.query(
        "UPDATE ledger.accounts SET is_control_account = true WHERE entity_id = $1 AND id = $2",
        [input.entityId, id],
      );
    }

    codeToId[acct.code] = id;

    if (acct.systemRole) {
      await client.query(
        `INSERT INTO ledger.entity_system_accounts (org_id, entity_id, role, account_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (entity_id, role) DO NOTHING`,
        [input.orgId, input.entityId, acct.systemRole, id],
      );
    }
  }

  return codeToId;
}
