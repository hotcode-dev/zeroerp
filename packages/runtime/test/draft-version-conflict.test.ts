import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DraftConflictDiffSchema, newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import {
  computeDraftContentSha256,
  computeFieldDiffs,
  DraftConflictError,
  DraftService,
  draftVersionConflictError,
} from "../src/drafts.service.ts";
import { DbMcpGateway } from "../src/mcp-gateway.ts";
import { UpcasterRegistry } from "../src/upcasters.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

const DRAFT_ID = "01947a3b-0000-7000-8000-0000000000b2" as const;
const STORED_SHA = "f0e1d2c3b4a5968778695a4b3c2d1e0f1a2b3c4d5e6f708192a3b4c5d6e7f809";

describe("draftVersionConflictError factory", () => {
  test("returns a DraftConflictError with the client-contract name and message", () => {
    const err = draftVersionConflictError(
      { draftId: DRAFT_ID, expectedVersion: 3, payload: { amount: "10" } },
      { version: 4, content_sha256: STORED_SHA },
      { amount: "20" },
    );
    expect(err).toBeInstanceOf(DraftConflictError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("DraftConflictError");
    expect(err.message).toBe(`DRAFT_VERSION_CONFLICT on draft ${DRAFT_ID}`);
  });

  test("emits the full DRAFT_VERSION_CONFLICT payload clients resolve conflicts with", () => {
    const err = draftVersionConflictError(
      { draftId: DRAFT_ID, expectedVersion: 3, payload: { amount: "10", note: "old" } },
      { version: 4, content_sha256: STORED_SHA },
      { amount: "20", note: "new", extra: true },
    );
    expect(err.conflict).toEqual({
      code: "DRAFT_VERSION_CONFLICT",
      draftId: DRAFT_ID,
      expectedVersion: 3,
      actualVersion: 4,
      actualContentSha256: STORED_SHA,
      diffs: [
        { field: "amount", expected: "10", actual: "20" },
        { field: "note", expected: "old", actual: "new" },
        { field: "extra", expected: undefined, actual: true },
      ],
    });
  });

  test("satisfies the DraftConflictDiff client contract schema", () => {
    const err = draftVersionConflictError(
      { draftId: DRAFT_ID, expectedVersion: 1, payload: { amount: "1" } },
      { version: 2, content_sha256: STORED_SHA },
      { amount: "2" },
    );
    expect(DraftConflictDiffSchema.parse(err.conflict)).toEqual(err.conflict);
  });

  test("diffs cover fields present in only one payload and omit unchanged fields", () => {
    const err = draftVersionConflictError(
      { draftId: DRAFT_ID, expectedVersion: 1, payload: { a: 1, b: 2, shared: "x" } },
      { version: 2, content_sha256: STORED_SHA },
      { b: 3, shared: "x", c: 4 },
    );
    expect(err.conflict.diffs).toEqual([
      { field: "a", expected: 1, actual: undefined },
      { field: "b", expected: 2, actual: 3 },
      { field: "c", expected: undefined, actual: 4 },
    ]);
  });

  test("can be thrown and caught as DraftConflictError", () => {
    expect(() => {
      throw draftVersionConflictError(
        { draftId: DRAFT_ID, expectedVersion: 1, payload: {} },
        { version: 2, content_sha256: STORED_SHA },
        { a: 1 },
      );
    }).toThrow(DraftConflictError);
  });
});

describe("updateDraft DRAFT_VERSION_CONFLICT — human path vs agent MCP path", () => {
  let zdb: ZeroErpDb | undefined;
  let migratorDb: ZeroErpDb | undefined;
  const orgId = newUuidV7();
  const entityId = newUuidV7();

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`dvc-${orgId.slice(-12)}`}, 'DVC Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'DVC Entity', 'sole_proprietor', 'pack.dvc')
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  function makeServices() {
    const drafts = new DraftService(new UpcasterRegistry());
    const gateway = new DbMcpGateway(zdb!.mcpDb!, drafts, orgId, entityId, "dvc-api-key");
    return { drafts, gateway };
  }

  test("both paths emit byte-identical conflict payloads for the same stale edit", async () => {
    const { drafts, gateway } = makeServices();
    const v1 = { amount: "100.00", note: "first" };
    const draft = await drafts.createDraft(zdb!.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: v1,
      sourceActor: "human",
      actorId: "dvc-user",
      sourceChannel: "web",
    });

    // Bump to version 2 via the human path so both paths face the same row state.
    const v2 = { amount: "200.00", note: "second" };
    await drafts.updateDraft(zdb!.db, {
      orgId,
      entityId,
      draftId: draft.id,
      expectedVersion: 1,
      payload: v2,
      actorType: "human",
      actorId: "dvc-user",
    });

    const staleInput = {
      draftId: draft.id,
      expectedVersion: 1,
      payload: { amount: "300.00", note: "stale" },
    };
    const humanErr = await drafts
      .updateDraft(zdb!.db, {
        ...staleInput,
        orgId,
        entityId,
        actorType: "human",
        actorId: "dvc-user",
      })
      .catch((e: unknown) => e);
    const mcpErr = await gateway.updateDraft(staleInput).catch((e: unknown) => e);

    expect(humanErr).toBeInstanceOf(DraftConflictError);
    expect(mcpErr).toBeInstanceOf(DraftConflictError);

    const humanConflict = (humanErr as DraftConflictError).conflict;
    const mcpConflict = (mcpErr as DraftConflictError).conflict;
    // Drift elimination: the human-edit and agent-MCP paths must emit the identical shape.
    expect(humanConflict).toEqual(mcpConflict);
    expect(humanConflict).toEqual({
      code: "DRAFT_VERSION_CONFLICT",
      draftId: draft.id,
      expectedVersion: 1,
      actualVersion: 2,
      actualContentSha256: computeDraftContentSha256(v2),
      diffs: computeFieldDiffs(staleInput.payload, v2),
    });
    expect(DraftConflictDiffSchema.parse(humanConflict)).toEqual(humanConflict);
  });

  test("rejected drafts conflict on both paths even with the correct expectedVersion", async () => {
    const { drafts, gateway } = makeServices();
    const draft = await drafts.createDraft(zdb!.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: { amount: "1.00" },
      sourceActor: "human",
      actorId: "dvc-user",
      sourceChannel: "web",
    });
    await drafts.rejectDraft(zdb!.db, { orgId, entityId, draftId: draft.id });

    const update = { draftId: draft.id, expectedVersion: 1, payload: { amount: "2.00" } };
    const humanErr = await drafts
      .updateDraft(zdb!.db, { ...update, orgId, entityId, actorType: "human", actorId: "dvc-user" })
      .catch((e: unknown) => e);
    const mcpErr = await gateway.updateDraft(update).catch((e: unknown) => e);

    expect(humanErr).toBeInstanceOf(DraftConflictError);
    expect(mcpErr).toBeInstanceOf(DraftConflictError);
    expect((humanErr as DraftConflictError).conflict.actualVersion).toBe(1);
    expect((mcpErr as DraftConflictError).conflict.actualVersion).toBe(1);
  });

  test("successful updates still bump versions through both paths after the refactor", async () => {
    const { drafts, gateway } = makeServices();
    const draft = await drafts.createDraft(zdb!.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: { amount: "1.00" },
      sourceActor: "human",
      actorId: "dvc-user",
      sourceChannel: "web",
    });

    const afterHuman = await drafts.updateDraft(zdb!.db, {
      orgId,
      entityId,
      draftId: draft.id,
      expectedVersion: 1,
      payload: { amount: "2.00" },
      actorType: "human",
      actorId: "dvc-user",
    });
    expect(afterHuman.version).toBe(2);

    const afterMcp = await gateway.updateDraft({
      draftId: draft.id,
      expectedVersion: 2,
      payload: { amount: "3.00" },
    });
    expect(afterMcp.version).toBe(3);
  });
});
