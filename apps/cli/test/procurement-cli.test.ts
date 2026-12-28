import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { seedDemoWorkspace } from "@zeroerp/db";

// End-to-end coverage for the shared `runProcurementCommand` runtime-bootstrap
// helper in apps/cli/src/index.ts: every procurement subcommand must (a) emit
// the same payload shape as before the dedupe, and (b) always close the DB in
// `finally` — an unclosed pg pool would keep the event loop alive and hang the
// process, so a clean exit on BOTH success and error paths proves the invariant.
const CLI_PATH = join(import.meta.dir, "../src/index.ts");
// Repo root: bun auto-loads .env (DATABASE_URL) from the cwd of the child.
const REPO_ROOT = join(import.meta.dir, "../../..");

interface CliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function runProcurementCli(args: string[]): Promise<CliResult> {
  const proc = Bun.spawn([process.execPath, CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

describe("apps/cli procurement subcommands (shared runtime-bootstrap helper)", () => {
  let orgId = "";
  let entityId = "";

  beforeAll(async () => {
    const demo = await seedDemoWorkspace(process.env.DATABASE_MIGRATOR_URL!);
    orgId = demo.orgId;
    entityId = demo.entityId;
  });

  test("po --json emits { count, items } through the shared helper", async () => {
    const { stdout, exitCode } = await runProcurementCli([
      "procurement",
      "po",
      "--orgId",
      orgId,
      "--entityId",
      entityId,
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout) as { count: number; items: unknown[] };
    expect(typeof parsed.count).toBe("number");
    expect(Array.isArray(parsed.items)).toBe(true);
    expect(parsed.count).toBe(parsed.items.length);
  });

  test("overview --json emits the bare runtime payload (identity mapper)", async () => {
    const { stdout, exitCode } = await runProcurementCli([
      "procurement",
      "overview",
      "--orgId",
      orgId,
      "--entityId",
      entityId,
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout) as { kpis: Record<string, unknown> };
    expect(parsed.kpis).toBeTruthy();
  });

  test("budget-check --json emits the bare check result with echoed inputs", async () => {
    const { stdout, exitCode } = await runProcurementCli([
      "procurement",
      "budget-check",
      "--orgId",
      orgId,
      "--entityId",
      entityId,
      "--periodMonth",
      "2026-01",
      "--category",
      "GENERAL",
      "--amountBase",
      "100",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout) as {
      enabled: boolean;
      matched: boolean;
      periodMonth: string;
      category: string;
      proposedBase: string;
    };
    expect(parsed.periodMonth).toBe("2026-01");
    expect(parsed.category).toBe("GENERAL");
    expect(parsed.proposedBase).toBe("100.00");
    expect(typeof parsed.enabled).toBe("boolean");
    expect(typeof parsed.matched).toBe("boolean");
  });

  test("text mode (no --json) prints the payload via console.log, not JSON", async () => {
    const { stdout, exitCode } = await runProcurementCli([
      "procurement",
      "po",
      "--orgId",
      orgId,
      "--entityId",
      entityId,
    ]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("count:");
    expect(stdout).toContain("items:");
  });

  test("invalid orgId exits non-zero without hanging (DB closed in finally on the error path)", async () => {
    const { stdout, stderr, exitCode } = await runProcurementCli([
      "procurement",
      "po",
      "--orgId",
      "not-a-uuid",
      "--entityId",
      entityId,
    ]);
    expect(exitCode).not.toBe(0);
    expect(stdout).toBe("");
    expect(stderr.length).toBeGreaterThan(0);
  });
});
