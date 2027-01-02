import type { LineChannelAdapter, TelegramChannelAdapter } from "@zeroerp/channels";
import type { CurrencyCode, DraftWarning, FiscalDate } from "@zeroerp/contracts";
import type {
  BlobStore,
  DocumentExtractorPort,
  PdfRendererPort,
  StatutoryDocKind,
} from "@zeroerp/contracts/server";
import { runInOrgTx, type ZeroErpDb } from "@zeroerp/db";
import { TypstBinUnavailableError, type ZeroErpRuntime, zeroerpMetrics } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import { loadTaxDocumentPdfPayload } from "./statutory-pdf.service.ts";

export interface OcrExtractJobData {
  orgId: string;
  entityId: string;
  blobKey?: string;
  sha256?: string;
  telegramFileId?: string;
  lineMessageId?: string;
  mimeType: string;
  filename?: string;
  sourceChannel: string;
  externalMessageId?: string;
  externalChatId?: string;
  replyToken?: string;
  replyTokenIssuedAtMs?: number;
  traceId?: string;
}

export interface ChannelNotifyJobData {
  channel: "telegram" | "line";
  externalChatId: string;
  orgId: string;
  entityId: string;
  draftId: string;
  replyToken?: string;
  replyTokenIssuedAtMs?: number;
}

export interface PdfRenderJobData {
  orgId: string;
  entityId: string;
  packId?: string;
  documentId?: string;
  taxDocumentId?: string;
  docKind?: StatutoryDocKind;
  data?: Record<string, unknown>;
}

export interface WorkerLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn?(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface WorkerHandlerDeps {
  zdb: ZeroErpDb;
  runtime: ZeroErpRuntime;
  blobStore: BlobStore;
  extractor: DocumentExtractorPort;
  telegram: TelegramChannelAdapter;
  line: LineChannelAdapter;
  pdfRenderer: PdfRendererPort;
  publicOrigin: string;
  enqueueChannelNotify: (data: ChannelNotifyJobData) => Promise<void>;
  logger?: WorkerLogger;
}

/**
 * Processes a single `ocr.extract` job:
 * 1. Resolves bytes from `BlobStore` (web upload), Telegram `getFile` (`telegramFileId`),
 *    or LINE Content API (`lineMessageId`), storing newly downloaded chat media into
 *    `BlobStore` + `ops.attachments` under `zeroerp_worker_ro_draft`.
 * 2. Runs the tiered `DocumentExtractorPort` and stages a draft in `sys.drafts`.
 * 3. Enqueues `channel.notify` for Telegram AND LINE (preserving LINE `replyToken` fast-path).
 */
export async function handleOcrExtractJob(deps: WorkerHandlerDeps, d: OcrExtractJobData) {
  const workerDb = deps.zdb.workerDb ?? deps.zdb.db;
  let bytes: Uint8Array | null = null;
  let mimeType = d.mimeType;
  let filename = d.filename;
  let sha256 = d.sha256;

  // Telegram and LINE channel media share one upload block — only the
  // uploadedByActor tag differs; single-source it (Ponytail Rung 2).
  const storeChannelAttachment = async (attachmentBytes: Uint8Array, actor: string) => {
    const stored = await runInOrgTx(workerDb, d.orgId, (tx) =>
      deps.runtime.attachments.upload(tx, {
        orgId: d.orgId,
        entityId: d.entityId,
        bytes: attachmentBytes,
        mimeType,
        ...(filename ? { originalFilename: filename } : {}),
        uploadedByActor: actor,
      }),
    );
    return stored.sha256;
  };

  if (d.blobKey) {
    const stream = await deps.blobStore.getStream(d.blobKey);
    if (stream) {
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    }
  } else if (d.sourceChannel === "telegram" && d.telegramFileId) {
    const downloaded = await deps.telegram.downloadFile(d.telegramFileId);
    bytes = downloaded.bytes;
    if (!filename) {
      filename = downloaded.filePath.split("/").pop() ?? `tg-${d.telegramFileId}.jpg`;
    }
    sha256 = await storeChannelAttachment(downloaded.bytes, "channel:telegram");
  } else if (d.sourceChannel === "line" && d.lineMessageId) {
    const downloaded = await deps.line.downloadMessageContent(d.lineMessageId);
    bytes = downloaded.bytes;
    if (downloaded.contentType) {
      mimeType = downloaded.contentType;
    }
    if (!filename) {
      filename =
        mimeType === "application/pdf"
          ? `line-${d.lineMessageId}.pdf`
          : `line-${d.lineMessageId}.jpg`;
    }
    sha256 = await storeChannelAttachment(downloaded.bytes, "channel:line");
  }

  const finalBytes = bytes ?? new Uint8Array();
  const finalSha256 = sha256 ?? new Bun.CryptoHasher("sha256").update(finalBytes).digest("hex");

  const extracted = await deps.extractor.extract({
    orgId: d.orgId,
    entityId: d.entityId,
    bytes: finalBytes,
    mimeType,
    ...(filename ? { filename } : {}),
    sha256: finalSha256,
  });

  zeroerpMetrics.ocrQrDecodeTotal.add(1, {
    channel: d.sourceChannel,
    has_warnings: String(extracted.warnings.length > 0),
  });

  // When OCR has high confidence (>= 0.85) and uniquely matches an open vendor bill,
  // stage a `core.payment` draft instead of `core.expense`.
  let moduleId = "core.expenses";
  let kind = "core.expense";
  let draftPayload: Record<string, unknown> = {
    vendorName: extracted.vendorName,
    vendorTaxId: extracted.vendorTaxId,
    docDate: extracted.docDate,
    docNumber: extracted.docNumber,
    currency: extracted.currency,
    amount: extracted.amount,
    matchedOpenDocumentId: extracted.matchedOpenDocumentId,
    ...extracted.rawFields,
  };
  const draftWarnings: DraftWarning[] = [...extracted.warnings];

  if (extracted.confidence >= 0.85 && extracted.amount && extracted.currency && extracted.docDate) {
    const candidates = await deps.runtime.openDocumentMatcher.findCandidateMatches({
      orgId: d.orgId,
      entityId: d.entityId,
      amount: extracted.amount,
      currency: extracted.currency as CurrencyCode,
      slipDate: extracted.docDate as FiscalDate,
    });
    const billCandidates = candidates.filter((c) => c.docType === "bill");
    if (billCandidates.length === 1) {
      const matched = billCandidates[0]!;
      const matchingBanks = await runInOrgTx(workerDb, d.orgId, (tx) =>
        tx
          .selectFrom("ops.bank_accounts")
          .select(["id", "gl_account_id"])
          .where("entity_id", "=", d.entityId)
          .where("currency", "=", extracted.currency!)
          .where("is_active", "=", true)
          .execute(),
      );

      const impliedWht = new Decimal(matched.impliedWhtTx ?? "0");
      const netCash = new Decimal(extracted.amount);
      const grossAmt = netCash.plus(impliedWht);

      const defaultCashAccountId =
        matchingBanks.length === 1 ? matchingBanks[0]!.gl_account_id : undefined;
      if (!defaultCashAccountId) {
        draftWarnings.push({
          code: "NEW_OR_CHANGED_BANK_ACCOUNT",
          field: "cashAccountId",
          message:
            matchingBanks.length === 0
              ? `No active ${extracted.currency} bank account found; select a bank account before approving.`
              : `Multiple active ${extracted.currency} bank accounts exist; select the bank account used for this payment.`,
        });
      }

      moduleId = "core.settlements";
      kind = "core.payment";
      draftPayload = {
        direction: "outbound",
        contactId: matched.contactId,
        paymentDate: extracted.docDate,
        docDate: extracted.docDate,
        currency: extracted.currency,
        grossAmountTx: grossAmt.toFixed(2),
        bankFeeTx: "0.00",
        whtDeductedTx: impliedWht.toFixed(2),
        netCashTx: netCash.toFixed(2),
        amount: netCash.toFixed(2),
        ...(defaultCashAccountId ? { cashAccountId: defaultCashAccountId } : {}),
        allocations: [
          {
            documentId: matched.documentId,
            allocatedDocCcy: grossAmt.toFixed(2),
          },
        ],
        matchedOpenDocumentId: matched.documentId,
        vendorName: extracted.vendorName,
        docNumber: matched.docNumber,
        ...extracted.rawFields,
      };
    }
  }

  const draft = await deps.runtime.drafts.createDraft(workerDb, {
    orgId: d.orgId,
    entityId: d.entityId,
    moduleId,
    kind,
    payload: draftPayload,
    sourceActor: "system_worker",
    actorId: "worker:ocr",
    sourceChannel: d.sourceChannel,
    ...(d.externalMessageId ? { externalMessageId: d.externalMessageId } : {}),
    attachmentSha256: finalSha256,
    confidence: extracted.confidence,
    initialWarnings: draftWarnings,
  });

  if (d.externalChatId && (d.sourceChannel === "telegram" || d.sourceChannel === "line")) {
    await deps.enqueueChannelNotify({
      channel: d.sourceChannel,
      externalChatId: d.externalChatId,
      orgId: d.orgId,
      entityId: d.entityId,
      draftId: draft.id,
      ...(d.replyToken ? { replyToken: d.replyToken } : {}),
      ...(d.replyTokenIssuedAtMs !== undefined
        ? { replyTokenIssuedAtMs: d.replyTokenIssuedAtMs }
        : {}),
    });
  }

  deps.logger?.info(
    { draftId: draft.id, riskTier: draft.riskTier, channel: d.sourceChannel, traceId: d.traceId },
    "OCR draft staged",
  );
  return { draft, sha256: finalSha256 };
}

/**
 * Processes a batch of `channel.notify` jobs.
 * Telegram notifications are sent individually; LINE notifications for the same chat are
 * coalesced into a single Flex Carousel (<= 10 bubbles) using the freshest valid `<55s`
 * `replyToken` when available to conserve LINE free-tier monthly push quota.
 */
export async function handleChannelNotifyBatch(
  deps: WorkerHandlerDeps,
  items: readonly ChannelNotifyJobData[],
) {
  const workerDb = deps.zdb.workerDb ?? deps.zdb.db;
  const lineGroups = new Map<
    string,
    {
      items: Array<{
        draft: NonNullable<Awaited<ReturnType<ZeroErpRuntime["drafts"]["getDraft"]>>>;
        editUrl: string;
      }>;
      replyToken?: string;
      replyTokenIssuedAtMs?: number;
    }
  >();

  for (const d of items) {
    const draft = await deps.runtime.drafts.getDraft(workerDb, d.orgId, d.entityId, d.draftId);
    if (!draft) continue;
    const editUrl = `${deps.publicOrigin}/drafts/${draft.id}`;

    if (d.channel === "telegram") {
      await deps.telegram.sendDraftCard({
        externalChatId: d.externalChatId,
        draft,
        editUrl,
      });
    } else if (d.channel === "line") {
      let group = lineGroups.get(d.externalChatId);
      if (!group) {
        group = { items: [] };
        lineGroups.set(d.externalChatId, group);
      }
      group.items.push({ draft, editUrl });
      if (
        d.replyToken &&
        d.replyTokenIssuedAtMs !== undefined &&
        (group.replyTokenIssuedAtMs === undefined ||
          d.replyTokenIssuedAtMs > group.replyTokenIssuedAtMs)
      ) {
        group.replyToken = d.replyToken;
        group.replyTokenIssuedAtMs = d.replyTokenIssuedAtMs;
      }
    }
  }

  for (const [externalChatId, group] of lineGroups) {
    await deps.line.sendDraftCardsBatch({
      externalChatId,
      items: group.items,
      ...(group.replyToken ? { replyToken: group.replyToken } : {}),
      ...(group.replyTokenIssuedAtMs !== undefined
        ? { replyTokenIssuedAtMs: group.replyTokenIssuedAtMs }
        : {}),
    });
  }
}

/**
 * Processes a single `pdf.render` job using `TypstPdfRenderer` (`--ignore-system-fonts`,
 * 15s timeout), stores the rendered PDF in `BlobStore`, and updates
 * `ops.tax_documents.pdf_attachment_sha256` when `taxDocumentId` is present.
 */
export async function handlePdfRenderJob(
  deps: WorkerHandlerDeps,
  d: PdfRenderJobData,
): Promise<{ sha256: string; blobKey: string } | null> {
  const workerDb = deps.zdb.workerDb ?? deps.zdb.db;

  let templateSpec: ReturnType<
    NonNullable<ReturnType<ZeroErpRuntime["packRegistry"]["get"]>["resolveDocumentTemplate"]>
  > | null = null;
  let templateData: Record<string, unknown> | null = null;

  if (d.taxDocumentId) {
    const loaded = await loadTaxDocumentPdfPayload(
      workerDb,
      deps.runtime,
      d.orgId,
      d.entityId,
      d.taxDocumentId,
    );
    if (!loaded) return null;
    templateSpec = loaded.spec;
    templateData = loaded.data;
  } else if (d.packId && d.docKind && d.data) {
    const pack = deps.runtime.packRegistry.get(d.packId);
    if (!pack.resolveDocumentTemplate) return null;
    templateSpec = pack.resolveDocumentTemplate(d.docKind);
    templateData = d.data;
  } else {
    deps.logger?.error(
      { orgId: d.orgId, entityId: d.entityId, documentId: d.documentId },
      "Skipping malformed pdf.render job missing taxDocumentId or packId/docKind/data",
    );
    return null;
  }

  let bytes: Uint8Array;
  try {
    bytes = await deps.pdfRenderer.render({
      templatePath: templateSpec.templatePath,
      rootDir: templateSpec.rootDir,
      fontDirs: templateSpec.fontDirs,
      data: templateData,
    });
  } catch (err) {
    // Log the actionable unavailable-binary message instead of a silent ENOENT
    // in job logs, then preserve the existing failure semantics (rethrow).
    if (err instanceof TypstBinUnavailableError) {
      deps.logger?.error(
        {
          orgId: d.orgId,
          entityId: d.entityId,
          taxDocumentId: d.taxDocumentId ?? null,
          docKind: d.docKind ?? null,
        },
        err.message,
      );
    }
    throw err;
  }

  const stored = await deps.blobStore.put(d.orgId, d.entityId, bytes, "application/pdf");

  if (d.taxDocumentId) {
    await runInOrgTx(workerDb, d.orgId, (tx) =>
      tx
        .updateTable("ops.tax_documents")
        .set({ pdf_attachment_sha256: stored.sha256 })
        .where("entity_id", "=", d.entityId)
        .where("id", "=", d.taxDocumentId!)
        .execute(),
    );
  }

  deps.logger?.info(
    {
      entityId: d.entityId,
      taxDocumentId: d.taxDocumentId,
      sha256: stored.sha256,
    },
    "Rendered Typst statutory PDF",
  );
  return { sha256: stored.sha256, blobKey: stored.blobKey };
}
