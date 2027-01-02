import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function src(rel: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
}

// Three verified byte-identical duplicate pairs inside apps/api were each
// single-sourced (Ponytail Rung 2, batched as zf-hdz-e4c801f1):
// 1. worker-handlers.ts — the Telegram/LINE channel attachment upload block
//    (only the uploadedByActor tag differed) -> local storeChannelAttachment.
// 2. app.ts — the readiness 503 body returned by both the null-runtime guard
//    and the DB-probe catch -> local `unavailable` factory inside the handler
//    (a shared middleware helper would break the openapi typed-response
//    contract, so the factory stays handler-local).
// 3. auth.service.ts — the 5-field family-revocation logger binding passed by
//    both the replay and rotation-race paths -> local logSessionFamilyRevoked.
// These pins lock the deduped shapes so the inline literals cannot creep back.
// The readiness 503 wire shape itself is asserted at runtime by
// api-e2e.test.ts ("Readiness probe" test, null-runtime branch).

describe("Pair 1 — channel attachment upload (worker-handlers.ts)", () => {
  test("the attachments.upload block is single-sourced inside the helper", () => {
    const s = src("services/worker-handlers.ts");
    expect((s.match(/deps\.runtime\.attachments\.upload/g) ?? []).length).toBe(1);
    expect((s.match(/const storeChannelAttachment = async/g) ?? []).length).toBe(1);
  });

  test("both channel branches delegate with their distinct actor tags", () => {
    const s = src("services/worker-handlers.ts");
    expect(s.includes('await storeChannelAttachment(downloaded.bytes, "channel:telegram")')).toBe(
      true,
    );
    expect(s.includes('await storeChannelAttachment(downloaded.bytes, "channel:line")')).toBe(true);
  });

  test("the actor tag is a helper parameter, not an inlined upload property", () => {
    const s = src("services/worker-handlers.ts");
    expect((s.match(/uploadedByActor: "channel:/g) ?? []).length).toBe(0);
    expect((s.match(/uploadedByActor: actor,/g) ?? []).length).toBe(1);
  });
});

describe("Pair 2 — readiness 503 response (app.ts)", () => {
  test("the readiness 503 body literal is single-sourced in the local factory", () => {
    const app = src("app.ts");
    expect((app.match(/status: "unavailable" as const/g) ?? []).length).toBe(1);
    expect((app.match(/const unavailable = \(\) =>/g) ?? []).length).toBe(1);
  });

  test("both readiness 503 branches delegate to the factory", () => {
    const app = src("app.ts");
    expect((app.match(/return unavailable\(\);/g) ?? []).length).toBe(2);
  });
});

describe("Pair 3 — session-family revocation log (auth.service.ts)", () => {
  test("the 5-field revocation binding and the warn call are single-sourced", () => {
    const s = src("services/auth.service.ts");
    expect((s.match(/traceId: opts\?\.traceId,/g) ?? []).length).toBe(1);
    expect((s.match(/apiLogger\.warn/g) ?? []).length).toBe(1);
  });

  test("both revocation paths delegate to the helper with their distinct audit messages", () => {
    const s = src("services/auth.service.ts");
    expect((s.match(/logSessionFamilyRevoked\(/g) ?? []).length).toBe(2);
    expect((s.match(/const logSessionFamilyRevoked = /g) ?? []).length).toBe(1);
    expect((s.match(/"Refresh token replay detected; revoked session family"/g) ?? []).length).toBe(
      1,
    );
    expect(
      (s.match(/"Concurrent refresh token rotation race detected; revoked session family"/g) ?? [])
        .length,
    ).toBe(1);
  });

  test("the helper keeps the full 5-field binding shape as one block", () => {
    const s = src("services/auth.service.ts");
    const binding = `      apiLogger.warn(
        {
          traceId: opts?.traceId,
          orgId: row.org_id,
          userId: row.user_id,
          familyId: row.family_id,
          sessionId: row.session_id,
        },
        message,
      );`;
    expect(s.split(binding).length - 1).toBe(1);
  });
});
