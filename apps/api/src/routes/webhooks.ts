import { OpenAPIHono } from "@hono/zod-openapi";
import {
  decodeTelegramCallback,
  isInlineApproveAllowed,
  LineChannelAdapter,
  type TelegramCallbackPayload,
  TelegramChannelAdapter,
  verifyPairingToken,
} from "@zeroerp/channels";
import { newUuidV7 } from "@zeroerp/contracts";
import { type PgBoss, runInOrgTx, toPgBossDb } from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import { ConnectorSyncError, DraftConflictError, type ZeroErpRuntime } from "@zeroerp/runtime";
import type { ApiEnv } from "../middleware/auth.ts";

export interface WebhookRoutesConfig {
  telegramBotToken: string;
  telegramWebhookSecret: string;
  lineChannelSecret?: string;
  lineChannelAccessToken?: string;
  pairingSecret: string;
}

/**
 * Shared chat inline approve/reject decision for both Telegram callback and LINE postback
 * channels (Ponytail Rung 2): identical guard + error semantics per channel.
 *
 * Returns `{ status, body }` so each channel renders its own response style — Telegram returns
 * the single decision as the HTTP response; LINE collects per-event bodies in its batch `results`
 * array and keeps processing remaining events (a thrown DraftConflictError previously aborted the
 * whole batch, and LINE retries non-2xx webhooks, compounding the drop).
 */
async function runInlineChatDecision(
  runtime: ZeroErpRuntime,
  db: ZeroErpRuntime["db"]["db"],
  input: {
    auth: { orgId: string; entityId: string; userId: string };
    decoded: TelegramCallbackPayload;
    idempotencyKey: string;
    traceId: string;
  },
): Promise<{ status: 200 | 404 | 409 | 422; body: Record<string, unknown> }> {
  const { auth, decoded, idempotencyKey, traceId } = input;

  if (decoded.action === "reject") {
    await runtime.drafts.rejectDraft(db, {
      orgId: auth.orgId,
      entityId: auth.entityId,
      draftId: decoded.draftId,
    });
    return { status: 200, body: { ok: true, action: "rejected", draftId: decoded.draftId } };
  }

  // Guard: chat inline approve only allowed for routine drafts
  const draft = await runtime.drafts.getDraft(db, auth.orgId, auth.entityId, decoded.draftId);
  if (!draft) {
    return { status: 404, body: { ok: false, reason: "DRAFT_NOT_FOUND" } };
  }
  if (!isInlineApproveAllowed(draft)) {
    return { status: 422, body: { ok: false, reason: "HIGH_RISK_INLINE_APPROVE_FORBIDDEN" } };
  }

  try {
    const posted = await runtime.orchestrator.approveAndPostDraft({
      orgId: auth.orgId,
      entityId: auth.entityId,
      draftId: decoded.draftId,
      expectedVersion: decoded.expectedVersion,
      contentSha256OrPrefix: decoded.contentSha256Prefix,
      actor: { type: "human", userId: auth.userId, authSurface: "chat_paired" },
      correlationId: traceId,
      idempotencyKey,
    });
    return { status: 200, body: { ok: true, action: "approved", posted } };
  } catch (err) {
    if (err instanceof DraftConflictError) {
      return { status: 409, body: { ok: false, conflict: err.conflict } };
    }
    if (err instanceof LedgerDomainError) {
      return { status: 422, body: { ok: false, error: err.structured } };
    }
    throw err;
  }
}

export function createWebhookRoutes(
  runtime: ZeroErpRuntime | null,
  config: WebhookRoutesConfig,
  boss?: PgBoss,
) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  const telegram = new TelegramChannelAdapter({
    botToken: config.telegramBotToken,
    webhookSecret: config.telegramWebhookSecret,
  });
  const line = new LineChannelAdapter({
    channelSecret: config.lineChannelSecret ?? "",
    channelAccessToken: config.lineChannelAccessToken ?? "",
  });

  app.post("/telegram", async (c) => {
    const rawBuf = await c.req.arrayBuffer();
    const ok = await telegram.verifyWebhook(c.req.raw, rawBuf);
    if (!ok) {
      return c.json(
        { code: "INVALID_WEBHOOK_SIGNATURE", message: "Unauthorized webhook token." },
        401,
      );
    }

    const update = JSON.parse(new TextDecoder().decode(rawBuf)) as {
      update_id?: number;
      callback_query?: {
        id: string;
        from?: { id: number };
        data?: string;
      };
      message?: {
        message_id: number;
        chat?: { id: number };
        from?: { id: number };
        text?: string;
        photo?: Array<{ file_id: string }>;
        document?: { file_id: string; mime_type?: string; file_name?: string };
      };
    };

    // 1. Synchronous ~20ms approval / rejection callback handling
    if (update.callback_query?.data && update.callback_query.from) {
      const extUserId = String(update.callback_query.from.id);
      const auth = await telegram.authorizeCallback(extUserId, runtime.chatBindingRbac);
      if (!auth.ok) {
        return c.json({ ok: false, reason: auth.reason }, 403);
      }

      const decoded = decodeTelegramCallback(update.callback_query.data);
      if (!decoded) {
        return c.json({ ok: false, reason: "INVALID_CALLBACK_DATA" }, 400);
      }

      const decision = await runInlineChatDecision(runtime, db, {
        auth,
        decoded,
        idempotencyKey: `tg-cb:${update.callback_query.id}`,
        traceId: c.get("traceId"),
      });
      return c.json(decision.body, decision.status);
    }

    // 2. `/pair <token>` command binding
    const text = update.message?.text?.trim();
    if (text?.startsWith("/pair ") && update.message?.from) {
      const token = text.slice(6).trim();
      const claims = verifyPairingToken(config.pairingSecret, token);
      if (!claims) {
        return c.json({ ok: false, reason: "INVALID_PAIRING_TOKEN" }, 400);
      }
      const extUserId = String(update.message.from.id);
      const extChatId = update.message.chat ? String(update.message.chat.id) : null;
      await runInOrgTx(db, claims.orgId, async (tx) => {
        await tx
          .insertInto("sys.chat_bindings")
          .values({
            id: newUuidV7(),
            org_id: claims.orgId,
            entity_id: claims.entityId,
            user_id: claims.userId,
            channel: "telegram",
            external_user_id: extUserId,
            external_chat_id: extChatId,
          })
          .onConflict((oc) =>
            oc.columns(["channel", "external_user_id"]).doUpdateSet({
              entity_id: claims.entityId,
              user_id: claims.userId,
              external_chat_id: extChatId,
              revoked_at: null,
              paired_at: new Date().toISOString(),
            }),
          )
          .execute();
      });
      return c.json({ ok: true, action: "paired", entityId: claims.entityId });
    }

    // 3. Receipt photo / document intake (<200ms ack via ops.external_events dedupe + pg-boss enqueue)
    if (update.message?.from && (update.message.photo || update.message.document)) {
      const sender = await runtime.chatBindingRbac.resolveSender(
        "telegram",
        String(update.message.from.id),
      );
      if (!sender) {
        return c.json({ ok: true, ignored: "UNPAIRED_SENDER" });
      }
      const fileId =
        update.message.document?.file_id ??
        update.message.photo?.[update.message.photo.length - 1]?.file_id;
      const extEventId = String(update.update_id ?? update.message.message_id);

      const deduped = await runInOrgTx(db, sender.orgId, async (tx) => {
        const rec = await runtime.externalEvents.recordEvent(tx, {
          orgId: sender.orgId,
          entityId: sender.entityId,
          provider: "telegram",
          externalEventId: extEventId,
          rawPayload: update as unknown as Record<string, unknown>,
        });
        if (rec.inserted && boss && fileId) {
          await boss.send(
            "ocr.extract",
            {
              orgId: sender.orgId,
              entityId: sender.entityId,
              sourceChannel: "telegram",
              externalMessageId: extEventId,
              externalChatId: update.message?.chat ? String(update.message.chat.id) : undefined,
              telegramFileId: fileId,
              mimeType: update.message?.document?.mime_type ?? "image/jpeg",
              filename: update.message?.document?.file_name ?? `tg-${extEventId}.jpg`,
              traceId: c.get("traceId"),
            },
            { db: toPgBossDb(tx) },
          );
        }
        return rec;
      });

      return c.json({ ok: true, queued: deduped.inserted });
    }

    return c.json({ ok: true, ignored: true });
  });

  // Milestone 1B.2: LINE Messaging webhook (raw-body HMAC-SHA256 + timingSafeEqual, <200ms ack)
  app.post("/line", async (c) => {
    const rawBuf = await c.req.arrayBuffer();
    const ok = await line.verifyWebhook(c.req.raw, rawBuf);
    if (!ok) {
      return c.json({ code: "INVALID_LINE_SIGNATURE", message: "Invalid X-Line-Signature." }, 401);
    }

    const body = JSON.parse(new TextDecoder().decode(rawBuf)) as {
      events?: Array<{
        type: string;
        replyToken?: string;
        webhookEventId?: string;
        source?: { userId?: string; groupId?: string };
        message?: { id: string; type: string; text?: string };
        postback?: { data: string };
      }>;
    };

    const results: Array<Record<string, unknown>> = [];
    for (const ev of body.events ?? []) {
      const extUserId = ev.source?.userId;
      if (!extUserId) continue;

      if (
        ev.type === "message" &&
        ev.message?.type === "text" &&
        ev.message.text?.startsWith("/pair ")
      ) {
        const claims = verifyPairingToken(config.pairingSecret, ev.message.text.slice(6).trim());
        if (!claims) {
          results.push({ ok: false, reason: "INVALID_PAIRING_TOKEN" });
          continue;
        }
        await runInOrgTx(db, claims.orgId, async (tx) => {
          await tx
            .insertInto("sys.chat_bindings")
            .values({
              id: newUuidV7(),
              org_id: claims.orgId,
              entity_id: claims.entityId,
              user_id: claims.userId,
              channel: "line",
              external_user_id: extUserId,
              external_chat_id: ev.source?.groupId ?? extUserId,
            })
            .onConflict((oc) =>
              oc.columns(["channel", "external_user_id"]).doUpdateSet({
                entity_id: claims.entityId,
                user_id: claims.userId,
                external_chat_id: ev.source?.groupId ?? extUserId,
                revoked_at: null,
                paired_at: new Date().toISOString(),
              }),
            )
            .execute();
        });
        results.push({ ok: true, action: "paired", entityId: claims.entityId });
        continue;
      }

      if (ev.type === "postback" && ev.postback?.data) {
        const auth = await line.authorizePostback(extUserId, runtime.chatBindingRbac);
        if (!auth.ok) {
          results.push({ ok: false, reason: auth.reason });
          continue;
        }
        const decoded = decodeTelegramCallback(ev.postback.data);
        if (!decoded) {
          results.push({ ok: false, reason: "INVALID_POSTBACK_DATA" });
          continue;
        }
        const decision = await runInlineChatDecision(runtime, db, {
          auth,
          decoded,
          idempotencyKey: `line-pb:${ev.webhookEventId ?? decoded.draftId}`,
          traceId: c.get("traceId"),
        });
        results.push(decision.body);
        continue;
      }

      if (ev.type === "message" && (ev.message?.type === "image" || ev.message?.type === "file")) {
        const sender = await runtime.chatBindingRbac.resolveSender("line", extUserId);
        if (!sender) continue;
        const extEventId = ev.webhookEventId ?? ev.message.id;
        await runInOrgTx(db, sender.orgId, async (tx) => {
          const rec = await runtime.externalEvents.recordEvent(tx, {
            orgId: sender.orgId,
            entityId: sender.entityId,
            provider: "line",
            externalEventId: extEventId,
            rawPayload: ev as unknown as Record<string, unknown>,
          });
          if (rec.inserted && boss && ev.message) {
            await boss.send(
              "ocr.extract",
              {
                orgId: sender.orgId,
                entityId: sender.entityId,
                sourceChannel: "line",
                externalMessageId: extEventId,
                externalChatId: ev.source?.groupId ?? extUserId,
                lineMessageId: ev.message.id,
                replyToken: ev.replyToken,
                replyTokenIssuedAtMs: Date.now(),
                mimeType: ev.message.type === "image" ? "image/jpeg" : "application/pdf",
                filename:
                  ev.message.type === "image"
                    ? `line-${ev.message.id}.jpg`
                    : `line-${ev.message.id}.pdf`,
                traceId: c.get("traceId"),
              },
              { db: toPgBossDb(tx) },
            );
          }
        });
        results.push({ ok: true, queued: true });
      }
    }

    return c.json({ ok: true, results });
  });

  app.post("/connectors/:connectorId/:connectionId", async (c) => {
    const connectorId = c.req.param("connectorId");
    const connectionId = c.req.param("connectionId");
    const rawBody = await c.req.arrayBuffer();
    try {
      const res = await runtime.connectorSync.handleWebhook({
        connectorId,
        connectionId,
        req: c.req.raw,
        rawBody,
      });
      return c.json({ ok: true, ...res }, 200);
    } catch (err) {
      if (err instanceof ConnectorSyncError) {
        const status = err.httpStatus === 401 ? 401 : err.httpStatus === 404 ? 404 : 422;
        return c.json({ code: err.code, message: err.message }, status);
      }
      throw err;
    }
  });

  return app;
}
