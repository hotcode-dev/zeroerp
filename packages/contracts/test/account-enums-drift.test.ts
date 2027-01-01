import { describe, expect, test } from "bun:test";
import { AccountTypeSchema, NormalBalanceSchema } from "../src/index.ts";
import type { CoaSeedAccount } from "../src/localization.ts";
import type { McpCreateAccountInput, TrialBalanceRow } from "../src/ports.ts";
import type { AccountType, NormalBalance } from "../src/primitives.ts";

// Exact type equality via the conditional-type identity trick (same convention
// as packages/runtime/test/mcp-master-data-input-contracts.test.ts). The
// account-type / normal-balance unions used to be hand-written at five
// production sites; when a value is added to the DB CHECK constraint, the
// hand-written copies drift silently. The sites now annotate the canonical
// types, and the guards below fail `typecheck` (TS2344) the moment either
// side re-inlines or drifts.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails with TS2344 ("Type 'false'
// does not satisfy the constraint 'true'").
type Assert<T extends true> = T;

// Canonical-side pins: each canonical type must be exactly the literal union
// the DB CHECK constraint (migration 0003) allows. A contracts-side enum
// change breaks typecheck here until the consumers are consciously revisited.
type _GuardAccountType = Assert<
  Equals<AccountType, "asset" | "liability" | "equity" | "revenue" | "expense">
>;
type _GuardNormalBalance = Assert<Equals<NormalBalance, "debit" | "credit">>;

// Consumer-side pins: the interfaces that used to hand-write the unions must
// keep annotating the canonical types — re-inlining a hand-written union (or
// widening/narrowing one) breaks typecheck here.
type _GuardCoaSeedAccountType = Assert<Equals<CoaSeedAccount["accountType"], AccountType>>;
type _GuardCoaSeedAccountNormalBalance = Assert<
  Equals<CoaSeedAccount["normalBalance"], NormalBalance>
>;
type _GuardTrialBalanceRowType = Assert<Equals<TrialBalanceRow["accountType"], AccountType>>;
type _GuardMcpCreateAccountType = Assert<Equals<McpCreateAccountInput["accountType"], AccountType>>;
type _GuardMcpCreateAccountNormalBalance = Assert<
  Equals<McpCreateAccountInput["normalBalance"], NormalBalance>
>;

describe("account enum schemas — single source of truth", () => {
  test("AccountTypeSchema accepts exactly the five canonical account types", () => {
    for (const value of ["asset", "liability", "equity", "revenue", "expense"]) {
      expect(AccountTypeSchema.safeParse(value).success).toBe(true);
    }
  });

  test("AccountTypeSchema rejects everything else (DB CHECK boundary preserved)", () => {
    const invalid = [
      "contra",
      "current",
      "assets",
      "",
      "Asset",
      "asset ",
      " asset",
      null,
      undefined,
      42,
    ];
    for (const value of invalid) {
      expect(AccountTypeSchema.safeParse(value).success).toBe(false);
    }
  });

  test("NormalBalanceSchema accepts exactly the two canonical balances", () => {
    for (const value of ["debit", "credit"]) {
      expect(NormalBalanceSchema.safeParse(value).success).toBe(true);
    }
  });

  test("NormalBalanceSchema rejects everything else (DB CHECK boundary preserved)", () => {
    const invalid = ["cash", "accrual", "sides", "", "Debit", "debit ", null, undefined, 42, 0];
    for (const value of invalid) {
      expect(NormalBalanceSchema.safeParse(value).success).toBe(false);
    }
  });
});
