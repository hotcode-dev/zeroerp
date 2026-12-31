import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { StatementValidationError, type ZeroErpRuntime } from "@zeroerp/runtime";
import { Hono } from "hono";
import type { ApiEnv } from "../src/middleware/auth.ts";
import {
  createBankAccountRoutes,
  createBankImportRoutes,
  createBankReconciliationLinkRoutes,
} from "../src/routes/bank-accounts.ts";
import type { AuthenticatedPrincipal } from "../src/services/auth.service.ts";

// Behavioral pins for the per-factory app.onError consolidation (zf-hdz-18c4b147):
// the 8 identical per-handler StatementValidationError try/catch guards + the
// 2 compound-guard SVE branches were replaced by one onError per route factory
// (mirroring the quotations.ts precedent). These tests drive each factory over
// HTTP with a stub runtime whose bankReconciliation methods throw at the call
// boundary, asserting the canonical wire shape the shared helper produces —
// the same code/message/status the removed guards returned.

const ENTITY_ID = newUuidV7();

const stubPrincipal: AuthenticatedPrincipal = {
  actorType: "human",
  authSurface: "jwt_bearer",
  orgId: newUuidV7(),
  userId: newUuidV7(),
  roleAssignments: [],
};

const sveCreate = new StatementValidationError(
  "STATEMENT_PARSE_ERROR",
  "Stubbed createBankAccount validation error",
  422,
  { field: "openingBalanceTx" },
);
const sveNotFound = new StatementValidationError(
  "STATEMENT_IMPORT_NOT_FOUND",
  "Stubbed not-found validation error",
  404,
);

// `db.db` is undefined so the factories skip their auth middleware; the test
// wrapper pre-sets the two context values getPrincipal/getEntityId read.
const runtimeStub = {
  db: { db: undefined },
  bankReconciliation: {
    createBankAccount: () => {
      throw sveCreate;
    },
    previewStatementImport: () => {
      throw sveCreate;
    },
    rollbackStatementImport: () => {
      throw sveNotFound;
    },
    unreconcileLink: () => {
      throw sveNotFound;
    },
  },
} as unknown as ZeroErpRuntime;

const rethrowRuntime = {
  db: { db: undefined },
  bankReconciliation: {
    createBankAccount: () => {
      throw new Error("unexpected boom");
    },
  },
} as unknown as ZeroErpRuntime;

function mount(factory: (runtime: ZeroErpRuntime | null) => Hono<ApiEnv>, runtime: ZeroErpRuntime) {
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("principal", stubPrincipal);
    c.set("entityId", ENTITY_ID);
    await next();
  });
  app.route("/x", factory(runtime));
  return app;
}

describe("bank-accounts per-factory onError — StatementValidationError wire mapping", () => {
  test("createBankAccountRoutes maps a service-thrown SVE to the canonical 422 body (details spread)", async () => {
    const app = mount(createBankAccountRoutes, runtimeStub);
    const res = await app.request("/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Stub Bank",
        institutionCode: "WISE",
        currency: "USD",
        openingBalanceDate: "2026-12-01",
      }),
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      code: "STATEMENT_PARSE_ERROR",
      message: "Stubbed createBankAccount validation error",
      field: "openingBalanceTx",
    });
  });

  test("createBankAccountRoutes maps the route-file multipart-parse SVE (missing file field) to 422", async () => {
    const app = mount(createBankAccountRoutes, runtimeStub);
    const fd = new FormData();
    fd.append("presetId", "wise_csv"); // no "file" field -> parse throws SVE
    const res = await app.request(`/x/${newUuidV7()}/imports/preview`, {
      method: "POST",
      body: fd,
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      code: "STATEMENT_PARSE_ERROR",
      message: 'Missing "file" field in multipart/form-data upload.',
    });
  });

  test("createBankImportRoutes maps rollbackStatementImport's 404 SVE", async () => {
    const app = mount(createBankImportRoutes, runtimeStub);
    const res = await app.request(`/x/${newUuidV7()}/rollback`, { method: "POST" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      code: "STATEMENT_IMPORT_NOT_FOUND",
      message: "Stubbed not-found validation error",
    });
  });

  test("createBankReconciliationLinkRoutes maps unreconcileLink's 404 SVE", async () => {
    const app = mount(createBankReconciliationLinkRoutes, runtimeStub);
    const res = await app.request(`/x/${newUuidV7()}/unreconcile`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "stub reason" }),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      code: "STATEMENT_IMPORT_NOT_FOUND",
      message: "Stubbed not-found validation error",
    });
  });

  test("non-SVE errors are rethrown by onError, not mapped to the SVE wire shape", async () => {
    // onError's `throw err` branch: at mount time (app.route — how production
    // wires these factories) Hono wraps the route handler in the sub-app's
    // onError, so a rethrown error escapes to the OUTER app's error handler —
    // in production the global onError at app.ts:267 (500 fallback), here the
    // wrapper's default handler. Either way the wire stays 500 and the error
    // is never mapped onto the SVE { code, message } shape.
    const app = mount(createBankAccountRoutes, rethrowRuntime);
    const res = await app.request("/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Stub Bank",
        institutionCode: "WISE",
        currency: "USD",
        openingBalanceDate: "2026-12-01",
      }),
    });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("STATEMENT_PARSE_ERROR");
  });
});
