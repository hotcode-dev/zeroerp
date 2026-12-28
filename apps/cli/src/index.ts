#!/usr/bin/env bun
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  budgetsModule,
  ModuleRecordsService,
  payrollModule,
  peopleModule,
  reimbursementsModule,
} from "@zeroerp/core";
import {
  bootstrapWorkspace,
  createBlobStoreFromEnv,
  createZeroErpDb,
  DEMO_OWNER_EMAIL,
  DEMO_OWNER_PASSWORD,
  LocalFsBlobStore,
  normalizePackId,
  runInOrgTx,
  runMigrations,
  seedDemoWorkspace,
  sql,
} from "@zeroerp/db";
import { LedgerIntegrityAuditor, LedgerQueryService } from "@zeroerp/ledger";
import { runMcpStdio } from "@zeroerp/mcp";
import { globalLocalizationPack } from "@zeroerp/pack-global";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import {
  createZeroErpRuntime,
  IntegrityWatchdogService,
  isTypstBinAvailable,
  resolveTypstBin,
  TypstBinUnavailableError,
} from "@zeroerp/runtime";
import { defineCommand, runMain } from "citty";

function emit(data: unknown, asJson: boolean) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(data);
  }
}

function withDbName(connUrl: string, dbName: string): string {
  const u = new URL(connUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
}

const DEFAULT_DEV_DB_URL =
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5432/zeroerp";
const PROBE_TIMEOUT_MS = 1_500;
const READINESS_ATTEMPTS = 30;
const READINESS_INTERVAL_MS = 1_000;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export async function isTcpPortReachable(
  host: string,
  port: number,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const settle = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.destroy();
      resolve(ok);
    };
    // Hard-deadline backstop: bounds the probe even if the runtime never fires
    // "timeout"/"error" during a pending connect (dropped-SYN hosts). The settled
    // flag makes every path safe to call more than once.
    const deadline = setTimeout(() => settle(false), timeoutMs);
    socket.once("connect", () => settle(true));
    socket.once("timeout", () => settle(false));
    socket.once("error", () => settle(false));
    socket.setTimeout(timeoutMs);
  });
}

export function resolveDevDbHostPort(): { host: string; port: number } {
  const raw = process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL ?? DEFAULT_DEV_DB_URL;
  try {
    const u = new URL(raw); // same URL-parsing pattern as withDbName / toContainerLocalUrl
    return { host: u.hostname || "localhost", port: Number(u.port || "5432") };
  } catch {
    return { host: "localhost", port: 5432 };
  }
}

/**
 * Resolves the dev stack URLs from environment variables.
 * SPA URL is pinned to 5173 (apps/app/vite.config.ts); the API URL mirrors
 * apps/api/src/index.ts: `Number(process.env.ZEROERP_PORT ?? "3000")`.
 */
export function resolveDevUrls(): { spaUrl: string; apiUrl: string } {
  const apiPort = Number(process.env.ZEROERP_PORT ?? "3000");
  return {
    spaUrl: "http://localhost:5173",
    apiUrl: `http://localhost:${apiPort}`,
  };
}

/**
 * Formats the concise dev ready banner: SPA URL (with Vite port-shift note),
 * API URL, and the dev-only demo login — credentials single-sourced from the
 * @zeroerp/db seed constants (no hardcoded strings).
 */
export function formatDevReadyBanner(): string {
  const { spaUrl, apiUrl } = resolveDevUrls();
  return `ZeroERP dev stack is starting:
  SPA   ${spaUrl}  (Vite shifts the port if 5173 is busy)
  API   ${apiUrl}
  Demo  ${DEMO_OWNER_EMAIL} / ${DEMO_OWNER_PASSWORD}  (dev only)`;
}

function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host);
}

async function ensureDevDatabase(): Promise<void> {
  // docker-compose.yml:13 publishes postgres on ${ZEROERP_PG_PORT:-5432}:5432 — a
  // non-default ZEROERP_PG_PORT must match the DB URL's port for the readiness wait
  // to line up (pre-existing config coupling; noted, not changed).
  const { host, port } = resolveDevDbHostPort();
  let reachable = await isTcpPortReachable(host, port);

  // Auto-start only makes sense for a local compose stack; a remote URL points at
  // a server we cannot start from this machine (no wasted docker call + 30s wait
  // + misleading local hint for remote configurations).
  if (!reachable && isLocalHost(host) && Bun.which("docker")) {
    const up = Bun.spawnSync(["docker", "compose", "up", "-d", "postgres"], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if (up.exitCode === 0) {
      for (let i = 0; i < READINESS_ATTEMPTS && !reachable; i++) {
        await Bun.sleep(READINESS_INTERVAL_MS);
        reachable = await isTcpPortReachable(host, port);
      }
    }
  }

  // No redundant re-probe when the docker branch was not entered: `reachable`
  // still holds the first probe's result.
  if (!reachable) {
    const hint = isLocalHost(host)
      ? "start it with `docker compose up -d postgres` or point the DB URL at a running server"
      : "check that the server is running and the DB URL is correct";
    console.error(`PostgreSQL at ${host}:${port} is not reachable; ${hint}.`);
    process.exit(1); // single line, no stack trace — matches doctor/ledger/backup exit(1)
  }
}

/**
 * Doctor's Typst check. Resolves the binary with the runtime's own helpers —
 * the exact order the PDF renderer uses (`TYPST_BIN` -> `~/.local/bin/typst`
 * -> PATH) — so a working statutory-PDF stack is never reported missing.
 * Non-fatal (`ok: true`): a missing binary is the documented degraded mode
 * (uncached renders answer 503), not a doctor failure.
 */
export function checkTypstBin(): { ok: boolean; detail: string } {
  const bin = resolveTypstBin();
  // Probe the resolved value explicitly so doctor checks the very binary the renderer would spawn.
  const available = isTypstBinAvailable(bin);
  return {
    ok: true,
    detail: available
      ? `available at ${bin}`
      : // Install hint stays single-sourced from the runtime's typed error (no version drift).
        `${new TypstBinUnavailableError(bin).message} Uncached statutory PDF renders return 503 PDF_RENDERER_UNAVAILABLE until the binary is available.`,
  };
}

export async function runDoctor(): Promise<{
  ok: boolean;
  checks: Record<string, { ok: boolean; detail: string }>;
}> {
  const checks: Record<string, { ok: boolean; detail: string }> = {};
  const appUrl = process.env.DATABASE_URL;
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL ?? appUrl;

  if (!appUrl || !migratorUrl) {
    checks.database = { ok: false, detail: "DATABASE_URL / DATABASE_MIGRATOR_URL not set" };
    return { ok: false, checks };
  }

  const zdb = createZeroErpDb({ appUrl: migratorUrl });
  try {
    const rolesRes = await sql<{ rolname: string; rolbypassrls: boolean }>`
      SELECT rolname, rolbypassrls
      FROM pg_roles
      WHERE rolname IN (
        'zeroerp_migrator', 'zeroerp_app', 'zeroerp_ledger_writer',
        'zeroerp_mcp_ro_draft', 'zeroerp_worker_ro_draft'
      )
      ORDER BY rolname
    `.execute(zdb.db);

    const foundRoles = rolesRes.rows.map((r) => r.rolname);
    const nonMigratorBypass = rolesRes.rows.filter(
      (r) => r.rolname !== "zeroerp_migrator" && r.rolbypassrls,
    );
    checks.roles = {
      ok: foundRoles.length === 5 && nonMigratorBypass.length === 0,
      detail: `Found ${foundRoles.length}/5 roles; non-migrator BYPASSRLS=${nonMigratorBypass.length}`,
    };

    const rlsRes = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('sys', 'ledger', 'ops')
        AND c.relkind = 'r'
        AND c.relforcerowsecurity = true
    `.execute(zdb.db);
    const forcedCount = Number.parseInt(rlsRes.rows[0]?.cnt ?? "0", 10);
    checks.rls = {
      ok: forcedCount >= 30,
      detail: `${forcedCount} tables with FORCE ROW LEVEL SECURITY`,
    };

    const trigRes = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'ledger' AND NOT t.tgisinternal
    `.execute(zdb.db);
    const trigCount = Number.parseInt(trigRes.rows[0]?.cnt ?? "0", 10);
    checks.ledgerTriggers = {
      ok: trigCount >= 4,
      detail: `${trigCount} ledger immutability/balance/period triggers active`,
    };
  } catch (err) {
    checks.database = { ok: false, detail: err instanceof Error ? err.message : String(err) };
  } finally {
    await zdb.close();
  }

  checks.typst = checkTypstBin();

  checks.aiConfig = {
    ok: true,
    detail: `mode=${process.env.ZEROERP_AI_MODE ?? "mock"}`,
  };
  checks.channels = {
    ok: true,
    detail: `telegram=${process.env.ZEROERP_TELEGRAM_MODE ?? "disabled"} line=${process.env.ZEROERP_LINE_CHANNEL_SECRET ? "configured" : "disabled"}`,
  };

  const ok = Object.values(checks).every((c) => c.ok);
  return { ok, checks };
}

export interface OrgSummary {
  id: string;
  slug: string;
  name: string;
  entities: Array<{ id: string; name: string }>;
}

/**
 * Groups active-entity rows under their org, preserving SQL ordering. Pure
 * (no DB) so the `orgs` row shape is unit-testable without PostgreSQL.
 */
export function mapOrgSummaries(
  orgRows: Array<{ id: string; slug: string; name: string }>,
  entityRows: Array<{ org_id: string; id: string; legal_name: string }>,
): OrgSummary[] {
  const byOrg = new Map<string, OrgSummary>();
  for (const o of orgRows) {
    byOrg.set(o.id, { id: o.id, slug: o.slug, name: o.name, entities: [] });
  }
  for (const e of entityRows) {
    byOrg.get(e.org_id)?.entities.push({ id: e.id, name: e.legal_name });
  }
  return [...byOrg.values()];
}

/**
 * Read-only org/entity discovery for the `zeroerp mcp` / `zeroerp m` required
 * --org-id/--entity-id args. Queries as the migrator (BYPASSRLS) so FORCE RLS
 * on sys.entities never hides rows; reuses the existing is_active entity
 * query pattern from runLedgerVerify/runBackupVerify.
 */
export async function runOrgs(): Promise<{ orgs: OrgSummary[] }> {
  const url = process.env.DATABASE_MIGRATOR_URL;
  if (!url) {
    console.error("DATABASE_MIGRATOR_URL is required");
    process.exit(1); // single line, no stack trace — matches ensureDevDatabase
  }
  const zdb = createZeroErpDb({ appUrl: url });
  try {
    const orgsRes = await sql<{ id: string; slug: string; name: string }>`
      SELECT id, slug, name FROM sys.orgs ORDER BY created_at ASC
    `.execute(zdb.db);
    const entitiesRes = await sql<{ org_id: string; id: string; legal_name: string }>`
      SELECT org_id, id, legal_name FROM sys.entities WHERE is_active = true ORDER BY created_at ASC
    `.execute(zdb.db);
    return { orgs: mapOrgSummaries(orgsRes.rows, entitiesRes.rows) };
  } finally {
    await zdb.close();
  }
}

export async function runLedgerVerify(opts: { orgId?: string; entityId?: string }) {
  const appUrl = process.env.DATABASE_URL;
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL ?? appUrl;
  if (!appUrl || !migratorUrl) {
    throw new Error("DATABASE_URL and DATABASE_MIGRATOR_URL are required");
  }

  const zdb = createZeroErpDb({ appUrl });
  const mdb = createZeroErpDb({ appUrl: migratorUrl });
  const blobStore = createBlobStoreFromEnv();
  const runtime = createZeroErpRuntime({
    db: zdb,
    blobStore,
    packs: [thaiLocalizationPack, globalLocalizationPack],
  });

  try {
    const targets: Array<{ orgId: string; entityId: string }> = [];
    if (opts.orgId && opts.entityId) {
      targets.push({ orgId: opts.orgId, entityId: opts.entityId });
    } else {
      const rows = await sql<{ org_id: string; id: string }>`
        SELECT org_id, id FROM sys.entities WHERE is_active = true ORDER BY created_at ASC
      `.execute(mdb.db);
      for (const r of rows.rows) {
        targets.push({ orgId: r.org_id, entityId: r.id });
      }
    }

    const results = [];
    for (const t of targets) {
      const report = await runtime.watchdog.verifyEntity(t.orgId, t.entityId);
      const tb = await runInOrgTx(zdb.db, t.orgId, (tx) =>
        new LedgerQueryService(tx).getTrialBalance(t.entityId, "1900-01-01", "2099-12-31"),
      );
      results.push({
        orgId: t.orgId,
        entityId: t.entityId,
        ok: report.ok,
        trialBalanceSha256: tb.sha256Digest,
        arVariance: report.arVariance,
        apVariance: report.apVariance,
        missingBlobs: report.missingBlobs,
      });
    }

    return { ok: results.every((r) => r.ok), entities: results };
  } finally {
    await mdb.close();
    await zdb.close();
  }
}

function toContainerLocalUrl(connUrl: string): string {
  const u = new URL(connUrl);
  u.hostname = "127.0.0.1";
  u.port = "5432";
  return u.toString();
}

async function assertMigratorBypassRls(connUrl: string): Promise<{
  rolname: string;
  rolbypassrls: boolean;
  rolsuper: boolean;
}> {
  const probe = createZeroErpDb({ appUrl: connUrl });
  try {
    const res = await sql<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean }>`
      SELECT rolname, rolbypassrls, rolsuper
      FROM pg_roles
      WHERE rolname = current_user
    `.execute(probe.db);
    const role = res.rows[0];
    if (!role || (!role.rolbypassrls && !role.rolsuper)) {
      throw new Error(
        `BACKUP_ROLE_NO_BYPASSRLS: Role '${role?.rolname ?? "unknown"}' lacks BYPASSRLS/SUPERUSER and would produce a silent 0-row dump under FORCE ROW LEVEL SECURITY.`,
      );
    }
    return role;
  } finally {
    await probe.close();
  }
}

export async function runBackupCreate(outFile: string, migratorUrlOverride?: string) {
  const migratorUrl = migratorUrlOverride ?? process.env.DATABASE_MIGRATOR_URL;
  if (!migratorUrl) throw new Error("DATABASE_MIGRATOR_URL is required for backup");
  await assertMigratorBypassRls(migratorUrl);

  const absOut = resolve(outFile);
  mkdirSync(resolve(absOut, ".."), { recursive: true });
  const proc = Bun.spawnSync(["pg_dump", "-Fc", "-f", absOut, migratorUrl]);
  if (proc.exitCode !== 0) {
    const errText = proc.stderr.toString();
    // Fallback to matching-version pg_dump inside Docker postgres service when host client is older
    if (errText.includes("server version mismatch") || proc.exitCode === 127) {
      const dockerProc = Bun.spawnSync([
        "docker",
        "compose",
        "exec",
        "-T",
        "postgres",
        "pg_dump",
        "-Fc",
        toContainerLocalUrl(migratorUrl),
      ]);
      if (dockerProc.exitCode !== 0) {
        throw new Error(
          `pg_dump failed: ${errText} | docker fallback: ${dockerProc.stderr.toString()}`,
        );
      }
      await Bun.write(absOut, dockerProc.stdout);
    } else {
      throw new Error(`pg_dump failed: ${errText}`);
    }
  }

  const localBlobDir = process.env.ZEROERP_BLOB_LOCAL_DIR;
  let blobsCopiedTo: string | null = null;
  if (localBlobDir && existsSync(localBlobDir)) {
    blobsCopiedTo = `${absOut}.blobs`;
    cpSync(localBlobDir, blobsCopiedTo, { recursive: true });
  }
  return { ok: true, backupFile: absOut, blobsCopiedTo };
}

export async function runBackupVerify(
  opts: { file?: string; orgId?: string; entityId?: string; migratorUrl?: string } = {},
) {
  const migratorUrl = opts.migratorUrl ?? process.env.DATABASE_MIGRATOR_URL;
  const superuserUrl =
    process.env.DATABASE_SUPERUSER_URL ??
    (() => {
      if (!migratorUrl) return "";
      const u = new URL(migratorUrl);
      u.username = process.env.POSTGRES_USER ?? "postgres";
      u.password = process.env.POSTGRES_PASSWORD ?? "zeroerp_postgres_dev";
      u.pathname = "/postgres";
      return u.toString();
    })();
  if (!migratorUrl || !superuserUrl) {
    throw new Error("DATABASE_MIGRATOR_URL is required for backup verify");
  }

  // 1. Abort immediately unless DATABASE_MIGRATOR_URL holds BYPASSRLS or SUPERUSER.
  const roleCheck = await assertMigratorBypassRls(migratorUrl);

  let createdTempDump = false;
  let absFile: string;
  if (opts.file && opts.file.trim().length > 0) {
    absFile = resolve(opts.file);
    if (!existsSync(absFile)) {
      throw new Error(`Backup file not found: ${absFile}`);
    }
  } else {
    absFile = join(tmpdir(), `zeroerp-backup-verify-${Date.now()}.dump`);
    await runBackupCreate(absFile);
    createdTempDump = true;
  }

  const tempDb = `zeroerp_verify_${Date.now()}`;
  const adminDb = createZeroErpDb({ appUrl: superuserUrl });
  const liveDb = createZeroErpDb({ appUrl: migratorUrl });

  const countCoreTables = async (dbConn: ReturnType<typeof createZeroErpDb>["db"]) => {
    const res = await sql<{
      journal_entries: string;
      commercial_documents: string;
      bank_statement_lines: string;
    }>`
      SELECT
        (SELECT COUNT(*)::text FROM ledger.journal_entries) AS journal_entries,
        (SELECT COUNT(*)::text FROM ops.commercial_documents) AS commercial_documents,
        (SELECT COUNT(*)::text FROM ops.bank_statement_lines) AS bank_statement_lines
    `.execute(dbConn);
    const row = res.rows[0];
    return {
      journalEntries: Number.parseInt(row?.journal_entries ?? "0", 10),
      commercialDocuments: Number.parseInt(row?.commercial_documents ?? "0", 10),
      bankStatementLines: Number.parseInt(row?.bank_statement_lines ?? "0", 10),
    };
  };

  try {
    // 2. Compute live counts & Trial Balance digests per entity
    const [liveCounts, entities] = await Promise.all([
      countCoreTables(liveDb.db),
      sql<{ org_id: string; id: string }>`
        SELECT org_id, id FROM sys.entities WHERE is_active = true ORDER BY id ASC
      `.execute(liveDb.db),
    ]);

    const filtered = entities.rows.filter(
      (e) => (!opts.orgId || e.org_id === opts.orgId) && (!opts.entityId || e.id === opts.entityId),
    );

    const liveDigests: Record<string, string> = {};
    for (const e of filtered) {
      const tb = await runInOrgTx(liveDb.db, e.org_id, (tx) =>
        new LedgerQueryService(tx).getTrialBalance(e.id, "1900-01-01", "2099-12-31"),
      );
      liveDigests[e.id] = tb.sha256Digest;
    }

    // 3. Create isolated scratch database and restore custom-format pg_dump (-Fc)
    await sql.raw(`CREATE DATABASE "${tempDb}"`).execute(adminDb.db);
    const tempConnUrl = withDbName(superuserUrl, tempDb);
    const restore = Bun.spawnSync([
      "pg_restore",
      "--no-owner",
      "--exit-on-error",
      "-d",
      tempConnUrl,
      absFile,
    ]);
    if (restore.exitCode !== 0) {
      const errText = restore.stderr.toString();
      const dockerRestore = Bun.spawnSync(
        [
          "docker",
          "compose",
          "exec",
          "-T",
          "postgres",
          "pg_restore",
          "--no-owner",
          "--exit-on-error",
          "-d",
          toContainerLocalUrl(tempConnUrl),
        ],
        { stdin: Bun.file(absFile) },
      );
      if (dockerRestore.exitCode !== 0) {
        throw new Error(
          `pg_restore failed: ${errText} | docker fallback: ${dockerRestore.stderr.toString()}`,
        );
      }
    }

    // 4. Verify row-count parity, Trial Balance digests, and Watchdog (+ .blobs when present)
    const restoredDb = createZeroErpDb({ appUrl: tempConnUrl });
    const blobsDir = `${absFile}.blobs`;
    const hasBlobsArchive = existsSync(blobsDir);
    const blobStore = hasBlobsArchive ? new LocalFsBlobStore(blobsDir) : createBlobStoreFromEnv();
    const watchdog = new IntegrityWatchdogService(
      restoredDb.db,
      new LedgerIntegrityAuditor(),
      blobStore,
    );

    const mismatches: Array<{ entityId: string; live: string; restored: string }> = [];
    const watchdogFailures: Array<{
      entityId: string;
      arVariance: string;
      apVariance: string;
      missingBlobs: number;
    }> = [];
    let restoredCounts = { journalEntries: 0, commercialDocuments: 0, bankStatementLines: 0 };

    try {
      restoredCounts = await countCoreTables(restoredDb.db);
      for (const e of filtered) {
        const tb = await runInOrgTx(restoredDb.db, e.org_id, (tx) =>
          new LedgerQueryService(tx).getTrialBalance(e.id, "1900-01-01", "2099-12-31"),
        );
        if (tb.sha256Digest !== liveDigests[e.id]) {
          mismatches.push({
            entityId: e.id,
            live: liveDigests[e.id]!,
            restored: tb.sha256Digest,
          });
        }
        const wd = await watchdog.verifyEntity(e.org_id, e.id, {
          checkBlobs: hasBlobsArchive,
        });
        if (!wd.ok) {
          watchdogFailures.push({
            entityId: e.id,
            arVariance: wd.arVariance,
            apVariance: wd.apVariance,
            missingBlobs: wd.missingBlobs.length,
          });
        }
      }
    } finally {
      await restoredDb.close();
    }

    const rowCountParityOk =
      liveCounts.journalEntries === restoredCounts.journalEntries &&
      liveCounts.commercialDocuments === restoredCounts.commercialDocuments &&
      liveCounts.bankStatementLines === restoredCounts.bankStatementLines;

    const ok = rowCountParityOk && mismatches.length === 0 && watchdogFailures.length === 0;

    // 5. Record advisory backup.verified audit_log per verified entity
    const verifiedAt = new Date().toISOString();
    if (ok) {
      const traceId = newUuidV7();
      for (const e of filtered) {
        await runInOrgTx(liveDb.db, e.org_id, (tx) =>
          tx
            .insertInto("sys.audit_log")
            .values({
              id: newUuidV7(),
              org_id: e.org_id,
              entity_id: e.id,
              actor_type: "system_cli",
              actor_id: "zeroerp-backup-verify",
              action: "backup.verified",
              target_type: "entity",
              target_id: e.id,
              trace_id: traceId,
              metadata_jsonb: JSON.stringify({
                verifiedAt,
                trialBalanceSha256: liveDigests[e.id],
                rowCounts: restoredCounts,
                blobsVerified: hasBlobsArchive,
              }),
            })
            .execute(),
        );
      }
    }

    return {
      ok,
      role: roleCheck,
      verifiedEntities: filtered.length,
      rowCountParity: {
        ok: rowCountParityOk,
        live: liveCounts,
        restored: restoredCounts,
      },
      blobsVerified: hasBlobsArchive,
      mismatches,
      watchdogFailures,
      verifiedAt: ok ? verifiedAt : null,
    };
  } finally {
    await sql
      .raw(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${tempDb}' AND pid <> pg_backend_pid()`,
      )
      .execute(adminDb.db)
      .catch(() => undefined);
    await sql
      .raw(`DROP DATABASE IF EXISTS "${tempDb}"`)
      .execute(adminDb.db)
      .catch(() => undefined);
    if (createdTempDump) {
      await rm(absFile, { force: true }).catch(() => undefined);
      await rm(`${absFile}.blobs`, { recursive: true, force: true }).catch(() => undefined);
    }
    await liveDb.close();
    await adminDb.close();
  }
}

const main = defineCommand({
  meta: {
    name: "zeroerp",
    version: "0.1.0",
    description: "ZeroERP self-hosted operations, MCP stdio, backup verification & dev CLI",
  },
  subCommands: {
    dev: defineCommand({
      meta: {
        description: "Start PostgreSQL, run migrations + demo seed, and launch API/worker/SPA",
      },
      async run() {
        await ensureDevDatabase();
        // Migrations run as zeroerp_migrator, so migUrl intentionally omits the DATABASE_URL
        // fallback the probe uses (resolveDevDbHostPort); with .env.example both resolve to
        // localhost:5432, so probe target == migration target in practice.
        const migUrl = process.env.DATABASE_MIGRATOR_URL ?? DEFAULT_DEV_DB_URL;
        await runMigrations(migUrl);
        await seedDemoWorkspace(migUrl);

        const procs = [
          Bun.spawn(["bun", "run", "--cwd", "apps/api", "dev"], {
            stdout: "inherit",
            stderr: "inherit",
          }),
          Bun.spawn(["bun", "run", "--cwd", "apps/api", "worker"], {
            stdout: "inherit",
            stderr: "inherit",
          }),
          Bun.spawn(["bun", "run", "--cwd", "apps/app", "dev"], {
            stdout: "inherit",
            stderr: "inherit",
          }),
        ];
        // Prints immediately after spawn; interleaving with child logs is acceptable.
        console.log(formatDevReadyBanner());
        const stopAll = () => {
          for (const p of procs) p.kill();
          process.exit(0);
        };
        process.on("SIGINT", stopAll);
        process.on("SIGTERM", stopAll);
        await Promise.all(procs.map((p) => p.exited));
      },
    }),

    migrate: defineCommand({
      meta: { description: "Run forward-only PostgreSQL + pg-boss migrations" },
      args: { json: { type: "boolean", default: false } },
      async run({ args }) {
        const url = process.env.DATABASE_MIGRATOR_URL;
        if (!url) throw new Error("DATABASE_MIGRATOR_URL is required");
        const applied = await runMigrations(url);
        emit({ ok: true, applied }, Boolean(args.json));
      },
    }),

    seed: defineCommand({
      meta: { description: "Idempotently seed demo workspace (local dev only)" },
      args: { json: { type: "boolean", default: false } },
      async run({ args }) {
        const url = process.env.DATABASE_MIGRATOR_URL;
        if (!url) throw new Error("DATABASE_MIGRATOR_URL is required");
        const res = await seedDemoWorkspace(url);
        emit({ ok: true, ...res }, Boolean(args.json));
      },
    }),

    bootstrap: defineCommand({
      meta: {
        description:
          "Idempotently create the initial production org, entity, and owner user (no-op if already bootstrapped)",
      },
      args: {
        "org-slug": { type: "string" },
        "org-name": { type: "string" },
        email: { type: "string" },
        password: { type: "string" },
        "display-name": { type: "string" },
        "entity-name": { type: "string" },
        pack: { type: "string", default: "global" },
        currency: { type: "string" },
        timezone: { type: "string" },
        json: { type: "boolean", default: false },
      },
      async run({ args }) {
        const url = process.env.DATABASE_MIGRATOR_URL;
        if (!url) throw new Error("DATABASE_MIGRATOR_URL is required");
        const orgSlug = String(args["org-slug"] ?? process.env.ZEROERP_BOOTSTRAP_ORG_SLUG ?? "");
        const orgName = String(args["org-name"] ?? process.env.ZEROERP_BOOTSTRAP_ORG_NAME ?? "");
        const ownerEmail = String(args.email ?? process.env.ZEROERP_BOOTSTRAP_OWNER_EMAIL ?? "");
        const ownerPassword = String(
          args.password ?? process.env.ZEROERP_BOOTSTRAP_OWNER_PASSWORD ?? "",
        );
        const packRaw = String(args.pack ?? process.env.ZEROERP_BOOTSTRAP_PACK ?? "global");
        const displayName = args["display-name"] ?? process.env.ZEROERP_BOOTSTRAP_OWNER_NAME;
        const entityName = args["entity-name"] ?? process.env.ZEROERP_BOOTSTRAP_ENTITY_NAME;
        const currency = args.currency ?? process.env.ZEROERP_BOOTSTRAP_CURRENCY;
        const timezone = args.timezone ?? process.env.ZEROERP_BOOTSTRAP_TIMEZONE;

        const res = await bootstrapWorkspace(url, {
          orgSlug,
          orgName,
          ownerEmail,
          ownerPassword,
          packId: normalizePackId(packRaw),
          ...(displayName ? { ownerDisplayName: String(displayName) } : {}),
          ...(entityName ? { entityName: String(entityName) } : {}),
          ...(currency ? { functionalCurrency: String(currency) } : {}),
          ...(timezone ? { timezone: String(timezone) } : {}),
        });
        emit({ ok: true, ...res }, Boolean(args.json));
      },
    }),

    orgs: defineCommand({
      meta: {
        description:
          "List all orgs and their active entities (read-only ids for mcp / m --org-id / --entity-id)",
      },
      args: { json: { type: "boolean", default: false } },
      async run({ args }) {
        const res = await runOrgs();
        emit({ ok: true, ...res }, Boolean(args.json));
      },
    }),

    mcp: defineCommand({
      meta: { description: "Launch read+draft-only ZeroERP MCP stdio server" },
      args: {
        orgId: { type: "string", required: true },
        entityId: { type: "string", required: true },
        apiKeyId: { type: "string", default: "cli-stdio" },
      },
      async run({ args }) {
        const appUrl = process.env.DATABASE_URL;
        const mcpUrl = process.env.DATABASE_MCP_URL;
        if (!appUrl || !mcpUrl) {
          throw new Error("DATABASE_URL and DATABASE_MCP_URL are required for MCP stdio");
        }
        const orgId = String(args.orgId ?? "");
        const entityId = String(args.entityId ?? "");
        const apiKeyId = String(args.apiKeyId ?? "cli-stdio");
        const zdb = createZeroErpDb({ appUrl, mcpUrl });
        const runtime = createZeroErpRuntime({
          db: zdb,
          blobStore: createBlobStoreFromEnv(),
          packs: [thaiLocalizationPack, globalLocalizationPack],
          modules: [budgetsModule, peopleModule, reimbursementsModule, payrollModule],
        });
        const gateway = runtime.createMcpGateway(orgId, entityId, apiKeyId);
        const taxSnapshots = runtime.createTaxSnapshotPort(orgId);
        const entity = await gateway.getEntity();
        const activePackId =
          typeof entity?.active_pack_id === "string" ? entity.active_pack_id : null;
        const enabled = new Set(
          (await gateway.listModules()).filter((row) => row.enabled).map((row) => row.module_id),
        );
        const mcpDb = zdb.mcpDb ?? zdb.db;
        const extraTools = runtime.moduleRegistry.getAllModules().flatMap((mod) => {
          if (!mod.builtin && !enabled.has(mod.id)) return [];
          if (mod.kind === "localization" && mod.id !== activePackId) return [];
          const storage = runtime.moduleRegistry.createReadOnlyStorage(
            mcpDb,
            orgId,
            entityId,
            mod.id,
          );
          return mod.registerMcpTools?.({ gateway, taxSnapshots, storage }) ?? [];
        });
        await runMcpStdio({
          gateway,
          taxSnapshots,
          publicOrigin: process.env.ZEROERP_PUBLIC_ORIGIN ?? "http://localhost:3000",
          extraTools,
        });
      },
    }),

    m: defineCommand({
      meta: { description: "Run a CLI command registered by an enabled ZeroERP module" },
      args: {
        moduleId: {
          type: "positional",
          required: true,
          description: "Module slug (e.g. ext.budgets)",
        },
        command: { type: "positional", required: true, description: "Command name (e.g. list)" },
        orgId: { type: "string", required: true },
        entityId: { type: "string", required: true },
        argsJson: { type: "string", default: "{}" },
        json: { type: "boolean", default: false },
      },
      async run({ args }) {
        const appUrl = process.env.DATABASE_URL;
        if (!appUrl) {
          throw new Error("DATABASE_URL is required to run module CLI commands");
        }
        const moduleId = String(args.moduleId ?? "");
        const commandName = String(args.command ?? "");
        const orgId = String(args.orgId ?? "");
        const entityId = String(args.entityId ?? "");
        const parsedInput = JSON.parse(String(args.argsJson ?? "{}")) as Record<string, unknown>;
        const zdb = createZeroErpDb({ appUrl });
        try {
          const runtime = createZeroErpRuntime({
            db: zdb,
            blobStore: createBlobStoreFromEnv(),
            packs: [thaiLocalizationPack, globalLocalizationPack],
            modules: [budgetsModule, peopleModule, reimbursementsModule, payrollModule],
          });
          const mod = runtime.moduleRegistry.getModule(moduleId);
          if (!mod) {
            throw new Error(`Unknown module '${moduleId}'`);
          }
          const enabled = await runtime.moduleRegistry.isEnabled(zdb.db, orgId, moduleId);
          if (!enabled) {
            throw new Error(`Module '${moduleId}' is not enabled for org '${orgId}'`);
          }
          const cmd = (mod.registerCliCommands?.() ?? []).find((c) => c.name === commandName);
          if (!cmd) {
            throw new Error(`Unknown CLI command '${commandName}' on module '${moduleId}'`);
          }
          const validatedArgs = cmd.argsSchema
            ? (cmd.argsSchema.parse(parsedInput) as Record<string, unknown>)
            : parsedInput;
          const storage = new ModuleRecordsService(
            zdb.db,
            { orgId, entityId, moduleId },
            mod.recordSchemas,
          );
          const result = await cmd.run(validatedArgs, {
            orgId,
            entityId,
            storage,
            json: Boolean(args.json),
          });
          emit(result, Boolean(args.json));
        } finally {
          await zdb.close();
        }
      },
    }),

    doctor: defineCommand({
      meta: { description: "Verify DB roles, FORCE RLS, triggers, and optional adapters" },
      args: { json: { type: "boolean", default: false } },
      async run({ args }) {
        const report = await runDoctor();
        emit(report, Boolean(args.json));
        if (!report.ok) process.exit(1);
      },
    }),

    ledger: defineCommand({
      meta: { description: "Ledger integrity verification commands" },
      subCommands: {
        verify: defineCommand({
          meta: {
            description: "Verify double-entry balance, AR/AP control parity, and blob presence",
          },
          args: {
            orgId: { type: "string" },
            entityId: { type: "string" },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const report = await runLedgerVerify({
              ...(typeof args.orgId === "string" ? { orgId: args.orgId } : {}),
              ...(typeof args.entityId === "string" ? { entityId: args.entityId } : {}),
            });
            emit(report, Boolean(args.json));
            if (!report.ok) process.exit(1);
          },
        }),
      },
    }),

    procurement: defineCommand({
      meta: { description: "Procure-to-Pay inspection & budget check commands" },
      subCommands: {
        overview: defineCommand({
          meta: {
            description: "Show procurement KPIs, pending approval queues, and variance holds",
          },
          args: {
            orgId: { type: "string", required: true },
            entityId: { type: "string", required: true },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const zdb = createZeroErpDb({ appUrl: process.env.DATABASE_URL! });
            const runtime = createZeroErpRuntime({
              db: zdb,
              blobStore: createBlobStoreFromEnv(),
              packs: [thaiLocalizationPack, globalLocalizationPack],
            });
            try {
              const overview = await runInOrgTx(zdb.db, String(args.orgId), (tx) =>
                runtime.procurement.getOverview(tx, String(args.entityId)),
              );
              emit(overview, Boolean(args.json));
            } finally {
              await zdb.close();
            }
          },
        }),
        po: defineCommand({
          meta: { description: "List Purchase Orders for an entity" },
          args: {
            orgId: { type: "string", required: true },
            entityId: { type: "string", required: true },
            status: { type: "string" },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const zdb = createZeroErpDb({ appUrl: process.env.DATABASE_URL! });
            const runtime = createZeroErpRuntime({
              db: zdb,
              blobStore: createBlobStoreFromEnv(),
              packs: [thaiLocalizationPack, globalLocalizationPack],
            });
            try {
              const items = await runInOrgTx(zdb.db, String(args.orgId), (tx) =>
                runtime.procurement.listPurchaseOrders(tx, String(args.entityId), {
                  ...(typeof args.status === "string" ? { status: args.status as never } : {}),
                }),
              );
              emit({ count: items.length, items }, Boolean(args.json));
            } finally {
              await zdb.close();
            }
          },
        }),
        pr: defineCommand({
          meta: { description: "List Purchase Requisitions for an entity" },
          args: {
            orgId: { type: "string", required: true },
            entityId: { type: "string", required: true },
            status: { type: "string" },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const zdb = createZeroErpDb({ appUrl: process.env.DATABASE_URL! });
            const runtime = createZeroErpRuntime({
              db: zdb,
              blobStore: createBlobStoreFromEnv(),
              packs: [thaiLocalizationPack, globalLocalizationPack],
            });
            try {
              const items = await runInOrgTx(zdb.db, String(args.orgId), (tx) =>
                runtime.procurementSourcing.listRequisitions(tx, String(args.entityId), {
                  ...(typeof args.status === "string" ? { status: args.status as never } : {}),
                }),
              );
              emit({ count: items.length, items }, Boolean(args.json));
            } finally {
              await zdb.close();
            }
          },
        }),
        rfq: defineCommand({
          meta: { description: "List RFQs for an entity" },
          args: {
            orgId: { type: "string", required: true },
            entityId: { type: "string", required: true },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const zdb = createZeroErpDb({ appUrl: process.env.DATABASE_URL! });
            const runtime = createZeroErpRuntime({
              db: zdb,
              blobStore: createBlobStoreFromEnv(),
              packs: [thaiLocalizationPack, globalLocalizationPack],
            });
            try {
              const items = await runInOrgTx(zdb.db, String(args.orgId), (tx) =>
                runtime.procurementSourcing.listRfqs(tx, String(args.entityId)),
              );
              emit({ count: items.length, items }, Boolean(args.json));
            } finally {
              await zdb.close();
            }
          },
        }),
        grn: defineCommand({
          meta: { description: "List Goods Receipts (GRN) and Returns (RTV) for an entity" },
          args: {
            orgId: { type: "string", required: true },
            entityId: { type: "string", required: true },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const zdb = createZeroErpDb({ appUrl: process.env.DATABASE_URL! });
            const runtime = createZeroErpRuntime({
              db: zdb,
              blobStore: createBlobStoreFromEnv(),
              packs: [thaiLocalizationPack, globalLocalizationPack],
            });
            try {
              const items = await runInOrgTx(zdb.db, String(args.orgId), (tx) =>
                runtime.procurement.listGoodsReceipts(tx, String(args.entityId)),
              );
              emit({ count: items.length, items }, Boolean(args.json));
            } finally {
              await zdb.close();
            }
          },
        }),
        catalog: defineCommand({
          meta: { description: "List Vendor Catalog negotiated prices" },
          args: {
            orgId: { type: "string", required: true },
            entityId: { type: "string", required: true },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const zdb = createZeroErpDb({ appUrl: process.env.DATABASE_URL! });
            const runtime = createZeroErpRuntime({
              db: zdb,
              blobStore: createBlobStoreFromEnv(),
              packs: [thaiLocalizationPack, globalLocalizationPack],
            });
            try {
              const items = await runInOrgTx(zdb.db, String(args.orgId), (tx) =>
                runtime.procurement.listCatalogItems(tx, String(args.entityId)),
              );
              emit({ count: items.length, items }, Boolean(args.json));
            } finally {
              await zdb.close();
            }
          },
        }),
        "budget-check": defineCommand({
          meta: { description: "Check proposed spend impact against ext.budgets" },
          args: {
            orgId: { type: "string", required: true },
            entityId: { type: "string", required: true },
            periodMonth: { type: "string", required: true },
            category: { type: "string", required: true },
            amountBase: { type: "string", required: true },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const zdb = createZeroErpDb({ appUrl: process.env.DATABASE_URL! });
            const runtime = createZeroErpRuntime({
              db: zdb,
              blobStore: createBlobStoreFromEnv(),
              packs: [thaiLocalizationPack, globalLocalizationPack],
            });
            try {
              const res = await runInOrgTx(zdb.db, String(args.orgId), (tx) =>
                runtime.procurement.checkBudgetImpact(tx, {
                  orgId: String(args.orgId),
                  entityId: String(args.entityId),
                  periodMonth: String(args.periodMonth),
                  category: String(args.category),
                  proposedAmountBase: String(args.amountBase),
                }),
              );
              emit(res, Boolean(args.json));
            } finally {
              await zdb.close();
            }
          },
        }),
      },
    }),

    backup: defineCommand({
      meta: { description: "Create and restore-verify PostgreSQL backups" },
      args: {
        out: { type: "string", default: `./zeroerp-backup-${Date.now()}.dump` },
        json: { type: "boolean", default: false },
      },
      subCommands: {
        verify: defineCommand({
          meta: {
            description:
              "Restore backup into isolated temp DB, check BYPASSRLS, row-count parity, Watchdog, and Trial Balance SHA-256 digests",
          },
          args: {
            file: { type: "string", required: false },
            orgId: { type: "string" },
            entityId: { type: "string" },
            json: { type: "boolean", default: false },
          },
          async run({ args }) {
            const report = await runBackupVerify({
              ...(typeof args.file === "string" && args.file.trim().length > 0
                ? { file: args.file }
                : {}),
              ...(typeof args.orgId === "string" ? { orgId: args.orgId } : {}),
              ...(typeof args.entityId === "string" ? { entityId: args.entityId } : {}),
            });
            emit(report, Boolean(args.json));
            if (!report.ok) process.exit(1);
          },
        }),
      },
      async run({ args }) {
        const res = await runBackupCreate(
          String(args.out ?? `./zeroerp-backup-${Date.now()}.dump`),
        );
        emit(res, Boolean(args.json));
      },
    }),
  },
});

if (import.meta.main) {
  void runMain(main);
}
