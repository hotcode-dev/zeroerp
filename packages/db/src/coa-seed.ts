import { newUuidV7, type TaxRegime } from "@zeroerp/contracts";
import {
  type CoaSeedPlan,
  GLOBAL_COA_TEMPLATE,
  THAI_COA_TEMPLATE,
} from "@zeroerp/contracts/server";
import type pg from "pg";

export type DefaultCoaPackId = "pack.th" | "pack.global";

/**
 * Default Chart of Accounts plans for bootstrap/seed, sourced from the shared
 * `@zeroerp/contracts` templates — the same constants `@zeroerp/pack-th` and
 * `@zeroerp/pack-global` expose via `coaTemplate()` — so `ledger.accounts` and
 * `ledger.entity_system_accounts` seeding can never diverge between the
 * production entity path and the bootstrap/demo path.
 */
export function getDefaultCoaPlan(packId: DefaultCoaPackId): CoaSeedPlan {
  return packId === "pack.th" ? THAI_COA_TEMPLATE : GLOBAL_COA_TEMPLATE;
}

/**
 * Idempotently seeds `ledger.accounts` and `ledger.entity_system_accounts` for a freshly created
 * or previously unseeded entity using a `pg.Client` inside an active transaction.
 */
export async function seedDefaultCoa(
  client: pg.Client,
  input: {
    orgId: string;
    entityId: string;
    packId: DefaultCoaPackId;
    taxRegime?: TaxRegime;
  },
): Promise<Record<string, string>> {
  const regime: TaxRegime = input.taxRegime ?? "non_vat";
  const plan = getDefaultCoaPlan(input.packId);
  const codeToId: Record<string, string> = {};

  for (const acct of plan.accounts) {
    const existing = await client.query<{ id: string; is_control_account: boolean }>(
      "SELECT id, is_control_account FROM ledger.accounts WHERE entity_id = $1 AND code = $2",
      [input.entityId, acct.code],
    );

    const id = existing.rows[0]?.id ?? newUuidV7();
    const keepActiveForSalesTax = regime === "sales_tax" && acct.systemRole === "VAT_OUTPUT";
    const isActive =
      !(acct.inactiveInNonVat && regime !== "vat_registered") || keepActiveForSalesTax;

    if (!existing.rows[0]) {
      await client.query(
        `INSERT INTO ledger.accounts
          (id, org_id, entity_id, code, name_en, name_local, account_type, normal_balance, is_control_account, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          input.orgId,
          input.entityId,
          acct.code,
          acct.nameEn,
          acct.nameLocal ?? null,
          acct.accountType,
          acct.normalBalance,
          acct.isControlAccount ?? false,
          isActive,
        ],
      );
    } else if (acct.isControlAccount && !existing.rows[0].is_control_account) {
      await client.query(
        "UPDATE ledger.accounts SET is_control_account = true WHERE entity_id = $1 AND id = $2",
        [input.entityId, id],
      );
    }

    codeToId[acct.code] = id;

    if (acct.systemRole) {
      await client.query(
        `INSERT INTO ledger.entity_system_accounts (org_id, entity_id, role, account_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (entity_id, role) DO NOTHING`,
        [input.orgId, input.entityId, acct.systemRole, id],
      );
    }
  }

  return codeToId;
}
