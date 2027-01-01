import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newUuidV7 } from "@zeroerp/contracts";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import { Hono } from "hono";
import type { ApiEnv } from "../src/middleware/auth.ts";
import {
  createBankImportRoutes,
  createBankReconciliationLinkRoutes,
  createBankTransactionRoutes,
} from "../src/routes/bank-accounts.ts";

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

// zf-hdz-2f3913de extracted the 3x byte-identical per-factory
// StatementValidationError onError and the 3x byte-identical bank:reconcile
// entity guard onto two file-local helpers (Ponytail Rung 2). These pins lock
// the deduped shape so the duplicated blocks cannot silently creep back in,
// and pin the guard helper's runtime behavior: installed only when a db is
// present, and short-circuiting unauthenticated requests before any handler.

// `db.db` truthy activates applyBankReconcileGuard's `if (db)` branch.
// requireEntity's 401 fires before any db access, so no real Kysely is needed.
const dbRuntime = { db: { db: {} } } as unknown as ZeroErpRuntime;

describe("bank route guard dedupe — file-local helpers are the single source", () => {
  const bank = src("routes/bank-accounts.ts");
  const bankAccountBody = bank.slice(
    bank.indexOf("export function createBankAccountRoutes("),
    bank.indexOf("export function createBankImportRoutes("),
  );
  // createBankTransactionRoutes is the last factory in the file: slice to EOF.
  const bankTxnBody = bank.slice(bank.indexOf("export function createBankTransactionRoutes("));

  test("installStatementValidationErrorOnError is defined once, file-local, called by exactly 3 factories", () => {
    // WHY: one definition = one source of truth for the SVE → wire mapping; an
    // export would let callers bypass the consolidation contract.
    expect((bank.match(/function installStatementValidationErrorOnError\(/g) ?? []).length).toBe(1);
    expect(bank).not.toContain("export function installStatementValidationErrorOnError");
    expect((bank.match(/installStatementValidationErrorOnError\(app\)/g) ?? []).length).toBe(3);
  });

  test("applyBankReconcileGuard is defined once, file-local, called by exactly 3 factories", () => {
    expect((bank.match(/function applyBankReconcileGuard\(/g) ?? []).length).toBe(1);
    expect(bank).not.toContain("export function applyBankReconcileGuard");
    expect((bank.match(/applyBankReconcileGuard\(app, db\)/g) ?? []).length).toBe(3);
    // The byte-identical guard block must live only inside the helper — a
    // re-inlined `app.use("*", ...)` in any factory fails this pin.
    expect(
      (
        bank.match(
          /app\.use\("\*", requireEntity\(db\), requirePermission\("bank:reconcile"\)\)/g,
        ) ?? []
      ).length,
    ).toBe(1);
  });

  test("createBankAccountRoutes keeps its distinct middleware and does not use the reconcile guard", () => {
    // WHY: createBankAccountRoutes has method-specific middleware (bank:read
    // + per-method bank:reconcile) — the dedupe must not flatten it.
    expect(bankAccountBody).not.toContain("applyBankReconcileGuard");
    expect(bankAccountBody).toContain("installStatementValidationErrorOnError(app)");
    expect(bankAccountBody).toContain('requirePermission("bank:read")');
    expect(bankAccountBody).toContain('c.req.method === "POST"');
  });

  test("createBankTransactionRoutes does not gain the SVE onError (no behavior change)", () => {
    // WHY: this factory never carried the onError block (no SVE throw sites);
    // the dedupe must not add error mapping that did not exist before.
    expect(bankTxnBody).not.toContain("installStatementValidationErrorOnError");
    expect(bankTxnBody).toContain("applyBankReconcileGuard(app, db)");
  });
});

describe("applyBankReconcileGuard — runtime behavior on the three guarded factories", () => {
  const cases = [
    ["createBankImportRoutes", createBankImportRoutes, `/${newUuidV7()}/rollback`, null],
    [
      "createBankReconciliationLinkRoutes",
      createBankReconciliationLinkRoutes,
      `/${newUuidV7()}/unreconcile`,
      JSON.stringify({ reason: "stub reason" }),
    ],
    [
      "createBankTransactionRoutes",
      createBankTransactionRoutes,
      `/${newUuidV7()}/reverse`,
      JSON.stringify({ reason: "stub reason" }),
    ],
  ] as const;

  for (const [name, factory, suffix, body] of cases) {
    const path = `/x${suffix}`;
    const headers: Record<string, string> = body ? { "content-type": "application/json" } : {};

    test(`${name}: db present -> guard installed, unauthenticated request gets 401 before the handler`, async () => {
      const app = new Hono<ApiEnv>();
      app.route("/x", factory(dbRuntime));
      const res = await app.request(path, { method: "POST", headers, body: body ?? undefined });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        code: "UNAUTHORIZED",
        message: "Authentication required.",
      });
    });

    test(`${name}: no db -> guard skipped, handler answers the canonical 503`, async () => {
      const app = new Hono<ApiEnv>();
      app.route("/x", factory(null));
      const res = await app.request(path, { method: "POST", headers, body: body ?? undefined });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({
        code: "UNAVAILABLE",
        message: "Runtime unavailable.",
      });
    });
  }
});
