import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runInOrgTx, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import { findAttachmentRowBySha256 } from "../src/services/attachment-lookup.ts";

const migratorUrl =
  process.env.DATABASE_MIGRATOR_URL ?? "postgres://zeroerp_migrator:***@localhost:5439/zeroerp";
const appUrl = process.env.DATABASE_URL ?? "postgres://zeroerp_app:***@localhost:5439/zeroerp";

// Unit coverage for the shared `ops.attachments` sha256 lookup helper used by
// both attachment download surfaces (module route port + REST route).
describe("attachment-lookup: findAttachmentRowBySha256", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const otherEntityId = newUuidV7();
  const suffix = orgId.slice(-12);
  const sha256 = "a".repeat(64);
  const otherSha256 = "b".repeat(64);

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    // Seed org + two entities (BYPASSRLS migrator role).
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`al-${suffix}`}, 'Attachment Lookup Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, tax_id, branch_code)
      VALUES
        (${entityId}, ${orgId}, 'Lookup Co A', 'Lookup Co A', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '0105560000018', '00000'),
        (${otherEntityId}, ${orgId}, 'Lookup Co B', 'Lookup Co B', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '0105560000018', '00001')
    `.execute(migratorDb.db);

    // Seed attachment rows directly (bypasses RLS via migrator role).
    await sql`
      INSERT INTO ops.attachments (id, org_id, entity_id, sha256, blob_key, mime_type, byte_size, original_filename, uploaded_by_actor)
      VALUES
        (${newUuidV7()}, ${orgId}, ${entityId}, ${sha256}, 'blob/lookup-a', 'application/pdf', 1024, 'report-a.pdf', 'human:seed'),
        (${newUuidV7()}, ${orgId}, ${otherEntityId}, ${sha256}, 'blob/lookup-b', 'image/png', 2048, NULL, 'human:seed')
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("returns the row for a matching entity + sha256", async () => {
    const row = await runInOrgTx(zdb.db, orgId, (tx) =>
      findAttachmentRowBySha256(tx, entityId, sha256),
    );
    expect(row).toEqual({
      blob_key: "blob/lookup-a",
      mime_type: "application/pdf",
      original_filename: "report-a.pdf",
    });
  });

  test("scopes by entity: same sha256 under a different entity is not returned", async () => {
    const row = await runInOrgTx(zdb.db, orgId, (tx) =>
      findAttachmentRowBySha256(tx, newUuidV7(), sha256),
    );
    expect(row).toBeUndefined();
  });

  test("returns undefined for a non-matching sha256", async () => {
    const row = await runInOrgTx(zdb.db, orgId, (tx) =>
      findAttachmentRowBySha256(tx, entityId, otherSha256),
    );
    expect(row).toBeUndefined();
  });

  test("returns the other entity's row when queried with its own entity id", async () => {
    const row = await runInOrgTx(zdb.db, orgId, (tx) =>
      findAttachmentRowBySha256(tx, otherEntityId, sha256),
    );
    expect(row).toEqual({
      blob_key: "blob/lookup-b",
      mime_type: "image/png",
      original_filename: null,
    });
  });
});
