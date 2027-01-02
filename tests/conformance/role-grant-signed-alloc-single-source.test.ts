import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const MODULE_REGISTRY_SOURCE = join(REPO_ROOT, "packages", "runtime", "src", "module-registry.ts");
const BANK_RECON_SOURCE = join(
  REPO_ROOT,
  "packages",
  "runtime",
  "src",
  "bank-reconciliation.service.ts",
);
const USER_ROLE_SOURCE = join(REPO_ROOT, "apps", "api", "src", "services", "user-role.service.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-e9bba3ce: two Rung-2 single-source dedupes in
 * packages/runtime/src. (1) The byte-identical `sys.role_permissions`
 * grant loops in both `contributedRoles` and `defaultRoleGrants` branches of
 * `syncModuleRolesOnce` were collapsed onto one private class helper
 * `grantRolePermissions` (same insert, same onConflict doNothing, sequential
 * per-permission awaits). (2) The byte-identical direction-signed allocation
 * ternaries in `settleAndLinkStatementLine` (netCashTx) and
 * `bookBankTransactionAndLink` (amountTx) were collapsed onto one module-level
 * `signedAllocTx` helper. No behavior change: same field set, same
 * abs/negated 2-decimal semantics, same call ordering.
 *
 * Re-inlining either loop/ternary at a call site would silently drift the two
 * write paths apart again. Both sites must keep routing through their single
 * helper, and the out-of-scope apps/api user-role.service.ts delete-then-insert
 * loops (different package, no onConflict) must stay untouched.
 */
describe("role grant + signed alloc single source of truth (zf-hdz-e9bba3ce)", () => {
  test("grantRolePermissions is defined exactly once as a class private method", () => {
    const src = readSource(MODULE_REGISTRY_SOURCE);
    expect(countLiteral(src, "private async grantRolePermissions(")).toBe(1);
    // It must stay a class method, never a module-level function.
    expect(src).not.toContain("function grantRolePermissions(");
  });

  test("both syncModuleRolesOnce branches route through the helper with their own permission source", () => {
    const src = readSource(MODULE_REGISTRY_SOURCE);
    expect(countLiteral(src, "await this.grantRolePermissions(")).toBe(2);
    // The only semantic difference between the old loops was the permission
    // source; each branch must keep its own (roleDef.permissions vs permissions).
    expect(
      countLiteral(src, "this.grantRolePermissions(tx, orgId, roleRow.id, roleDef.permissions)"),
    ).toBe(1);
    expect(countLiteral(src, "this.grantRolePermissions(tx, orgId, roleRow.id, permissions)")).toBe(
      1,
    );
  });

  test("the helper keeps the exact insert + onConflict-doNothing field set", () => {
    const src = readSource(MODULE_REGISTRY_SOURCE);
    // Single source of truth: the old inline loops are gone.
    expect(countLiteral(src, 'insertInto("sys.role_permissions")')).toBe(1);
    expect(
      countLiteral(src, '.onConflict((oc) => oc.columns(["role_id", "permission"]).doNothing())'),
    ).toBe(1);
    expect(countLiteral(src, ".values({ org_id: orgId, role_id: roleId, permission })")).toBe(1);
    // The defaultRoleGrants lock-skip guard survives the dedupe.
    expect(countLiteral(src, "if (!roleRow || roleRow.is_locked) continue;")).toBe(1);
    // The contributedRoles sys.roles upsert is untouched.
    expect(countLiteral(src, 'insertInto("sys.roles")')).toBe(1);
  });

  test("out-of-scope apps/api user-role.service.ts keeps its own delete-then-insert loops", () => {
    const src = readSource(USER_ROLE_SOURCE);
    // Different package, different semantics (no onConflict doNothing): the
    // runtime helper must not leak across the package boundary.
    expect(src).not.toContain("grantRolePermissions");
    expect(countLiteral(src, 'insertInto("sys.role_permissions")')).toBe(2);
  });

  test("signedAllocTx is defined exactly once at module level, not exported", () => {
    const src = readSource(BANK_RECON_SOURCE);
    expect(countLiteral(src, "function signedAllocTx(")).toBe(1);
    expect(src).not.toContain("export function signedAllocTx(");
    // 1 definition + exactly 2 call sites (settle + book).
    expect(countLiteral(src, "signedAllocTx(")).toBe(3);
  });

  test("both methods route through the helper with their own amount field", () => {
    const src = readSource(BANK_RECON_SOURCE);
    expect(countLiteral(src, "signedAllocTx(input.direction, input.netCashTx)")).toBe(1);
    expect(countLiteral(src, "signedAllocTx(input.direction, input.amountTx)")).toBe(1);
  });

  test("inline direction ternaries are gone; the helper keeps abs/negated 2-decimal semantics", () => {
    const src = readSource(BANK_RECON_SOURCE);
    // The `? ` arm prefix distinguishes the removed ternaries from the
    // unrelated `new Decimal(input.amountTx).abs()` in matchPreVatWhtAmount.
    expect(countLiteral(src, "? new Decimal(input.netCashTx)")).toBe(0);
    expect(countLiteral(src, "? new Decimal(input.amountTx)")).toBe(0);
    const start = src.indexOf("function signedAllocTx(");
    const end = src.indexOf("export class StatementValidationError");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const helper = src.slice(start, end);
    expect(helper).toContain('direction === "inbound"');
    // The 2-decimal formatting now routes through the toDec2 single-source
    // helper (zf-hdz-bdbe6428); the abs/negated semantics pinned here are
    // unchanged — only the implicit-default toFixed(2) call was converted.
    expect(helper).toContain("toDec2(new Decimal(amountTx).abs())");
    expect(helper).toContain("toDec2(new Decimal(amountTx).abs().negated())");
  });

  test("the one-line side ternaries stay inline (explicitly out of scope)", () => {
    const src = readSource(BANK_RECON_SOURCE);
    // settleAndLinkStatementLine + bookBankTransactionAndLink each keep their
    // single-line preamble ternary — not folded into a helper family (Rung 6).
    expect(countLiteral(src, 'side: input.direction === "inbound" ? "ar" : "ap"')).toBe(2);
  });
});
