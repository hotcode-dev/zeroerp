import { createBlobStoreFromEnv, createZeroErpDb } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { apiLogger, createApiApp, loadApiConfigFromEnv } from "./app.ts";

const port = Number(process.env.ZEROERP_PORT ?? "3000");
const appUrl = process.env.DATABASE_URL;
if (!appUrl) {
  throw new Error("DATABASE_URL is required to start apps/api");
}

const zdb = createZeroErpDb({
  appUrl,
  ...(process.env.DATABASE_MCP_URL ? { mcpUrl: process.env.DATABASE_MCP_URL } : {}),
  ...(process.env.DATABASE_WORKER_URL ? { workerUrl: process.env.DATABASE_WORKER_URL } : {}),
});

// apps/api runs pg-boss in enqueue-only mode (`noSupervisor: true`) so worker.ts owns job execution.
const boss = zdb.createBoss({ noSupervisor: true });
await boss.start();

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

const server = Bun.serve({
  port,
  fetch: app.fetch,
});

apiLogger.info({ port: server.port }, "ZeroERP API server started");

const shutdown = async () => {
  apiLogger.info("Shutting down ZeroERP API server...");
  server.stop();
  await stopListener();
  await boss.stop();
  await zdb.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
