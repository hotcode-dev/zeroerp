import pino, { type Logger } from "pino";

const THAI_ID_COMPACT_RE = /\b\d{13}\b/g;
const THAI_ID_DASHED_RE = /\b\d-\d{4}-\d{5}-\d{2}-\d\b/g;

/**
 * Redacts 13-digit Thai National ID / corporate Tax ID sequences appearing inside
 * free-form log messages or serialized error strings.
 */
export function scrubThaiIdPii(input: string): string {
  return input
    .replace(THAI_ID_DASHED_RE, "[REDACTED_THAI_ID]")
    .replace(THAI_ID_COMPACT_RE, "[REDACTED_THAI_ID]");
}

function scrubUnknown(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (typeof value === "string") return scrubThaiIdPii(value);
  if (value instanceof Error) {
    return {
      type: value.name,
      message: scrubThaiIdPii(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknown(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubUnknown(v, depth + 1);
    }
    return out;
  }
  return value;
}

export const REDACT_PATHS = [
  "password",
  "passwordHash",
  "token",
  "accessToken",
  "refreshToken",
  "taxId",
  "tax_id",
  "bankAccountNo",
  "bank_account_no",
  "salary",
  "rawOcrText",
  "authorization",
  "cookie",
  "headers.authorization",
  "headers.cookie",
  "*.password",
  "*.passwordHash",
  "*.token",
  "*.taxId",
  "*.tax_id",
  "*.bankAccountNo",
  "*.bank_account_no",
  "*.authorization",
  "*.cookie",
];

/**
 * Shared PII-redacting Pino logger for apps/api server and pg-boss worker.
 * Combines Pino key-path redaction with 13-digit Thai ID regex scrubbing on
 * error objects and message strings.
 */
export function createZeroErpLogger(name = "zeroerp-api"): Logger {
  return pino({
    name,
    level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
    redact: {
      paths: REDACT_PATHS,
      censor: "[REDACTED]",
    },
    serializers: {
      err(err: unknown) {
        if (err instanceof Error) {
          return {
            type: err.name,
            message: scrubThaiIdPii(err.message),
          };
        }
        return scrubUnknown(err);
      },
    },
    hooks: {
      logMethod(inputArgs, method) {
        const scrubbed = inputArgs.map((arg) =>
          typeof arg === "string" ? scrubThaiIdPii(arg) : arg,
        );
        return method.apply(this, scrubbed as Parameters<typeof method>);
      },
    },
  });
}

export const apiLogger = createZeroErpLogger("zeroerp-api");
