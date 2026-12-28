import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PROCUREMENT_SOURCE = join(REPO_ROOT, "packages", "core", "src", "procurement.service.ts");
const SOURCING_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "procurement-sourcing.service.ts",
);
const CONTRACTS_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "procurement.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-c2bc8fbb: the byte-identical APPROVAL_ROLE_RANK copy
 * in procurement-sourcing.service.ts was deleted; both services now share the
 * single exported definition (and approvalRoleSatisfies helper) in
 * procurement.service.ts (Ponytail Rung 2: code reuse).
 *
 * Re-declaring the map in the sourcing service would silently drift the two
 * approval gates apart again; inlining the raw `<` comparison at the PR gate
 * would re-diverge from the PO gate's helper call. Both approval gates must
 * keep routing through the shared helper, and the bracket-role max expression
 * must keep indexing the shared map.
 *
 * The contracts enums are the type-safety precondition: ApprovalRequiredRole
 * ("accountant"|"admin"|"owner") must stay a strict subset of
 * ProcurementActorRole so the shared map indexes identically at every call
 * site. Asserted here so a drive-by edit into the contracts file fails.
 */
describe("APPROVAL_ROLE_RANK single source of truth (zf-hdz-c2bc8fbb)", () => {
  test("procurement.service.ts exports the shared rank map and satisfies helper", () => {
    const src = readSource(PROCUREMENT_SOURCE);
    expect(src).toContain(
      "export const APPROVAL_ROLE_RANK: Readonly<Record<ProcurementActorRole, number>> = {",
    );
    // Pin the semantics: member < accountant < admin < owner.
    expect(src).toContain("member: 1,");
    expect(src).toContain("accountant: 2,");
    expect(src).toContain("admin: 3,");
    expect(src).toContain("owner: 4,");
    expect(src).toContain("export function approvalRoleSatisfies(");
    expect(src).toContain(
      "return APPROVAL_ROLE_RANK[actualRole] >= APPROVAL_ROLE_RANK[requiredRole];",
    );
    // Exactly one declaration repo-wide (in this file) — no silent re-add.
    expect(countLiteral(src, "const APPROVAL_ROLE_RANK")).toBe(1);
  });

  test("procurement-sourcing.service.ts no longer declares the map", () => {
    const src = readSource(SOURCING_SOURCE);
    // Removed content is absent: the duplicate const and its rank literals.
    expect(src, "the byte-identical copy was deleted; do not reintroduce it").not.toContain(
      "const APPROVAL_ROLE_RANK",
    );
    expect(src).not.toContain("member: 1");
    // The PR gate must not regress to the raw rank comparison.
    expect(src).not.toContain("APPROVAL_ROLE_RANK[input.approverRole] <");
    // Both symbols are imported from the shared source.
    expect(src).toContain("APPROVAL_ROLE_RANK,");
    expect(src).toContain("approvalRoleSatisfies,");
    // Remaining map usages: the import + the bracket-role max expression
    // (two index reads on that one line) — exactly 3 occurrences.
    expect(countLiteral(src, "APPROVAL_ROLE_RANK")).toBe(3);
  });

  test("both approval gates route through the shared helper", () => {
    const procSrc = readSource(PROCUREMENT_SOURCE);
    const sourcingSrc = readSource(SOURCING_SOURCE);
    // PO gate (procurement.service.ts) and PR gate (procurement-sourcing.service.ts)
    // now use the identical helper call.
    const gateLine = "if (!approvalRoleSatisfies(input.approverRole, requiredRole)) {";
    expect(procSrc).toContain(gateLine);
    expect(sourcingSrc).toContain(gateLine);
    // Occurrence counts: procurement.service.ts = helper definition + PO gate;
    // sourcing = import + PR gate.
    expect(countLiteral(procSrc, "approvalRoleSatisfies")).toBe(2);
    expect(countLiteral(sourcingSrc, "approvalRoleSatisfies")).toBe(2);
    // Kept adjacent structure: the bracket-role max expression survives in both
    // services, indexing the shared map (guards against an over-broad delete).
    const bracketLine =
      "existingRole && APPROVAL_ROLE_RANK[existingRole] > APPROVAL_ROLE_RANK[bracketRole]";
    expect(countLiteral(procSrc, bracketLine)).toBe(1);
    expect(countLiteral(sourcingSrc, bracketLine)).toBe(1);
  });

  test("contracts role enums unchanged (type-subset precondition)", () => {
    const src = readSource(CONTRACTS_SOURCE);
    // Out-of-scope file untouched: the type-subset precondition that makes the
    // shared map index identically at every call site must survive.
    expect(src).toContain('.enum(["accountant", "admin", "owner"])');
    expect(src).toContain('.enum(["member", "accountant", "admin", "owner"])');
  });
});
