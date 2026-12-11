import { GeminiVisionProvider, MockDocumentExtractor, TieredDocumentExtractor } from "@zeroerp/ai";
import {
  LineChannelAdapter,
  startTelegramPolling,
  TelegramChannelAdapter,
} from "@zeroerp/channels";
import type { DocumentExtractorPort } from "@zeroerp/contracts/server";
import { createBlobStoreFromEnv, createZeroErpDb } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, TypstPdfRenderer } from "@zeroerp/runtime";
import pino from "pino";
import {
  type ChannelNotifyJobData,
  handleChannelNotifyBatch,
  handleOcrExtractJob,
  handlePdfRenderJob,
  type OcrExtractJobData,
  type PdfRenderJobData,
  type WorkerHandlerDeps,
} from "./services/worker-handlers.ts";

const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  name: "zeroerp-worker",
});

const workerUrl = process.env.DATABASE_WORKER_URL ?? process.env.DATABASE_URL;
if (!workerUrl) {
  throw new Error("DATABASE_WORKER_URL (or DATABASE_URL) is required for worker.ts");
}

// Isolated worker connects strictly as least-privilege `zeroerp_worker_ro_draft` (zero ledger writes).
const zdb = createZeroErpDb({
  appUrl: workerUrl,
  workerUrl,
  maxConnections: 5,
});

const blobStore = createBlobStoreFromEnv();
const runtime = createZeroErpRuntime({
  db: zdb,
  blobStore,
  modules: [thaiLocalizationPack],
});

const stopListener = await runtime.moduleRegistry.startInvalidationListener(zdb.appPool);

function buildExtractor(): DocumentExtractorPort {
  if (process.env.ZEROERP_AI_MODE === "gemini" && process.env.GEMINI_API_KEY) {
    return new TieredDocumentExtractor({
      dedupe: runtime.attachmentDedupe,
      quota: runtime.usageQuota,
      ...(thaiLocalizationPack.paymentProofExtractor
        ? { paymentProofExtractor: thaiLocalizationPack.paymentProofExtractor }
        : {}),
      openDocMatcher: runtime.openDocumentMatcher,
      visionProvider: new GeminiVisionProvider(process.env.GEMINI_API_KEY),
      primaryModel: process.env.ZEROERP_AI_PRIMARY_MODEL ?? "gemini-2.5-flash",
      escalationModel: process.env.ZEROERP_AI_ESCALATION_MODEL ?? "gemini-2.5-pro",
    });
  }
  return new MockDocumentExtractor();
}

const extractor = buildExtractor();
const telegram = new TelegramChannelAdapter({
  botToken: process.env.ZEROERP_TELEGRAM_BOT_TOKEN ?? "",
  webhookSecret: process.env.ZEROERP_TELEGRAM_WEBHOOK_SECRET ?? "",
});
const line = new LineChannelAdapter({
  channelSecret: process.env.ZEROERP_LINE_CHANNEL_SECRET ?? "",
  channelAccessToken: process.env.ZEROERP_LINE_CHANNEL_ACCESS_TOKEN ?? "",
});
const pdfRenderer = new TypstPdfRenderer({ timeoutMs: 15_000 });
const publicOrigin = process.env.ZEROERP_PUBLIC_ORIGIN ?? "http://localhost:3000";

const boss = zdb.createBoss({ noSupervisor: false, useWorkerPool: true });
await boss.start();

const handlerDeps: WorkerHandlerDeps = {
  zdb,
  runtime,
  blobStore,
  extractor,
  telegram,
  line,
  pdfRenderer,
  publicOrigin,
  enqueueChannelNotify: async (data: ChannelNotifyJobData) => {
    await boss.send("channel.notify", data);
  },
  logger,
};

// 1. OCR Extraction Worker (bounded concurrency = 2 to protect 512 MB memory cap)
await boss.work<OcrExtractJobData>(
  "ocr.extract",
  { batchSize: 1, localConcurrency: 2 },
  async (jobs) => {
    for (const job of jobs) {
      await handleOcrExtractJob(handlerDeps, job.data);
    }
  },
);

// 2. Channel notification worker (batchSize = 10 to coalesce burst LINE Flex Carousels)
await boss.work<ChannelNotifyJobData>("channel.notify", { batchSize: 10 }, async (jobs) => {
  await handleChannelNotifyBatch(
    handlerDeps,
    jobs.map((j) => j.data),
  );
});

// 2b. Sandboxed Typst PDF render job (15s hard timeout)
await boss.work<PdfRenderJobData>("pdf.render", { batchSize: 1 }, async (jobs) => {
  for (const job of jobs) {
    await handlePdfRenderJob(handlerDeps, job.data);
  }
});

// 3. Integrity Watchdog job
await boss.work<{ orgId: string; entityId: string }>("integrity.watchdog", async (jobs) => {
  for (const job of jobs) {
    const report = await runtime.watchdog.verifyEntity(job.data.orgId, job.data.entityId);
    if (!report.ok) {
      logger.error({ report }, "Integrity Watchdog detected ledger/ops drift");
    } else {
      logger.info({ entityId: job.data.entityId }, "Integrity Watchdog passed");
    }
  }
});

// Optional local-dev Telegram long-polling when ZEROERP_TELEGRAM_MODE=polling
// Forwards updates to the API webhook endpoint so worker.ts stays strictly on zeroerp_worker_ro_draft.
let pollingHandle: { stop(): void } | null = null;
if (process.env.ZEROERP_TELEGRAM_MODE === "polling" && process.env.ZEROERP_TELEGRAM_BOT_TOKEN) {
  const internalApiOrigin = process.env.ZEROERP_API_INTERNAL_URL ?? publicOrigin;
  const webhookSecret = process.env.ZEROERP_TELEGRAM_WEBHOOK_SECRET ?? "";
  pollingHandle = startTelegramPolling(process.env.ZEROERP_TELEGRAM_BOT_TOKEN, async (update) => {
    const updateId = typeof update.update_id === "number" ? update.update_id : undefined;
    try {
      const res = await fetch(`${internalApiOrigin}/api/v1/webhooks/telegram`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(webhookSecret ? { "x-telegram-bot-api-secret-token": webhookSecret } : {}),
        },
        body: JSON.stringify(update),
      });
      if (!res.ok) {
        logger.error(
          { updateId, status: res.status },
          "Telegram polling forward to webhook failed",
        );
      } else {
        logger.info({ updateId }, "Forwarded Telegram polling update to webhook");
      }
    } catch (err) {
      logger.error(
        { updateId, err: err instanceof Error ? err.message : String(err) },
        "Telegram polling forward threw error",
      );
    }
  });
  logger.info("Telegram long-polling enabled in worker");
}

logger.info("ZeroERP worker started");

const shutdown = async () => {
  pollingHandle?.stop();
  await stopListener();
  await boss.stop();
  await zdb.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
