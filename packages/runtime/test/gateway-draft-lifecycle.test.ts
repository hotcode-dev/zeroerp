import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import { DraftService } from "../src/drafts.service.ts";
import { DbMcpGateway } from "../src/mcp-gateway.ts";
import { UpcasterRegistry } from "../src/upcasters.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

describe("DbMcpGateway draft lifecycle — getDraft/rejectDraft/restoreDraft via tx-level helpers", () => {
  let zdb: ZeroErpDb | undefined;
  let migratorDb: ZeroErpDb | undefined;
  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const decoyEntityId = newUuidV7();

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`gdl-${orgId.slice(-12)}`}, 'GDL Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'GDL Entity', 'sole_proprietor', 'pack.dvc')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, active_pack_id)
      VALUES (${decoyEntityId}, ${orgId}, 'GDL Decoy Entity', 'sole_proprietor', 'pack.dvc')
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  // Covers all four refactored delegation paths end-to-end against the real DB:
  // gateway.getDraft -> getDraftInTx, gateway.rejectDraft -> rejectDraftInTx,
  // gateway.restoreDraft -> restoreDraftInTx, DraftService.restoreDraft -> restoreDraftInTx.
  test("pending -> rejected -> pending round-trips through the gateway with entity RLS intact", async () => {
    const drafts = new DraftService(new UpcasterRegistry());
    const gateway = new DbMcpGateway(zdb!.mcpDb!, drafts, orgId, entityId, "gdl-api-key");
    const decoyGateway = new DbMcpGateway(
      zdb!.mcpDb!,
      drafts,
      orgId,
      decoyEntityId,
      "gdl-decoy-key",
    );

    const draft = await drafts.createDraft(zdb!.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: { amount: "123.45", note: "lifecycle" },
      sourceActor: "human",
      actorId: "gdl-user",
      sourceChannel: "web",
    });
    expect(draft.status).toBe("pending");

    // gateway.getDraft -> getDraftInTx (entity-RLS-bound inOrgTx).
    const pending = await gateway.getDraft(draft.id);
    expect(pending).not.toBeNull();
    expect(pending!.id).toBe(draft.id);
    expect(pending!.entityId).toBe(entityId);
    expect(pending!.orgId).toBe(orgId);
    expect(pending!.status).toBe("pending");
    expect(pending!.version).toBe(1);

    // Entity-RLS binding must survive the delegation: a gateway bound to a
    // different entity in the same org sees nothing (restrictive sys.drafts policy).
    expect(await decoyGateway.getDraft(draft.id)).toBeNull();

    // gateway.rejectDraft -> rejectDraftInTx.
    expect(await gateway.rejectDraft(draft.id)).toEqual({ ok: true });
    const rejected = await gateway.getDraft(draft.id);
    expect(rejected!.status).toBe("rejected");

    // gateway.restoreDraft -> restoreDraftInTx (rejected -> pending happy path).
    const restored = await gateway.restoreDraft(draft.id);
    expect(restored).not.toBeNull();
    expect(restored!.id).toBe(draft.id);
    expect(restored!.status).toBe("pending");
    expect(restored!.version).toBe(pending!.version);
    expect(restored!.payload).toEqual(pending!.payload);

    // No rejected row left: the WHERE status='rejected' guard makes a second
    // restore a no-op returning null.
    expect(await gateway.restoreDraft(draft.id)).toBeNull();

    // DraftService.restoreDraft -> restoreDraftInTx (org-bound public wrapper).
    await drafts.rejectDraft(zdb!.db, { orgId, entityId, draftId: draft.id });
    const svcRestored = await drafts.restoreDraft(zdb!.db, {
      orgId,
      entityId,
      draftId: draft.id,
    });
    expect(svcRestored).not.toBeNull();
    expect(svcRestored!.id).toBe(draft.id);
    expect(svcRestored!.status).toBe("pending");
  }, 30_000);
});
