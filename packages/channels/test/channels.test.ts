import { describe, expect, test } from "bun:test";
import { type DraftEnvelope, newUuidV7 } from "@zeroerp/contracts";
import type { ChatBindingRbacPort } from "@zeroerp/contracts/server";
import {
  buildCoalescedLineFlexMessage,
  buildDraftTelegramKeyboard,
  buildLineDraftFlexBubble,
  createPairingToken,
  decodeTelegramCallback,
  encodeTelegramCallback,
  formatDraftCardText,
  isInlineApproveAllowed,
  LineChannelAdapter,
  TelegramChannelAdapter,
  verifyLineSignature,
  verifyPairingToken,
} from "../src/index.ts";

function makeDraft(overrides: Partial<DraftEnvelope> = {}): DraftEnvelope {
  return {
    id: newUuidV7(),
    orgId: newUuidV7(),
    entityId: newUuidV7(),
    moduleId: "core.expenses",
    kind: "core.expense",
    schemaVersion: 1,
    version: 3,
    status: "pending",
    riskTier: "routine",
    warnings: [],
    payload: {
      vendorName: "Acme Hosting",
      amount: "1250.00",
      currency: "THB",
      docDate: "2026-12-15",
    },
    contentSha256: "a1b2c3d4e5f6".padEnd(64, "0"),
    sourceActor: "ai_extractor",
    sourceChannel: "telegram",
    expiresAt: "2027-03-15T00:00:00Z",
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

describe("@zeroerp/channels Telegram adapter", () => {
  test("callback_data encodes within 64 bytes (~40 bytes) and round-trips UUID + version + hash prefix", () => {
    const draftId = newUuidV7();
    const sha = "deadbeef1234".padEnd(64, "9");
    const encoded = encodeTelegramCallback("approve", draftId, 12, sha);
    expect(Buffer.byteLength(encoded, "utf8")).toBeLessThanOrEqual(45);
    expect(Buffer.byteLength(encoded, "utf8")).toBeLessThanOrEqual(64);

    const decoded = decodeTelegramCallback(encoded);
    expect(decoded).toEqual({
      action: "approve",
      draftId,
      expectedVersion: 12,
      contentSha256Prefix: "deadbeef1234",
    });
  });

  test("suppresses inline Approve button on needs_attention or UNVERIFIED_QR_FALLBACK drafts", () => {
    const routine = makeDraft();
    expect(isInlineApproveAllowed(routine)).toBe(true);
    const routineKb = buildDraftTelegramKeyboard(routine, "https://app.example.com/drafts/1");
    const routineButtons = routineKb.inline_keyboard.flat().map((b) => b.text);
    expect(routineButtons).toContain("Approve");
    expect(routineButtons).toContain("Reject");

    const needsAttn = makeDraft({
      riskTier: "needs_attention",
      warnings: [{ code: "UNVERIFIED_QR_FALLBACK", message: "Unverified Mini-QR" }],
    });
    expect(isInlineApproveAllowed(needsAttn)).toBe(false);
    const attnKb = buildDraftTelegramKeyboard(needsAttn, "https://app.example.com/drafts/2");
    const attnButtons = attnKb.inline_keyboard.flat().map((b) => b.text);
    expect(attnButtons).not.toContain("Approve");
    expect(attnButtons).toContain("Reject");
    expect(attnButtons).toContain("Review / Edit");

    const cardText = formatDraftCardText(
      makeDraft({
        payload: { vendorName: "<script>alert(1)</script>Bad", amount: "99.00", currency: "THB" },
      }),
    );
    expect(cardText).not.toContain("<script>");
  });

  test("verifies Telegram webhook secret in constant time, enforces 5-min HMAC pairing & sender RBAC", async () => {
    const adapter = new TelegramChannelAdapter({
      botToken: "",
      webhookSecret: "super-secret-token",
    });
    const okReq = new Request("http://localhost/api/v1/webhooks/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "super-secret-token" },
    });
    const badReq = new Request("http://localhost/api/v1/webhooks/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "wrong" },
    });
    expect(await adapter.verifyWebhook(okReq, new ArrayBuffer(0))).toBe(true);
    expect(await adapter.verifyWebhook(badReq, new ArrayBuffer(0))).toBe(false);

    // 5-min pairing token
    const orgId = newUuidV7();
    const entityId = newUuidV7();
    const userId = newUuidV7();
    const now = 1_700_000_000_000;
    const token = createPairingToken("pair-secret", { orgId, entityId, userId, nowMs: now });
    expect(verifyPairingToken("pair-secret", token, now + 299_000)?.userId).toBe(userId);
    expect(verifyPairingToken("pair-secret", token, now + 301_000)).toBeNull();
    expect(verifyPairingToken("wrong-secret", token, now)).toBeNull();

    // Per-sender RBAC enforcement (including group chat member rejection)
    const rbac: ChatBindingRbacPort = {
      async resolveSender(_ch, extId) {
        if (extId === "owner-1") {
          return {
            orgId,
            entityId,
            userId,
            role: "owner",
            chatBindingId: newUuidV7(),
            allowAccountantApprove: false,
          };
        }
        if (extId === "member-2") {
          return {
            orgId,
            entityId,
            userId: newUuidV7(),
            role: "member",
            chatBindingId: newUuidV7(),
            allowAccountantApprove: false,
          };
        }
        return null;
      },
    };
    expect((await adapter.authorizeCallback("owner-1", rbac)).ok).toBe(true);
    expect(await adapter.authorizeCallback("member-2", rbac)).toEqual({
      ok: false,
      reason: "FORBIDDEN_ROLE",
    });
    expect(await adapter.authorizeCallback("unknown-3", rbac)).toEqual({
      ok: false,
      reason: "UNPAIRED",
    });
  });

  test("LINE adapter verifies raw-body HMAC-SHA256, coalesces Flex Carousels & suppresses high-risk Approve", async () => {
    const secret = "line-channel-secret-test";
    const bodyText = JSON.stringify({
      events: [{ type: "message", message: { id: "1", type: "text", text: "hi" } }],
    });
    const rawBuf = new TextEncoder().encode(bodyText).buffer;

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = Buffer.from(await crypto.subtle.sign("HMAC", key, rawBuf)).toString("base64");

    expect(await verifyLineSignature(secret, rawBuf, sig)).toBe(true);
    expect(await verifyLineSignature(secret, rawBuf, "bad-signature")).toBe(false);

    const line = new LineChannelAdapter({ channelSecret: secret, channelAccessToken: "" });
    const reqOk = new Request("http://localhost/api/v1/webhooks/line", {
      method: "POST",
      headers: { "x-line-signature": sig },
    });
    expect(await line.verifyWebhook(reqOk, rawBuf)).toBe(true);

    // High-risk Flex bubble MUST NOT contain Approve postback button
    const routine = makeDraft();
    const risky = makeDraft({
      riskTier: "needs_attention",
      warnings: [{ code: "UNVERIFIED_QR_FALLBACK", message: "Verify amount manually" }],
    });
    const routineBubble = buildLineDraftFlexBubble(routine, "https://app.example.com/drafts/1");
    const riskyBubble = buildLineDraftFlexBubble(risky, "https://app.example.com/drafts/2");

    const routineLabels = routineBubble.footer.contents.map(
      (b) => (b.action as { label: string }).label,
    );
    const riskyLabels = riskyBubble.footer.contents.map(
      (b) => (b.action as { label: string }).label,
    );
    expect(routineLabels).toContain("Approve");
    expect(riskyLabels).not.toContain("Approve");
    expect(riskyLabels).toContain("Review / Edit");

    // Multiple drafts coalesce into a single Flex carousel
    const carousel = buildCoalescedLineFlexMessage([
      { draft: routine, editUrl: "https://app.example.com/drafts/1" },
      { draft: risky, editUrl: "https://app.example.com/drafts/2" },
    ]);
    expect(carousel.type).toBe("flex");
    expect((carousel.contents as { type: string; contents: unknown[] }).type).toBe("carousel");
    expect((carousel.contents as { type: string; contents: unknown[] }).contents).toHaveLength(2);
  });

  test("Telegram downloadFile fetches getFile + bytes and enforces 15 MB limit", async () => {
    const sampleBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const calls: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/getFile?")) {
        return Response.json({
          ok: true,
          result: { file_path: "photos/file_42.jpg", file_size: sampleBytes.byteLength },
        });
      }
      return new Response(sampleBytes, { status: 200 });
    }) as typeof fetch;

    const tg = new TelegramChannelAdapter({
      botToken: "123456:test-token",
      webhookSecret: "sec",
      fetchFn: mockFetch,
    });
    const res = await tg.downloadFile("AgACAgIAAxk");
    expect(res.filePath).toBe("photos/file_42.jpg");
    expect(Array.from(res.bytes)).toEqual(Array.from(sampleBytes));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("/bot123456:test-token/getFile?file_id=AgACAgIAAxk");
    expect(calls[1]).toContain("/file/bot123456:test-token/photos/file_42.jpg");

    await expect(tg.downloadFile("AgACAgIAAxk", 4)).rejects.toThrow("exceeds");
  });

  test("LINE downloadMessageContent and sendDraftCardsBatch use replyToken fast-path and push fallback", async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/content")) {
        requests.push({ url });
        return new Response(pdfBytes, {
          status: 200,
          headers: { "content-type": "application/pdf; charset=binary" },
        });
      }
      requests.push({
        url,
        ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}),
      });
      return Response.json({});
    }) as typeof fetch;

    const line = new LineChannelAdapter({
      channelSecret: "sec",
      channelAccessToken: "line-access-token",
      fetchFn: mockFetch,
    });

    const dl = await line.downloadMessageContent("msg-999");
    expect(dl.contentType).toBe("application/pdf");
    expect(Array.from(dl.bytes)).toEqual(Array.from(pdfBytes));

    // Fresh replyToken (<55s) uses /message/reply with coalesced carousel
    const d1 = makeDraft();
    const d2 = makeDraft();
    await line.sendDraftCardsBatch({
      externalChatId: "U1234",
      items: [
        { draft: d1, editUrl: "https://app.example.com/drafts/1" },
        { draft: d2, editUrl: "https://app.example.com/drafts/2" },
      ],
      replyToken: "fresh-reply-token",
      replyTokenIssuedAtMs: Date.now() - 5_000,
    });
    expect(requests[1]?.url).toBe("https://api.line.me/v2/bot/message/reply");
    expect(requests[1]?.body?.replyToken).toBe("fresh-reply-token");
    const messages = requests[1]?.body?.messages as Array<{
      contents: { type: string; contents: unknown[] };
    }>;
    expect(messages[0]?.contents.type).toBe("carousel");
    expect(messages[0]?.contents.contents).toHaveLength(2);

    // Expired replyToken (>=55s) falls back to /message/push
    await line.sendDraftCardsBatch({
      externalChatId: "U1234",
      items: [{ draft: d1, editUrl: "https://app.example.com/drafts/1" }],
      replyToken: "stale-reply-token",
      replyTokenIssuedAtMs: Date.now() - 60_000,
    });
    expect(requests[2]?.url).toBe("https://api.line.me/v2/bot/message/push");
    expect(requests[2]?.body?.to).toBe("U1234");
  });
});
