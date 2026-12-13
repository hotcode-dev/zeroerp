#!/usr/bin/env bun
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildAllPackages,
  discoverPublishablePackages,
  type WorkspacePackage,
} from "./build-packages.ts";

interface PublishOptions {
  dryRun: boolean;
  skipBuild: boolean;
  tag: string | null;
  versionOverride: string | null;
}

function parseArgs(argv: string[]): PublishOptions {
  let dryRun = false;
  let skipBuild = false;
  let tag: string | null = null;
  let versionOverride: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--tag") {
      tag = argv[++i] ?? null;
    } else if (arg === "--version") {
      versionOverride = (argv[++i] ?? "").replace(/^v/, "") || null;
    }
  }

  return { dryRun, skipBuild, tag, versionOverride };
}

function resolveWorkspaceDeps(
  deps: Record<string, string> | undefined,
  versionByName: Map<string, string>,
): Record<string, string> | undefined {
  if (!deps) return undefined;
  const resolved: Record<string, string> = {};
  for (const [name, spec] of Object.entries(deps)) {
    if (spec.startsWith("workspace:")) {
      const targetVersion = versionByName.get(name);
      if (!targetVersion) {
        throw new Error(`Cannot resolve workspace dependency ${name} (${spec})`);
      }
      if (spec === "workspace:*" || spec === "workspace:^") {
        resolved[name] = `^${targetVersion}`;
      } else if (spec === "workspace:~") {
        resolved[name] = `~${targetVersion}`;
      } else {
        resolved[name] = spec.slice("workspace:".length);
      }
    } else {
      resolved[name] = spec;
    }
  }
  return resolved;
}

function verifyPublishedEntries(pkgDir: string, manifest: Record<string, unknown>): void {
  const pathsToCheck: string[] = [];
  if (typeof manifest.main === "string") pathsToCheck.push(manifest.main);
  if (typeof manifest.types === "string") pathsToCheck.push(manifest.types);

  const bin = manifest.bin as Record<string, string> | undefined;
  if (bin) {
    for (const target of Object.values(bin)) {
      pathsToCheck.push(target);
    }
  }

  const exportsField = manifest.exports as
    | Record<string, string | Record<string, string>>
    | undefined;
  if (exportsField) {
    for (const entry of Object.values(exportsField)) {
      if (typeof entry === "string") {
        pathsToCheck.push(entry);
      } else {
        for (const target of Object.values(entry)) {
          pathsToCheck.push(target);
        }
      }
    }
  }

  for (const rel of pathsToCheck) {
    const abs = resolve(pkgDir, rel);
    if (!existsSync(abs)) {
      throw new Error(`Published entrypoint missing: ${rel} (expected at ${abs})`);
    }
  }
}

function createPublishManifest(
  pkg: WorkspacePackage,
  versionByName: Map<string, string>,
  versionOverride: string | null,
): Record<string, unknown> {
  const manifest: Record<string, unknown> = structuredClone(pkg.pkg);
  const publishConfig = (manifest.publishConfig as Record<string, unknown> | undefined) ?? {};

  if (versionOverride) {
    manifest.version = versionOverride;
  }

  if (publishConfig.main) manifest.main = publishConfig.main;
  if (publishConfig.types) manifest.types = publishConfig.types;
  if (publishConfig.exports) manifest.exports = publishConfig.exports;
  if (publishConfig.bin) manifest.bin = publishConfig.bin;

  // Keep only registry/access fields in published publishConfig
  manifest.publishConfig = {
    access: publishConfig.access ?? "public",
    ...(publishConfig.registry ? { registry: publishConfig.registry } : {}),
  };

  if (manifest.dependencies) {
    manifest.dependencies = resolveWorkspaceDeps(
      manifest.dependencies as Record<string, string>,
      versionByName,
    );
  }
  if (manifest.peerDependencies) {
    manifest.peerDependencies = resolveWorkspaceDeps(
      manifest.peerDependencies as Record<string, string>,
      versionByName,
    );
  }
  if (manifest.optionalDependencies) {
    manifest.optionalDependencies = resolveWorkspaceDeps(
      manifest.optionalDependencies as Record<string, string>,
      versionByName,
    );
  }
  delete manifest.devDependencies;

  return manifest;
}

async function main(): Promise<void> {
  const rootDir = process.cwd();
  const opts = parseArgs(process.argv.slice(2));

  const packages = opts.skipBuild
    ? await discoverPublishablePackages(rootDir)
    : await buildAllPackages(rootDir);

  const versionByName = new Map(packages.map((p) => [p.name, opts.versionOverride ?? p.version]));

  const rootLicense = join(rootDir, "LICENSE");

  console.log(
    `\n${opts.dryRun ? "[DRY RUN] " : ""}Publishing ${packages.length} packages in topological order...`,
  );

  for (const pkg of packages) {
    const targetVersion = opts.versionOverride ?? pkg.version;
    const distTag = opts.tag ?? (targetVersion.includes("-") ? "next" : "latest");
    const originalRaw = readFileSync(pkg.pkgPath, "utf8");
    const pkgLicense = join(pkg.dir, "LICENSE");
    const copiedLicense = !existsSync(pkgLicense) && existsSync(rootLicense);

    try {
      const publishManifest = createPublishManifest(pkg, versionByName, opts.versionOverride);
      verifyPublishedEntries(pkg.dir, publishManifest);

      if (copiedLicense) {
        cpSync(rootLicense, pkgLicense);
      }
      writeFileSync(pkg.pkgPath, `${JSON.stringify(publishManifest, null, 2)}\n`);

      const cmd = opts.dryRun
        ? ["bun", "pm", "pack", "--dry-run"]
        : ["bun", "publish", "--access", "public", "--tag", distTag];

      console.log(`\n→ ${pkg.name}@${targetVersion} (tag: ${distTag})`);
      const proc = Bun.spawnSync(cmd, {
        cwd: pkg.dir,
        stdout: "inherit",
        stderr: "inherit",
        env: process.env,
      });

      if (proc.exitCode !== 0) {
        throw new Error(
          `${opts.dryRun ? "bun pm pack" : "bun publish"} failed for ${pkg.name}@${targetVersion}`,
        );
      }
    } finally {
      writeFileSync(pkg.pkgPath, originalRaw);
      if (copiedLicense) {
        rmSync(pkgLicense, { force: true });
      }
    }
  }

  console.log(`\n${opts.dryRun ? "[DRY RUN] " : ""}All ${packages.length} packages succeeded.`);
}

await main();
