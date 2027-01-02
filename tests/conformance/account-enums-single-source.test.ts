import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AccountTypeSchema, NormalBalanceSchema } from "@zeroerp/contracts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PRIMITIVES_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "primitives.ts");
const LOCALIZATION_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "localization.ts");
const PORTS_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "ports.ts");
const ACCOUNTS_SERVICE_SOURCE = join(REPO_ROOT, "packages", "ledger", "src", "accounts.service.ts");
const LEDGER_ADMIN_DIALOGS_SOURCE = join(
  REPO_ROOT,
  "apps",
  "app",
  "src",
  "lib",
  "components",
  "LedgerAdminDialogs.svelte",
);
const MIGRATION_0003_SOURCE = join(
  REPO_ROOT,
  "packages",
  "db",
  "migrations",
  "0003_ledger_schema.sql",
);

const ACCOUNT_TYPE_UNION = '"asset" | "liability" | "equity" | "revenue" | "expense"';
const NORMAL_BALANCE_UNION = '"debit" | "credit"';

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/** Extract the quoted values of a `column TEXT NOT NULL CHECK (column IN (...))` clause. */
function checkConstraintValues(sql: string, column: string): string[] {
  const match = sql.match(
    new RegExp(`${column}\\s+TEXT NOT NULL CHECK \\(${column} IN \\(([^)]*)\\)\\)`),
  );
  const inner = match![1]!;
  return [...inner.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

/**
 * Guard for task zf-hdz-68175316: the account-type / normal-balance unions were
 * hand-written inline at five production sites while every other domain enum is
 * single-sourced as a zod schema in packages/contracts/src/primitives.ts. The
 * sites (CoaSeedAccount, TrialBalanceRow, McpCreateAccountInput,
 * AccountService.createAccount input, LedgerAdminDialogs $state) now consume
 * the canonical AccountType / NormalBalance types — Ponytail Rung 2: single
 * source of truth. Re-inlining any literal would silently re-diverge the
 * contract types from each other and from the DB CHECK constraint.
 *
 * The true source of the domain values is the ledger.accounts CHECK constraint
 * in migration 0003 — the canonical schema options are asserted against it
 * below, and the five sites are pinned by source inspection. Type-level drift
 * guards (Equals<Canonical, field>) live in
 * packages/contracts/test/account-enums-drift.test.ts and
 * packages/ledger/test/account-service-input-contracts.test.ts, where
 * `bun run typecheck` enforces them.
 */
describe("account enums single source of truth (zf-hdz-68175316)", () => {
  test("contracts primitives keep the canonical definitions (single source)", () => {
    const src = readSource(PRIMITIVES_SOURCE);
    // The canonical enums + meta ids must survive so every consumer resolves
    // one contract (and future .openapi() registrations hoist the same values).
    expect(src).toContain('.enum(["asset", "liability", "equity", "revenue", "expense"])');
    expect(src).toContain('.meta({ id: "AccountType" })');
    expect(src).toContain("export type AccountType = z.infer<typeof AccountTypeSchema>;");
    expect(src).toContain('.enum(["debit", "credit"])');
    expect(src).toContain('.meta({ id: "NormalBalance" })');
    expect(src).toContain("export type NormalBalance = z.infer<typeof NormalBalanceSchema>;");
  });

  test("schema options ARE the DB CHECK constraint values (migration 0003)", () => {
    const sql = readSource(MIGRATION_0003_SOURCE);
    const accountTypeValues = checkConstraintValues(sql, "account_type");
    const normalBalanceValues = checkConstraintValues(sql, "normal_balance");
    // Independent pin of the statutory values (order = migration declaration order).
    expect(accountTypeValues).toEqual(["asset", "liability", "equity", "revenue", "expense"]);
    expect(normalBalanceValues).toEqual(["debit", "credit"]);
    // The canonical schemas must never drift from the constraint they mirror.
    expect(AccountTypeSchema.options).toEqual(accountTypeValues);
    expect(NormalBalanceSchema.options).toEqual(normalBalanceValues);
  });

  test("contracts interfaces consume the canonical types; inline unions are gone", () => {
    for (const path of [LOCALIZATION_SOURCE, PORTS_SOURCE]) {
      const src = readSource(path);
      expect(src, "canonical types are imported from primitives.ts").toContain("AccountType,");
      expect(src).toContain("NormalBalance,");
      // Removed content is absent: do not reintroduce the inline re-implementations.
      expect(src, "inline account-type union was deleted; do not reintroduce it").not.toContain(
        ACCOUNT_TYPE_UNION,
      );
      expect(src, "inline normal-balance union was deleted; do not reintroduce it").not.toContain(
        NORMAL_BALANCE_UNION,
      );
    }
    // CoaSeedAccount (localization.ts): one field site each.
    const loc = readSource(LOCALIZATION_SOURCE);
    expect(countLiteral(loc, "accountType: AccountType;")).toBe(1);
    expect(countLiteral(loc, "normalBalance: NormalBalance;")).toBe(1);
    // TrialBalanceRow + McpCreateAccountInput (ports.ts): two accountType sites.
    const ports = readSource(PORTS_SOURCE);
    expect(countLiteral(ports, "accountType: AccountType;")).toBe(2);
    expect(countLiteral(ports, "normalBalance: NormalBalance;")).toBe(1);
  });

  test("ledger AccountService.createAccount input uses the canonical types", () => {
    const src = readSource(ACCOUNTS_SERVICE_SOURCE);
    expect(src).toContain("type AccountType,");
    expect(src).toContain("type NormalBalance,");
    expect(src, "inline account-type union was deleted; do not reintroduce it").not.toContain(
      ACCOUNT_TYPE_UNION,
    );
    expect(src, "inline normal-balance union was deleted; do not reintroduce it").not.toContain(
      NORMAL_BALANCE_UNION,
    );
    expect(countLiteral(src, "accountType: AccountType;")).toBe(1);
    expect(countLiteral(src, "normalBalance: NormalBalance;")).toBe(1);
  });

  test("SPA ledger admin dialog uses the canonical types", () => {
    const src = readSource(LEDGER_ADMIN_DIALOGS_SOURCE);
    expect(src).toContain(
      'import { type AccountType, type NormalBalance, fiscalPeriodEnd, todayFiscalDate } from "@zeroerp/contracts";',
    );
    expect(src, "inline account-type union was deleted; do not reintroduce it").not.toContain(
      ACCOUNT_TYPE_UNION,
    );
    expect(src, "inline normal-balance union was deleted; do not reintroduce it").not.toContain(
      NORMAL_BALANCE_UNION,
    );
    expect(countLiteral(src, '$state<AccountType>("expense")')).toBe(1);
    expect(countLiteral(src, '$state<NormalBalance>("debit")')).toBe(1);
  });
});
