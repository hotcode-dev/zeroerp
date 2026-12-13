#!/usr/bin/env bun
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { E2ESessionMetadata } from "../apps/app/e2e/helpers/seed-e2e.ts";

const BLOCKING_RULES = new Set([
  "LAYOUT_OVERFLOW",
  "COLUMN_OVERFLOW",
  "TEXT_OCCLUSION",
  "CLIPPED_OVERFLOW",
  "BROKEN_IMAGE",
]);

async function waitForHealth(baseUrl: string, timeoutMs = 45_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await Bun.sleep(400);
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/v1/health`);
}

function hasPlaywrightDiffArtifacts(dir: string): boolean {
  if (!existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = resolve(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "zerovisual") stack.push(full);
      } else if (/-diff\.png$/i.test(entry.name)) {
        return true;
      }
    }
  }
  return false;
}

async function runZeroVisualDesignQa(url: string, outDir: string) {
  mkdirSync(outDir, { recursive: true });
  const proc = Bun.spawn(
    [
      "bun",
      "x",
      "zerovisual",
      "design-qa",
      "--url",
      url,
      "--provider",
      "gemini",
      "--output",
      outDir,
      "--json",
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const readyJsonPath = resolve(outDir, "design-qa-ready.json");
  let report: Record<string, unknown> | null = null;
  if (existsSync(readyJsonPath)) {
    report = JSON.parse(readFileSync(readyJsonPath, "utf8")) as Record<string, unknown>;
  } else {
    try {
      report = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      report = null;
    }
  }
  return { url, exitCode, report, stderr: stderr.trim() };
}

async function main() {
  const port = Number(process.env.E2E_PORT ?? "4177");
  const baseUrl = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;
  const sessionPath = resolve(process.cwd(), "test-results/e2e-session.json");

  let spawnedServer: Bun.Subprocess | null = null;
  const alreadyUp = await fetch(`${baseUrl}/api/v1/health`)
    .then((r) => r.ok)
    .catch(() => false);

  if (!alreadyUp) {
    spawnedServer = Bun.spawn(["bun", "apps/app/e2e/helpers/seed-e2e.ts"], {
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        E2E_PORT: String(port),
        E2E_BASE_URL: baseUrl,
      },
    });
    await waitForHealth(baseUrl);
  }

  try {
    const session: E2ESessionMetadata | null = existsSync(sessionPath)
      ? (JSON.parse(readFileSync(sessionPath, "utf8")) as E2ESessionMetadata)
      : null;

    const targetUrls = session
      ? [`${session.baseUrl}/login?orgSlug=${session.orgSlug}`]
      : [`${baseUrl}/login`];

    const results: Array<{
      url: string;
      exitCode: number;
      blockingViolations: Array<Record<string, unknown>>;
      totalViolations: number;
    }> = [];

    for (let i = 0; i < targetUrls.length; i += 1) {
      const url = targetUrls[i]!;
      const outDir = resolve(process.cwd(), `test-results/zerovisual/route-${i}`);
      const res = await runZeroVisualDesignQa(url, outDir);

      const viewports = Array.isArray(res.report?.viewports)
        ? (res.report.viewports as Array<Record<string, unknown>>)
        : [];
      const allViolations: Array<Record<string, unknown>> = [];
      for (const vp of viewports) {
        if (Array.isArray(vp.heuristicViolations)) {
          allViolations.push(...(vp.heuristicViolations as Array<Record<string, unknown>>));
        }
      }
      if (Array.isArray(res.report?.heuristicViolations)) {
        allViolations.push(...(res.report.heuristicViolations as Array<Record<string, unknown>>));
      }

      const blocking = allViolations.filter((v) =>
        BLOCKING_RULES.has(String(v.rule ?? v.code ?? "")),
      );
      results.push({
        url,
        exitCode: res.exitCode,
        blockingViolations: blocking,
        totalViolations: allViolations.length,
      });
    }

    // Run zerovisual regression if Playwright produced any visual diff PNGs
    const testResultsDir = resolve(process.cwd(), "test-results");
    let regressionRan = false;
    if (hasPlaywrightDiffArtifacts(testResultsDir)) {
      regressionRan = true;
      const regProc = Bun.spawn(
        [
          "bun",
          "x",
          "zerovisual",
          "regression",
          "--input",
          testResultsDir,
          "--output",
          testResultsDir,
          "--json",
        ],
        { stdout: "inherit", stderr: "inherit" },
      );
      await regProc.exited;
    }

    const summary = {
      ok: results.every((r) => r.exitCode === 0 && r.blockingViolations.length === 0),
      regressionRan,
      results,
    };
    writeFileSync(
      resolve(testResultsDir, "zerovisual-summary.json"),
      JSON.stringify(summary, null, 2),
    );
    console.log(JSON.stringify(summary, null, 2));

    if (!summary.ok) {
      process.exitCode = 1;
    }
  } finally {
    if (spawnedServer) {
      spawnedServer.kill("SIGTERM");
    }
  }
}

main().catch((err) => {
  console.error("[qa:visual] Failed:", err);
  process.exit(1);
});
