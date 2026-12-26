import { newUuidV7 } from "@zeroerp/contracts";
import pg from "pg";
import { seedDefaultCoa } from "./coa-seed.ts";
import { seedDefaultOrgRoles } from "./rbac.ts";

export const DEMO_ORG_SLUG = "hotcode-demo";
export const DEMO_OWNER_EMAIL = "founder@zeroerp.local";
export const DEMO_OWNER_PASSWORD = "zeroerp-demo-password";

const BUILTIN_MODULES = [
  "core.ledger",
  "core.parties",
  "core.invoicing",
  "core.expenses",
  "core.settlements",
] as const;

/**
 * Idempotently seeds a demo pre-incorporation Non-VAT workspace using `zeroerp_migrator`
 * (or superuser bootstrap) for `<2 min` local evaluation.
 */
export async function seedDemoWorkspace(migratorUrl: string): Promise<{
  orgId: string;
  entityId: string;
  userId: string;
}> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();

  try {
    await client.query("BEGIN");

    const existingOrg = await client.query<{ id: string }>(
      "SELECT id FROM sys.orgs WHERE slug = $1",
      [DEMO_ORG_SLUG],
    );

    const orgId = existingOrg.rows[0]?.id ?? newUuidV7();
    if (!existingOrg.rows[0]) {
      await client.query("INSERT INTO sys.orgs (id, slug, name) VALUES ($1, $2, $3)", [
        orgId,
        DEMO_ORG_SLUG,
        "HotCode Demo Studio",
      ]);
    }

    const existingUser = await client.query<{ id: string }>(
      "SELECT id FROM sys.users WHERE email_normalized = $1",
      [DEMO_OWNER_EMAIL],
    );
    const userId = existingUser.rows[0]?.id ?? newUuidV7();
    if (!existingUser.rows[0]) {
      const passwordHash = await Bun.password.hash(DEMO_OWNER_PASSWORD, { algorithm: "argon2id" });
      await client.query(
        `INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name, locale, default_view)
         VALUES ($1, $2, $3, $4, $5, 'en', 'founder')`,
        [userId, DEMO_OWNER_EMAIL, DEMO_OWNER_EMAIL, passwordHash, "Demo Founder"],
      );
    }

    const roleIds = await seedDefaultOrgRoles(client, orgId);
    const existingMembership = await client.query<{ id: string }>(
      "SELECT id FROM sys.org_memberships WHERE org_id = $1 AND user_id = $2",
      [orgId, userId],
    );
    const membershipId = existingMembership.rows[0]?.id ?? newUuidV7();
    if (!existingMembership.rows[0]) {
      await client.query(
        `INSERT INTO sys.org_memberships (id, org_id, user_id, is_active)
         VALUES ($1, $2, $3, true)`,
        [membershipId, orgId, userId],
      );
    }
    await client.query(
      `INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id)
       VALUES ($1, $2, $3, $4, NULL)
       ON CONFLICT (org_id, membership_id, role_id, entity_id) DO NOTHING`,
      [newUuidV7(), orgId, membershipId, roleIds.owner],
    );

    for (const moduleId of BUILTIN_MODULES) {
      await client.query(
        `INSERT INTO sys.org_modules (org_id, module_id, builtin, enabled, enabled_at)
         VALUES ($1, $2, true, true, now())
         ON CONFLICT (org_id, module_id) DO NOTHING`,
        [orgId, moduleId],
      );
    }
    await client.query(
      `INSERT INTO sys.org_modules (org_id, module_id, builtin, enabled, enabled_at)
       VALUES ($1, 'pack.th', false, true, now())
       ON CONFLICT (org_id, module_id) DO NOTHING`,
      [orgId],
    );

    const existingEntity = await client.query<{ id: string }>(
      "SELECT id FROM sys.entities WHERE org_id = $1 ORDER BY created_at ASC LIMIT 1",
      [orgId],
    );
    const entityId = existingEntity.rows[0]?.id ?? newUuidV7();
    if (!existingEntity.rows[0]) {
      await client.query(
        `INSERT INTO sys.entities
          (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
         VALUES ($1, $2, $3, 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th', '00000')`,
        [entityId, orgId, "HotCode Pre-Incorporation"],
      );

      await client.query(
        `INSERT INTO ops.entity_tax_registrations (id, org_id, entity_id, tax_regime, effective_from, branch_code)
         VALUES ($1, $2, $3, 'non_vat', '2026-01-01', '00000')`,
        [newUuidV7(), orgId, entityId],
      );

      await client.query(
        `INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
         VALUES ($1, $2, $3, '2026-12', '2026-12-01', '2026-12-31', 'open')`,
        [newUuidV7(), orgId, entityId],
      );
    }

    await seedDefaultCoa(client, {
      orgId,
      entityId,
      packId: "pack.th",
      taxRegime: "non_vat",
    });

    await client.query("COMMIT");
    return { orgId, entityId, userId };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const url = process.env.DATABASE_MIGRATOR_URL;
  if (!url) {
    console.error("DATABASE_MIGRATOR_URL is required to seed demo workspace.");
    process.exit(1);
  }
  const seeded = await seedDemoWorkspace(url);
  console.log(
    `Seeded demo workspace: org=${seeded.orgId} entity=${seeded.entityId} login=${DEMO_OWNER_EMAIL} / ${DEMO_OWNER_PASSWORD}`,
  );
}
