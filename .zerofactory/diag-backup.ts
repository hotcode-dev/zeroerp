// Diagnostic: reproduce the cli backup test and print WHY verified.ok is false.
// Run from the repo root so bun auto-loads .env.

import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runBackupCreate,
  runBackupVerify,
} from "/home/ntsd/.zerofactory/workspaces/hotcode-dev-zeroerp/worktrees/zf-hdz-3bcde576/hotcode-dev-zeroerp/apps/cli/src/index.ts";
import { seedDemoWorkspace } from "/home/ntsd/.zerofactory/workspaces/hotcode-dev-zeroerp/worktrees/zf-hdz-3bcde576/hotcode-dev-zeroerp/packages/db/src/seed.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
if (!migratorUrl) throw new Error("DATABASE_MIGRATOR_URL missing");

const demo = await seedDemoWorkspace(migratorUrl);
console.log("demo:", { orgId: demo.orgId, entityId: demo.entityId });

const dumpFile = join(tmpdir(), `diag-backup-${Date.now()}.dump`);
const t0 = Date.now();
const created = await runBackupCreate(dumpFile);
console.log("created:", {
  ok: created.ok,
  ms: Date.now() - t0,
  blobsCopiedTo: created.blobsCopiedTo,
});
console.log("blobs archive exists:", existsSync(`${dumpFile}.blobs`));
console.log(
  "blob dir env:",
  process.env.ZEROERP_BLOB_LOCAL_DIR,
  "exists:",
  existsSync(process.env.ZEROERP_BLOB_LOCAL_DIR ?? ""),
);

const t1 = Date.now();
const verified = await runBackupVerify({
  file: dumpFile,
  orgId: demo.orgId,
  entityId: demo.entityId,
});
console.log("verify ms:", Date.now() - t1);
console.log(
  "verified:",
  JSON.stringify(
    {
      ok: verified.ok,
      verifiedEntities: verified.verifiedEntities,
      rowCountParity: verified.rowCountParity,
      mismatches: verified.mismatches,
      watchdogFailures: verified.watchdogFailures,
      blobsVerified: verified.blobsVerified,
    },
    null,
    2,
  ),
);

const { rm } = await import("node:fs/promises");
await rm(dumpFile, { force: true });
await rm(`${dumpFile}.blobs`, { recursive: true, force: true });
