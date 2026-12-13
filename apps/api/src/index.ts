import { BUILTIN_CONNECTORS } from "@zeroerp/connectors";
import { budgetsModule, payrollModule, peopleModule, reimbursementsModule } from "@zeroerp/core";
import { createBlobStoreFromEnv, createZeroErpDb, type PgBoss, type ZeroErpDb } from "@zeroerp/db";
import {
  createDocumentSignerFromEnv,
  createEInvoiceTransportFromEnv,
  PdfLibPdfA3Embedder,
} from "@zeroerp/einvoice";
import { globalLocalizationPack } from "@zeroerp/pack-global";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, TypstPdfRenderer } from "@zeroerp/runtime";
import { createApiApp, loadApiConfigFromEnv } from "./app.ts";
import { apiLogger } from "./logger.ts";
import { assertProductionSecurityConfig } from "./middleware/security.ts";
import { BotFxClient } from "./services/bot-fx-client.ts";

interface ApiHotState {
  zdb: ZeroErpDb;
  boss: PgBoss;
  server: Bun.Server<undefined>;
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
const botFxClient = new BotFxClient();
const runtime = createZeroErpRuntime({
  db: zdb,
  blobStore,
  packs: [thaiLocalizationPack, globalLocalizationPack],
  modules: [
    budgetsModule,
    peopleModule,
    reimbursementsModule,
    payrollModule,
    ...BUILTIN_CONNECTORS,
  ],
  boss,
  fxTransport: botFxClient,
  pdfRenderer: new TypstPdfRenderer(),
  pdfA3Embedder: new PdfLibPdfA3Embedder(),
  documentSigner: createDocumentSignerFromEnv(),
  eInvoiceTransport: createEInvoiceTransportFromEnv(),
});

const config = loadApiConfigFromEnv();
assertProductionSecurityConfig(config);

const { app } = createApiApp({
  runtime,
  config,
  boss,
});

if (existing) {
  existing.server.reload({
    fetch: (req, srv) => app.fetch(req, { remoteAddress: srv.requestIP(req)?.address }),
  });
  apiLogger.info({ port: existing.server.port }, "ZeroERP API server hot-reloaded");
} else {
  const server = Bun.serve({
    port,
    fetch: (req, srv) => app.fetch(req, { remoteAddress: srv.requestIP(req)?.address }),
  });

  const state: ApiHotState = { zdb, boss, server };
  hotGlobal.__zeroerpApiState = state;

  apiLogger.info({ port: server.port }, "ZeroERP API server started");

  const shutdown = async () => {
    apiLogger.info("Shutting down ZeroERP API server...");
    state.server.stop();
    await state.boss.stop();
    await state.zdb.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
