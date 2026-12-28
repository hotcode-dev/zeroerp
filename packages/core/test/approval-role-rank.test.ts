import { describe, expect, test } from "bun:test";
import type { ApprovalRequiredRole, ProcurementActorRole } from "@zeroerp/contracts";
import { APPROVAL_ROLE_RANK, approvalRoleSatisfies } from "../src/procurement.service.ts";

const ALL_ROLES: ProcurementActorRole[] = ["member", "accountant", "admin", "owner"];
const APPROVAL_ROLES: ApprovalRequiredRole[] = ["accountant", "admin", "owner"];

describe("shared approval-role exports (APPROVAL_ROLE_RANK / approvalRoleSatisfies)", () => {
  test("rank map pins the role ordering member < accountant < admin < owner", () => {
    expect(APPROVAL_ROLE_RANK.member).toBe(1);
    expect(APPROVAL_ROLE_RANK.accountant).toBe(2);
    expect(APPROVAL_ROLE_RANK.admin).toBe(3);
    expect(APPROVAL_ROLE_RANK.owner).toBe(4);
  });

  test("approvalRoleSatisfies: same or higher role passes, strictly lower fails", () => {
    expect(approvalRoleSatisfies("owner", "owner")).toBe(true);
    expect(approvalRoleSatisfies("admin", "admin")).toBe(true);
    expect(approvalRoleSatisfies("owner", "admin")).toBe(true);
    expect(approvalRoleSatisfies("admin", "accountant")).toBe(true);
    expect(approvalRoleSatisfies("owner", "accountant")).toBe(true);
    expect(approvalRoleSatisfies("accountant", "admin")).toBe(false);
    expect(approvalRoleSatisfies("accountant", "owner")).toBe(false);
    expect(approvalRoleSatisfies("member", "accountant")).toBe(false);
    expect(approvalRoleSatisfies("admin", "owner")).toBe(false);
  });

  test("PR-gate invariant: negated satisfies equals the old inline comparison", () => {
    // The PR approval gate was rewritten from the inline rank comparison
    // `RANK[actual] < RANK[required]` to `!approvalRoleSatisfies(actual, required)`.
    // This invariant is what makes the rewrite behavior-preserving.
    for (const actual of ALL_ROLES) {
      for (const required of APPROVAL_ROLES) {
        const inlineThrows = APPROVAL_ROLE_RANK[actual] < APPROVAL_ROLE_RANK[required];
        expect(approvalRoleSatisfies(actual, required)).toBe(!inlineThrows);
      }
    }
  });

  test("every ApprovalRequiredRole is indexable in the shared map", () => {
    for (const role of APPROVAL_ROLES) {
      expect(APPROVAL_ROLE_RANK[role]).toBeGreaterThan(0);
    }
  });
});
