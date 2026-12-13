#!/usr/bin/env bun

function run(cmd: string[], label: string): void {
  const proc = Bun.spawnSync(cmd, {
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  });
  if (proc.exitCode !== 0) {
    console.error(`\n[check-codegen-drift] Failed at: ${label}`);
    if (label === "db:migrate") {
      console.error("Hint: ensure PostgreSQL is running (e.g. `docker compose up -d postgres`).");
    }
    process.exit(proc.exitCode ?? 1);
  }
}

run(["bun", "run", "db:migrate"], "db:migrate");
run(["bun", "run", "db:codegen"], "db:codegen");
run(
  ["git", "diff", "--exit-code", "packages/db/src/generated/db.d.ts"],
  "Kysely types drift (packages/db/src/generated/db.d.ts)",
);
run(["bun", "run", "openapi:generate"], "openapi:generate");
run(
  ["git", "diff", "--exit-code", "apps/app/src/lib/api/schema.d.ts"],
  "OpenAPI schema drift (apps/app/src/lib/api/schema.d.ts)",
);
