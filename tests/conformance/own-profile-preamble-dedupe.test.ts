import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PEOPLE_SOURCE = join(REPO_ROOT, "packages", "core", "src", "modules", "people-module.ts");

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

function sliceBetween(src: string, startMarker: string, endMarker: string): string {
  const start = src.indexOf(startMarker);
  if (start === -1) throw new Error(`start marker not found in source: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  if (end === -1) throw new Error(`end marker not found in source: ${endMarker}`);
  return src.slice(start, end);
}

/**
 * Guard for task zf-hdz-bd0051db: the 16-line "fetch own employee profile or
 * 404" preamble (list employee_profile rows, find by ctx.principal.userId,
 * PROFILE_NOT_FOUND 404) was byte-identical between the GET /me and PUT /me
 * handlers; both now route through the single file-local ownProfileRowOr404
 * helper (Ponytail Rung 2: code reuse).
 *
 * Re-inlining the preamble at either call site would silently drift the two
 * self-service handlers apart again. Both handlers must keep delegating to the
 * helper, the helper must own the list+find+404 steps exactly once, and each
 * handler's divergent tail (GET returns toProfileRecord(match); PUT parses
 * match.data and writes via match.id) must survive so an over-broad delete
 * fails the suite.
 */
describe("ownProfileRowOr404 single source of truth (zf-hdz-bd0051db)", () => {
  test("helper declared exactly once and owns the list+find+404 preamble", () => {
    const src = readSource(PEOPLE_SOURCE);
    expect(countLiteral(src, "async function ownProfileRowOr404(")).toBe(1);
    // Declaration + exactly two call sites (GET /me, PUT /me).
    expect(countLiteral(src, "ownProfileRowOr404")).toBe(3);
    expect(countLiteral(src, "await ownProfileRowOr404(ctx)")).toBe(2);
    // The deduped steps live on the helper, each exactly once file-wide.
    expect(countLiteral(src, "r.data.userId === ctx.principal.userId")).toBe(1);
    expect(countLiteral(src, "No employee profile found for the current user.")).toBe(1);

    const helper = sliceBetween(src, "async function ownProfileRowOr404(", "\n}\n");
    expect(helper).toContain("recordType: EMPLOYEE_PROFILE_RECORD_TYPE");
    expect(helper).toContain("limit: 500");
    expect(helper).toContain("r.data.userId === ctx.principal.userId");
    expect(helper).toContain('code: "PROFILE_NOT_FOUND"');
    expect(helper).toContain("No employee profile found for the current user.");
    expect(helper).toContain("404");
  });

  test("GET /me delegates; inline preamble absent; toProfileRecord tail kept", () => {
    const body = sliceBetween(
      readSource(PEOPLE_SOURCE),
      'method: "GET",\n        path: "/me",',
      'method: "PUT",',
    );
    // The shared helper is called and its 404 response early-returned.
    expect(body).toContain("await ownProfileRowOr404(ctx)");
    expect(body).toContain("if (match instanceof Response) return match;");
    // Removed content is absent: no re-inlined preamble step.
    expect(body, "the inline preamble was deleted; do not reintroduce it").not.toContain(
      "ctx.storage.list(",
    );
    expect(body).not.toContain("No employee profile found for the current user.");
    // Kept adjacent structure: the divergent success tail survives.
    expect(body).toContain("return jsonResponse(toProfileRecord(match));");
  });

  test("PUT /me delegates; inline preamble absent; raw match.id/match.data write kept", () => {
    const body = sliceBetween(
      readSource(PEOPLE_SOURCE),
      'method: "PUT",\n        path: "/me",',
      'method: "GET",\n        path: "/summary"',
    );
    // The shared helper is called and its 404 response early-returned.
    expect(body).toContain("await ownProfileRowOr404(ctx)");
    expect(body).toContain("if (match instanceof Response) return match;");
    // Removed content is absent: no re-inlined preamble step.
    expect(body, "the inline preamble was deleted; do not reintroduce it").not.toContain(
      "ctx.storage.list(",
    );
    expect(body).not.toContain("No employee profile found for the current user.");
    // Kept adjacent structure: the raw-row write tail survives.
    expect(body).toContain("EmployeeProfileSchema.parse(match.data)");
    expect(body).toContain("recordId: match.id");
  });
});
