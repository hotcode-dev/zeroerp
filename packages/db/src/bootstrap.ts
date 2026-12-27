import { newUuidV7 } from "@zeroerp/contracts";
import pg from "pg";
import { seedDefaultCoa } from "./coa-seed.ts";
import { seedDefaultOrgRoles } from "./rbac.ts";
import { DEMO_OWNER_PASSWORD } from "./seed.ts";

const BUILTIN_MODULES = [
  "core.ledger",
  "core.parties",
  "core.invoicing",
  "core.expenses",
  "core.settlements",
] as const;

export type BootstrapPackId = "pack.th" | "pack.global";
export type BootstrapLegalType = "sole_proprietor" | "thai_co_ltd" | "other_corporate";

export interface BootstrapWorkspaceInput {
  orgSlug: string;
  orgName: string;
  ownerEmail: string;
  ownerPassword: string;
  ownerDisplayName?: string;
  entityName?: string;
  legalType?: BootstrapLegalType;
  packId?: BootstrapPackId;
  functionalCurrency?: string;
  timezone?: string;
  locale?: "en" | "th";
}

export type BootstrapWorkspaceResult =
  | {
      created: true;
      orgId: string;
      entityId: string;
      userId: string;
      orgSlug: string;
      ownerEmail: string;
      packId: BootstrapPackId;
    }
  | {
      created: false;
      reason: "already_bootstrapped";
      existingOrgId: string;
      existingOrgSlug: string;
      /** First entity of the existing org (oldest by created_at), or null when it has none. */
      existingEntityId: string | null;
    };

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

export function normalizePackId(raw?: string): BootstrapPackId {
  const v = (raw ?? "pack.global").trim().toLowerCase();
  if (v === "th" || v === "pack.th") return "pack.th";
  if (v === "global" || v === "pack.global") return "pack.global";
  throw new Error(
    `Unsupported pack "${raw}". Expected "th", "pack.th", "global", or "pack.global".`,
  );
}

export function validateBootstrapInput(input: BootstrapWorkspaceInput): {
  orgSlug: string;
  orgName: string;
  ownerEmail: string;
  ownerEmailNormalized: string;
  ownerPassword: string;
  ownerDisplayName: string;
  entityName: string;
  legalType: BootstrapLegalType;
  packId: BootstrapPackId;
  functionalCurrency: string;
  timezone: string;
  locale: "en" | "th";
} {
  const orgSlug = input.orgSlug.trim().toLowerCase();
  if (!SLUG_RE.test(orgSlug)) {
    throw new Error(
      "orgSlug must be 1-63 lowercase alphanumeric characters or hyphens (e.g. 'acme-corp').",
    );
  }

  const orgName = input.orgName.trim();
  if (orgName.length < 2 || orgName.length > 120) {
    throw new Error("orgName must be between 2 and 120 characters.");
  }

  const ownerEmail = input.ownerEmail.trim();
  const ownerEmailNormalized = ownerEmail.toLowerCase();
  if (!EMAIL_RE.test(ownerEmailNormalized)) {
    throw new Error("ownerEmail must be a valid email address.");
  }

  if (input.ownerPassword.length < 12) {
    throw new Error("ownerPassword must be at least 12 characters long.");
  }
  if (input.ownerPassword === DEMO_OWNER_PASSWORD) {
    throw new Error("ownerPassword must not use the hardcoded demo password.");
  }

  const packId = normalizePackId(input.packId);
  const functionalCurrency = (input.functionalCurrency ?? (packId === "pack.th" ? "THB" : "USD"))
    .trim()
    .toUpperCase();
  if (!CURRENCY_RE.test(functionalCurrency)) {
    throw new Error("functionalCurrency must be a 3-letter ISO-4217 code (e.g. USD, THB, EUR).");
  }

  const timezone = (input.timezone ?? (packId === "pack.th" ? "Asia/Bangkok" : "UTC")).trim();
  if (!timezone) {
    throw new Error("timezone must not be empty.");
  }

  const legalType: BootstrapLegalType =
    input.legalType ?? (packId === "pack.th" ? "thai_co_ltd" : "other_corporate");

  const ownerDisplayName = (input.ownerDisplayName?.trim() || "Owner").slice(0, 120);
  const entityName = (input.entityName?.trim() || orgName).slice(0, 160);
  const locale = input.locale ?? "en";

  return {
    orgSlug,
    orgName,
    ownerEmail,
    ownerEmailNormalized,
    ownerPassword: input.ownerPassword,
    ownerDisplayName,
    entityName,
    legalType,
    packId,
    functionalCurrency,
    timezone,
    locale,
  };
}

function currentFiscalPeriod(now = new Date()): {
  name: string;
  startDate: string;
  endDate: string;
} {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const mm = String(month).padStart(2, "0");
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    name: `${year}-${mm}`,
    startDate: `${year}-${mm}-01`,
    endDate: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

/**
 * Idempotently bootstraps the initial production organization, entity, and owner user.
 * Refuses to overwrite if any organization already exists in `sys.orgs`.
 */
export async function bootstrapWorkspace(
  migratorUrl: string,
  rawInput: BootstrapWorkspaceInput,
): Promise<BootstrapWorkspaceResult> {
  const input = validateBootstrapInput(rawInput);
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();

  try {
    await client.query("BEGIN");

    const existingOrg = await client.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM sys.orgs ORDER BY created_at ASC LIMIT 1",
    );
    if (existingOrg.rows[0]) {
      // Surface the existing org's first entity too, so re-runs (the common
      // path) still yield the entity id `zeroerp mcp` / `m` require.
      const existingEntity = await client.query<{ id: string }>(
        "SELECT id FROM sys.entities WHERE org_id = $1 ORDER BY created_at ASC LIMIT 1",
        [existingOrg.rows[0].id],
      );
      await client.query("ROLLBACK");
      return {
        created: false,
        reason: "already_bootstrapped",
        existingOrgId: existingOrg.rows[0].id,
        existingOrgSlug: existingOrg.rows[0].slug,
        existingEntityId: existingEntity.rows[0]?.id ?? null,
      };
    }

    const orgId = newUuidV7();
    await client.query("INSERT INTO sys.orgs (id, slug, name) VALUES ($1, $2, $3)", [
      orgId,
      input.orgSlug,
      input.orgName,
    ]);

    const userId = newUuidV7();
    const passwordHash = await Bun.password.hash(input.ownerPassword, { algorithm: "argon2id" });
    await client.query(
      `INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name, locale, default_view)
       VALUES ($1, $2, $3, $4, $5, $6, 'founder')`,
      [
        userId,
        input.ownerEmail,
        input.ownerEmailNormalized,
        passwordHash,
        input.ownerDisplayName,
        input.locale,
      ],
    );

    const roleIds = await seedDefaultOrgRoles(client, orgId);
    const membershipId = newUuidV7();
    await client.query(
      `INSERT INTO sys.org_memberships (id, org_id, user_id, is_active)
       VALUES ($1, $2, $3, true)`,
      [membershipId, orgId, userId],
    );
    await client.query(
      `INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id)
       VALUES ($1, $2, $3, $4, NULL)`,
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
       VALUES ($1, $2, false, true, now())
       ON CONFLICT (org_id, module_id) DO NOTHING`,
      [orgId, input.packId],
    );

    const entityId = newUuidV7();
    const branchCode = input.packId === "pack.th" ? "00000" : "HQ";
    await client.query(
      `INSERT INTO sys.entities
        (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
       VALUES ($1, $2, $3, $4, $5, $6, 2, $7, $8)`,
      [
        entityId,
        orgId,
        input.entityName,
        input.legalType,
        input.timezone,
        input.functionalCurrency,
        input.packId,
        branchCode,
      ],
    );

    const period = currentFiscalPeriod();
    await client.query(
      `INSERT INTO ops.entity_tax_registrations (id, org_id, entity_id, tax_regime, effective_from, branch_code)
       VALUES ($1, $2, $3, 'non_vat', $4, $5)`,
      [newUuidV7(), orgId, entityId, period.startDate, branchCode],
    );

    await client.query(
      `INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'open')`,
      [newUuidV7(), orgId, entityId, period.name, period.startDate, period.endDate],
    );

    await seedDefaultCoa(client, {
      orgId,
      entityId,
      packId: input.packId,
      taxRegime: "non_vat",
    });

    await client.query("COMMIT");
    return {
      created: true,
      orgId,
      entityId,
      userId,
      orgSlug: input.orgSlug,
      ownerEmail: input.ownerEmail,
      packId: input.packId,
    };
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
    console.error("DATABASE_MIGRATOR_URL is required to bootstrap a production workspace.");
    process.exit(1);
  }
  const orgSlug = process.env.ZEROERP_BOOTSTRAP_ORG_SLUG ?? "";
  const orgName = process.env.ZEROERP_BOOTSTRAP_ORG_NAME ?? "";
  const ownerEmail = process.env.ZEROERP_BOOTSTRAP_OWNER_EMAIL ?? "";
  const ownerPassword = process.env.ZEROERP_BOOTSTRAP_OWNER_PASSWORD ?? "";

  if (!orgSlug || !orgName || !ownerEmail || !ownerPassword) {
    console.error(
      "Required env vars: ZEROERP_BOOTSTRAP_ORG_SLUG, ZEROERP_BOOTSTRAP_ORG_NAME, ZEROERP_BOOTSTRAP_OWNER_EMAIL, ZEROERP_BOOTSTRAP_OWNER_PASSWORD",
    );
    process.exit(1);
  }

  const res = await bootstrapWorkspace(url, {
    orgSlug,
    orgName,
    ownerEmail,
    ownerPassword,
    ...(process.env.ZEROERP_BOOTSTRAP_OWNER_NAME
      ? { ownerDisplayName: process.env.ZEROERP_BOOTSTRAP_OWNER_NAME }
      : {}),
    ...(process.env.ZEROERP_BOOTSTRAP_ENTITY_NAME
      ? { entityName: process.env.ZEROERP_BOOTSTRAP_ENTITY_NAME }
      : {}),
    ...(process.env.ZEROERP_BOOTSTRAP_PACK
      ? { packId: normalizePackId(process.env.ZEROERP_BOOTSTRAP_PACK) }
      : {}),
    ...(process.env.ZEROERP_BOOTSTRAP_CURRENCY
      ? { functionalCurrency: process.env.ZEROERP_BOOTSTRAP_CURRENCY }
      : {}),
    ...(process.env.ZEROERP_BOOTSTRAP_TIMEZONE
      ? { timezone: process.env.ZEROERP_BOOTSTRAP_TIMEZONE }
      : {}),
  });

  if (res.created) {
    console.log(
      `Bootstrapped workspace: org=${res.orgId} (${res.orgSlug}) entity=${res.entityId} owner=${res.ownerEmail} pack=${res.packId}`,
    );
  } else {
    console.log(
      `Workspace already bootstrapped: existing org=${res.existingOrgId} (${res.existingOrgSlug})` +
        (res.existingEntityId ? ` entity=${res.existingEntityId}` : "") +
        ". No changes made.",
    );
  }
}
