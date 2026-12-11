import type { DraftEnvelope, UUIDv7 } from "@zeroerp/contracts";
import type { ChannelAdapter, ChatBindingRbacPort } from "@zeroerp/contracts/server";
import {
  canChatSenderApprove,
  constantTimeEqual,
  encodeTelegramCallback,
  isInlineApproveAllowed,
  MAX_CHANNEL_MEDIA_BYTES,
} from "./telegram.ts";

export interface LineAdapterConfig {
  channelSecret: string;
  channelAccessToken: string;
  fetchFn?: typeof fetch;
}

/**
 * Verifies LINE webhook signature (`X-Line-Signature`) over exact raw request bytes
 * using WebCrypto HMAC-SHA256 + `crypto.timingSafeEqual`.
 */
export async function verifyLineSignature(
  channelSecret: string,
  rawBody: ArrayBuffer,
  signatureHeader: string | null,
): Promise<boolean> {
  if (!channelSecret || !signatureHeader) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(channelSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, rawBody);
  const expectedBase64 = Buffer.from(mac).toString("base64");
  return constantTimeEqual(expectedBase64, signatureHeader.trim());
}

/**
 * Builds a single LINE Flex bubble from structured DB fields (suppresses inline Approve on
 * `needs_attention` / `UNVERIFIED_QR_FALLBACK`).
 */
export function buildLineDraftFlexBubble(draft: DraftEnvelope, editUrl: string) {
  const p = draft.payload;
  const vendor = String(p.vendorName ?? p.contactName ?? p.contactId ?? "Unknown").slice(0, 100);
  const amount = `${String(p.currency ?? "THB")} ${String(p.amount ?? p.grandTotalTx ?? "0.00")}`;
  const docDate = String(p.docDate ?? p.issueDate ?? "-");
  const canInline = isInlineApproveAllowed(draft);

  const footerContents: Array<Record<string, unknown>> = [];
  if (canInline) {
    footerContents.push({
      type: "button",
      style: "primary",
      action: {
        type: "postback",
        label: "Approve",
        data: encodeTelegramCallback("approve", draft.id, draft.version, draft.contentSha256),
      },
    });
  }
  footerContents.push({
    type: "button",
    style: "secondary",
    action: {
      type: "postback",
      label: "Reject",
      data: encodeTelegramCallback("reject", draft.id, draft.version, draft.contentSha256),
    },
  });
  footerContents.push({
    type: "button",
    style: "link",
    action: {
      type: "uri",
      label: "Review / Edit",
      uri: editUrl,
    },
  });

  return {
    type: "bubble",
    header: {
      type: "box",
      layout: "vertical",
      contents: [
        {
          type: "text",
          text: draft.riskTier === "routine" ? "Routine Draft" : "Needs Attention",
          weight: "bold",
          size: "sm",
          color: draft.riskTier === "routine" ? "#15803d" : "#b45309",
        },
      ],
    },
    body: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      contents: [
        { type: "text", text: vendor, weight: "bold", size: "md", wrap: true },
        { type: "text", text: amount, size: "lg", weight: "bold" },
        {
          type: "text",
          text: `Date: ${docDate} · v${draft.version}`,
          size: "xs",
          color: "#64748b",
        },
        ...draft.warnings.map((w) => ({
          type: "text",
          text: `! ${w.code}: ${w.message.slice(0, 120)}`,
          size: "xs",
          color: "#b45309",
          wrap: true,
        })),
      ],
    },
    footer: {
      type: "box",
      layout: "horizontal",
      spacing: "sm",
      contents: footerContents,
    },
  };
}

/**
 * Coalesces multiple drafts into a single LINE Flex Carousel (max 10 bubbles per message)
 * to conserve free-tier LINE monthly push quota.
 */
export function buildCoalescedLineFlexMessage(
  items: ReadonlyArray<{ draft: DraftEnvelope; editUrl: string }>,
) {
  const bubbles = items.slice(0, 10).map((i) => buildLineDraftFlexBubble(i.draft, i.editUrl));
  return {
    type: "flex",
    altText: `ZeroERP: ${bubbles.length} pending draft(s) for approval`,
    contents:
      bubbles.length === 1
        ? bubbles[0]
        : {
            type: "carousel",
            contents: bubbles,
          },
  };
}

export class LineChannelAdapter implements ChannelAdapter {
  readonly channel = "line" as const;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: LineAdapterConfig) {
    this.fetchFn = config.fetchFn ?? globalThis.fetch;
  }

  async verifyWebhook(req: Request, rawBody: ArrayBuffer): Promise<boolean> {
    return verifyLineSignature(
      this.config.channelSecret,
      rawBody,
      req.headers.get("x-line-signature"),
    );
  }

  /**
   * Downloads media bytes (receipt photo / PDF) for a LINE message via LINE Content API,
   * enforcing the 15 MB attachment ceiling.
   */
  async downloadMessageContent(
    messageId: string,
    maxBytes = MAX_CHANNEL_MEDIA_BYTES,
  ): Promise<{ bytes: Uint8Array; contentType?: string }> {
    if (!this.config.channelAccessToken) {
      throw new Error("LINE_ACCESS_TOKEN_MISSING: cannot download LINE media.");
    }
    const res = await this.fetchFn(
      `https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}/content`,
      {
        headers: {
          authorization: `Bearer ${this.config.channelAccessToken}`,
        },
      },
    );
    if (!res.ok) {
      throw new Error(`LINE media download failed with HTTP ${res.status}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
      throw new Error(`LINE media byte size (${bytes.byteLength}) out of allowed range`);
    }
    const contentType = res.headers.get("content-type")?.split(";")[0]?.trim();
    return { bytes, ...(contentType ? { contentType } : {}) };
  }

  async sendDraftCardsBatch(input: {
    externalChatId: string;
    items: ReadonlyArray<{ draft: DraftEnvelope; editUrl: string }>;
    replyToken?: string;
    replyTokenIssuedAtMs?: number;
  }): Promise<void> {
    if (!this.config.channelAccessToken || input.items.length === 0) return;

    const canUseReply =
      Boolean(input.replyToken) &&
      input.replyTokenIssuedAtMs !== undefined &&
      Date.now() - input.replyTokenIssuedAtMs < 55_000;

    // LINE Flex Carousel holds at most 10 bubbles per message; chunk if larger.
    for (let i = 0; i < input.items.length; i += 10) {
      const chunk = input.items.slice(i, i + 10);
      const msg = buildCoalescedLineFlexMessage(chunk);
      const useReply = canUseReply && i === 0;
      const endpoint = useReply
        ? "https://api.line.me/v2/bot/message/reply"
        : "https://api.line.me/v2/bot/message/push";
      const body = useReply
        ? { replyToken: input.replyToken, messages: [msg] }
        : { to: input.externalChatId, messages: [msg] };

      const res = await this.fetchFn(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.channelAccessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`LINE message send failed with HTTP ${res.status}`);
      }
    }
  }

  async sendDraftCard(input: {
    externalChatId: string;
    draft: DraftEnvelope;
    editUrl: string;
    replyToken?: string;
    replyTokenIssuedAtMs?: number;
  }): Promise<void> {
    await this.sendDraftCardsBatch({
      externalChatId: input.externalChatId,
      items: [{ draft: input.draft, editUrl: input.editUrl }],
      ...(input.replyToken ? { replyToken: input.replyToken } : {}),
      ...(input.replyTokenIssuedAtMs !== undefined
        ? { replyTokenIssuedAtMs: input.replyTokenIssuedAtMs }
        : {}),
    });
  }

  async authorizePostback(
    externalUserId: string,
    rbac: ChatBindingRbacPort,
  ): Promise<
    | { ok: true; orgId: UUIDv7; entityId: UUIDv7; userId: UUIDv7 }
    | { ok: false; reason: "UNPAIRED" | "FORBIDDEN_ROLE" }
  > {
    const binding = await rbac.resolveSender("line", externalUserId);
    if (!binding) return { ok: false, reason: "UNPAIRED" };
    if (!canChatSenderApprove(binding.role, binding.allowAccountantApprove)) {
      return { ok: false, reason: "FORBIDDEN_ROLE" };
    }
    return {
      ok: true,
      orgId: binding.orgId,
      entityId: binding.entityId,
      userId: binding.userId,
    };
  }
}
