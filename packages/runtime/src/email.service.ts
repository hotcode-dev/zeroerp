import type {
  EmailDeliveryPort,
  EmailDeliveryResult,
  EmailMessage,
} from "@zeroerp/contracts/server";
import nodemailer, { type Transporter } from "nodemailer";

const DEFAULT_TIMEOUT_MS = 8_000;
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Strip CR/LF control characters to prevent SMTP/MIME header injection. */
export function sanitizeEmailHeader(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim();
}

export function sanitizeDeliveryError(err: unknown): string {
  if (err instanceof DOMException && err.name === "TimeoutError") {
    return "EMAIL_TIMEOUT";
  }
  if (err instanceof Error) {
    if (/timeout|timed out|aborted/i.test(err.message)) {
      return "EMAIL_TIMEOUT";
    }
    if (/auth|invalid login|535|401|403/i.test(err.message)) {
      return "EMAIL_AUTH_FAILED";
    }
    if (/econnrefused|enotfound|enetunreach|fetch failed/i.test(err.message)) {
      return "EMAIL_UNREACHABLE";
    }
  }
  return "EMAIL_PROVIDER_ERROR";
}

function validateAndSanitizeMessage(message: EmailMessage): {
  to: string;
  subject: string;
  text: string;
  html: string;
} | null {
  const to = sanitizeEmailHeader(message.to);
  if (!BASIC_EMAIL_RE.test(to)) {
    return null;
  }
  return {
    to,
    subject: sanitizeEmailHeader(message.subject),
    text: message.text,
    html: message.html,
  };
}

export class NoopEmailAdapter implements EmailDeliveryPort {
  readonly provider = "none" as const;

  async send(_message: EmailMessage): Promise<EmailDeliveryResult> {
    return { status: "skipped" };
  }
}

export interface ResendEmailAdapterConfig {
  readonly apiKey: string;
  readonly from: string;
  readonly apiUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export class ResendEmailAdapter implements EmailDeliveryPort {
  readonly provider = "resend" as const;
  private readonly apiKey: string;
  private readonly from: string;
  private readonly apiUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ResendEmailAdapterConfig) {
    this.apiKey = config.apiKey;
    this.from = sanitizeEmailHeader(config.from);
    this.apiUrl = config.apiUrl ?? "https://api.resend.com/emails";
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async send(message: EmailMessage): Promise<EmailDeliveryResult> {
    const clean = validateAndSanitizeMessage(message);
    if (!clean) {
      return { status: "failed", error: "INVALID_RECIPIENT" };
    }
    try {
      const res = await this.fetchImpl(this.apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: this.from,
          to: [clean.to],
          subject: clean.subject,
          text: clean.text,
          html: clean.html,
          ...(message.attachments && message.attachments.length > 0
            ? {
                attachments: message.attachments.map((att) => ({
                  filename: sanitizeEmailHeader(att.filename),
                  content: Buffer.from(att.content).toString("base64"),
                })),
              }
            : {}),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return { status: "failed", error: "EMAIL_AUTH_FAILED" };
        }
        return { status: "failed", error: `EMAIL_HTTP_${res.status}` };
      }
      const body = (await res.json().catch(() => ({}))) as { id?: string };
      return {
        status: "sent",
        ...(typeof body.id === "string" ? { messageId: body.id } : {}),
      };
    } catch (err) {
      return { status: "failed", error: sanitizeDeliveryError(err) };
    }
  }
}

export interface SmtpEmailAdapterConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user?: string;
  readonly pass?: string;
  readonly from: string;
  readonly timeoutMs?: number;
  readonly transporter?: Transporter;
}

export class SmtpEmailAdapter implements EmailDeliveryPort {
  readonly provider = "smtp" as const;
  private readonly from: string;
  private readonly transporter: Transporter;

  constructor(config: SmtpEmailAdapterConfig) {
    this.from = sanitizeEmailHeader(config.from);
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.transporter =
      config.transporter ??
      nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        connectionTimeout: timeoutMs,
        greetingTimeout: timeoutMs,
        socketTimeout: timeoutMs,
        ...(config.user
          ? {
              auth: {
                user: config.user,
                pass: config.pass ?? "",
              },
            }
          : {}),
      });
  }

  async send(message: EmailMessage): Promise<EmailDeliveryResult> {
    const clean = validateAndSanitizeMessage(message);
    if (!clean) {
      return { status: "failed", error: "INVALID_RECIPIENT" };
    }
    try {
      const info = await this.transporter.sendMail({
        from: this.from,
        to: clean.to,
        subject: clean.subject,
        text: clean.text,
        html: clean.html,
        ...(message.attachments && message.attachments.length > 0
          ? {
              attachments: message.attachments.map((att) => ({
                filename: sanitizeEmailHeader(att.filename),
                content: Buffer.from(att.content),
                contentType: att.contentType,
              })),
            }
          : {}),
      });
      return {
        status: "sent",
        ...(typeof info.messageId === "string" ? { messageId: info.messageId } : {}),
      };
    } catch (err) {
      return { status: "failed", error: sanitizeDeliveryError(err) };
    }
  }
}

export function createEmailDeliveryFromEnv(
  env: Record<string, string | undefined> = process.env,
): EmailDeliveryPort {
  const rawProvider = (env.ZEROERP_EMAIL_PROVIDER ?? "none").trim().toLowerCase();
  if (rawProvider === "" || rawProvider === "none") {
    return new NoopEmailAdapter();
  }
  if (rawProvider !== "resend" && rawProvider !== "smtp") {
    throw new Error(
      `Unsupported ZEROERP_EMAIL_PROVIDER '${rawProvider}'. Expected 'none', 'resend', or 'smtp'.`,
    );
  }

  const from = env.ZEROERP_EMAIL_FROM?.trim();
  if (!from) {
    throw new Error(`ZEROERP_EMAIL_FROM is required when ZEROERP_EMAIL_PROVIDER=${rawProvider}.`);
  }

  if (rawProvider === "resend") {
    const apiKey = env.ZEROERP_RESEND_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("ZEROERP_RESEND_API_KEY is required when ZEROERP_EMAIL_PROVIDER=resend.");
    }
    return new ResendEmailAdapter({ apiKey, from });
  }

  const host = env.ZEROERP_SMTP_HOST?.trim();
  if (!host) {
    throw new Error("ZEROERP_SMTP_HOST is required when ZEROERP_EMAIL_PROVIDER=smtp.");
  }
  const port = Number.parseInt(env.ZEROERP_SMTP_PORT ?? "587", 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid ZEROERP_SMTP_PORT: ${env.ZEROERP_SMTP_PORT ?? ""}`);
  }
  const secure = env.ZEROERP_SMTP_SECURE === "true" || port === 465;
  const user = env.ZEROERP_SMTP_USER?.trim();
  const pass = env.ZEROERP_SMTP_PASS;
  return new SmtpEmailAdapter({
    host,
    port,
    secure,
    from,
    ...(user ? { user, pass: pass ?? "" } : {}),
  });
}
