import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTypstBin } from "../src/index.ts";

// Hermetic: exercises the doctor Typst check — no DB, no Docker, no real Typst
// install required. Mirrors the runtime contract under test:
// TYPST_BIN -> ~/.local/bin/typst -> PATH (packages/runtime/src/typst-renderer.ts).
const tempDirs: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "zeroerp-doctor-typst-"));
  tempDirs.push(dir);
  return dir;
}

function fakeTypstIn(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, "typst");
  writeFileSync(bin, "");
  return bin;
}

// Save/restore per key so tests never leak env into other suites (Bun runs
// files in-file sequentially; finally restores even on assertion failure).
function withEnv(patch: Record<string, string | undefined>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// Bun's os.homedir() is fixed at process startup (mid-process env mutation is
// ignored — re-verified on the gate machine), so the fallback tests run
// checkTypstBin() in a child bun process spawned with controlled HOME/PATH/
// TYPST_BIN at startup. Hermetic and machine-independent even where the real
// ~/.local/bin/typst exists. TYPST_BIN="" matches the documented .env.example
// default (empty is falsy for the renderer's resolution check).
function checkTypstBinWithStartupEnv(env: Record<string, string>): { ok: boolean; detail: string } {
  const entry = join(import.meta.dir, "..", "src", "index.ts");
  const proc = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `import(${JSON.stringify(entry)}).then((m) => console.log(JSON.stringify(m.checkTypstBin())))`,
    ],
    { env, stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) {
    throw new Error(`child doctor probe failed: ${proc.stderr.toString()}`);
  }
  return JSON.parse(proc.stdout.toString());
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("zeroerp doctor Typst check (hermetic, no DB required)", () => {
  test("valid TYPST_BIN wins even when typst is NOT on PATH, and is named in the detail", () => {
    const root = scratch();
    const bin = fakeTypstIn(root); // ${root}/typst
    const pathDir = scratch(); // on PATH but holds no `typst`
    withEnv({ TYPST_BIN: bin, PATH: pathDir }, () => {
      const check = checkTypstBin();
      expect(check.ok).toBe(true); // non-fatal: degraded mode stays supported
      expect(check.detail).toBe(`available at ${bin}`);
    });
  });

  test("invalid TYPST_BIN is reported not-found (no silent fallback) with the runtime's actionable hint", () => {
    const root = scratch();
    const missing = join(root, "definitely-missing-typst");
    withEnv({ TYPST_BIN: missing, PATH: root }, () => {
      const check = checkTypstBin();
      expect(check.ok).toBe(true);
      // Names the invalid override (no fallback to PATH/homedir) and carries the
      // single-sourced install hint + current 503 degraded-mode wording.
      expect(check.detail).toContain(missing);
      expect(check.detail).toContain("TYPST_BIN");
      expect(check.detail).toContain("PDF_RENDERER_UNAVAILABLE");
      expect(check.detail).not.toContain("available at");
    });
  });

  test("~/.local/bin/typst fallback when TYPST_BIN is unset (honors startup $HOME)", () => {
    const home = join(scratch(), "home");
    const localBin = fakeTypstIn(join(home, ".local", "bin"));
    const check = checkTypstBinWithStartupEnv({
      HOME: home,
      PATH: scratch(), // no `typst` here: the homedir branch must win
      TYPST_BIN: "",
    });
    expect(check.ok).toBe(true);
    expect(check.detail).toBe(`available at ${localBin}`);
  });

  test("PATH fallback reports the bare name the renderer would spawn", () => {
    const home = join(scratch(), "home"); // no .local/bin/typst here
    mkdirSync(home, { recursive: true });
    const pathDir = scratch();
    fakeTypstIn(pathDir); // ${pathDir}/typst
    const check = checkTypstBinWithStartupEnv({ HOME: home, PATH: pathDir, TYPST_BIN: "" });
    expect(check.ok).toBe(true);
    expect(check.detail).toBe("available at typst");
  });
});
