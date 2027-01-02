import { newUuidV7 } from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";

/**
 * Single source of truth for the "provision a user into an org" triad — the
 * sys.users + sys.org_memberships + sys.org_membership_roles insert blocks
 * previously re-implemented byte-identically (field shapes) across three call
 * sites: SSO invite-consume and SSO JIT provisioning (sso.service.ts) and
 * invite self-join (user-role.service.ts).
 *
 * Call sites keep their own pre-checks (existing-user lookup, password
 * verify, membership reactivate) and pass the differing values; only the
 * insert field shapes and the "en"/"employee" literals live here.
 */

export interface ProvisionUserInput {
  userId: string;
  email: string;
  emailNormalized: string;
  passwordHash: string | null;
  displayName: string;
}

/** Inserts a provisioned user row. */
export async function insertProvisionedUser(tx: DbTx, input: ProvisionUserInput) {
  await tx
    .insertInto("sys.users")
    .values({
      id: input.userId,
      email: input.email,
      email_normalized: input.emailNormalized,
      password_hash: input.passwordHash,
      display_name: input.displayName,
      locale: "en",
      default_view: "employee",
    })
    .execute();
}

export interface InsertOrgMembershipInput {
  orgId: string;
  userId: string;
  /** Reuse a caller-chosen id (e.g. invite self-join); generated when omitted. */
  membershipId?: string;
}

/** Inserts an active org-membership row and returns its id. */
export async function insertOrgMembership(
  tx: DbTx,
  input: InsertOrgMembershipInput,
): Promise<string> {
  const membershipId = input.membershipId ?? newUuidV7();
  await tx
    .insertInto("sys.org_memberships")
    .values({
      id: membershipId,
      org_id: input.orgId,
      user_id: input.userId,
      is_active: true,
    })
    .execute();
  return membershipId;
}

export interface InsertMembershipRoleInput {
  orgId: string;
  membershipId: string;
  roleId: string;
  entityId: string | null;
  /**
   * ON CONFLICT strategy against the table's
   * UNIQUE NULLS NOT DISTINCT (org_id, membership_id, role_id, entity_id):
   * - "doNothing": bare ON CONFLICT DO NOTHING (SSO invite-consume path)
   * - "columns":   explicit conflict-target DO NOTHING (invite self-join path)
   * - omitted:     plain insert (SSO JIT path — membership is brand-new in-tx)
   */
  onConflict?: "doNothing" | "columns";
}

/** Inserts one role assignment row for an org membership. */
export async function insertMembershipRole(tx: DbTx, input: InsertMembershipRoleInput) {
  const query = tx.insertInto("sys.org_membership_roles").values({
    id: newUuidV7(),
    org_id: input.orgId,
    membership_id: input.membershipId,
    role_id: input.roleId,
    entity_id: input.entityId,
  });
  if (input.onConflict === "doNothing") {
    await query.onConflict((oc) => oc.doNothing()).execute();
  } else if (input.onConflict === "columns") {
    await query
      .onConflict((oc) =>
        oc.columns(["org_id", "membership_id", "role_id", "entity_id"]).doNothing(),
      )
      .execute();
  } else {
    await query.execute();
  }
}
