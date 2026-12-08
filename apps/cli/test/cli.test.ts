import { afterAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    const res = await runLedgerVerify({});
    expect(res.entities.length).toBeGreaterThanOrEqual(1);
    for (const e of res.entities) {
      expect(e.trialBalanceSha256).toHaveLength(64);
    }
  });

  test("zeroerp backup + backup verify round-trips pg_dump -Fc / pg_restore with identical Trial Balance digest", async () => {
    const created = await runBackupCreate(dumpFile);
    expect(created.ok).toBe(true);

    const verified = await runBackupVerify({ file: dumpFile });
    expect(verified.ok).toBe(true);
    expect(verified.verifiedEntities).toBeGreaterThanOrEqual(1);
    expect(verified.mismatches).toHaveLength(0);
  });
});
