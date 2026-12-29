import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO_ROOT, ".zerofactory", "precommit.sh");

/**
 * Build a throwaway repo containing a copy of the gate script plus stub
 * toolchain binaries, so dispatcher wiring (repo-root cd, phase routing,
 * bootstrap ordering) can be exercised without running real builds/tests.
 */
function makeScratchRepo(): { dir: string; log: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "zf-gate-")));
  mkdirSync(join(dir, ".zerofactory"), { recursive: true });
  copyFileSync(SCRIPT, join(dir, ".zerofactory", "precommit.sh"));
  chmodSync(join(dir, ".zerofactory", "precommit.sh"), 0o755);
  writeFileSync(join(dir, ".env.example"), "DATABASE_URL=stub\n");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "stub.log");
  for (const name of ["bun", "pg_isready"]) {
    const stubPath = join(bin, name);
    writeFileSync(
      stubPath,
      `#!/usr/bin/env bash\necho "${name} $* cwd=$PWD" >> "${log}"\nexit 0\n`,
    );
    chmodSync(stubPath, 0o755);
  }
  return { dir, log };
}

function runGate(dir: string, args: string[]): string {
  return execFileSync("bash", [join(dir, ".zerofactory", "precommit.sh"), ...args], {
    // Deliberately NOT the repo root: proves the script cds to its own repo.
    cwd: tmpdir(),
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}` },
  });
}

describe("Zero Factory precommit gate (.zerofactory/precommit.sh)", () => {
  test("exists, is executable, and carries the required header", () => {
    // Read first, probe permissions after: readFileSync throws ENOENT when the
    // gate script is missing, so existence is proven without an existsSync
    // pre-check. Keeping the X_OK probe after the read also keeps this clear
    // of CodeQL's js/file-system-race heuristic (check-then-read on one path).
    const src = readFileSync(SCRIPT, "utf8");
    const head = src.split("\n").slice(0, 16).join("\n");
    expect(head).toContain("#!/usr/bin/env bash");
    expect(head).toContain("set -e");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal bash syntax from precommit.sh
    expect(head).toContain('ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"');
    accessSync(SCRIPT, constants.X_OK);
  });

  test("defines phase functions, hook installer and subcommand dispatcher", () => {
    const src = readFileSync(SCRIPT, "utf8");
    for (const needle of [
      "run_format()",
      "run_build()",
      "run_test()",
      "install_hook()",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal bash syntax from precommit.sh
      'case "${1:-all}" in',
      "format)",
      "build)",
      "test)",
      "install-hook)",
      "all|*)",
    ]) {
      expect(src).toContain(needle);
    }
    // Guardrails: DB suite must never be silently skipped, toolchain must
    // self-bootstrap rather than degrade.
    expect(src).toContain("ensure_bun");
    expect(src).toContain("ensure_deps");
    expect(src).toContain("ensure_database");
    expect(src).toContain("bun install --frozen-lockfile");
    expect(src).toContain("bun run db:migrate");
    expect(src).toContain("bun run test");
    expect(src).toContain("bun run test:app");
    expect(src).toContain("bun run test:db");
  });

  test("passes bash syntax check", () => {
    // bash -n parses without executing: valid syntax must exit 0 and print
    // nothing (any parse error lands on stderr with a non-zero status).
    const result = spawnSync("bash", ["-n", SCRIPT], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect((result.stderr ?? "").trim()).toBe("");
  });

  test("format phase: cds to repo root, bootstraps deps, runs Biome with --write", () => {
    const { dir, log } = makeScratchRepo();
    try {
      const out = runGate(dir, ["format"]);
      expect(out).toContain("✓ Zero Factory precommit checks passed!");
      const logged = readFileSync(log, "utf8");
      expect(logged).toContain(`bun install --frozen-lockfile cwd=${dir}`);
      expect(logged).toContain(`bun x biome check --write . cwd=${dir}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fast phase: Biome check + typecheck only — never --write, DB or suites", () => {
    const src = readFileSync(SCRIPT, "utf8");
    const body = src.match(/run_fast\(\)\s*\{([^}]*)\}/);
    expect(body).not.toBeNull();
    const fn = body?.[1] ?? "";
    expect(fn).toContain("bun x biome check .");
    expect(fn).toContain("bun run typecheck");
    // Regression guard: `fast` must stay a quick non-mutating check — no
    // --write, no DB bootstrap, no suite runs may creep into it.
    for (const forbidden of ["--write", "db:migrate", "bun run test", "pg_isready"]) {
      expect(fn).not.toContain(forbidden);
    }
    const { dir, log } = makeScratchRepo();
    try {
      const out = runGate(dir, ["fast"]);
      expect(out).toContain("✓ Zero Factory precommit checks passed!");
      const logged = readFileSync(log, "utf8");
      expect(logged).toContain(`bun x biome check . cwd=${dir}`);
      expect(logged).toContain(`bun run typecheck cwd=${dir}`);
      expect(logged).not.toContain("--write");
      expect(logged).not.toContain("db:migrate");
      expect(logged).not.toContain("pg_isready");
      expect(logged).not.toMatch(/^bun run test /m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("test phase: bootstraps .env, migrates DB, runs unit/component/DB suites", () => {
    const { dir, log } = makeScratchRepo();
    try {
      const out = runGate(dir, ["test"]);
      expect(out).toContain("✓ Zero Factory precommit checks passed!");
      // .env.example was copied into the scratch repo root (ROOT_DIR cd works).
      expect(existsSync(join(dir, ".env"))).toBe(true);
      const logged = readFileSync(log, "utf8");
      expect(logged).toContain(`bun run db:migrate cwd=${dir}`);
      expect(logged).toMatch(/^bun run test cwd=/m);
      expect(logged).toContain(`bun run test:app cwd=${dir}`);
      expect(logged).toContain(`bun run test:db cwd=${dir}`);
      // PostgreSQL reachability was probed before any suite ran.
      expect(logged).toMatch(/^pg_isready -h localhost -p 5432 -q cwd=/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("install-hook links .git/hooks/pre-commit to the gate script", () => {
    const { dir } = makeScratchRepo();
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      const out = execFileSync(
        "bash",
        [join(dir, ".zerofactory", "precommit.sh"), "install-hook"],
        {
          cwd: dir,
          encoding: "utf8",
        },
      );
      expect(out).toContain("Linked .zerofactory/precommit.sh");
      const hooksDir = execFileSync("git", ["rev-parse", "--git-path", "hooks"], {
        cwd: dir,
        encoding: "utf8",
      }).trim();
      const hookPath = join(dir, hooksDir, "pre-commit");
      expect(readlinkSync(hookPath)).toBe("../../.zerofactory/precommit.sh");
      accessSync(hookPath, constants.X_OK);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
