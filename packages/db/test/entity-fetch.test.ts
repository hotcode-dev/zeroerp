import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import pg from "pg";
import { createZeroErpDb, type ZeroErpDb } from "../src/client.ts";
import { runMigrations } from "../src/migrator.ts";
import { fetchEntityRowById, runInOrgTx } from "../src/tx.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

describe("fetchEntityRowById: single-source entity fetch-or-throw (zf-hdz-c402c373)", () => {
  let zdb: ZeroErpDb;
  let migrator: pg.Client;

  // Two orgs, one entity each: proves org-tx visibility + cross-org isolation.
  const orgA = newUuidV7();
  const orgB = newUuidV7();
  const entityA = newUuidV7();
  const entityB = newUuidV7();

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migrator = new pg.Client({ connectionString: migratorUrl });
    await migrator.connect();
    await migrator.query(
      "INSERT INTO sys.orgs (id, slug, name) VALUES ($1, $2, 'Fetch A'), ($3, $4, 'Fetch B')",
      [orgA, `fetch-a-${orgA.slice(-12)}`, orgB, `fetch-b-${orgB.slice(-12)}`],
    );
    await migrator.query(
      `INSERT INTO sys.entities (id, org_id, legal_name, legal_type, active_pack_id)
       VALUES ($1, $2, 'Fetch Entity A', 'thai_co_ltd', 'pack.th'),
              ($3, $4, 'Fetch Entity B', 'thai_co_ltd', 'pack.th')`,
      [entityA, orgA, entityB, orgB],
    );
  });

  afterAll(async () => {
    // Keep the shared dev DB lean: remove fixtures (entities first, then orgs).
    await migrator?.query("DELETE FROM sys.entities WHERE id = ANY($1)", [[entityA, entityB]]);
    await migrator?.query("DELETE FROM sys.orgs WHERE id = ANY($1)", [[orgA, orgB]]);
    await migrator?.end();
    await zdb?.close();
  });

  test("returns the full entity row inside the caller's org tx", async () => {
    const row = await runInOrgTx(zdb.db, orgA, (tx) => fetchEntityRowById(tx, entityA));
    expect(row.id).toBe(entityA);
    expect(row.legal_name).toBe("Fetch Entity A");
    expect(row.legal_type).toBe("thai_co_ltd");
  });

  test("throws when the entity does not exist (executeTakeFirstOrThrow semantics)", async () => {
    await expect(
      runInOrgTx(zdb.db, orgA, (tx) => fetchEntityRowById(tx, newUuidV7())),
    ).rejects.toThrow();
  });

  test("throws for an entity outside the caller's org (fail-closed RLS isolation)", async () => {
    await expect(
      runInOrgTx(zdb.db, orgA, (tx) => fetchEntityRowById(tx, entityB)),
    ).rejects.toThrow();
  });
});
