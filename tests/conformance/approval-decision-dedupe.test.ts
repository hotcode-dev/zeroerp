import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const APPROVALS_ROUTE = join(REPO_ROOT, "apps", "api", "src", "routes", "approvals.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Guard for task zf-hdz-01d58db1: the three near-identical approval-challenge
 * decision-recording blocks (single-step confirm, multi-step confirm, reject)
 * were collapsed onto the file-local `recordChallengeDecision` helper, which
 * performs the `sys.mcp_approval_challenges` UPDATE + `sys.audit_log` write as
 * one pair (Ponytail Rung 2: code reuse).
 *
 * The decision UPDATE fields and the audit metadata are a compliance-relevant
 * pair. Re-inlining any of the three blocks would re-diverge the pair (e.g. a
 * new decision field added to one block but not its audit counterpart); the
 * helper must stay the single definition and every site must keep routing
 * through it.
 *
 * The differing WHERE clauses are intentional concurrency semantics, NOT
 * accidental drift: only the multi-step confirm branch (which does not hold a
 * row lock) may carry the DB-level `status = 'pending'` guard via
 * `requirePendingGuard: true`. The single-step confirm and reject branches hold
 * a FOR UPDATE lock and check status in-memory, so they must NOT gain the DB
 * guard. Asserted here so a drive-by "unification" of the guards fails.
 */
describe("recordChallengeDecision single source of truth (zf-hdz-01d58db1)", () => {
  test("recordChallengeDecision is defined exactly once with the decision/audit pair", () => {
    const src = readSource(APPROVALS_ROUTE);
    expect(countLiteral(src, "async function recordChallengeDecision(")).toBe(1);
    // The helper must keep encapsulating the UPDATE + audit write pair.
    expect(src).toContain('updateTable("sys.mcp_approval_challenges")');
    expect(src).toContain("writeApprovalAuditLog(tx, {");
    // The audit action is derived from the status parameter.
    expect(src).toContain(
      'params.status === "approved" ? "mcp_approval.accepted" : "mcp_approval.rejected"',
    );
    // The DB-level pending guard is conditional on requirePendingGuard.
    expect(src).toContain("if (params.requirePendingGuard) {");
    expect(src).toContain('update = update.where("status", "=", "pending");');
    // The shared challenge-row type is defined exactly once and reused.
    expect(countLiteral(src, "type ApprovalChallengeRow = {")).toBe(1);
    expect(countLiteral(src, "challenge: ApprovalChallengeRow;")).toBe(2);
  });

  test("all three decision sites route through the shared helper", () => {
    const src = readSource(APPROVALS_ROUTE);
    // Two confirm branches + one reject route = 3 call sites.
    expect(countLiteral(src, "recordChallengeDecision(tx, {")).toBe(3);
    // writeApprovalAuditLog is now called only from inside the helper, never
    // directly from a handler (was 3 direct call sites before the dedupe).
    expect(countLiteral(src, "writeApprovalAuditLog(tx, {")).toBe(1);
    // writeApprovalAuditLog itself stays defined exactly once.
    expect(countLiteral(src, "async function writeApprovalAuditLog(")).toBe(1);
  });

  test("the 3 inlined decision-recording blocks are gone and do not come back", () => {
    const src = readSource(APPROVALS_ROUTE);
    // The only remaining decision UPDATEs are the helper's + the separate
    // expiry update (which sets status: "expired" and is out of dedupe scope).
    // Before the dedupe there were 4 updateTable("sys.mcp_approval_challenges")
    // occurrences (3 decision blocks + 1 expiry); now there are 2.
    expect(countLiteral(src, '.updateTable("sys.mcp_approval_challenges")')).toBe(2);
    // The inlined blocks serialized the local `result` variable directly; the
    // helper serializes `params.result`. The bare-local form must not return.
    expect(src).not.toContain("result_jsonb: JSON.stringify(result)");
  });

  test("pending-guard concurrency semantics are preserved (only multi-step)", () => {
    const src = readSource(APPROVALS_ROUTE);
    // ONLY the multi-step confirm branch holds no row lock, so it is the only
    // site that may carry the DB-level pending guard.
    expect(countLiteral(src, "requirePendingGuard: true")).toBe(1);
    // The single-step confirm + reject branches hold a FOR UPDATE lock and must
    // NOT gain the DB guard.
    expect(countLiteral(src, "requirePendingGuard: false")).toBe(2);
    // The expiry update keeps its own inline pending guard (out of dedupe
    // scope) — it must survive untouched.
    expect(src).toContain('.set({ status: "expired" })');
  });
});
