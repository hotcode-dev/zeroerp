import type { CoaSeedPlan } from "@zeroerp/contracts/server";

/**
 * IFRS / US GAAP global Chart of Accounts covering all 22 `SystemAccountRole` bindings.
 * VAT accounts are marked `inactiveInNonVat: true`; `AccountService.seedCoa()` keeps
 * `VAT_OUTPUT` (2200 Sales Tax / Output VAT Payable) active for `sales_tax` entities.
 */
export function buildGlobalCoaTemplate(): CoaSeedPlan {
  return {
    accounts: [
      // Assets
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

      // Liabilities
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

      // Equity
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

      // Revenue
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

      // Expenses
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
