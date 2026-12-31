import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx, runMigrations, sql } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { Hono } from "hono";
import type { ApiEnv } from "../src/middleware/auth.ts";
import { createProcurementRoutes } from "../src/routes/procurement.ts";
import type { AuthenticatedPrincipal } from "../src/services/auth.service.ts";

// zf-hdz-59f62bd6: the /rfqs/:id/close and /rfqs/:id/cancel route handlers were
// byte-identical except for one status literal and were deduped onto the
// status-parameterized `rfqTransitionHandler` factory (same pattern as
// quotations.ts transitionHandler). These pins lock the deduped shape so the
// duplicated inline bodies cannot silently creep back in, and the runtime suite
// pins the wire behaviour of both endpoints (response + persistence + guards).

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

function countMatches(haystack: string, re: RegExp): number {
  return (haystack.match(re) ?? []).length;
}

describe("rfq transition route dedupe — source shape", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", "routes", "procurement.ts"),
    "utf8",
  );

  test("rfqTransitionHandler factory is defined exactly once", () => {
    expect(countMatches(source, /const rfqTransitionHandler =/g)).toBe(1);
    // One call site for the service = the factory body; inline copies would add more.
    expect(countMatches(source, /closeOrCancelRfq\(/g)).toBe(1);
  });

  test("both transition routes stay explicitly registered with their status literals", () => {
    expect(
      countMatches(
        source,
        /app\.post\("\/rfqs\/:id\/close", requirePermission\("documents:write"\), rfqTransitionHandler\("closed"\)\)/g,
      ),
    ).toBe(1);
    expect(
      countMatches(
        source,
        /app\.post\(\s*"\/rfqs\/:id\/cancel",\s*requirePermission\("documents:write"\),\s*rfqTransitionHandler\("cancelled"\),\s*\)/g,
      ),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Runtime suite: mount the real procurement routes behind a principal-injecting
// middleware (mirrors procurement-route-preamble-dedupe.test.ts wiring).
// ---------------------------------------------------------------------------

const orgId = newUuidV7();
const entityId = newUuidV7();
const creatorId = newUuidV7();

let runtime: ZeroErpRuntime;
let migratorDb: ReturnType<typeof createZeroErpDb>;

let vendorId = "";
let rfqCloseId = "";
let rfqCancelId = "";

function humanPrincipal(permissions: readonly string[]): AuthenticatedPrincipal {
  return {
    actorType: "human",
    authSurface: "jwt_bearer",
    orgId,
    userId: newUuidV7(),
    roleAssignments: permissions.map((permission) => ({
      roleId: newUuidV7(),
      roleSlug: "tester",
      roleName: "Tester",
      entityId: null,
      permissions: [permission],
    })),
  };
}

const writer = humanPrincipal(["documents:write"]);
const reader = humanPrincipal(["drafts:approve"]); // human, but no documents:write

let writerApp: Hono<ApiEnv>;
let readerApp: Hono<ApiEnv>;

function mountProcurement(principal: AuthenticatedPrincipal): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("principal", principal);
    await next();
  });
  app.route("/procurement", createProcurementRoutes(runtime));
  return app;
}

async function callRoute(
  app: Hono<ApiEnv>,
  method: "GET" | "POST",
  path: string,
): Promise<Response> {
  return app.request(`/procurement${path}`, {
    method,
    headers: { "x-zeroerp-entity-id": entityId },
  });
}

describe("rfq transition route dedupe — runtime wire behaviour", () => {
  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
    });
    writerApp = mountProcurement(writer);
    readerApp = mountProcurement(reader);

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`rfq-transition-${orgId.slice(-12)}`}, 'Rfq Transition Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, tax_id, branch_code, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Rfq Transition Co., Ltd.', 'บริษัท ราชเทวี จำกัด', '0105560009997', '00000', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    const vendor = await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Rfq Transition Vendor",
      }),
    );
    vendorId = vendor.id;

    const rfqInput = {
      orgId,
      entityId,
      title: "Rfq Transition RFQ",
      issueDate: "2026-12-20",
      currency: "THB",
      createdByUserId: creatorId,
      createdByActor: `user:${creatorId}`,
      vendorIds: [vendorId],
      lines: [{ description: "Ergonomic Office Chairs", qtyRequested: "10" }],
    };
    const rfqClose = await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.procurementSourcing.createRfq(tx, rfqInput),
    );
    const rfqCancel = await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.procurementSourcing.createRfq(tx, rfqInput),
    );
    rfqCloseId = rfqClose.id;
    rfqCancelId = rfqCancel.id;
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  test("POST /rfqs/:id/close returns {status: closed} and persists the row", async () => {
    const res = await callRoute(writerApp, "POST", `/rfqs/${rfqCloseId}/close`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "closed" });

    const row = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.rfqs")
        .select(["status"])
        .where("entity_id", "=", entityId)
        .where("id", "=", rfqCloseId)
        .executeTakeFirstOrThrow(),
    );
    expect(row.status).toBe("closed");
  });

  test("POST /rfqs/:id/cancel returns {status: cancelled} and persists the row", async () => {
    const res = await callRoute(writerApp, "POST", `/rfqs/${rfqCancelId}/cancel`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "cancelled" });

    const row = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.rfqs")
        .select(["status"])
        .where("entity_id", "=", entityId)
        .where("id", "=", rfqCancelId)
        .executeTakeFirstOrThrow(),
    );
    expect(row.status).toBe("cancelled");
  });

  test("both routes enforce documents:write (403 for a principal without it)", async () => {
    for (const id of [rfqCloseId, rfqCancelId]) {
      for (const action of ["close", "cancel"] as const) {
        const denied = await callRoute(readerApp, "POST", `/rfqs/${id}/${action}`);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({
          code: "FORBIDDEN_PERMISSION",
          message: "Permission 'documents:write' is required.",
        });
      }
    }
  });

  test("both routes answer 404 RFQ_NOT_FOUND for a missing rfq id", async () => {
    for (const action of ["close", "cancel"] as const) {
      const res = await callRoute(writerApp, "POST", `/rfqs/${newUuidV7()}/${action}`);
      expect(res.status).toBe(404);
      // ProcurementDomainError carries the code-prefixed message; the route
      // onError maps err.message verbatim (pre-existing wire shape).
      expect(await res.json()).toEqual({
        code: "RFQ_NOT_FOUND",
        message: "RFQ_NOT_FOUND: RFQ not found.",
      });
    }
  });
});
