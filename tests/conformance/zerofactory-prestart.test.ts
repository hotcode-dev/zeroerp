import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  accessSync,
  appendFileSync,
  chmodSync,
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO_ROOT, ".zerofactory", "prestart.sh");

/**
 * Build a throwaway repo containing a copy of the pre-start script plus a stub
 * `bun` that records every invocation, so the dispatcher contract (repo-root
 * cd, runtime resolution, frozen-lockfile hydration, baseline check, exit
 * codes) can be exercised without a real install or network access.
 *
 * `syncFails: true` writes a variant stub that keeps the --version,
 * install→mkdir, and log arms but exits 1 ONLY on `x svelte-kit`, so the
 * biome baseline still passes and the SvelteKit soft-fail path is isolated.
 *
 * `baselineFails: true` writes a variant stub that keeps the same arms but
 * exits 1 ONLY on `x biome`, isolating the broken-baseline warn path; the
 * trailing `exit 0` after `esac` keeps every non-biome invocation green.
 */
function makeScratchRepo(opts: { syncFails?: boolean; baselineFails?: boolean } = {}): {
  dir: string;
  bin: string;
  log: string;
  logDir: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "zf-prestart-"));
  mkdirSync(join(dir, ".zerofactory"), { recursive: true });
  copyFileSync(SCRIPT, join(dir, ".zerofactory", "prestart.sh"));
  chmodSync(join(dir, ".zerofactory", "prestart.sh"), 0o755);
  writeFileSync(join(dir, ".env.example"), "DATABASE_URL=stub\n");

  const bin = join(dir, "bin");
  mkdirSync(bin);
  // Log OUTSIDE the repo so the stub's own writes never dirty `git status`.
  const logDir = mkdtempSync(join(tmpdir(), "zf-prestart-log-"));
  const log = join(logDir, "stub.log");
  const stubPath = join(bin, "bun");
  let stubLines: string[];
  if (opts.baselineFails) {
    // Fails ONLY on `x biome` (keeps --version, install→mkdir, log arms);
    // the trailing `exit 0` after `esac` keeps non-biome invocations green.
    stubLines = [
      "#!/usr/bin/env bash",
      `echo "bun $* cwd=$PWD" >> "${log}"`,
      'case "$1" in',
      '  --version) echo "0.0.0-stub" ;;',
      "  install) mkdir -p node_modules ;;",
      '  x) [ "$2" = "biome" ] && exit 1 ;;',
      "esac",
      "exit 0",
      "",
    ];
  } else if (opts.syncFails) {
    stubLines = [
      "#!/usr/bin/env bash",
      `echo "bun $* cwd=$PWD" >> "${log}"`,
      'case "$1" in',
      '  --version) echo "0.0.0-stub" ;;',
      "  install) mkdir -p node_modules ;;",
      '  x) [ "$2" = "svelte-kit" ] && exit 1 ;;',
      "esac",
      "exit 0",
      "",
    ];
  } else {
    stubLines = [
      "#!/usr/bin/env bash",
      `echo "bun $* cwd=$PWD" >> "${log}"`,
      'case "$1" in',
      '  --version) echo "0.0.0-stub" ;;',
      "  install) mkdir -p node_modules ;;",
      "esac",
      "exit 0",
      "",
    ];
  }
  writeFileSync(stubPath, stubLines.join("\n"));
  chmodSync(stubPath, 0o755);

  // Real git repo with one commit so branch/head/dirty probes return real values.
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync(
    "git",
    ["-c", "user.name=zftest", "-c", "user.email=zftest@example.com", "commit", "-qm", "init"],
    { cwd: dir },
  );
  return { dir, bin, log, logDir };
}

function runPrestart(
  dir: string,
  bin: string,
  envOverrides: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("bash", [join(dir, ".zerofactory", "prestart.sh")], {
    // Deliberately NOT the repo root: proves the script cds to its own repo.
    cwd: tmpdir(),
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, ...envOverrides },
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

describe("Zero Factory worktree pre-start (.zerofactory/prestart.sh)", () => {
  test("exists, is executable, and carries the required header", () => {
    // Read first, probe X_OK after: existence is proven by readFileSync throwing
    // ENOENT when missing, and ordering keeps this clear of CodeQL's
    // js/file-system-race heuristic (check-then-read on one path).
    const src = readFileSync(SCRIPT, "utf8");
    const head = src.split("\n").slice(0, 20).join("\n");
    expect(head).toContain("#!/usr/bin/env bash");
    expect(head).toContain("set -uo pipefail");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal bash syntax from prestart.sh
    expect(head).toContain('ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"');
    accessSync(SCRIPT, constants.X_OK);
  });

  test("resolves bun as a hard prerequisite and exits 78 when absent", () => {
    const src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("command -v bun");
    expect(src).toContain("$HOME/.bun/bin/bun");
    expect(src).toContain("exit 78");
  });

  test("hydrates deps from the frozen lockfile and seeds gitignored .env", () => {
    const src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("bun install --frozen-lockfile");
    expect(src).toContain("cp .env.example .env");
    // Baseline must never write (keeps the worktree git-clean).
    expect(src).toContain("bun x biome check .");
    expect(src).not.toContain("biome check --write");
  });

  test("reports the dispatcher context fields and verification commands", () => {
    const src = readFileSync(SCRIPT, "utf8");
    for (const needle of [
      "ZEROFACTORY_TASK_ID",
      "ZEROFACTORY_BOARD_SLUG",
      "git rev-parse --abbrev-ref HEAD",
      "git status --porcelain",
      "bun --version",
      "./.zerofactory/precommit.sh",
      "bun run test",
      "bun run build",
    ]) {
      expect(src).toContain(needle);
    }
  });

  test("passes bash syntax check", () => {
    // bash -n parses without executing: valid syntax exits 0 and prints nothing.
    const result = spawnSync("bash", ["-n", SCRIPT], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect((result.stderr ?? "").trim()).toBe("");
  });

  test("happy path: cds to repo root, hydrates, seeds .env, prints context, exits 0", () => {
    const { dir, bin, log, logDir } = makeScratchRepo();
    try {
      const { status, stdout } = runPrestart(dir, bin);
      expect(status).toBe(0);
      // Context block: real git values + runtime + hydration + verify commands.
      const expectedBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: dir,
        encoding: "utf8",
      }).trim();
      expect(stdout).toContain(`branch   : ${expectedBranch}`);
      expect(stdout).toMatch(/head {5}: [0-9a-f]/);
      expect(stdout).toContain("dirty    : 0");
      expect(stdout).toContain("runtime  : bun 0.0.0-stub");
      expect(stdout).toContain("deps     : installed (bun install --frozen-lockfile)");
      // Scratch repos have no apps/app: the SvelteKit seed skips without warn.
      expect(stdout).toContain("sveltekit: skipped (no apps/app)");
      expect(stdout).toContain("env      : seeded from .env.example");
      expect(stdout).toContain("baseline : biome check OK");
      expect(stdout).toContain("./.zerofactory/precommit.sh");
      // Stub ran the frozen-lockfile install and the (non-writing) baseline check.
      const logged = readFileSync(log, "utf8");
      expect(logged).toContain(`bun install --frozen-lockfile cwd=${dir}`);
      expect(logged).toContain(`bun x biome check . cwd=${dir}`);
      // .env seeded from the example (gitignored in the real repo).
      expect(readFileSync(join(dir, ".env"), "utf8")).toContain("DATABASE_URL=stub");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  test("idempotent: second run skips hydration (install invoked exactly once)", () => {
    const { dir, bin, log, logDir } = makeScratchRepo();
    try {
      const first = runPrestart(dir, bin);
      expect(first.status).toBe(0);
      const second = runPrestart(dir, bin);
      expect(second.status).toBe(0);
      expect(second.stdout).toContain("deps     : already hydrated");
      expect(second.stdout).toContain("env      : present");
      const installCount =
        readFileSync(log, "utf8").split("bun install --frozen-lockfile").length - 1;
      expect(installCount).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  test("hard block: exits 78 when bun is missing from PATH and ~/.bun", () => {
    const { dir, logDir } = makeScratchRepo();
    const emptyHome = mkdtempSync(join(tmpdir(), "zf-nohome-"));
    try {
      // PATH has coreutils (dirname) but not bun; HOME has no ~/.bun/bin/bun.
      const { status, stderr } = runPrestart(dir, join(dir, "nonexistent-bin"), {
        PATH: "/usr/bin:/bin",
        HOME: emptyHome,
      });
      expect(status).toBe(78);
      expect(stderr).toContain("bun runtime not found");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
      rmSync(emptyHome, { recursive: true, force: true });
    }
  });

  test("seeds SvelteKit artifacts: runs svelte-kit sync when apps/app is present", () => {
    const { dir, bin, log, logDir } = makeScratchRepo();
    mkdirSync(join(dir, "apps", "app"), { recursive: true });
    try {
      const { status, stdout } = runPrestart(dir, bin);
      expect(status).toBe(0);
      expect(stdout).toContain("sveltekit: synced (bun x svelte-kit sync)");
      // Sync runs inside apps/app (where tsconfig extends "$app/tsconfig").
      const logged = readFileSync(log, "utf8");
      expect(logged).toContain(`bun x svelte-kit sync cwd=${join(dir, "apps", "app")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  test("SvelteKit seed is idempotent: sync runs exactly once across reruns", () => {
    const { dir, bin, log, logDir } = makeScratchRepo();
    mkdirSync(join(dir, "apps", "app"), { recursive: true });
    try {
      const first = runPrestart(dir, bin);
      expect(first.status).toBe(0);
      expect(first.stdout).toContain("sveltekit: synced (bun x svelte-kit sync)");
      // A real sync leaves the gitignored artifact behind; rerun must skip it.
      mkdirSync(join(dir, "apps", "app", ".svelte-kit"));
      const second = runPrestart(dir, bin);
      expect(second.status).toBe(0);
      expect(second.stdout).toContain("sveltekit: already present");
      const syncCount = readFileSync(log, "utf8").split("bun x svelte-kit sync").length - 1;
      expect(syncCount).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  test("soft-fail: svelte-kit sync failure warns, exits 1, baseline stays green", () => {
    // Variant stub fails ONLY on `x svelte-kit` (keeps --version, install→mkdir
    // and log arms), so a FAILED SvelteKit seed cannot be confused with a
    // hydration or baseline failure.
    const { dir, bin, logDir } = makeScratchRepo({ syncFails: true });
    mkdirSync(join(dir, "apps", "app"), { recursive: true });
    try {
      const { status, stdout, stderr } = runPrestart(dir, bin);
      // Soft warning, never the hard-block code 78.
      expect(status).toBe(1);
      expect(stdout).toContain("sveltekit: FAILED");
      expect(stdout).toContain("baseline : biome check OK");
      expect(stderr).toContain("WARNING: svelte-kit sync failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  test("dirty worktree (retry WIP): baseline skipped, no baseline warn, exits 0", () => {
    const { dir, bin, log, logDir } = makeScratchRepo();
    try {
      // Dirty the tree like a dispatcher retry holding the previous attempt's
      // uncommitted WIP. DIRTY_COUNT is captured before hydration, so this
      // pre-run mutation is exactly what the script sees.
      appendFileSync(join(dir, ".env.example"), "# retry WIP\n");
      const { status, stdout, stderr } = runPrestart(dir, bin);
      expect(status).toBe(0);
      expect(stdout).toContain("dirty    : 1");
      expect(stdout).toContain("baseline : skipped (dirty worktree - retry WIP)");
      // The baseline check must NOT run (stub log) and no baseline warn fires.
      const logged = readFileSync(log, "utf8");
      expect(logged).not.toContain("bun x biome check .");
      expect(stderr).not.toContain("baseline");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  test("regression guard: clean worktree with a broken baseline still warns, exits 1", () => {
    // Variant stub fails ONLY on `x biome`, so the clean-tree warn path the
    // dirty skip must not shadow stays exercised.
    const { dir, bin, logDir } = makeScratchRepo({ baselineFails: true });
    try {
      const { status, stdout, stderr } = runPrestart(dir, bin);
      expect(status).toBe(1);
      expect(stdout).toContain("dirty    : 0");
      expect(stdout).toContain("baseline : biome check reported issues");
      expect(stderr).toContain("WARNING: baseline 'bun x biome check .' found problems");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(logDir, { recursive: true, force: true });
    }
  });
});
