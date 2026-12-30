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
import { ZodError } from "zod";
import type { ApiEnv } from "../src/middleware/auth.ts";
import { createProcurementRoutes } from "../src/routes/procurement.ts";
import type { AuthenticatedPrincipal } from "../src/services/auth.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

/** Slice `src` between two literal markers (inclusive of start, exclusive of end). */
function sliceBetween(haystack: string, startMarker: string, endMarker: string): string {
  const start = haystack.indexOf(startMarker);
  const end = haystack.indexOf(endMarker, start + startMarker.length);
  // Missing markers yield "" so the count/toContain pins below fail loudly.
  return start === -1 || end === -1 ? "" : haystack.slice(start, end);
}

/** One route-registration body: from its marker up to the next `app.<method>(` registration. */
function routeBody(source: string, marker: string): string {
  const start = source.indexOf(`  ${marker}`);
  if (start === -1) return "";
  const rest = source.slice(start);
  const next = rest.search(/\n {2}app\.(?:get|post|put|patch|delete)\(/);
  return next === -1 ? rest : rest.slice(0, next);
}

function countMatches(haystack: string, re: RegExp): number {
  return (haystack.match(re) ?? []).length;
}

// The 12 handlers in routes/procurement.ts shared three copies of the
// getPrincipal + getEntityId + runInOrgTx + c.json preamble (5x get-or-404,
// 4x simple action, 3x reason-body); they were extracted onto the file-local
// helpers `getOr404` / `runAction` / `runActionWithReason` (zf-hdz-54939a4a).
// These pins lock the deduped shape so the duplicated blocks cannot silently
// creep back in, and the runtime suite below pins the wire behaviour.
describe("procurement route preamble dedupe — source shape", () => {
  const source = src("routes/procurement.ts");

  const getOr404Body = sliceBetween(
    source,
    "async function getOr404<",
    "async function runAction<",
  );
  const runActionBody = sliceBetween(
    source,
    "async function runAction<",
    "async function runActionWithReason<",
  );
  const reasonBody = sliceBetween(source, "async function runActionWithReason<", "app.onError(");

  test("each helper is defined exactly once and stays file-local (not exported)", () => {
    // WHY: one definition = one source of truth for the preamble; an export
    // would let other route files bypass this contract.
    expect(countMatches(source, /async function getOr404</g)).toBe(1);
    expect(countMatches(source, /async function runAction</g)).toBe(1);
    expect(countMatches(source, /async function runActionWithReason</g)).toBe(1);
    expect(source).not.toContain("export function getOr404");
    expect(source).not.toContain("export function runAction");
    expect(source).not.toContain("export function runActionWithReason");
  });

  test("each helper encapsulates the getPrincipal/getEntityId/runInOrgTx preamble exactly once", () => {
    for (const body of [getOr404Body, runActionBody, reasonBody]) {
      expect(countMatches(body, /getPrincipal\(c\)/g)).toBe(1);
      expect(countMatches(body, /getEntityId\(c\)/g)).toBe(1);
      expect(countMatches(body, /runInOrgTx\(db, p\.orgId,/g)).toBe(1);
      expect(countMatches(body, /return c\.json\(res\);/g)).toBe(1);
    }
  });

  test("only the get-or-404 helper carries the 404 branch and the reason schema lives only in the reason helper", () => {
    expect(countMatches(getOr404Body, /if \(!res\) \{/g)).toBe(1);
    expect(
      countMatches(getOr404Body, /code: notFound\.code, message: notFound\.message \}, 404\)/g),
    ).toBe(1);
    // Families B and C keep the original behaviour: no route-level 404 branch —
    // the service owns any not-found transition error.
    expect(runActionBody).not.toContain("404");
    expect(reasonBody).not.toContain("404");
    expect(countMatches(reasonBody, /c\.req\.json\(\)\.catch\(\(\) => \(\{\}\)\)/g)).toBe(1);
    expect(
      countMatches(
        reasonBody,
        /z\.object\(\{ reason: z\.string\(\)\.max\(500\)\.optional\(\) \}\)/g,
      ),
    ).toBe(1);
    expect(countMatches(reasonBody, /load\(tx, entityId, body\.reason\)/g)).toBe(1);
    // Whole file: the optional-reason schema is no longer inlined in handlers.
    expect(
      countMatches(source, /z\.object\(\{ reason: z\.string\(\)\.max\(500\)\.optional\(\) \}\)/g),
    ).toBe(1);
  });

  const familyA: ReadonlyArray<readonly [string, string, string]> = [
    ['app.get("/purchase-orders/:id",', "PO_NOT_FOUND", "Purchase order not found."],
    ['app.get("/receipts/:id",', "RECEIPT_NOT_FOUND", "Goods receipt not found."],
    ['app.get("/requisitions/:id",', "PR_NOT_FOUND", "Purchase requisition not found."],
    ['app.get("/rfqs/:id",', "RFQ_NOT_FOUND", "RFQ not found."],
    ['app.get("/rfqs/:id/comparison",', "RFQ_NOT_FOUND", "RFQ not found."],
  ];
  const familyB: ReadonlyArray<readonly [string, boolean]> = [
    ['app.post("/purchase-orders/:id/submit",', false],
    ['app.post("/purchase-orders/:id/send",', true],
    ['app.post("/requisitions/:id/submit",', false],
    ['app.post("/rfqs/:id/send",', true],
  ];
  const familyC: ReadonlyArray<readonly [string, boolean]> = [
    ['app.post("/purchase-orders/:id/close",', true],
    ['app.post("/purchase-orders/:id/cancel",', true],
    ['app.post("/requisitions/:id/cancel",', false],
  ];

  test("Family A: all 5 get-by-id handlers delegate to getOr404 with their exact 404 contract", () => {
    for (const [marker, code, message] of familyA) {
      const body = routeBody(source, marker);
      expect(countMatches(body, /\bgetOr404\(\s*c,/g)).toBe(1);
      expect(body).not.toContain("getPrincipal(c)");
      expect(body).not.toContain("runInOrgTx");
      expect(body).not.toContain("c.json(");
      expect(body).toContain(`"${code}"`);
      expect(body).toContain(`"${message}"`);
    }
  });

  test("Family B: all 4 simple-action handlers delegate to runAction and keep requirePermission placement", () => {
    for (const [marker, hasPermission] of familyB) {
      const body = routeBody(source, marker);
      expect(countMatches(body, /\brunAction\(\s*c,/g)).toBe(1);
      expect(body).not.toContain("runActionWithReason");
      expect(body).not.toContain("getPrincipal(c)");
      expect(body).not.toContain("runInOrgTx");
      expect(body).not.toContain("c.json(");
      expect(body.includes('requirePermission("documents:write")')).toBe(hasPermission);
    }
  });

  test("Family C: all 3 reason-body handlers delegate to runActionWithReason without re-inlining the parse", () => {
    for (const [marker, hasPermission] of familyC) {
      const body = routeBody(source, marker);
      expect(countMatches(body, /\brunActionWithReason\(\s*c,/g)).toBe(1);
      expect(body).not.toContain("getPrincipal(c)");
      expect(body).not.toContain("runInOrgTx");
      expect(body).not.toContain("c.json(");
      expect(body).not.toContain("z.object({ reason:");
      expect(body.includes('requirePermission("documents:write")')).toBe(hasPermission);
    }
  });
});

// ---------------------------------------------------------------------------
// Runtime suite: mount the real procurement routes (real runtime + real DB)
// behind a principal-injecting middleware, mirroring production auth wiring
// minus the login flow. Serial order matters: later tests mutate the seeded
// documents (submit -> send -> close chains), so bun's in-file ordering is
// load-bearing.
// ---------------------------------------------------------------------------

const orgId = newUuidV7();
const entityId = newUuidV7();
const creatorId = newUuidV7();
const approverId = newUuidV7();

let runtime: ZeroErpRuntime;
let migratorDb: ReturnType<typeof createZeroErpDb>;

let vendorId = "";
let poAId = ""; // draft -> route submit -> pending_approval
let poBId = ""; // approved -> route send (sent) -> route close (closed + reason)
let poCId = ""; // approved -> goods receipt recorded against it
let poDId = ""; // draft -> route cancel (cancelled, no body)
let prAId = ""; // draft -> route submit -> pending_approval
let prBId = ""; // draft -> route cancel (cancelled + reason)
let rfqAId = ""; // draft -> route send (sent); also GET + comparison
let receiptId = "";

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

// One role assignment is required for entity access (principalCanAccessEntity);
// "drafts:approve" keeps the principal human but without documents:write.
const writer = humanPrincipal(["documents:write"]);
const reader = humanPrincipal(["drafts:approve"]);

let writerApp: Hono<ApiEnv>;
let readerApp: Hono<ApiEnv>;

/** Mount the procurement sub-app with principal injection + production ZodError mapping. */
function mountProcurement(principal: AuthenticatedPrincipal): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("principal", principal);
    await next();
  });
  // Mirror createApiApp's global ZodError -> 400 mapping so reason-validation
  // failures propagate through the sub-app onError exactly as in production.
  app.onError((err, c) => {
    if (err instanceof ZodError) {
      return c.json({ code: "VALIDATION_ERROR", message: "Request validation failed." }, 400);
    }
    throw err;
  });
  app.route("/procurement", createProcurementRoutes(runtime));
  return app;
}

async function callRoute(
  app: Hono<ApiEnv>,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<Response> {
  return app.request(`/procurement${path}`, {
    method,
    headers: {
      "x-zeroerp-entity-id": entityId,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

/** Normalize via JSON so Date/timestamp fields compare like the wire response. */
function norm(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

describe("procurement route preamble dedupe — runtime wire behaviour", () => {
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

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`preamble-${orgId.slice(-12)}`}, 'Preamble Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, tax_id, branch_code, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Preamble Co., Ltd.', 'บริษัท เพรแอมเบิล จำกัด', '0105560009997', '00000', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    const vendor = await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Preamble Office Supply",
      }),
    );
    vendorId = vendor.id;

    const poInput = {
      orgId,
      entityId,
      vendorId,
      orderDate: "2026-12-20",
      currency: "THB",
      createdByUserId: creatorId,
      createdByActor: `user:${creatorId}`,
      lines: [{ description: "Ergonomic Office Chairs", qtyOrdered: "10", unitPriceTx: "5000.00" }],
    };
    const poA = await runtime.procurementOrchestrator.createPurchaseOrder(poInput);
    const poB = await runtime.procurementOrchestrator.createPurchaseOrder(poInput);
    const poC = await runtime.procurementOrchestrator.createPurchaseOrder(poInput);
    const poD = await runtime.procurementOrchestrator.createPurchaseOrder(poInput);
    poAId = poA.id;
    poBId = poB.id;
    poCId = poC.id;
    poDId = poD.id;

    // PO-B and PO-C need "approved" status: submit + approve via the services
    // (a separate approver satisfies SoD), leaving the routes under test to
    // exercise only their own preamble.
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      for (const poId of [poBId, poCId]) {
        await runtime.procurement.submitPurchaseOrder(tx, { entityId, poId });
        await runtime.procurement.approvePurchaseOrder(tx, {
          orgId,
          entityId,
          poId,
          approverUserId: approverId,
          approverRole: "owner",
        });
      }
    });

    const poCDetail = await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.procurement.getPurchaseOrder(tx, entityId, poCId),
    );
    const receipt = await runtime.procurementOrchestrator.createGoodsReceipt({
      orgId,
      entityId,
      purchaseOrderId: poCId,
      receiptType: "receipt",
      receiptDate: "2026-12-21",
      receivedByUserId: creatorId,
      lines: [{ poLineId: poCDetail!.lines[0]!.id, qtyReceived: "10" }],
    });
    receiptId = receipt.id;

    const prInput = {
      orgId,
      entityId,
      requestDate: "2026-12-20",
      currency: "THB",
      requesterUserId: creatorId,
      createdByActor: `user:${creatorId}`,
      lines: [
        {
          description: "Standing Desks",
          qtyRequested: "4",
          estimatedUnitPriceTx: "12000.00",
          budgetCategory: "Office Equipment",
        },
      ],
    };
    const prA = await runtime.procurementOrchestrator.createRequisition(prInput);
    const prB = await runtime.procurementOrchestrator.createRequisition(prInput);
    prAId = prA.id;
    prBId = prB.id;

    const rfq = await runInOrgTx(zdb.db, orgId, (tx) =>
      runtime.procurementSourcing.createRfq(tx, {
        orgId,
        entityId,
        title: "Preamble RFQ",
        issueDate: "2026-12-20",
        currency: "THB",
        createdByUserId: creatorId,
        createdByActor: `user:${creatorId}`,
        vendorIds: [vendorId],
        lines: [{ description: "Ergonomic Office Chairs", qtyRequested: "10" }],
      }),
    );
    rfqAId = rfq.id;
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  // -- Family A: get-by-id-or-404 --------------------------------------------

  test("Family A: all 5 GET /:id handlers answer 404 with the exact code/message for a missing id", async () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      [`/purchase-orders/${newUuidV7()}`, "PO_NOT_FOUND", "Purchase order not found."],
      [`/receipts/${newUuidV7()}`, "RECEIPT_NOT_FOUND", "Goods receipt not found."],
      [`/requisitions/${newUuidV7()}`, "PR_NOT_FOUND", "Purchase requisition not found."],
      [`/rfqs/${newUuidV7()}`, "RFQ_NOT_FOUND", "RFQ not found."],
      [`/rfqs/${newUuidV7()}/comparison`, "RFQ_NOT_FOUND", "RFQ not found."],
    ];
    for (const [path, code, message] of cases) {
      const res = await callRoute(writerApp, "GET", path);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ code, message });
    }
  });

  test("Family A: GET /purchase-orders/:id passes the service detail through verbatim", async () => {
    const res = await callRoute(writerApp, "GET", `/purchase-orders/${poAId}`);
    expect(res.status).toBe(200);
    const direct = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      runtime.procurement.getPurchaseOrder(tx, entityId, poAId),
    );
    expect(await res.json()).toEqual(norm(direct));
  });

  test("Family A: GET /receipts/:id passes the service detail through verbatim", async () => {
    const res = await callRoute(writerApp, "GET", `/receipts/${receiptId}`);
    expect(res.status).toBe(200);
    const direct = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      runtime.procurement.getGoodsReceipt(tx, entityId, receiptId),
    );
    expect(await res.json()).toEqual(norm(direct));
  });

  test("Family A: GET /requisitions/:id passes the service detail through verbatim", async () => {
    const res = await callRoute(writerApp, "GET", `/requisitions/${prAId}`);
    expect(res.status).toBe(200);
    const direct = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      runtime.procurementSourcing.getRequisition(tx, entityId, prAId),
    );
    expect(await res.json()).toEqual(norm(direct));
  });

  test("Family A: GET /rfqs/:id passes the service detail through verbatim", async () => {
    const res = await callRoute(writerApp, "GET", `/rfqs/${rfqAId}`);
    expect(res.status).toBe(200);
    const direct = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      runtime.procurementSourcing.getRfq(tx, entityId, rfqAId),
    );
    expect(await res.json()).toEqual(norm(direct));
  });

  test("Family A: GET /rfqs/:id/comparison passes the comparison matrix through verbatim", async () => {
    const res = await callRoute(writerApp, "GET", `/rfqs/${rfqAId}/comparison`);
    expect(res.status).toBe(200);
    const direct = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      runtime.procurementSourcing.getRfqComparison(tx, entityId, rfqAId),
    );
    expect(await res.json()).toEqual(norm(direct));
  });

  // -- Family B: simple actions ----------------------------------------------

  test("Family B: POST /purchase-orders/:id/submit returns the service transition result", async () => {
    const res = await callRoute(writerApp, "POST", `/purchase-orders/${poAId}/submit`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "pending_approval" });
  });

  test("Family B: submit on a missing PO surfaces the service 404 domain error (no route-level 404 branch)", async () => {
    const res = await callRoute(writerApp, "POST", `/purchase-orders/${newUuidV7()}/submit`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      code: "PO_NOT_FOUND",
      message: "PO_NOT_FOUND: Purchase order not found.",
    });
  });

  test("Family B: re-submitting a submitted PO surfaces the service 422 domain error", async () => {
    const res = await callRoute(writerApp, "POST", `/purchase-orders/${poAId}/submit`);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "PO_INVALID_TRANSITION" });
  });

  test("Family B: POST /purchase-orders/:id/send enforces documents:write, then transitions approved -> sent", async () => {
    const denied = await callRoute(readerApp, "POST", `/purchase-orders/${poBId}/send`);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({
      code: "FORBIDDEN_PERMISSION",
      message: "Permission 'documents:write' is required.",
    });

    const res = await callRoute(writerApp, "POST", `/purchase-orders/${poBId}/send`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "sent" });
  });

  test("Family B: POST /requisitions/:id/submit returns the service transition result", async () => {
    const res = await callRoute(writerApp, "POST", `/requisitions/${prAId}/submit`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "pending_approval" });
  });

  test("Family B: POST /rfqs/:id/send enforces documents:write, then transitions draft -> sent", async () => {
    const denied = await callRoute(readerApp, "POST", `/rfqs/${rfqAId}/send`);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({
      code: "FORBIDDEN_PERMISSION",
      message: "Permission 'documents:write' is required.",
    });

    const res = await callRoute(writerApp, "POST", `/rfqs/${rfqAId}/send`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "sent" });
  });

  // -- Family C: reason-body actions ------------------------------------------

  test("Family C: POST /purchase-orders/:id/close persists the parsed reason (sent -> closed)", async () => {
    const res = await callRoute(writerApp, "POST", `/purchase-orders/${poBId}/close`, {
      reason: "Short-closed via UI",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "closed" });

    const row = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.purchase_orders")
        .select(["closed_reason"])
        .where("entity_id", "=", entityId)
        .where("id", "=", poBId)
        .executeTakeFirstOrThrow(),
    );
    expect(row.closed_reason).toBe("Short-closed via UI");
  });

  test("Family C: POST /purchase-orders/:id/cancel without a body treats reason as absent", async () => {
    const res = await callRoute(writerApp, "POST", `/purchase-orders/${poDId}/cancel`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "cancelled" });

    const row = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.purchase_orders")
        .select(["cancelled_reason"])
        .where("entity_id", "=", entityId)
        .where("id", "=", poDId)
        .executeTakeFirstOrThrow(),
    );
    expect(row.cancelled_reason).toBeNull();
  });

  test("Family C: POST /requisitions/:id/cancel needs no documents:write and persists the reason", async () => {
    // The reader principal (no documents:write) must succeed here: the original
    // route had no requirePermission, and the dedupe must not add one.
    const res = await callRoute(readerApp, "POST", `/requisitions/${prBId}/cancel`, {
      reason: "Cancelled via UI",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "cancelled" });

    const row = await runInOrgTx(runtime.db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.purchase_requisitions")
        .select(["rejected_reason"])
        .where("entity_id", "=", entityId)
        .where("id", "=", prBId)
        .executeTakeFirstOrThrow(),
    );
    expect(row.rejected_reason).toBe("Cancelled via UI");
  });

  test("Family C: an over-long reason propagates the ZodError as 400 VALIDATION_ERROR", async () => {
    const res = await callRoute(writerApp, "POST", `/purchase-orders/${poDId}/close`, {
      reason: "x".repeat(501),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  test("sanity: requireHuman still guards the mounted sub-app (no principal -> 401)", async () => {
    const bare = new Hono<ApiEnv>();
    bare.route("/procurement", createProcurementRoutes(runtime));
    const res = await bare.request(`/procurement/purchase-orders/${poAId}`, {
      headers: { "x-zeroerp-entity-id": entityId },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      code: "UNAUTHORIZED",
      message: "Authentication required.",
    });
  });
});
