import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import { sql } from "kysely";
import { LocalFsBlobStore } from "../src/blob-store.ts";
import { type ZeroErpDb, createZeroErpDb } from "../src/client.ts";
import { runMigrations } from "../src/migrator.ts";
import { runInOrgTx, toPgBossDb } from "../src/tx.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL;
const appUrl = process.env.DATABASE_URL;

describe("packages/db driver, BlobStore, and pg-boss transactional outbox smoke", () => {
  let zdb: ZeroErpDb;
  const blobDir = join(tmpdir(), `zeroerp-blob-test-${Date.now()}`);

  beforeAll(async () => {
    if (!migratorUrl || !appUrl) {
      throw new Error("DATABASE_MIGRATOR_URL and DATABASE_URL must be set for test:db");
    }
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
  });

  afterAll(async () => {
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("preserves PostgreSQL DATE as YYYY-MM-DD string and NUMERIC as exact string", async () => {
    const res = await sql<{ d: unknown; n: unknown }>`
      SELECT DATE '2026-12-08' AS d, NUMERIC '1234567890.123456' AS n
    `.execute(zdb.db);
    const row = res.rows[0]!;
    expect(typeof row.d).toBe("string");
    expect(row.d).toBe("2026-12-08");
    expect(typeof row.n).toBe("string");
    expect(row.n).toBe("1234567890.123456");
  });

  test("LocalFsBlobStore namespaces keys by org/entity/sha256 and blocks path traversal", async () => {
    const store = new LocalFsBlobStore(blobDir);
    const orgId = newUuidV7();
    const entityId = newUuidV7();
    const payload = new TextEncoder().encode("receipt-bytes-sample");

    const saved = await store.put(orgId, entityId, payload, "application/octet-stream");
    expect(saved.blobKey).toBe(`${orgId}/${entityId}/${saved.sha256}`);
    expect(await store.exists(saved.blobKey)).toBe(true);

    const stream = await store.getStream(saved.blobKey);
    expect(stream).not.toBeNull();
    const chunks: Uint8Array[] = [];
    for await (const c of stream!) chunks.push(c);
    expect(Buffer.concat(chunks).toString("utf8")).toBe("receipt-bytes-sample");

    expect(() => store.exists("../etc/passwd")).toThrow();
  });

  test("pg-boss transactional outbox rolls back cleanly on TX error and commits on TX success", async () => {
    const boss = zdb.createBoss({ noSupervisor: true });
    await boss.start();
    try {
      const orgId = newUuidV7();
      const rollbackTag = `rb-${newUuidV7()}`;
      const commitTag = `ok-${newUuidV7()}`;

      await expect(
        runInOrgTx(zdb.db, orgId, async (tx) => {
          await boss.send("channel.notify", { tag: rollbackTag }, { db: toPgBossDb(tx) });
          throw new Error("force rollback");
        }),
      ).rejects.toThrow("force rollback");

      const afterRollback = await sql<{ cnt: string }>`
        SELECT count(*)::text AS cnt FROM jobs.job WHERE data->>'tag' = ${rollbackTag}
      `.execute(zdb.db);
      expect(afterRollback.rows[0]!.cnt).toBe("0");

      const jobId = await runInOrgTx(zdb.db, orgId, async (tx) => {
        return boss.send("channel.notify", { tag: commitTag }, { db: toPgBossDb(tx) });
      });
      expect(jobId).toBeTruthy();

      const afterCommit = await sql<{ cnt: string }>`
        SELECT count(*)::text AS cnt FROM jobs.job WHERE data->>'tag' = ${commitTag}
      `.execute(zdb.db);
      expect(afterCommit.rows[0]!.cnt).toBe("1");
    } finally {
      await boss.stop({ graceful: true });
    }
  });
});
