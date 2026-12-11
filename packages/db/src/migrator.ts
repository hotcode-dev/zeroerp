import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { ensurePgBossQueues } from "./client.ts";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../migrations");

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Forward-only raw SQL migration runner executed strictly as `zeroerp_migrator`.
 * Tracks applied files + SHA-256 checksums in `public._migrations` and bootstraps
 * `pg-boss` schema `jobs.*` once after `0001`.
 */
export async function runMigrations(migratorUrl: string): Promise<MigrationResult> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();

  const applied: string[] = [];
  const skipped: string[] = [];
  const preservedLegacyJobs: Array<{ name: string; data: Record<string, unknown> | null }> = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public._migrations (
        name        TEXT PRIMARY KEY,
        checksum    CHAR(64) NOT NULL,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const existing = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM public._migrations ORDER BY name",
    );
    const existingMap = new Map(existing.rows.map((r) => [r.name, r.checksum]));

    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();

    for (const file of files) {
      const sqlText = await readFile(join(MIGRATIONS_DIR, file), "utf8");
      const checksum = createHash("sha256").update(sqlText).digest("hex");
      const prev = existingMap.get(file);

      if (prev) {
        if (prev !== checksum) {
          throw new Error(
            `Migration checksum mismatch for ${file}: expected ${prev}, got ${checksum}. Migrations are forward-only.`,
          );
        }
        skipped.push(file);
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sqlText);
        await client.query("INSERT INTO public._migrations (name, checksum) VALUES ($1, $2)", [
          file,
          checksum,
        ]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    // pg-boss v12 requires starting schema version >= 25 (v10 installs sit at version 24).
    // When a pre-v12 `jobs` schema is detected with no currently active jobs, preserve any
    // queued (`created`/`retry`) jobs, recreate the ephemeral `jobs` schema so pg-boss v12
    // initializes cleanly, and re-enqueue preserved jobs after startup.
    const jobsVersionTable = await client.query<{ reg: string | null }>(
      "SELECT to_regclass('jobs.version')::text AS reg",
    );
    if (jobsVersionTable.rows[0]?.reg) {
      const verRes = await client.query<{ version: number }>(
        "SELECT version::int AS version FROM jobs.version LIMIT 1",
      );
      const currentVersion = verRes.rows[0]?.version;
      if (typeof currentVersion === "number" && currentVersion > 0 && currentVersion < 25) {
        const jobTable = await client.query<{ reg: string | null }>(
          "SELECT to_regclass('jobs.job')::text AS reg",
        );
        if (jobTable.rows[0]?.reg) {
          const activeRes = await client.query<{ cnt: number }>(
            "SELECT COUNT(*)::int AS cnt FROM jobs.job WHERE state = 'active'",
          );
          const activeCount = activeRes.rows[0]?.cnt ?? 0;
          if (activeCount > 0) {
            throw new Error(
              `Legacy pg-boss schema in 'jobs' is at version ${currentVersion} (< 25) with ${activeCount} active jobs. Wait for active workers to finish before upgrading to pg-boss v12.`,
            );
          }
          const queuedRes = await client.query<{
            name: string;
            data: Record<string, unknown> | null;
          }>(
            "SELECT name, data FROM jobs.job WHERE state IN ('created', 'retry') ORDER BY created_on ASC",
          );
          for (const row of queuedRes.rows) {
            preservedLegacyJobs.push({ name: row.name, data: row.data });
          }
        }
        await client.query(`
          DROP SCHEMA jobs CASCADE;
          CREATE SCHEMA jobs;
          GRANT USAGE ON SCHEMA jobs TO zeroerp_app, zeroerp_worker_ro_draft;
          ALTER DEFAULT PRIVILEGES FOR ROLE zeroerp_migrator IN SCHEMA jobs
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO zeroerp_app, zeroerp_worker_ro_draft;
          ALTER DEFAULT PRIVILEGES FOR ROLE zeroerp_migrator IN SCHEMA jobs
            GRANT USAGE, SELECT ON SEQUENCES TO zeroerp_app, zeroerp_worker_ro_draft;
        `);
      }
    }
  } finally {
    await client.end();
  }

  // Bootstrap pg-boss schema `jobs.*` as zeroerp_migrator so runtime roles run with migrate: false.
  const boss = new PgBoss({
    connectionString: migratorUrl,
    schema: "jobs",
    migrate: true,
    supervise: false,
  });
  await boss.start();
  await ensurePgBossQueues(boss);
  for (const job of preservedLegacyJobs) {
    await boss.createQueue(job.name);
    await boss.send(job.name, job.data ?? {});
  }
  await boss.stop({ graceful: true });

  // Ensure existing jobs.* tables/sequences have grants even on pre-existing pg-boss installs.
  const grantClient = new pg.Client({ connectionString: migratorUrl });
  await grantClient.connect();
  try {
    await grantClient.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA jobs
        TO zeroerp_app, zeroerp_worker_ro_draft;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA jobs
        TO zeroerp_app, zeroerp_worker_ro_draft;
    `);
  } finally {
    await grantClient.end();
  }

  return { applied, skipped };
}

if (import.meta.main) {
  const url = process.env.DATABASE_MIGRATOR_URL;
  if (!url) {
    console.error("DATABASE_MIGRATOR_URL is required to run migrations.");
    process.exit(1);
  }
  const res = await runMigrations(url);
  console.log(
    `Migrations complete: ${res.applied.length} applied (${res.applied.join(", ") || "none"}), ${res.skipped.length} skipped.`,
  );
}
