import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Guard for the local dev-stack worker contract (task zf-hdz-2508405e):
 *
 * The API runs pg-boss in enqueue-only mode (apps/api/src/index.ts, noSupervisor: true);
 * apps/api/src/worker.ts is the SOLE executor of the ocr.extract, channel.notify,
 * pdf.render, and integrity.watchdog queues. `bun run dev` only starts the API + web
 * app, so without a worker step the documented local setup is silently half-wired.
 *
 * The root `dev:worker` script must keep two properties so the worker and the API
 * resolve the SAME environment and the SAME blob directory:
 *   1. cwd = apps/api (blob root: ZEROERP_BLOB_LOCAL_DIR is resolved relative to cwd,
 *      packages/db/src/blob-store.ts; .env.example ships the relative ./.zeroerp-blobs).
 *   2. env file = repo-root .env (../../.env from apps/api), same as the api dev script.
 * Production honors the same contract by pinning a shared absolute directory on both
 * services (docker-compose.yml: ZEROERP_BLOB_LOCAL_DIR=/data/blobs on api + worker).
 */
describe("local dev stack: background worker (dev:worker)", () => {
  test("root package.json runs the api worker entrypoint with the repo-root env file", () => {
    // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
    // js/file-system-race heuristic (check-then-read on the same path).
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const script = pkg.scripts?.["dev:worker"];
    expect(script, "root package.json must define a dev:worker script").toBeTypeOf("string");
    // Contract essentials only (review nit): worker entrypoint + repo-root env file.
    // A behavior-preserving refactor (different cd/--cwd form) may rephrase around
    // these two tokens without breaking the blob/env alignment contract.
    expect(script).toContain("src/worker.ts");
    expect(script).toContain("--env-file=../../.env");
    // The relative paths above must resolve: the worker entrypoint exists.
    readFileSync(join(REPO_ROOT, "apps", "api", "src", "worker.ts"), "utf8");
    // NOTE: --hot is deliberately absent here and must stay out of any refactor:
    // worker.ts has no hot-state guard (unlike index.ts), and re-running
    // boss.start()/boss.work() under --hot would duplicate queue registrations.
    // (Kept as a comment, not an assertion, per review nit 2.)
  });

  test("all three onboarding docs document the worker step", () => {
    // Read-first/assert-after ordering (CodeQL js/file-system-race convention).
    const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
    expect(readme).toContain("bun run dev:worker");
    const contributing = readFileSync(join(REPO_ROOT, "CONTRIBUTING.md"), "utf8");
    expect(contributing).toContain("bun run dev:worker");
    // openwiki/quickstart.md is GENERATED from README.md + CONTRIBUTING.md. If this
    // fails after an OpenWiki regeneration, fix the two source docs above first and
    // regenerate — the quickstart line must be reproducible from them.
    const quickstart = readFileSync(join(REPO_ROOT, "openwiki", "quickstart.md"), "utf8");
    expect(
      quickstart,
      "openwiki/quickstart.md must mention the worker step; if it was regenerated, " +
        "update README.md / CONTRIBUTING.md (its sources) and regenerate OpenWiki",
    ).toContain("bun run dev:worker");
  });
});
