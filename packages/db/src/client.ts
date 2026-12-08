import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { PgBoss } from "pg-boss";
import type { DB } from "./generated/db.d.ts";

// Preserve PostgreSQL DATE (OID 1082) as YYYY-MM-DD string and NUMERIC (OID 1700) as string.
const PG_OID_DATE = 1082;
const PG_OID_NUMERIC = 1700;
pg.types.setTypeParser(PG_OID_DATE, (val: string) => val);
pg.types.setTypeParser(PG_OID_NUMERIC, (val: string) => val);

export type ZeroErpKysely = Kysely<DB>;

export interface DbPoolsConfig {
  appUrl: string;
  mcpUrl?: string;
  workerUrl?: string;
  maxConnections?: number;
}

export interface ZeroErpDb {
  readonly appPool: pg.Pool;
  readonly db: ZeroErpKysely;
  readonly mcpPool?: pg.Pool;
  readonly mcpDb?: ZeroErpKysely;
  readonly workerPool?: pg.Pool;
  readonly workerDb?: ZeroErpKysely;
  createBoss(opts?: { noSupervisor?: boolean; useWorkerPool?: boolean }): PgBoss;
  close(): Promise<void>;
}

function makePool(connectionString: string, max = 10): pg.Pool {
  return new pg.Pool({ connectionString, max });
}

function makeKysely(pool: pg.Pool): ZeroErpKysely {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

export function createZeroErpDb(config: DbPoolsConfig): ZeroErpDb {
  const max = config.maxConnections ?? 10;
  const appPool = makePool(config.appUrl, max);
  const db = makeKysely(appPool);

  const mcpPool = config.mcpUrl ? makePool(config.mcpUrl, Math.min(max, 5)) : undefined;
  const mcpDb = mcpPool ? makeKysely(mcpPool) : undefined;

  const workerPool = config.workerUrl ? makePool(config.workerUrl, Math.min(max, 5)) : undefined;
  const workerDb = workerPool ? makeKysely(workerPool) : undefined;

  const result: ZeroErpDb = {
    appPool,
    db,
    ...(mcpPool ? { mcpPool } : {}),
    ...(mcpDb ? { mcpDb } : {}),
    ...(workerPool ? { workerPool } : {}),
    ...(workerDb ? { workerDb } : {}),
    createBoss(opts) {
      const pool = opts?.useWorkerPool && workerPool ? workerPool : appPool;
      return new PgBoss({
        schema: "jobs",
        migrate: false,
        supervise: !(opts?.noSupervisor ?? false),
        db: {
          executeSql: (text: string, values?: unknown[]) => pool.query(text, values),
        },
      });
    },
    async close() {
      await db.destroy();
      if (mcpDb) await mcpDb.destroy();
      if (workerDb) await workerDb.destroy();
    },
  };
  return result;
}

export const ZEROERP_QUEUES = [
  "ocr.extract",
  "channel.notify",
  "pdf.render",
  "integrity.watchdog",
] as const;

export async function ensurePgBossQueues(boss: PgBoss): Promise<void> {
  for (const queue of ZEROERP_QUEUES) {
    await boss.createQueue(queue);
  }
}
