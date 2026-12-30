import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newUuidV7 } from "@zeroerp/contracts";
import { Hono, type MiddlewareHandler } from "hono";
import { type ApiEnv, requireHuman, requirePermission } from "../src/middleware/auth.ts";
import type { AuthenticatedPrincipal } from "../src/services/auth.service.ts";

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

// requireHuman/requirePermission shared a byte-identical 16-line human-actor
// guard preamble (principal 401 + HUMAN_ACTOR_REQUIRED 403); it was extracted
// onto one file-local helper, `humanActorGuard` (zf-hdz-6a1e33c2). These
// guards pin the deduped shape so the duplicated block cannot silently creep
// back in, and pin the runtime responses so both middlewares stay identical.
describe("human-actor guard dedupe — requireHuman/requirePermission share humanActorGuard", () => {
  const auth = src("middleware/auth.ts");
  const helperBody = auth.slice(
    auth.indexOf("function humanActorGuard("),
    auth.indexOf("export function requireHuman("),
  );
  const requireHumanBody = auth.slice(
    auth.indexOf("export function requireHuman("),
    auth.indexOf("export function requirePermission("),
  );
  const requirePermissionBody = auth.slice(
    auth.indexOf("export function requirePermission("),
    auth.indexOf("export function requireEntity("),
  );

  test("the helper is defined exactly once and stays file-local (not exported)", () => {
    // WHY: one definition = one source of truth for the guard responses; an
    // export would let callers bypass the two guarded middlewares' contract.
    expect((auth.match(/function humanActorGuard\(/g) ?? []).length).toBe(1);
    expect(auth).not.toContain("export function humanActorGuard");
  });

  test("the helper constructs the 401 + 403 guard responses exactly once each", () => {
    // WHY: the UNAUTHORIZED 401 and HUMAN_ACTOR_REQUIRED 403 shapes (and the
    // exact message wording) must live only inside the shared helper.
    expect((helperBody.match(/code: "UNAUTHORIZED"/g) ?? []).length).toBe(1);
    expect((helperBody.match(/code: "HUMAN_ACTOR_REQUIRED"/g) ?? []).length).toBe(1);
    expect(helperBody).toContain('message: "Authentication required." }, 401');
    expect(helperBody).toContain(
      'message: "AI agents and service keys are restricted to read and draft endpoints.",',
    );
    // The 403 response construction must exist exactly once in the whole file
    // (doc-comment mentions are fine; a second `code:` site is not).
    expect((auth.match(/code: "HUMAN_ACTOR_REQUIRED"/g) ?? []).length).toBe(1);
  });

  test("both middlewares delegate to the helper exactly once and drop the inline guard", () => {
    // WHY: delegation must not be dropped or duplicated, and neither middleware
    // may re-inline the principal-401 / actorType-403 preamble.
    expect((requireHumanBody.match(/humanActorGuard\(c\)/g) ?? []).length).toBe(1);
    expect((requirePermissionBody.match(/humanActorGuard\(c\)/g) ?? []).length).toBe(1);
    for (const body of [requireHumanBody, requirePermissionBody]) {
      expect(body).not.toContain("HUMAN_ACTOR_REQUIRED");
      expect(body).not.toContain('actorType !== "human"');
    }
  });

  test("requirePermission retains its entityId/principalHasPermission check unchanged", () => {
    // WHY: the permission check is the middleware's own additional logic and
    // must survive the extraction verbatim.
    expect(
      (
        requirePermissionBody.match(/principalHasPermission\(principal, permission, entityId\)/g) ??
        []
      ).length,
    ).toBe(1);
    expect((requirePermissionBody.match(/code: "FORBIDDEN_PERMISSION"/g) ?? []).length).toBe(1);
  });
});

function humanPrincipal(permissions: readonly string[] = []): AuthenticatedPrincipal {
  return {
    actorType: "human",
    authSurface: "jwt_bearer",
    orgId: newUuidV7(),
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

function agentPrincipal(): AuthenticatedPrincipal {
  return { ...humanPrincipal(), actorType: "agent_mcp", authSurface: "mcp_token" };
}

/**
 * Builds a throwaway Hono app: optional principal setup middleware, the guard
 * middleware under test, then a 200 passthrough handler.
 */
function guardApp(
  guard: MiddlewareHandler<ApiEnv>,
  principal?: AuthenticatedPrincipal,
): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    if (principal) c.set("principal", principal);
    await next();
  });
  app.use("*", guard);
  app.get("*", (c) => c.body("ok"));
  return app;
}

describe("human-actor guard runtime — identical responses from both middlewares", () => {
  test("missing principal: both return 401 UNAUTHORIZED with the same body", async () => {
    const humanRes = await guardApp(requireHuman()).request("/guarded");
    const permRes = await guardApp(requirePermission("drafts:approve")).request("/guarded");
    expect(humanRes.status).toBe(401);
    expect(permRes.status).toBe(401);
    const humanBody = await humanRes.json();
    const permBody = await permRes.json();
    expect(humanBody).toEqual(permBody);
    expect(humanBody).toEqual({ code: "UNAUTHORIZED", message: "Authentication required." });
  });

  test("non-human principal: both return 403 HUMAN_ACTOR_REQUIRED with the same body", async () => {
    const agent = agentPrincipal();
    const humanRes = await guardApp(requireHuman(), agent).request("/guarded");
    const permRes = await guardApp(requirePermission("drafts:approve"), agent).request("/guarded");
    expect(humanRes.status).toBe(403);
    expect(permRes.status).toBe(403);
    const humanBody = await humanRes.json();
    const permBody = await permRes.json();
    expect(humanBody).toEqual(permBody);
    expect(humanBody).toEqual({
      code: "HUMAN_ACTOR_REQUIRED",
      message: "AI agents and service keys are restricted to read and draft endpoints.",
    });
  });

  test("human principal: requireHuman passes through; requirePermission still enforces permission", async () => {
    const passRes = await guardApp(requireHuman(), humanPrincipal()).request("/guarded");
    expect(passRes.status).toBe(200);
    expect(await passRes.text()).toBe("ok");

    const deniedRes = await guardApp(requirePermission("drafts:approve"), humanPrincipal()).request(
      "/guarded",
    );
    expect(deniedRes.status).toBe(403);
    expect(await deniedRes.json()).toEqual({
      code: "FORBIDDEN_PERMISSION",
      message: "Permission 'drafts:approve' is required.",
    });

    const allowedRes = await guardApp(
      requirePermission("drafts:approve"),
      humanPrincipal(["drafts:approve"]),
    ).request("/guarded");
    expect(allowedRes.status).toBe(200);
    expect(await allowedRes.text()).toBe("ok");
  });
});
