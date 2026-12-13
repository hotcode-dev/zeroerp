#!/usr/bin/env bun
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Glob } from "bun";

export interface WorkspacePackage {
  dir: string;
  pkgPath: string;
  name: string;
  version: string;
  pkg: Record<string, unknown>;
  workspaceDeps: string[];
}

export async function discoverPublishablePackages(rootDir: string): Promise<WorkspacePackage[]> {
  const glob = new Glob("{packages,apps}/*/package.json");
  const found: WorkspacePackage[] = [];

  for await (const relPath of glob.scan({ cwd: rootDir })) {
    const pkgPath = resolve(rootDir, relPath);
    const dir = resolve(pkgPath, "..");
    const pkg = (await Bun.file(pkgPath).json()) as Record<string, unknown>;
    if (pkg.private === true) continue;

    const deps = {
      ...((pkg.dependencies as Record<string, string> | undefined) ?? {}),
      ...((pkg.peerDependencies as Record<string, string> | undefined) ?? {}),
    };
    const workspaceDeps = Object.entries(deps)
      .filter(([, v]) => typeof v === "string" && v.startsWith("workspace:"))
      .map(([k]) => k);

    found.push({
      dir,
      pkgPath,
      name: String(pkg.name),
      version: String(pkg.version),
      pkg,
      workspaceDeps,
    });
  }

  return topoSort(found);
}

function topoSort(packages: WorkspacePackage[]): WorkspacePackage[] {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: WorkspacePackage[] = [];

  const visit = (pkg: WorkspacePackage) => {
    if (visited.has(pkg.name)) return;
    if (visiting.has(pkg.name)) {
      throw new Error(`Circular workspace dependency detected involving ${pkg.name}`);
    }
    visiting.add(pkg.name);
    for (const depName of pkg.workspaceDeps) {
      const dep = byName.get(depName);
      if (dep) visit(dep);
    }
    visiting.delete(pkg.name);
    visited.add(pkg.name);
    ordered.push(pkg);
  };

  for (const pkg of packages.sort((a, b) => a.name.localeCompare(b.name))) {
    visit(pkg);
  }
  return ordered;
}

async function copySourceDtsFiles(srcDir: string, distDir: string): Promise<void> {
  if (!existsSync(srcDir)) return;
  const glob = new Glob("**/*.d.ts");
  for await (const rel of glob.scan({ cwd: srcDir })) {
    const dest = join(distDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(srcDir, rel), dest);
  }
}

async function rewriteDtsExtensions(distDir: string): Promise<void> {
  const glob = new Glob("**/*.d.ts");
  for await (const rel of glob.scan({ cwd: distDir })) {
    const filePath = join(distDir, rel);
    const content = await Bun.file(filePath).text();
    const rewritten = content.replace(
      /(from\s+["']|import\(\s*["'])(\.\.?\/[^"']+?)\.ts(["'])/g,
      "$1$2.js$3",
    );
    if (rewritten !== content) {
      await Bun.write(filePath, rewritten);
    }
  }
}

export async function buildPackage(pkg: WorkspacePackage): Promise<void> {
  const distDir = join(pkg.dir, "dist");
  rmSync(distDir, { recursive: true, force: true });

  const tmpTsconfig = join(pkg.dir, ".tsconfig.build.tmp.json");
  const buildConfig = {
    extends: "./tsconfig.json",
    compilerOptions: {
      noEmit: false,
      rootDir: "./src",
      outDir: "./dist",
      declaration: true,
      declarationMap: true,
      sourceMap: true,
      rewriteRelativeImportExtensions: true,
    },
    include: ["src/**/*.ts"],
  };

  writeFileSync(tmpTsconfig, `${JSON.stringify(buildConfig, null, 2)}\n`);
  try {
    const proc = Bun.spawnSync(["bun", "x", "tsc", "-p", tmpTsconfig], {
      cwd: pkg.dir,
      stdout: "inherit",
      stderr: "inherit",
    });
    if (proc.exitCode !== 0) {
      throw new Error(`tsc build failed for ${pkg.name} (${pkg.dir})`);
    }
  } finally {
    rmSync(tmpTsconfig, { force: true });
  }

  await copySourceDtsFiles(join(pkg.dir, "src"), distDir);
  await rewriteDtsExtensions(distDir);

  const publishConfig = pkg.pkg.publishConfig as { bin?: Record<string, string> } | undefined;
  const bins = publishConfig?.bin ?? (pkg.pkg.bin as Record<string, string> | undefined);
  if (bins) {
    for (const relBin of Object.values(bins)) {
      const distBin = resolve(
        pkg.dir,
        relBin.replace(/^\.\/src\//, "./dist/").replace(/\.ts$/, ".js"),
      );
      if (existsSync(distBin)) {
        chmodSync(distBin, 0o755);
      }
    }
  }
}

export async function buildAllPackages(rootDir = process.cwd()): Promise<WorkspacePackage[]> {
  const packages = await discoverPublishablePackages(rootDir);
  console.log(`Building ${packages.length} publishable packages in topological order...`);
  for (const pkg of packages) {
    const start = performance.now();
    await buildPackage(pkg);
    const ms = Math.round(performance.now() - start);
    console.log(`  ✓ ${pkg.name}@${pkg.version} (${ms}ms)`);
  }
  return packages;
}

if (import.meta.main) {
  await buildAllPackages();
}
