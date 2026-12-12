import { afterAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedDemoWorkspace } from "@zeroerp/db";
import { runBackupCreate, runBackupVerify, runDoctor, runLedgerVerify } from "../src/index.ts";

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
  }, 30_000);
});
