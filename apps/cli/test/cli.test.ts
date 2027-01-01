import { afterAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZeroErpDb, seedDemoWorkspace, sql } from "@zeroerp/db";
import {
  isTcpPortReachable,
  resolveDevDbHostPort,
  runBackupCreate,
  runBackupVerify,
  runDoctor,
  runLedgerVerify,
} from "../src/index.ts";

describe("apps/cli (zeroerp) doctor, ledger verify & backup verify", () => {
  const dumpFile = join(tmpdir(), `zeroerp-cli-test-${Date.now()}.dump`);

  afterAll(async () => {
    await rm(dumpFile, { force: true });
    await rm(`${dumpFile}.blobs`, { recursive: true, force: true });
  });

  test("zeroerp doctor verifies 5 PG roles, FORCE RLS, and ledger triggers", async () => {
    const report = await runDoctor();
    expect(report.ok).toBe(true);
    expect(report.checks.roles?.ok).toBe(true);
    expect(report.checks.rls?.ok).toBe(true);
    expect(report.checks.ledgerTriggers?.ok).toBe(true);
  });

  test("zeroerp ledger verify checks active entities and emits SHA-256 Trial Balance digest", async () => {
    const demo = await seedDemoWorkspace(process.env.DATABASE_MIGRATOR_URL!);
    const res = await runLedgerVerify({ orgId: demo.orgId, entityId: demo.entityId });
    expect(res.entities.length).toBe(1);
    expect(res.entities[0]?.trialBalanceSha256).toHaveLength(64);
  });

  test("zeroerp backup + backup verify round-trips pg_dump -Fc / pg_restore with BYPASSRLS, row-count parity, Watchdog, audit_log & Trial Balance digest", async () => {
    const demo = await seedDemoWorkspace(process.env.DATABASE_MIGRATOR_URL!);
    const created = await runBackupCreate(dumpFile);
    expect(created.ok).toBe(true);

    const verified = await runBackupVerify({
      file: dumpFile,
      orgId: demo.orgId,
      entityId: demo.entityId,
    });
    expect(verified.ok).toBe(true);
    expect(verified.role.rolbypassrls || verified.role.rolsuper).toBe(true);
    expect(verified.rowCountParity.ok).toBe(true);
    // Parity counts are scoped to the verified org: assert the reported live
    // counts equal a manual per-org count. An unscoped whole-DB count would
    // differ on the shared dev DB, which carries 1000+ other orgs' rows.
    const probe = createZeroErpDb({ appUrl: process.env.DATABASE_MIGRATOR_URL! });
    try {
      const res = await sql<{
        journal_entries: string;
        commercial_documents: string;
        bank_statement_lines: string;
      }>`
        SELECT
          (SELECT COUNT(*)::text FROM ledger.journal_entries WHERE org_id = ${demo.orgId}) AS journal_entries,
          (SELECT COUNT(*)::text FROM ops.commercial_documents WHERE org_id = ${demo.orgId}) AS commercial_documents,
          (SELECT COUNT(*)::text FROM ops.bank_statement_lines WHERE org_id = ${demo.orgId}) AS bank_statement_lines
      `.execute(probe.db);
      const row = res.rows[0];
      expect(verified.rowCountParity.live).toEqual({
        journalEntries: Number.parseInt(row?.journal_entries ?? "0", 10),
        commercialDocuments: Number.parseInt(row?.commercial_documents ?? "0", 10),
        bankStatementLines: Number.parseInt(row?.bank_statement_lines ?? "0", 10),
      });
    } finally {
      await probe.close();
    }
    expect(verified.verifiedEntities).toBe(1);
    expect(verified.mismatches).toHaveLength(0);
    expect(verified.watchdogFailures).toHaveLength(0);
    expect(verified.verifiedAt).toBeTruthy();

    // Omitting --file auto-runs pg_dump to a temp file and cleans up cleanly
    const autoVerified = await runBackupVerify({
      orgId: demo.orgId,
      entityId: demo.entityId,
    });
    expect(autoVerified.ok).toBe(true);
    expect(autoVerified.rowCountParity.ok).toBe(true);
    // Slow-hardware headroom: pg_dump -Fc + pg_restore + two verify passes exceed
    // 30s on the shared, demo-seeded DB; the work is deterministic.
  }, 120_000);
});

describe("dev: PostgreSQL reachability probe (no DB or Docker required)", () => {
  test("isTcpPortReachable resolves true for an open port on 127.0.0.1", async () => {
    // Explicit 127.0.0.1 bind (audit R1-N2): deterministic under localhost/IPv6 resolution quirks.
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : -1;
    try {
      expect(await isTcpPortReachable("127.0.0.1", port, 1_500)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("isTcpPortReachable resolves false for a closed port within the timeout", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : -1;
    // Free the port so the probe hits ECONNREFUSED (the closed-port error path).
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const started = Date.now();
    const reachable = await isTcpPortReachable("127.0.0.1", port, 1_500);
    expect(reachable).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("resolveDevDbHostPort honors the DATABASE_MIGRATOR_URL -> DATABASE_URL -> default chain", () => {
    const savedMigrator = process.env.DATABASE_MIGRATOR_URL;
    const savedApp = process.env.DATABASE_URL;
    try {
      // DATABASE_MIGRATOR_URL wins, with an explicit port.
      process.env.DATABASE_MIGRATOR_URL = "postgres://localhost:6543/zeroerp";
      delete process.env.DATABASE_URL;
      expect(resolveDevDbHostPort()).toEqual({ host: "localhost", port: 6543 });

      // DATABASE_URL fallback; port defaults to 5432 when omitted.
      delete process.env.DATABASE_MIGRATOR_URL;
      process.env.DATABASE_URL = "postgres://localhost/zeroerp";
      expect(resolveDevDbHostPort()).toEqual({ host: "localhost", port: 5432 });

      // Both unset -> built-in default (localhost:5432).
      delete process.env.DATABASE_URL;
      expect(resolveDevDbHostPort()).toEqual({ host: "localhost", port: 5432 });
    } finally {
      if (savedMigrator === undefined) delete process.env.DATABASE_MIGRATOR_URL;
      else process.env.DATABASE_MIGRATOR_URL = savedMigrator;
      if (savedApp === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = savedApp;
    }
  });
});
