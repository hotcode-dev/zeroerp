import type pg from "pg";

/**
 * The builtin module ids enabled for every organization during bootstrap/seed.
 * Shared by `bootstrapWorkspace` and `seedDemoWorkspace` so the list can never
 * drift between the production and demo paths. (The canonical module graph in
 * `@zeroerp/core` / `@zeroerp/ledger` cannot be imported here: those packages
 * depend on `@zeroerp/db`.)
 */
export const BUILTIN_MODULES = [
  "core.ledger",
  "core.parties",
  "core.invoicing",
  "core.expenses",
  "core.settlements",
] as const;

/**
 * Idempotently enables every builtin module for an organization using a
 * `pg.Client` (migrator/bootstrap/seed) inside an active transaction.
 */
export async function enableBuiltinModules(client: pg.Client, orgId: string): Promise<void> {
  for (const moduleId of BUILTIN_MODULES) {
    await client.query(
      `INSERT INTO sys.org_modules (org_id, module_id, builtin, enabled, enabled_at)
       VALUES ($1, $2, true, true, now())
       ON CONFLICT (org_id, module_id) DO NOTHING`,
      [orgId, moduleId],
    );
  }
}
