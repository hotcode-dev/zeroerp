import { createHmac, timingSafeEqual } from "node:crypto";
import type { DraftEnvelope, RbacRole, UUIDv7 } from "@zeroerp/contracts";
import type { ChannelAdapter, ChatBindingRbacPort } from "@zeroerp/contracts/server";
import { Api, Bot, InlineKeyboard } from "grammy";

export interface TelegramCallbackPayload {
  action: "approve" | "reject";
  draftId: UUIDv7;
  expectedVersion: number;
  contentSha256Prefix: string;
}

export interface PairingTokenClaims {
  orgId: UUIDv7;
  entityId: UUIDv7;
  userId: UUIDv7;
  exp: number;
}

/**
 * Constant-time UTF-8 string comparison preventing timing side-channels on webhook tokens/HMACs.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Issues a signed 5-minute HMAC-SHA256 pairing token (`<base64url-payload>.<hmac-hex-32>`).
 */
export function createPairingToken(
  secret: string,
  input: { orgId: UUIDv7; entityId: UUIDv7; userId: UUIDv7; ttlSec?: number; nowMs?: number },
): string {
  const exp = Math.floor((input.nowMs ?? Date.now()) / 1000) + (input.ttlSec ?? 300);
  const payload = Buffer.from(
    JSON.stringify({
      orgId: input.orgId,
      entityId: input.entityId,
      userId: input.userId,
      exp,
    }),
    "utf8",
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("hex").slice(0, 32);
  return `${payload}.${sig}`;
}

export function verifyPairingToken(
  secret: string,
  token: string,
  nowMs?: number,
): PairingTokenClaims | null {
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("hex").slice(0, 32);
  if (!constantTimeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as PairingTokenClaims;
    if (!parsed.orgId || !parsed.entityId || !parsed.userId || typeof parsed.exp !== "number") {
      return null;
    }
    if (Math.floor((nowMs ?? Date.now()) / 1000) > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Encodes Telegram `callback_data` into a compact ~40-byte string (strictly <= 64 bytes):
 *   `<a|r>:<base64url(16-byte-uuid)>:<ver>:<sha256-12hex>`
 */
export function encodeTelegramCallback(
  action: "approve" | "reject",
  draftId: UUIDv7,
  version: number,
  contentSha256: string,
): string {
  const hex = draftId.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) {
    throw new Error(`Invalid UUID for Telegram callback: ${draftId}`);
  }
  const b64 = Buffer.from(hex, "hex").toString("base64url");
  const code = action === "approve" ? "a" : "r";
  const prefix = contentSha256.slice(0, 12).toLowerCase();
  const encoded = `${code}:${b64}:${version}:${prefix}`;
  if (Buffer.byteLength(encoded, "utf8") > 64) {
    throw new Error(
      `Telegram callback_data exceeds 64 bytes (${Buffer.byteLength(encoded, "utf8")})`,
    );
  }
  return encoded;
}

export function decodeTelegramCallback(data: string): TelegramCallbackPayload | null {
  const parts = data.split(":");
  if (parts.length !== 4) return null;
  const [code, b64, verStr, prefix] = parts;
  if ((code !== "a" && code !== "r") || !b64 || !verStr || !prefix) return null;
  if (!/^[0-9a-f]{12}$/i.test(prefix)) return null;
  const ver = Number.parseInt(verStr, 10);
  if (!Number.isInteger(ver) || ver <= 0) return null;
  const raw = Buffer.from(b64, "base64url");
  if (raw.length !== 16) return null;
  const h = raw.toString("hex");
  const draftId = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  return {
    action: code === "a" ? "approve" : "reject",
    draftId,
    expectedVersion: ver,
    contentSha256Prefix: prefix.toLowerCase(),
  };
}

/**
 * Escapes HTML metacharacters so untrusted vendor/OCR strings cannot inject formatting or links.
 */
function sanitizePlain(val: unknown): string {
  return String(val ?? "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

/**
 * Checks whether a chat role may approve drafts (matches ZeroERP RBAC matrix).
 */
export function canChatSenderApprove(role: RbacRole, allowAccountantApprove: boolean): boolean {
  if (role === "owner" || role === "admin") return true;
  if (role === "accountant" && allowAccountantApprove) return true;
  return false;
}

/**
 * Determines whether inline Telegram Approve is permitted for a draft.
 * Strictly suppressed on `needs_attention` or `UNVERIFIED_QR_FALLBACK`.
 */
export function isInlineApproveAllowed(draft: DraftEnvelope): boolean {
  if (draft.riskTier !== "routine") return false;
  if (draft.warnings.some((w) => w.code === "UNVERIFIED_QR_FALLBACK")) return false;
  return draft.warnings.length === 0;
}

export function buildDraftTelegramKeyboard(draft: DraftEnvelope, editUrl: string): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (isInlineApproveAllowed(draft)) {
    kb.text(
      "Approve",
      encodeTelegramCallback("approve", draft.id, draft.version, draft.contentSha256),
    );
  }
  kb.text("Reject", encodeTelegramCallback("reject", draft.id, draft.version, draft.contentSha256));
  kb.row().url("Review / Edit", editUrl);
  return kb;
}

export function formatDraftCardText(draft: DraftEnvelope): string {
  const p = draft.payload;
  const vendor = sanitizePlain(
    p.vendorName ?? p.contactName ?? p.contactId ?? "Unknown counterparty",
  );
  const amount = sanitizePlain(p.amount ?? p.grandTotalTx ?? "0.00");
  const currency = sanitizePlain(p.currency ?? "THB");
  const date = sanitizePlain(p.docDate ?? p.issueDate ?? "");
  const header =
    draft.riskTier === "routine"
      ? `[Routine Draft] ${draft.kind}`
      : `[Needs Attention] ${draft.kind}`;
  const lines = [
    header,
    `Counterparty: ${vendor}`,
    `Amount: ${currency} ${amount}`,
    ...(date ? [`Date: ${date}`] : []),
    `Version: v${draft.version}`,
  ];
  if (draft.warnings.length > 0) {
    lines.push("Warnings:");
    for (const w of draft.warnings) {
      lines.push(`- ${w.code}: ${sanitizePlain(w.message)}`);
    }
  }
  return lines.join("\n");
}

export const MAX_CHANNEL_MEDIA_BYTES = 15 * 1024 * 1024;

export interface TelegramAdapterConfig {
  botToken: string;
  webhookSecret: string;
  fetchFn?: typeof fetch;
}

export class TelegramChannelAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;
  private readonly api: Api | null;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: TelegramAdapterConfig) {
    this.api = config.botToken ? new Api(config.botToken) : null;
    this.fetchFn = config.fetchFn ?? globalThis.fetch;
  }

  async verifyWebhook(req: Request, _rawBody: ArrayBuffer): Promise<boolean> {
    if (!this.config.webhookSecret) return false;
    const header = req.headers.get("x-telegram-bot-api-secret-token");
    if (!header) return false;
    return constantTimeEqual(header, this.config.webhookSecret);
  }

  async sendDraftCard(input: {
    externalChatId: string;
    draft: DraftEnvelope;
    editUrl: string;
  }): Promise<void> {
    if (!this.api) return;
    await this.api.sendMessage(input.externalChatId, formatDraftCardText(input.draft), {
      reply_markup: buildDraftTelegramKeyboard(input.draft, input.editUrl),
    });
  }

  /**
   * Resolves a Telegram `file_id` via Bot API `getFile` and downloads the binary content,
   * enforcing the 15 MB attachment ceiling.
   */
  async downloadFile(
    fileId: string,
    maxBytes = MAX_CHANNEL_MEDIA_BYTES,
  ): Promise<{ bytes: Uint8Array; filePath: string }> {
    if (!this.config.botToken) {
      throw new Error("TELEGRAM_BOT_TOKEN_MISSING: cannot download Telegram media.");
    }
    const metaRes = await this.fetchFn(
      `https://api.telegram.org/bot${this.config.botToken}/getFile?file_id=${encodeURIComponent(fileId)}`,
    );
    if (!metaRes.ok) {
      throw new Error(`Telegram getFile failed with HTTP ${metaRes.status}`);
    }
    const meta = (await metaRes.json()) as {
      ok?: boolean;
      result?: { file_path?: string; file_size?: number };
    };
    const filePath = meta.result?.file_path;
    if (!meta.ok || !filePath) {
      throw new Error("Telegram getFile returned no file_path");
    }
    if (typeof meta.result?.file_size === "number" && meta.result.file_size > maxBytes) {
      throw new Error(`Telegram file exceeds ${maxBytes} bytes limit`);
    }

    const fileRes = await this.fetchFn(
      `https://api.telegram.org/file/bot${this.config.botToken}/${filePath}`,
    );
    if (!fileRes.ok) {
      throw new Error(`Telegram file download failed with HTTP ${fileRes.status}`);
    }
    const bytes = new Uint8Array(await fileRes.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
      throw new Error(`Telegram file byte size (${bytes.byteLength}) out of allowed range`);
    }
    return { bytes, filePath };
  }

  async authorizeCallback(
    externalUserId: string,
    rbac: ChatBindingRbacPort,
  ): Promise<
    | {
        ok: true;
        orgId: UUIDv7;
        entityId: UUIDv7;
        userId: UUIDv7;
        role: RbacRole;
      }
    | { ok: false; reason: "UNPAIRED" | "FORBIDDEN_ROLE" }
  > {
    const binding = await rbac.resolveSender("telegram", externalUserId);
    if (!binding) return { ok: false, reason: "UNPAIRED" };
    if (!canChatSenderApprove(binding.role, binding.allowAccountantApprove)) {
      return { ok: false, reason: "FORBIDDEN_ROLE" };
    }
    return {
      ok: true,
      orgId: binding.orgId,
      entityId: binding.entityId,
      userId: binding.userId,
      role: binding.role,
    };
  }
}

/**
 * Starts Telegram long-polling for local development (`ZEROERP_TELEGRAM_MODE=polling`).
 * Emits raw Telegram updates (messages, media, `/pair`, and inline `callback_query`)
 * so the caller can forward them through the exact same intake pipeline as webhooks.
 */
export function startTelegramPolling(
  botToken: string,
  onUpdate: (update: Record<string, unknown>) => void | Promise<void>,
): { stop(): void } {
  const bot = new Bot(botToken);
  bot.use(async (ctx) => {
    await onUpdate(ctx.update as unknown as Record<string, unknown>);
  });
  void bot.start();
  return {
    stop() {
      void bot.stop();
    },
  };
}
