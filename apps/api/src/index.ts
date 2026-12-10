import { createBlobStoreFromEnv, createZeroErpDb, type PgBoss, type ZeroErpDb } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { apiLogger, createApiApp, loadApiConfigFromEnv } from "./app.ts";

interface ApiHotState {
  zdb: ZeroErpDb;
  boss: PgBoss;
  server: Bun.Server<undefined>;
  stopListener: (() => Promise<void>) | undefined;
}

const hotGlobal = globalThis as typeof globalThis & { __zeroerpApiState?: ApiHotState };

const port = Number(process.env.ZEROERP_PORT ?? "3000");
const appUrl = process.env.DATABASE_URL;
if (!appUrl) {
  throw new Error("DATABASE_URL is required to start apps/api");
}

const existing = hotGlobal.__zeroerpApiState;

let zdb: ZeroErpDb;
let boss: PgBoss;

if (existing) {
  zdb = existing.zdb;
  boss = existing.boss;
  const prevStop = existing.stopListener;
  existing.stopListener = undefined;
  await prevStop?.();
} else {
  zdb = createZeroErpDb({
    appUrl,
    ...(process.env.DATABASE_MCP_URL ? { mcpUrl: process.env.DATABASE_MCP_URL } : {}),
    ...(process.env.DATABASE_WORKER_URL ? { workerUrl: process.env.DATABASE_WORKER_URL } : {}),
  });

  // apps/api runs pg-boss in enqueue-only mode (`noSupervisor: true`) so worker.ts owns job execution.
  boss = zdb.createBoss({ noSupervisor: true });
  await boss.start();
}

const blobStore = createBlobStoreFromEnv();
const runtime = createZeroErpRuntime({
  db: zdb,
  blobStore,
  modules: [thaiLocalizationPack],
  boss,
});

// Subscribe to PostgreSQL LISTEN/NOTIFY for multi-replica org module cache invalidation.
const stopListener = await runtime.moduleRegistry.startInvalidationListener(zdb.appPool);

const { app } = createApiApp({
  runtime,
  config: loadApiConfigFromEnv(),
  boss,
});

if (existing) {
  existing.stopListener = stopListener;
  existing.server.reload({ fetch: app.fetch });
  apiLogger.info({ port: existing.server.port }, "ZeroERP API server hot-reloaded");
} else {
  const server = Bun.serve({
    port,
    fetch: app.fetch,
  });

  const state: ApiHotState = { zdb, boss, server, stopListener };
  hotGlobal.__zeroerpApiState = state;

  apiLogger.info({ port: server.port }, "ZeroERP API server started");

  const shutdown = async () => {
    apiLogger.info("Shutting down ZeroERP API server...");
    state.server.stop();
    await state.stopListener?.();
    await state.boss.stop();
    await state.zdb.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
