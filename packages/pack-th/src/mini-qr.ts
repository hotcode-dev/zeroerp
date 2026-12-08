import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { PaymentProofExtraction, PaymentProofExtractorPort } from "@zeroerp/contracts/server";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

const require = createRequire(import.meta.url);
let wasmPrepared = false;

async function ensureZxingWasm(): Promise<void> {
  if (wasmPrepared) return;
  const wasmPath = require.resolve("zxing-wasm/reader/zxing_reader.wasm");
  const bytes = await readFile(wasmPath);
  const wasmBinary = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  wasmPrepared = true;
}

/**
 * Computes EMVCo CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) formatted as 4 uppercase hex digits
 * with leading zeros preserved (e.g. `00A4`).
 */
export function computeEmvCrc16(payloadWithoutChecksum: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payloadWithoutChecksum.length; i++) {
    crc ^= payloadWithoutChecksum.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function parseEmvTlv(raw: string): Map<string, string> {
  const tags = new Map<string, string>();
  let idx = 0;
  while (idx + 4 <= raw.length) {
    const tag = raw.slice(idx, idx + 2);
    const lenStr = raw.slice(idx + 2, idx + 4);
    if (!/^\d{2}$/.test(lenStr)) break;
    const len = Number.parseInt(lenStr, 10);
    const start = idx + 4;
    const end = start + len;
    if (end > raw.length) break;
    tags.set(tag, raw.slice(start, end));
    idx = end;
  }
  return tags;
}

export interface ParsedThaiMiniQr {
  sendingBank: string;
  transRef: string;
  countryCode?: string;
  crcValid: boolean;
}

/**
 * Parses a BOT PromptPay Mini-QR string:
 * - Tag `00` nested TLV: `00` = API ID (`000001`), `01` = 3-digit `sendingBank`, `02` = `transRef`
 * - Tag `51` optional country (`TH`)
 * - Tag `63` 4-hex-digit CRC-16/CCITT-FALSE (preserving leading zeros)
 */
export function parseThaiMiniQrPayload(qrString: string): ParsedThaiMiniQr | null {
  const trimmed = qrString.trim();
  const crcIdx = trimmed.lastIndexOf("6304");
  if (crcIdx < 0 || crcIdx + 8 !== trimmed.length) return null;

  const expectedCrc = trimmed.slice(crcIdx + 4).toUpperCase();
  const computedCrc = computeEmvCrc16(trimmed.slice(0, crcIdx + 4));
  const crcValid = expectedCrc === computedCrc;

  const root = parseEmvTlv(trimmed);
  const tag00 = root.get("00");
  if (!tag00) return null;

  const inner = parseEmvTlv(tag00);
  const sendingBank = inner.get("01");
  const transRef = inner.get("02");
  if (!sendingBank || !transRef) return null;

  const countryCode = root.get("51");
  return {
    sendingBank,
    transRef,
    ...(countryCode ? { countryCode } : {}),
    crcValid,
  };
}

export const promptPayMiniQrExtractor: PaymentProofExtractorPort = {
  async extract(bytes: Uint8Array, mimeType: string): Promise<PaymentProofExtraction | null> {
    if (!mimeType.startsWith("image/")) return null;
    await ensureZxingWasm();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: mimeType });
    const barcodes = await readBarcodes(blob, { formats: ["QRCode"], tryHarder: true });

    for (const bc of barcodes) {
      const parsed = parseThaiMiniQrPayload(bc.text);
      if (parsed?.crcValid) {
        return {
          proofKind: "th_promptpay_qr",
          externalRef: `${parsed.sendingBank}:${parsed.transRef}`,
          rawPayload: {
            sendingBank: parsed.sendingBank,
            transRef: parsed.transRef,
            countryCode: parsed.countryCode ?? "TH",
          },
        };
      }
    }
    return null;
  },
};
