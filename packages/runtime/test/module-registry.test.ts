import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import type { ZeroErpModule } from "@zeroerp/contracts/server";
import { CORE_BUILTIN_MODULES } from "@zeroerp/core";
import { type ZeroErpDb, createZeroErpDb, runMigrations, sql } from "@zeroerp/db";
import { coreLedgerModule } from "@zeroerp/ledger";
import { DraftService } from "../src/drafts.service.ts";
import { ModuleRegistry, type ModuleRegistryError } from "../src/module-registry.ts";
import { UpcasterRegistry } from "../src/upcasters.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

const modC: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "ext.c",
  version: "1.2.0",
  kind: "feature",
  builtin: false,
  provideServices: () => ({ ping: () => "pong-c" }),
};

const modB: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "ext.b",
  version: "1.1.0",
  kind: "feature",
  builtin: false,
  requires: { "ext.c": "^1.0.0" },
  provideServices: (ctx) => ({
    callC: () => ctx.modules.getService<{ ping(): string }>("ext.c").ping(),
  }),
};

const modA: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "ext.a",
  version: "1.0.0",
  kind: "feature",
  builtin: false,
  requires: { "ext.b": "^1.0.0" },
  provideServices: (ctx) => ({
    callChain: () => ctx.modules.getService<{ callC(): string }>("ext.b").callC(),
    illegalCallC: () => ctx.modules.getService("ext.c"),
  }),
};

const packThStub: ZeroErpModule = {
  moduleApiVersion: 1,
  id: "pack.th",
  version: "0.1.0",
  kind: "localization",
  builtin: false,
  requires: { "core.ledger": "^0.1.0" },
};

describe("ModuleRegistry chained dependencies, locks, per-org proxy & draft disablement", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const orgId = newUuidV7();
  const orgOther = newUuidV7();
  const entityId = newUuidV7();

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`m-${orgId.slice(0, 8)}`}, 'Mod Org'), (${orgOther}, ${`m2-${orgOther.slice(0, 8)}`}, 'Mod Org 2')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Mod Entity', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("detects cycles, missing dependencies, and semver range mismatches at startup", () => {
    const cyc1: ZeroErpModule = {
      moduleApiVersion: 1,
      id: "ext.cyc1",
      version: "1.0.0",
      kind: "feature",
      builtin: false,
      requires: { "ext.cyc2": "^1.0.0" },
    };
    const cyc2: ZeroErpModule = {
      moduleApiVersion: 1,
      id: "ext.cyc2",
      version: "1.0.0",
      kind: "feature",
      builtin: false,
      requires: { "ext.cyc1": "^1.0.0" },
    };
    expect(() => new ModuleRegistry([cyc1, cyc2])).toThrow(/MODULE_DEPENDENCY_CYCLE/);

    const missingDep: ZeroErpModule = {
      moduleApiVersion: 1,
      id: "ext.orphan",
      version: "1.0.0",
      kind: "feature",
      builtin: false,
      requires: { "ext.ghost": "^1.0.0" },
    };
    expect(() => new ModuleRegistry([missingDep])).toThrow(/MODULE_DEPENDENCY_MISSING/);

    const badVer: ZeroErpModule = {
      moduleApiVersion: 1,
      id: "ext.future",
      version: "1.0.0",
      kind: "feature",
      builtin: false,
      requires: { "ext.c": "^2.0.0" },
    };
    expect(() => new ModuleRegistry([modC, badVer])).toThrow(/MODULE_VERSION_INCOMPATIBLE/);
  });

  test("enforces builtin lock, active-entity pack lock, atomic enableWithDependencies, cascadeDisable & scoped getService", async () => {
    const reg = new ModuleRegistry([
      coreLedgerModule,
      ...CORE_BUILTIN_MODULES,
      packThStub,
      modA,
      modB,
      modC,
    ]);

    // Topological order places C before B before A
    const order = reg.getOrder();
    expect(order.indexOf("ext.c")).toBeLessThan(order.indexOf("ext.b"));
    expect(order.indexOf("ext.b")).toBeLessThan(order.indexOf("ext.a"));

    // 1. Disabling builtin throws MODULE_BUILTIN_LOCKED
    try {
      await reg.setModuleEnabled(zdb.db, { orgId, moduleId: "core.ledger", enabled: false });
      expect.unreachable("builtin must be locked");
    } catch (e) {
      expect((e as ModuleRegistryError).code).toBe("MODULE_BUILTIN_LOCKED");
    }

    // 2. Enabling ext.a without enableWithDependencies fails with MODULE_DEPENDENCIES_DISABLED
    try {
      await reg.setModuleEnabled(zdb.db, { orgId, moduleId: "ext.a", enabled: true });
      expect.unreachable("should require dependencies");
    } catch (e) {
      expect((e as ModuleRegistryError).code).toBe("MODULE_DEPENDENCIES_DISABLED");
      expect((e as ModuleRegistryError).details.disabledDependencies).toEqual(["ext.c", "ext.b"]);
    }

    // 3. Atomic enableWithDependencies enables C -> B -> A
    const en = await reg.setModuleEnabled(zdb.db, {
      orgId,
      moduleId: "ext.a",
      enabled: true,
      enableWithDependencies: true,
    });
    expect(en.changedModules).toEqual(["ext.c", "ext.b", "ext.a"]);

    // 4. Scoped getService: A -> B -> C works; A -> C (undeclared) throws MODULE_UNDECLARED_DEPENDENCY
    const accessorA = await reg.createServiceAccessor(zdb.db, orgId, entityId, "ext.a");
    const svcB = accessorA.getService<{ callC(): string }>("ext.b");
    expect(svcB.callC()).toBe("pong-c");
    expect(() => accessorA.getService("ext.c")).toThrow(/MODULE_UNDECLARED_DEPENDENCY/);

    // Other org does NOT have ext.b enabled -> throws MODULE_DISABLED
    const accessorOther = await reg.createServiceAccessor(zdb.db, orgOther, entityId, "ext.a");
    expect(() => accessorOther.getService("ext.b")).toThrow(/MODULE_DISABLED/);

    // 5. Disabling pack.th bound to active entity fails with MODULE_IN_USE_BY_ENTITY
    await reg.setModuleEnabled(zdb.db, { orgId, moduleId: "pack.th", enabled: true });
    try {
      await reg.setModuleEnabled(zdb.db, { orgId, moduleId: "pack.th", enabled: false });
      expect.unreachable("active entity pack must be protected");
    } catch (e) {
      expect((e as ModuleRegistryError).code).toBe("MODULE_IN_USE_BY_ENTITY");
    }

    // 6. Stage a pending draft for ext.a, then disable ext.c
    const draftSvc = new DraftService(new UpcasterRegistry());
    const staged = await draftSvc.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "ext.a",
      kind: "ext.a.order",
      payload: { ref: "ORD-1" },
      sourceActor: "human",
      actorId: newUuidV7(),
      sourceChannel: "web",
    });

    // Without cascadeDisable -> MODULE_DEPENDENCY_CONFLICT
    try {
      await reg.setModuleEnabled(zdb.db, { orgId, moduleId: "ext.c", enabled: false });
      expect.unreachable("should block disable with active dependents");
    } catch (e) {
      expect((e as ModuleRegistryError).code).toBe("MODULE_DEPENDENCY_CONFLICT");
    }

    // With cascadeDisable -> disables A, B, C and moves pending ext.a draft to `module_disabled`
    const dis = await reg.setModuleEnabled(zdb.db, {
      orgId,
      moduleId: "ext.c",
      enabled: false,
      cascadeDisable: true,
    });
    expect(dis.changedModules).toEqual(["ext.a", "ext.b", "ext.c"]);
    expect(dis.disabledDraftCount).toBe(1);

    const afterDraft = await draftSvc.getDraft(zdb.db, orgId, entityId, staged.id);
    expect(afterDraft?.status).toBe("module_disabled");

    // Verify orgOther unaffected
    const otherEnabled = await reg.getEnabledSet(zdb.db, orgOther);
    expect(otherEnabled.has("core.ledger")).toBe(true);
    expect(otherEnabled.has("ext.a")).toBe(false);
  });
});
