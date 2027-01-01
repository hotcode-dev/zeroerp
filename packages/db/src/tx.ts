import { UuidSchema } from "@zeroerp/contracts";
import { sql, type Transaction } from "kysely";
import type { ZeroErpKysely } from "./client.ts";
import type { DB } from "./generated/db.d.ts";

export type DbTx = Transaction<DB>;

export interface TxOptions {
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
  entityId?: string;
}

/**
 * Executes `fn` inside a PostgreSQL transaction bound to `orgId` via `set_config(..., true)`.
 * Applies transaction-scoped lock and statement timeouts (never pool-wide).
 */
export async function runInOrgTx<T>(
  db: ZeroErpKysely,
  orgId: string,
  fn: (tx: DbTx) => Promise<T>,
  opts?: TxOptions,
): Promise<T> {
  const validOrgId = UuidSchema.parse(orgId);
  const validEntityId = opts?.entityId ? UuidSchema.parse(opts.entityId) : undefined;
  const lockTimeout = `${opts?.lockTimeoutMs ?? 2000}ms`;
  const statementTimeout = `${opts?.statementTimeoutMs ?? 5000}ms`;

  return db.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.current_org_id', ${validOrgId}, true)`.execute(tx);
    if (validEntityId) {
      await sql`SELECT set_config('app.current_entity_id', ${validEntityId}, true)`.execute(tx);
    }
    await sql`SELECT set_config('lock_timeout', ${lockTimeout}, true)`.execute(tx);
    await sql`SELECT set_config('statement_timeout', ${statementTimeout}, true)`.execute(tx);
    return fn(tx);
  });
}

/**
 * Fetches a `sys.entities` row by primary key inside the caller's org tx,
 * throwing when missing. Single source of truth for the entity
 * fetch-or-throw pattern previously inlined across runtime/core/api.
 */
export async function fetchEntityRowById(tx: DbTx, entityId: string) {
  return tx
    .selectFrom("sys.entities")
    .selectAll()
    .where("id", "=", entityId)
    .executeTakeFirstOrThrow();
}

/**
 * Assumes `zeroerp_ledger_writer` strictly for the duration of `fn`, restoring
 * the caller role with `RESET ROLE` on success (on error, transaction rollback
 * automatically reverts `SET LOCAL ROLE` without masking the root PG error).
 */
export async function withLedgerWriterRole<T>(tx: DbTx, fn: (tx: DbTx) => Promise<T>): Promise<T> {
  await sql`SET LOCAL ROLE zeroerp_ledger_writer`.execute(tx);
  const result = await fn(tx);
  await sql`RESET ROLE`.execute(tx);
  return result;
}

/**
 * Adapts an active Kysely transaction for transactional `pg-boss` outbox enqueues.
 */
export function toPgBossDb(tx: DbTx) {
  return {
    async executeSql(text: string, values?: unknown[]) {
      // Kysely CompiledQuery executes parameterized SQL on the active transaction connection.
      const res = await tx.executeQuery({
        sql: text,
        parameters: values ?? [],
        query: { kind: "SelectQueryNode" },
      } as never);
      return { rows: res.rows };
    },
  };
}
