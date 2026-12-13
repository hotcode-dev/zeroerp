import { describe, expect, it } from "bun:test";
import type { Transporter } from "nodemailer";
import {
  createEmailDeliveryFromEnv,
  NoopEmailAdapter,
  ResendEmailAdapter,
  renderInviteEmail,
  renderPasswordResetEmail,
  renderTestEmail,
  SmtpEmailAdapter,
  sanitizeEmailHeader,
} from "../src/index.ts";

describe("email-templates", () => {
  it("escapes HTML in orgName, displayName, and inviteUrl (EN)", () => {
    const rendered = renderInviteEmail({
      orgName: 'Acme <script>alert("x")</script> & Co',
      displayName: "<b>Alice</b>",
      inviteUrl: "https://erp.acme.co/invite/tok?a=1&b=2",
      expiresHours: 72,
      locale: "en",
    });

    expect(rendered.subject).toContain("Acme");
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).not.toContain("<b>Alice</b>");
    expect(rendered.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co");
    expect(rendered.html).toContain("&lt;b&gt;Alice&lt;/b&gt;");
    expect(rendered.html).toContain("https://erp.acme.co/invite/tok?a=1&amp;b=2");
    expect(rendered.text).toContain("https://erp.acme.co/invite/tok?a=1&b=2");
  });

  it("renders Thai invite, reset, and test templates", () => {
    const invite = renderInviteEmail({
      orgName: "บริษัท แอคมี จำกัด",
      displayName: "สมหญิง",
      inviteUrl: "https://erp.acme.co/invite/abc",
      expiresHours: 72,
      locale: "th",
    });
    expect(invite.subject).toContain("คำเชิญเข้าร่วม");
    expect(invite.html).toContain("ยอมรับคำเชิญ");

    const reset = renderPasswordResetEmail({
      orgName: "บริษัท แอคมี จำกัด",
      resetUrl: "https://erp.acme.co/invite/def",
      expiresHours: 24,
      locale: "th",
    });
    expect(reset.subject).toContain("รีเซ็ตรหัสผ่าน");
    expect(reset.html).toContain("ตั้งรหัสผ่านใหม่");

    const test = renderTestEmail({
      orgName: "บริษัท แอคมี จำกัด",
      provider: "smtp",
      locale: "th",
    });
    expect(test.subject).toContain("ทดสอบการส่งอีเมล");
  });
});

describe("EmailDeliveryPort adapters", () => {
  it("NoopEmailAdapter returns skipped without throwing", async () => {
    const adapter = new NoopEmailAdapter();
    expect(adapter.provider).toBe("none");
    const res = await adapter.send({
      to: "alice@acme.co",
      subject: "Hello",
      text: "Hi",
      html: "<p>Hi</p>",
    });
    expect(res).toEqual({ status: "skipped" });
  });

  it("ResendEmailAdapter sends payload, strips CRLF headers, and handles errors safely", async () => {
    const captured: { auth: string | null; body: Record<string, unknown> | null } = {
      auth: null,
      body: null,
    };
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured.auth = new Headers(init?.headers).get("Authorization");
      captured.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "re_12345" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const adapter = new ResendEmailAdapter({
      apiKey: "re_secret_key",
      from: "ZeroERP <noreply@acme.co>\r\nBcc: evil@attacker.io",
      fetchImpl: mockFetch,
    });

    const ok = await adapter.send({
      to: "alice@acme.co",
      subject: "Welcome\r\nBcc: evil@attacker.io",
      text: "Plain",
      html: "<p>Plain</p>",
    });
    expect(ok).toEqual({ status: "sent", messageId: "re_12345" });
    expect(captured.auth).toBe("Bearer re_secret_key");
    expect(String(captured.body?.subject)).not.toContain("\r");
    expect(String(captured.body?.subject)).not.toContain("\n");
    expect(String(captured.body?.from)).not.toContain("\r");

    // Reject invalid recipient
    const badRecipient = await adapter.send({
      to: "not-an-email",
      subject: "Hi",
      text: "Hi",
      html: "<p>Hi</p>",
    });
    expect(badRecipient).toEqual({ status: "failed", error: "INVALID_RECIPIENT" });

    // Non-blocking fallback on 401 and network throw
    const authFailAdapter = new ResendEmailAdapter({
      apiKey: "bad",
      from: "ZeroERP <noreply@acme.co>",
      fetchImpl: (async () =>
        new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch,
    });
    expect(
      await authFailAdapter.send({
        to: "alice@acme.co",
        subject: "Hi",
        text: "Hi",
        html: "<p>Hi</p>",
      }),
    ).toEqual({ status: "failed", error: "EMAIL_AUTH_FAILED" });

    const netFailAdapter = new ResendEmailAdapter({
      apiKey: "re_key",
      from: "ZeroERP <noreply@acme.co>",
      fetchImpl: (async () => {
        throw new Error("fetch failed: ECONNREFUSED 10.0.0.5:443");
      }) as unknown as typeof fetch,
    });
    const netRes = await netFailAdapter.send({
      to: "alice@acme.co",
      subject: "Hi",
      text: "Hi",
      html: "<p>Hi</p>",
    });
    expect(netRes).toEqual({ status: "failed", error: "EMAIL_UNREACHABLE" });
    expect(netRes.error).not.toContain("10.0.0.5");
  });

  it("SmtpEmailAdapter delegates to nodemailer transporter and sanitizes errors", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const mockTransporter = {
      sendMail: async (opts: Record<string, unknown>) => {
        sent.push(opts);
        return { messageId: "<msg-1@acme.co>" };
      },
    } as unknown as Transporter;

    const adapter = new SmtpEmailAdapter({
      host: "smtp.acme.co",
      port: 587,
      secure: false,
      from: "ZeroERP <noreply@acme.co>",
      transporter: mockTransporter,
    });

    const ok = await adapter.send({
      to: "alice@acme.co",
      subject: "Hello\nWorld",
      text: "Body",
      html: "<p>Body</p>",
    });
    expect(ok).toEqual({ status: "sent", messageId: "<msg-1@acme.co>" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Hello World");

    const failingTransporter = {
      sendMail: async () => {
        throw new Error("535 5.7.8 Authentication credentials invalid for secret_user");
      },
    } as unknown as Transporter;
    const failAdapter = new SmtpEmailAdapter({
      host: "smtp.acme.co",
      port: 587,
      secure: false,
      from: "ZeroERP <noreply@acme.co>",
      transporter: failingTransporter,
    });
    const failRes = await failAdapter.send({
      to: "alice@acme.co",
      subject: "Hello",
      text: "Body",
      html: "<p>Body</p>",
    });
    expect(failRes).toEqual({ status: "failed", error: "EMAIL_AUTH_FAILED" });
    expect(failRes.error).not.toContain("secret_user");
  });

  it("createEmailDeliveryFromEnv defaults to none and fails fast on incomplete config", () => {
    expect(createEmailDeliveryFromEnv({}).provider).toBe("none");
    expect(createEmailDeliveryFromEnv({ ZEROERP_EMAIL_PROVIDER: "none" }).provider).toBe("none");

    expect(() => createEmailDeliveryFromEnv({ ZEROERP_EMAIL_PROVIDER: "resend" })).toThrow(
      "ZEROERP_EMAIL_FROM",
    );

    expect(() =>
      createEmailDeliveryFromEnv({
        ZEROERP_EMAIL_PROVIDER: "resend",
        ZEROERP_EMAIL_FROM: "ZeroERP <noreply@acme.co>",
      }),
    ).toThrow("ZEROERP_RESEND_API_KEY");

    expect(
      createEmailDeliveryFromEnv({
        ZEROERP_EMAIL_PROVIDER: "resend",
        ZEROERP_EMAIL_FROM: "ZeroERP <noreply@acme.co>",
        ZEROERP_RESEND_API_KEY: "re_123",
      }).provider,
    ).toBe("resend");

    expect(() =>
      createEmailDeliveryFromEnv({
        ZEROERP_EMAIL_PROVIDER: "smtp",
        ZEROERP_EMAIL_FROM: "ZeroERP <noreply@acme.co>",
      }),
    ).toThrow("ZEROERP_SMTP_HOST");

    expect(
      createEmailDeliveryFromEnv({
        ZEROERP_EMAIL_PROVIDER: "smtp",
        ZEROERP_EMAIL_FROM: "ZeroERP <noreply@acme.co>",
        ZEROERP_SMTP_HOST: "smtp.acme.co",
        ZEROERP_SMTP_PORT: "587",
      }).provider,
    ).toBe("smtp");

    expect(() => createEmailDeliveryFromEnv({ ZEROERP_EMAIL_PROVIDER: "mailgun" })).toThrow(
      "Unsupported ZEROERP_EMAIL_PROVIDER",
    );
  });

  it("sanitizeEmailHeader strips CR, LF, and NUL", () => {
    expect(sanitizeEmailHeader("A\r\nB\0C")).toBe("A B C");
  });
});
