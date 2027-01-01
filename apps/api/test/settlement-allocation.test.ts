import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import { Hono } from "hono";
import type { ApiEnv } from "../src/middleware/auth.ts";
import { createBankAccountRoutes } from "../src/routes/bank-accounts.ts";
import {
  SettlementAllocationRequestSchema,
  toRuntimeSettlementAllocations,
} from "../src/routes/settlement-allocation.ts";
import { createSettlementRoutes } from "../src/routes/settlements.ts";
import type { AuthenticatedPrincipal } from "../src/services/auth.service.ts";

// Regression pins for the settlement-allocation dedupe (Ponytail Rung 2):
// the byte-identical inline allocation schema + runtime-payload mapping that
// used to live in settlements.ts and bank-accounts.ts now live in the shared
// settlement-allocation.ts module. These tests pin (a) the helper's exact
// output shape — including omission of unset optionals — and (b) that both
// HTTP endpoints hand the runtime an IDENTICAL allocations payload, so the
// dedupe cannot silently change either endpoint's wire or runtime behavior.

const stubPrincipal: AuthenticatedPrincipal = {
  actorType: "human",
  authSurface: "jwt_bearer",
  orgId: newUuidV7(),
  userId: newUuidV7(),
  roleAssignments: [],
};
const ENTITY_ID = newUuidV7();

// `db.db` undefined -> factories skip their auth middleware; the wrapper
// pre-sets the context values getPrincipal/getEntityId read (same pattern as
// bank-statement-onerror.test.ts).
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

describe("toRuntimeSettlementAllocations — runtime payload mapping", () => {
  test("minimal allocation produces exactly { documentId, allocatedDocCcy } — no extra keys", () => {
    const documentId = newUuidV7();
    const out = toRuntimeSettlementAllocations([{ documentId, allocatedDocCcy: "600.00" }]);
    expect(out).toStrictEqual([{ documentId, allocatedDocCcy: "600.00" }]);
    expect(Object.keys(out[0]!).sort()).toEqual(["allocatedDocCcy", "documentId"]);
  });

  test("full allocation forwards all optional fields verbatim", () => {
    const documentId = newUuidV7();
    const out = toRuntimeSettlementAllocations([
      {
        documentId,
        allocatedDocCcy: "400.00",
        whtDeductedTx: "5.00",
        whtIncomeType: "40(1)",
        taxBorneBy: "payer_one_time",
      },
    ]);
    expect(out).toStrictEqual([
      {
        documentId,
        allocatedDocCcy: "400.00",
        whtDeductedTx: "5.00",
        whtIncomeType: "40(1)",
        taxBorneBy: "payer_one_time",
      },
    ]);
  });

  test("explicitly-undefined whtDeductedTx is omitted (key absent, not undefined-valued)", () => {
    const documentId = newUuidV7();
    const out = toRuntimeSettlementAllocations([
      { documentId, allocatedDocCcy: "1.00", whtDeductedTx: undefined },
    ]);
    expect(out).toStrictEqual([{ documentId, allocatedDocCcy: "1.00" }]);
    expect("whtDeductedTx" in out[0]!).toBe(false);
  });

  test("multiple allocations preserve input order", () => {
    const d1 = newUuidV7();
    const d2 = newUuidV7();
    const out = toRuntimeSettlementAllocations([
      { documentId: d1, allocatedDocCcy: "1.00" },
      { documentId: d2, allocatedDocCcy: "2.00", taxBorneBy: "payee" },
    ]);
    expect(out.map((a) => a.documentId)).toEqual([d1, d2]);
    expect(out[1]).toStrictEqual({ documentId: d2, allocatedDocCcy: "2.00", taxBorneBy: "payee" });
  });
});

describe("SettlementAllocationRequestSchema — shared validation semantics", () => {
  test("rejects a non-uuid documentId", () => {
    expect(
      SettlementAllocationRequestSchema.safeParse({
        documentId: "not-a-uuid",
        allocatedDocCcy: "1.00",
      }).success,
    ).toBe(false);
  });

  test("rejects an empty or over-long whtIncomeType", () => {
    const base = { documentId: newUuidV7(), allocatedDocCcy: "1.00" };
    expect(
      SettlementAllocationRequestSchema.safeParse({ ...base, whtIncomeType: "" }).success,
    ).toBe(false);
    expect(
      SettlementAllocationRequestSchema.safeParse({ ...base, whtIncomeType: "x".repeat(65) })
        .success,
    ).toBe(false);
    expect(
      SettlementAllocationRequestSchema.safeParse({ ...base, whtIncomeType: "x".repeat(64) })
        .success,
    ).toBe(true);
  });

  test("rejects a non-decimal allocatedDocCcy and accepts the minimal valid shape", () => {
    expect(
      SettlementAllocationRequestSchema.safeParse({
        documentId: newUuidV7(),
        allocatedDocCcy: "abc",
      }).success,
    ).toBe(false);
    expect(
      SettlementAllocationRequestSchema.safeParse({
        documentId: newUuidV7(),
        allocatedDocCcy: "600.00",
      }).success,
    ).toBe(true);
  });
});

describe("settlement allocation payload parity — both endpoints, one mapping", () => {
  const DOC_A = newUuidV7();
  const DOC_B = newUuidV7();
  const EXPECTED_ALLOCATIONS = [
    { documentId: DOC_A, allocatedDocCcy: "600.00" },
    {
      documentId: DOC_B,
      allocatedDocCcy: "400.00",
      whtDeductedTx: "5.00",
      whtIncomeType: "40(1)",
      taxBorneBy: "payer_one_time",
    },
  ];

  test("POST /settlements hands the orchestrator the exact runtime payload", async () => {
    let captured: { allocations: unknown } | undefined;
    const runtime = {
      db: { db: undefined },
      orchestrator: {
        postSettlement: (input: { allocations: unknown }) => {
          captured = input;
          return {
            paymentId: newUuidV7(),
            journalEntryId: newUuidV7(),
            realizedFxTotalBase: "0.00",
          };
        },
      },
    } as unknown as ZeroErpRuntime;

    const app = mount(createSettlementRoutes, runtime);
    const res = await app.request("/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        direction: "outbound",
        contactId: newUuidV7(),
        paymentDate: "2026-12-01",
        currency: "THB",
        grossAmountTx: "1000.00",
        netCashTx: "995.00",
        cashAccountId: newUuidV7(),
        allocations: [
          { documentId: DOC_A, allocatedDocCcy: "600.00" },
          {
            documentId: DOC_B,
            allocatedDocCcy: "400.00",
            whtDeductedTx: "5.00",
            whtIncomeType: "40(1)",
            taxBorneBy: "payer_one_time",
          },
        ],
      }),
    });
    expect(res.status).toBe(201);
    expect(captured?.allocations).toStrictEqual(EXPECTED_ALLOCATIONS);
  });

  test("POST /bank-accounts/:id/reconciliation/settle hands the same runtime payload", async () => {
    let captured: { allocations: unknown } | undefined;
    const runtime = {
      db: { db: undefined },
      bankReconciliation: {
        settleAndLinkStatementLine: (input: { allocations: unknown }) => {
          captured = input;
          return { linkId: newUuidV7(), paymentId: newUuidV7(), journalEntryId: newUuidV7() };
        },
      },
    } as unknown as ZeroErpRuntime;

    const app = mount(createBankAccountRoutes, runtime);
    const res = await app.request(`/x/${newUuidV7()}/reconciliation/settle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        statementLineId: newUuidV7(),
        direction: "inbound",
        contactId: newUuidV7(),
        paymentDate: "2026-12-01",
        grossAmountTx: "1000.00",
        netCashTx: "1000.00",
        allocations: [
          { documentId: DOC_A, allocatedDocCcy: "600.00" },
          {
            documentId: DOC_B,
            allocatedDocCcy: "400.00",
            whtDeductedTx: "5.00",
            whtIncomeType: "40(1)",
            taxBorneBy: "payer_one_time",
          },
        ],
      }),
    });
    expect(res.status).toBe(201);
    expect(captured?.allocations).toStrictEqual(EXPECTED_ALLOCATIONS);
  });

  test("both endpoints validate the shared schema identically (empty allocations -> 400)", async () => {
    const noopRuntime = {
      db: { db: undefined },
      orchestrator: { postSettlement: () => ({}) },
      bankReconciliation: { settleAndLinkStatementLine: () => ({}) },
    } as unknown as ZeroErpRuntime;

    const settleApp = mount(createSettlementRoutes, noopRuntime);
    const settleRes = await settleApp.request("/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        direction: "outbound",
        contactId: newUuidV7(),
        paymentDate: "2026-12-01",
        currency: "THB",
        grossAmountTx: "1000.00",
        netCashTx: "1000.00",
        cashAccountId: newUuidV7(),
        allocations: [],
      }),
    });
    expect(settleRes.status).toBe(400);

    const reconApp = mount(createBankAccountRoutes, noopRuntime);
    const reconRes = await reconApp.request(`/x/${newUuidV7()}/reconciliation/settle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        statementLineId: newUuidV7(),
        direction: "inbound",
        contactId: newUuidV7(),
        paymentDate: "2026-12-01",
        grossAmountTx: "1000.00",
        netCashTx: "1000.00",
        allocations: [],
      }),
    });
    expect(reconRes.status).toBe(400);
  });
});
