import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  type DbTx,
  runInOrgTx,
  runMigrations,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { globalLocalizationPack } from "@zeroerp/pack-global";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { LocalizationPackRegistry, ModuleRegistry } from "@zeroerp/runtime";
import { resolveEntityActivePack } from "../src/middleware/entity-pack.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(SRC_DIR, rel), "utf8");
}

/** Every .ts file under apps/api/src (routes, middleware, services, ...). */
function allSrcFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith(".ts")) out.push(rel);
    }
  };
  walk(SRC_DIR);
  return out;
}

// The 6 entity-pack preamble sites (zf-hdz-92410fc6) all delegate to the
// shared resolveEntityActivePack helper. ledger.ts and reports.ts had 2 sites
// each (standalone runInOrgTx mode); documents.ts and contacts.ts had 1 each
// (inside-tx mode). These pins lock the deduped shape so the inline
// sys.entities + packRegistry.get preamble cannot silently creep back in.
const HELPER_CALL_FILES = {
  "routes/ledger.ts": 2,
  "routes/reports.ts": 2,
  "routes/documents.ts": 1,
  "routes/contacts.ts": 1,
} as const;

const HELPER_CALL_RE = /resolveEntityActivePack\(/g;
// An inline entity-pack preamble: the single-entity sys.entities lookup keyed
// by `where("id", "=", <entityId>)` + executeTakeFirstOrThrow that pulls
// active_pack_id. List queries (e.g. routes/auth.ts entity switcher) are a
// different shape and stay out of scope.
const INLINE_PREAMBLE_RE =
  /selectFrom\("sys\.entities"\)\s*\.select\(\[[^\]]*active_pack_id[^\]]*\]\)\s*\.where\("id", "=", \w+\)\s*\.executeTakeFirstOrThrow/g;
// The pack accessor inlined at a call site (must now live only in the helper).
const INLINE_ACCESSOR_RE = /packRegistry\.get\(entity\.active_pack_id\)/g;

describe("entity-pack preamble dedupe — source shape", () => {
  test("each touched route file delegates the expected number of times (6 sites total)", () => {
    let total = 0;
    for (const [rel, expected] of Object.entries(HELPER_CALL_FILES)) {
      const count = (src(rel).match(HELPER_CALL_RE) ?? []).length;
      expect(count, rel).toBe(expected);
      total += count;
    }
    expect(total).toBe(6);
  });

  test("no route file inlines the sys.entities + active_pack_id preamble anymore", () => {
    const routesDir = join(SRC_DIR, "routes");
    for (const name of readdirSync(routesDir)) {
      if (!name.endsWith(".ts")) continue;
      const content = readFileSync(join(routesDir, name), "utf8");
      expect((content.match(INLINE_PREAMBLE_RE) ?? []).length, name).toBe(0);
    }
  });

  test("the pack accessor lives only in the shared helper (single source)", () => {
    for (const rel of Object.keys(HELPER_CALL_FILES)) {
      expect((src(rel).match(INLINE_ACCESSOR_RE) ?? []).length, rel).toBe(0);
    }
    expect((src("middleware/entity-pack.ts").match(INLINE_ACCESSOR_RE) ?? []).length).toBe(1);
  });

  test("every touched route file imports the helper from middleware/entity-pack", () => {
    for (const rel of Object.keys(HELPER_CALL_FILES)) {
      expect(src(rel).includes('from "../middleware/entity-pack.ts"'), rel).toBe(true);
    }
  });

  test("no apps/api source references the removed getLocalizationPack accessor", () => {
    for (const file of allSrcFiles()) {
      const rel = file.slice(SRC_DIR.length + 1);
      expect(src(rel).includes("getLocalizationPack"), rel).toBe(false);
    }
  });

  // Out-of-scope guards: these sites resolve packs DIFFERENTLY (document pack_id,
  // list-display has()/get() pattern) or map ModuleRegistryError themselves. An
  // over-broad dedupe that rewrites them must fail the suite.
  test("out-of-scope pack lookups and error mapping are untouched", () => {
    // documents.ts credit-note: sys.entities select WITHOUT active_pack_id
    // (pack resolves from parent.pack_id) — must survive verbatim.
    expect(
      (
        src("routes/documents.ts").match(
          /selectFrom\("sys\.entities"\)\s*\.select\(\["functional_currency", "functional_currency_scale", "branch_code"\]/g,
        ) ?? []
      ).length,
    ).toBe(1);
    // documents.ts credit-note + worker/statutory: document-keyed lookups.
    expect(src("routes/documents.ts").includes("packRegistry.get(parent.pack_id)")).toBe(true);
    // entities.ts list: has()/get() display pattern keyed by row.active_pack_id.
    expect(src("routes/entities.ts").includes("packRegistry.has(row.active_pack_id)")).toBe(true);
    // modules.ts keeps its own ModuleRegistryError -> HTTP status mapping.
    expect(src("routes/modules.ts").includes("err instanceof ModuleRegistryError")).toBe(true);
    // auth.ts /auth/me: the entity-switcher LIST query (all accessible entities,
    // no pack resolution) — must survive verbatim.
    expect(
      src("routes/auth.ts").includes(
        '.select(["id", "legal_name", "legal_type", "functional_currency", "active_pack_id"])',
      ),
    ).toBe(true);
  });
});

describe("dead alias / divergent accessor removal (Ponytail Rung 1/2)", () => {
  test("LocalizationPackRegistry and ModuleRegistry no longer expose getLocalizationPack", () => {
    const packRegistry = new LocalizationPackRegistry([thaiLocalizationPack]);
    expect("getLocalizationPack" in packRegistry).toBe(false);
    const moduleRegistry = new ModuleRegistry([]);
    expect("getLocalizationPack" in moduleRegistry).toBe(false);
  });

  test("enableEntityPack inlines the localization kind-check (MODULE_NOT_FOUND)", async () => {
    const moduleRegistry = new ModuleRegistry([]);
    // The kind-check throws before the tx is touched, so a dummy tx suffices
    // to pin the error path; the happy path is covered by the api e2e suite.
    await expect(
      moduleRegistry.enableEntityPack({} as DbTx, newUuidV7(), "core.ledger"),
    ).rejects.toThrow(/MODULE_NOT_FOUND/);
    await expect(
      moduleRegistry.enableEntityPack({} as DbTx, newUuidV7(), "pack.ghost"),
    ).rejects.toThrow(/Localization pack 'pack.ghost' is not registered/);
  });
});

describe("resolveEntityActivePack — behavior", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const orgId = newUuidV7();
  const orgOther = newUuidV7();
  const entityId = newUuidV7();
  const ghostEntityId = newUuidV7();
  const packRegistry = new LocalizationPackRegistry([thaiLocalizationPack, globalLocalizationPack]);

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`
      INSERT INTO sys.orgs (id, slug, name)
      VALUES (${orgId}, ${`ep-${orgId.slice(-12)}`}, 'EP Org'), (${orgOther}, ${`ep2-${orgOther.slice(-12)}`}, 'EP Org 2')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, tax_id, branch_code)
      VALUES (${entityId}, ${orgId}, 'EP Entity', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th', '0105560000001', '00000')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${ghostEntityId}, ${orgId}, 'Ghost Entity', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.ghost')
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("standalone mode: org-bound tx resolves the entity row + the registry's pack", async () => {
    const { entity, pack } = await resolveEntityActivePack(zdb.db, {
      orgId,
      entityId,
      columns: ["functional_currency", "active_pack_id", "tax_id", "branch_code", "legal_name"],
      packRegistry,
    });
    expect(entity.active_pack_id).toBe("pack.th");
    expect(entity.functional_currency).toBe("THB");
    expect(entity.tax_id).toBe("0105560000001");
    expect(entity.branch_code).toBe("00000");
    expect(entity.legal_name).toBe("EP Entity");
    expect(pack.id).toBe("pack.th");
    // The pack is the registry's own instance — resolved through the single
    // accessor, not a copy.
    expect(pack).toBe(packRegistry.get("pack.th"));
  });

  test("in-tx mode: runs on the caller's transaction (sees uncommitted writes)", async () => {
    await expect(
      runInOrgTx(zdb.db, orgId, async (tx) => {
        await tx
          .updateTable("sys.entities")
          .set({ active_pack_id: "pack.global" })
          .where("id", "=", entityId)
          .execute();
        // If the helper opened its own tx instead of using `tx`, this uncommitted
        // write would be invisible and the pin below would fail.
        const { entity } = await resolveEntityActivePack(tx, {
          entityId,
          columns: ["active_pack_id"],
          packRegistry,
        });
        expect(entity.active_pack_id).toBe("pack.global");
        throw new Error("rollback-ep"); // discard the mutation
      }),
    ).rejects.toThrow("rollback-ep");

    // The mutation rolled back — a fresh standalone read sees the original pack.
    const { entity } = await resolveEntityActivePack(zdb.db, {
      orgId,
      entityId,
      columns: ["active_pack_id"],
      packRegistry,
    });
    expect(entity.active_pack_id).toBe("pack.th");
  });

  test("standalone mode is org-bound: another org's context sees no entity row", async () => {
    await expect(
      resolveEntityActivePack(zdb.db, {
        orgId: orgOther,
        entityId,
        columns: ["active_pack_id"],
        packRegistry,
      }),
    ).rejects.toThrow();
  });

  test("unknown active pack throws Unknown LocalizationPack (registry accessor)", async () => {
    await expect(
      resolveEntityActivePack(zdb.db, {
        orgId,
        entityId: ghostEntityId,
        columns: ["active_pack_id"],
        packRegistry,
      }),
    ).rejects.toThrow(/Unknown LocalizationPack/);
  });

  test("missing entity row throws", async () => {
    await expect(
      resolveEntityActivePack(zdb.db, {
        orgId,
        entityId: newUuidV7(),
        columns: ["active_pack_id"],
        packRegistry,
      }),
    ).rejects.toThrow();
  });
});
