import { GeminiVisionProvider, MockDocumentExtractor, TieredDocumentExtractor } from "@zeroerp/ai";
import {
  LineChannelAdapter,
  TelegramChannelAdapter,
  startTelegramPolling,
} from "@zeroerp/channels";
import type { DocumentExtractorPort, StatutoryDocKind } from "@zeroerp/contracts/server";
import { createBlobStoreFromEnv, createZeroErpDb } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { TypstPdfRenderer, createZeroErpRuntime, zeroerpMetrics } from "@zeroerp/runtime";
import pino from "pino";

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

// 1. OCR Extraction Worker (bounded concurrency: teamSize = 2)
await boss.work<{
  orgId: string;
  entityId: string;
  blobKey?: string;
  sha256?: string;
  mimeType: string;
  filename?: string;
  sourceChannel: string;
  externalMessageId?: string;
  externalChatId?: string;
  traceId?: string;
}>("ocr.extract", { batchSize: 1 }, async (jobs) => {
  for (const job of jobs) {
    const d = job.data;
    let bytes = new Uint8Array();
    if (d.blobKey) {
      const stream = await blobStore.getStream(d.blobKey);
      if (stream) {
        bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      }
    }
    const sha256 = d.sha256 ?? new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

    const extracted = await extractor.extract({
      orgId: d.orgId,
      entityId: d.entityId,
      bytes,
      mimeType: d.mimeType,
      ...(d.filename ? { filename: d.filename } : {}),
      sha256,
    });

    zeroerpMetrics.ocrQrDecodeTotal.add(1, {
      channel: d.sourceChannel,
      has_warnings: String(extracted.warnings.length > 0),
    });

    const draft = await runtime.drafts.createDraft(zdb.workerDb ?? zdb.db, {
      orgId: d.orgId,
      entityId: d.entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        vendorName: extracted.vendorName,
        vendorTaxId: extracted.vendorTaxId,
        docDate: extracted.docDate,
        docNumber: extracted.docNumber,
        currency: extracted.currency,
        amount: extracted.amount,
        matchedOpenDocumentId: extracted.matchedOpenDocumentId,
        ...extracted.rawFields,
      },
      sourceActor: "system_worker",
      actorId: "worker:ocr",
      sourceChannel: d.sourceChannel,
      ...(d.externalMessageId ? { externalMessageId: d.externalMessageId } : {}),
      attachmentSha256: sha256,
      confidence: extracted.confidence,
      initialWarnings: extracted.warnings,
    });

    if (d.externalChatId && d.sourceChannel === "telegram") {
      await boss.send("channel.notify", {
        channel: "telegram",
        externalChatId: d.externalChatId,
        orgId: d.orgId,
        entityId: d.entityId,
        draftId: draft.id,
      });
    }
    logger.info(
      { draftId: draft.id, riskTier: draft.riskTier, traceId: d.traceId },
      "OCR draft staged",
    );
  }
});

// 2. Channel notification worker
await boss.work<{
  channel: "telegram" | "line";
  externalChatId: string;
  orgId: string;
  entityId: string;
  draftId: string;
}>("channel.notify", { batchSize: 1 }, async (jobs) => {
  for (const job of jobs) {
    const d = job.data;
    const draft = await runtime.drafts.getDraft(
      zdb.workerDb ?? zdb.db,
      d.orgId,
      d.entityId,
      d.draftId,
    );
    if (!draft) continue;
    if (d.channel === "telegram") {
      await telegram.sendDraftCard({
        externalChatId: d.externalChatId,
        draft,
        editUrl: `${publicOrigin}/drafts/${draft.id}`,
      });
    } else if (d.channel === "line") {
      await line.sendDraftCard({
        externalChatId: d.externalChatId,
        draft,
        editUrl: `${publicOrigin}/drafts/${draft.id}`,
      });
    }
  }
});

// 2b. Sandboxed Typst PDF render job (15s hard timeout)
await boss.work<{
  orgId: string;
  entityId: string;
  packId: string;
  docKind: StatutoryDocKind;
  data: Record<string, unknown>;
}>("pdf.render", { batchSize: 1 }, async (jobs) => {
  for (const job of jobs) {
    const d = job.data;
    const pack = runtime.moduleRegistry.getLocalizationPack(d.packId);
    if (!pack.resolveDocumentTemplate) continue;
    const spec = pack.resolveDocumentTemplate(d.docKind);
    const bytes = await pdfRenderer.render({
      templatePath: spec.templatePath,
      rootDir: spec.rootDir,
      fontDirs: spec.fontDirs,
      data: d.data,
    });
    const stored = await blobStore.put(d.orgId, d.entityId, bytes, "application/pdf");
    logger.info({ entityId: d.entityId, sha256: stored.sha256 }, "Rendered Typst statutory PDF");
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
let pollingHandle: { stop(): void } | null = null;
if (process.env.ZEROERP_TELEGRAM_MODE === "polling" && process.env.ZEROERP_TELEGRAM_BOT_TOKEN) {
  pollingHandle = startTelegramPolling(process.env.ZEROERP_TELEGRAM_BOT_TOKEN, (updateId) => {
    logger.info({ updateId }, "Received Telegram polling message");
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
