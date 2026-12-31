import { describe, expect, test } from "bun:test";
import type { AccountType, NormalBalance } from "@zeroerp/contracts";
import { AccountService } from "../src/accounts.service.ts";

// Exact type equality via the conditional-type identity trick (same convention
// as the port-level guards in this file's sibling suite). AccountService's
// method parameters are checked bivariantly at call sites, so an inline shape
// re-declared on the implementation could silently drift WIDER than the
// canonical @zeroerp/contracts types with no error — a data-integrity hazard
// on the ledger master-data surface (accounts).
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails `bun run typecheck` with
// TS2344 ("Type 'false' does not satisfy the constraint 'true'").
type Assert<T extends true> = T;

// Implementation-side guards: createAccount's accepted input fields must be
// exactly the canonical named types. Each alias breaks typecheck (TS2344) the
// moment the service re-inlines, widens, or narrows one of the shapes.
type _GuardCreateAccountAccountType = Assert<
  Equals<AccountType, Parameters<AccountService["createAccount"]>[1]["accountType"]>
>;
type _GuardCreateAccountNormalBalance = Assert<
  Equals<NormalBalance, Parameters<AccountService["createAccount"]>[1]["normalBalance"]>
>;

describe("AccountService.createAccount input — single source of truth", () => {
  test("createAccount still accepts the account input after the type-level dedupe", () => {
    // AccountService has no constructor dependencies, so plain construction is
    // safe here — no transaction is opened until a method is invoked.
    const service = new AccountService();
    expect(typeof service.createAccount).toBe("function");
  });
});
