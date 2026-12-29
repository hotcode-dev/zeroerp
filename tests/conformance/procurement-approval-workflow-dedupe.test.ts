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

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-23fff967: four approval/budget workflow mechanics that
 * ProcurementSourcingService had re-implemented were collapsed onto shared
 * helpers in procurement.service.ts (Ponytail Rung 2: code reuse):
 *
 *   1. countActiveApproverUsers  — the SoD solo-owner 3-table approver-count
 *      query (org_memberships -> org_membership_roles -> roles), including the
 *      dead `r.slug` select column dropped while extracting.
 *   2. applyBudgetImpact         — the budget-category aggregation +
 *      check/escalate loop, with the per-flow line-amount field passed in as
 *      an extractor.
 *   3. setApprovalStatus         — the pending_approval / approved row writes
 *      parameterized by table + row id.
 *
 * Re-inlining any block at a call site would silently drift the PO and PR
 * workflow paths apart again (the original bug class: one path stamps a field
 * the other doesn't). Both services must keep routing through the shared
 * helpers, the error contracts (SOD_SELF_APPROVAL_FORBIDDEN 403 with the
 * per-flow message, escalate-only role bump) must stay intact, and the
 * sys.roles join powering the slug filter must survive.
 */
describe("procurement approval workflow single source of truth (zf-hdz-23fff967)", () => {
  test("SoD solo-owner approver-count query has one definition, both services route through it", () => {
    const procSrc = readSource(PROCUREMENT_SOURCE);
    const sourcingSrc = readSource(SOURCING_SOURCE);

    // Exactly one helper definition (procurement.service.ts).
    expect(
      countLiteral(
        procSrc,
        "async countActiveApproverUsers(tx: DbTx, orgId: string): Promise<number> {",
      ),
    ).toBe(1);
    // PO gate (enforceSodOrSoloOwner) and PR gate (approveRequisition) both call it.
    expect(countLiteral(procSrc, "this.countActiveApproverUsers(tx, orgId)")).toBe(1);
    expect(
      countLiteral(sourcingSrc, "this.procurement.countActiveApproverUsers(tx, input.orgId)"),
    ).toBe(1);

    // The 3-table join lives only in the helper — the sourcing re-implementation is gone.
    expect(countLiteral(procSrc, 'selectFrom("sys.org_memberships as om")')).toBe(1);
    expect(countLiteral(sourcingSrc, 'selectFrom("sys.org_memberships as om")')).toBe(0);
    // The dead select column is dropped; the helper selects only user_id.
    expect(countLiteral(procSrc, '"om.user_id", "r.slug"')).toBe(0);
    expect(countLiteral(procSrc, '.select(["om.user_id"])')).toBe(1);
    // The sys.roles join + slug IN filter must stay (they power the count).
    expect(countLiteral(procSrc, 'innerJoin("sys.roles as r"')).toBe(1);
    expect(countLiteral(procSrc, '.where("r.slug", "in", ["owner", "admin", "accountant"])')).toBe(
      1,
    );
    expect(countLiteral(sourcingSrc, '"owner", "admin", "accountant"')).toBe(0);
  });

  test("SoD semantics + error contract unchanged (owner-only fallback, 403, per-flow messages)", () => {
    const procSrc = readSource(PROCUREMENT_SOURCE);
    const sourcingSrc = readSource(SOURCING_SOURCE);

    // PO side: owner-role gate + <=1 solo-owner early return + the throw.
    expect(countLiteral(procSrc, 'if (approverRole === "owner") {')).toBe(1);
    expect(countLiteral(procSrc, "approverCount <= 1")).toBe(1);
    expect(countLiteral(procSrc, "creatorUserId !== approverUserId")).toBe(1);
    expect(countLiteral(procSrc, '"SOD_SELF_APPROVAL_FORBIDDEN",')).toBe(1);
    expect(
      countLiteral(
        procSrc,
        '"Separation of duties prevents the creator from approving their own procurement document."',
      ),
    ).toBe(1);

    // PR side: same owner-only fallback via the shared count, same 403 + message.
    expect(countLiteral(sourcingSrc, 'if (input.approverRole === "owner") {')).toBe(1);
    expect(countLiteral(sourcingSrc, "soloOwner = approverCount <= 1;")).toBe(1);
    expect(countLiteral(sourcingSrc, "if (!soloOwner) {")).toBe(1);
    expect(countLiteral(sourcingSrc, '"SOD_SELF_APPROVAL_FORBIDDEN",')).toBe(1);
    expect(
      countLiteral(
        sourcingSrc,
        '"Separation of duties prevents the requester from approving their own Purchase Requisition."',
      ),
    ).toBe(1);
  });

  test("budget check/escalate loop has one definition; per-flow amount field stays an extractor", () => {
    const procSrc = readSource(PROCUREMENT_SOURCE);
    const sourcingSrc = readSource(SOURCING_SOURCE);

    // Exactly one helper definition; both flows delegate (this. vs this.procurement.).
    expect(
      countLiteral(
        procSrc,
        "async applyBudgetImpact<TLine extends { budgetCategory: string | null }>(",
      ),
    ).toBe(1);
    expect(countLiteral(procSrc, "this.applyBudgetImpact(tx, {")).toBe(1);
    expect(countLiteral(sourcingSrc, "this.procurement.applyBudgetImpact(tx, {")).toBe(1);

    // The inline aggregation + check/escalate loops are gone from both files
    // except inside the single helper definition.
    expect(countLiteral(procSrc, "amountByCategory.set(cat, prev.plus(")).toBe(1);
    expect(countLiteral(sourcingSrc, "amountByCategory.set(cat, prev.plus(")).toBe(0);
    expect(countLiteral(procSrc, 'check.overrunPolicy === "escalate"')).toBe(1);
    expect(countLiteral(sourcingSrc, 'check.overrunPolicy === "escalate"')).toBe(0);
    expect(countLiteral(procSrc, "escalateApprovalRole(requiredRole)")).toBe(1);
    expect(countLiteral(sourcingSrc, "escalateApprovalRole(requiredRole)")).toBe(0);

    // The only per-flow difference was the line-amount field: each call site
    // keeps its own extractor (PO lineAmountTx vs PR estimatedLineAmountTx).
    expect(countLiteral(procSrc, "lineAmountTx: (l) => l.lineAmountTx,")).toBe(1);
    expect(countLiteral(sourcingSrc, "lineAmountTx: (l) => l.estimatedLineAmountTx,")).toBe(1);
  });

  test("approval status writes route through setApprovalStatus on both tables", () => {
    const procSrc = readSource(PROCUREMENT_SOURCE);
    const sourcingSrc = readSource(SOURCING_SOURCE);

    // One exported helper in procurement.service.ts; sourcing imports it.
    expect(countLiteral(procSrc, "export async function setApprovalStatus(")).toBe(1);
    expect(countLiteral(sourcingSrc, "  setApprovalStatus,")).toBe(1);
    // Two call sites per service: submit + approve (PO table / PR table).
    expect(countLiteral(procSrc, 'await setApprovalStatus(tx, "ops.purchase_orders"')).toBe(2);
    expect(
      countLiteral(sourcingSrc, 'await setApprovalStatus(tx, "ops.purchase_requisitions"'),
    ).toBe(2);

    // The old inline approved payload (approver + timestamps) is gone everywhere.
    expect(countLiteral(procSrc, "approved_by_user_id: input.approverUserId,")).toBe(0);
    expect(countLiteral(sourcingSrc, "approved_by_user_id: input.approverUserId,")).toBe(0);
    // The helper owns the approver stamp, keyed off the optional patch field.
    expect(countLiteral(procSrc, "approved_by_user_id: patch.approverUserId,")).toBe(1);
    expect(countLiteral(procSrc, "approved_at: now }")).toBe(1);
    // The old inline pending_approval payload (status + role + updated_at chain)
    // is gone from both files.
    const pendingFragment =
      'status: "pending_approval",\n        required_approval_role: requiredRole,\n        updated_at: new Date(),';
    expect(countLiteral(procSrc, pendingFragment)).toBe(0);
    expect(countLiteral(sourcingSrc, pendingFragment)).toBe(0);

    // Kept structure: the helper still filters by entity_id + id and stamps
    // status/required_approval_role/updated_at (guards against over-broad delete).
    const whereChain =
      '.where("entity_id", "=", entityId)\n    .where("id", "=", id)\n    .execute();';
    expect(countLiteral(procSrc, whereChain)).toBe(1);
    // The helper's full pending-approval payload (status + role + updated_at).
    const setPayload =
      "status: patch.status,\n      required_approval_role: patch.requiredRole,\n      updated_at: now,";
    expect(countLiteral(procSrc, setPayload)).toBe(1);
  });
});
