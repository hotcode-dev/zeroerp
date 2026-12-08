import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import type {
  AttachmentDedupePort,
  OpenDocumentMatchPort,
  PaymentProofExtractorPort,
  UsageQuotaPort,
} from "@zeroerp/contracts/server";
import {
  MockDocumentExtractor,
  parseDigitalPdfText,
  TieredDocumentExtractor,
  type VisionProvider,
} from "../src/index.ts";

describe("@zeroerp/ai tiered extraction", () => {
  const orgId = newUuidV7();
  const entityId = newUuidV7();

  test("MockDocumentExtractor produces deterministic fixture and flags blurry receipts", async () => {
    const mock = new MockDocumentExtractor();
    const ok = await mock.extract({
      orgId,
      entityId,
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/jpeg",
      filename: "receipt.jpg",
      sha256: "a".repeat(64),
    });
    expect(ok.vendorName).toBe("Demo Cloud Vendor");
    expect(ok.amount).toBe("1250.00");
    expect(ok.confidence).toBe(0.96);
    expect(ok.warnings).toHaveLength(0);

    const blurry = await mock.extract({
      orgId,
      entityId,
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/jpeg",
      filename: "blurry-slip.jpg",
      sha256: "b".repeat(64),
    });
    expect(blurry.confidence).toBeLessThan(0.85);
    expect(blurry.warnings.some((w) => w.code === "LOW_CONFIDENCE")).toBe(true);
  });

  test("Tier 1 digital PDF parser extracts structured fields at $0 cost", () => {
    const parsed = parseDigitalPdfText(
      "Acme Cloud Co., Ltd.\nTax ID: 0105560000018\nInvoice No: INV-2026-009\nDate: 2026-12-10\nGrand Total: THB 4,500.00",
    );
    expect(parsed?.vendorName).toBe("Acme Cloud Co., Ltd.");
    expect(parsed?.vendorTaxId).toBe("0105560000018");
    expect(parsed?.docDate).toBe("2026-12-10");
    expect(parsed?.docNumber).toBe("INV-2026-009");
    expect(parsed?.amount).toBe("4500.00");
    expect(parsed?.confidence).toBeGreaterThanOrEqual(0.85);
  });

  test("Tier 0/1/2/3 runs dedupe, unverified Mini-QR fallback, Flash -> Pro escalation, and open bill match", async () => {
    const calls: string[] = [];
    const seenProofs = new Set<string>();
    const openDocId = newUuidV7();

    const dedupe: AttachmentDedupePort = {
      async hasAttachmentSha256() {
        return false;
      },
      async recordPaymentProof(inp) {
        const key = `${inp.proofKind}:${inp.externalRef}`;
        const duplicate = seenProofs.has(key);
        seenProofs.add(key);
        return { duplicate };
      },
    };

    const paymentProofExtractor: PaymentProofExtractorPort = {
      async extract() {
        return {
          proofKind: "promptpay_mini_qr",
          externalRef: "004:REF998877",
          rawPayload: { sendingBank: "004", transRef: "REF998877" },
        };
      },
    };

    const quota: UsageQuotaPort = {
      async checkAndConsume(req) {
        calls.push(`quota:${req.metric}`);
        return { allowed: true, remaining: 99 };
      },
    };

    const visionProvider: VisionProvider = {
      async extractFromDocument(req) {
        calls.push(`vision:${req.model}`);
        if (req.model === "gemini-2.5-flash") {
          return {
            result: {
              vendorName: "SCB Transfer",
              docDate: "2026-12-15",
              currency: "THB",
              amount: "1000.00",
              confidence: 0.72,
            },
            inputTokens: 120,
            outputTokens: 40,
          };
        }
        return {
          result: {
            vendorName: "Thai Legal Advisor Co., Ltd.",
            docDate: "2026-12-15",
            currency: "THB",
            amount: "1000.00",
            confidence: 0.94,
          },
          inputTokens: 150,
          outputTokens: 55,
        };
      },
    };

    const openDocMatcher: OpenDocumentMatchPort = {
      async findCandidateMatches() {
        return [
          {
            documentId: openDocId,
            docNumber: "BILL-202612-0001",
            openBalanceTx: "1000.00",
            issueDate: "2026-12-10",
          },
        ];
      },
    };

    const extractor = new TieredDocumentExtractor({
      dedupe,
      quota,
      paymentProofExtractor,
      openDocMatcher,
      visionProvider,
    });

    const res = await extractor.extract({
      orgId,
      entityId,
      bytes: new Uint8Array([0xff, 0xd8, 0xff]),
      mimeType: "image/jpeg",
      filename: "slip.jpg",
      sha256: "c".repeat(64),
    });

    expect(calls).toEqual([
      "quota:vision_extract",
      "vision:gemini-2.5-flash",
      "quota:vision_escalate",
      "vision:gemini-2.5-pro",
    ]);
    expect(res.vendorName).toBe("Thai Legal Advisor Co., Ltd.");
    expect(res.confidence).toBe(0.94);
    expect(res.matchedOpenDocumentId).toBe(openDocId);
    // Without bank verification port, Mini-QR MUST emit UNVERIFIED_QR_FALLBACK
    expect(res.warnings.some((w) => w.code === "UNVERIFIED_QR_FALLBACK")).toBe(true);

    // Re-uploading a different image carrying the same Mini-QR transRef flags DUPLICATE_PAYMENT_PROOF
    const dup = await extractor.extract({
      orgId,
      entityId,
      bytes: new Uint8Array([0xff, 0xd8, 0x00]),
      mimeType: "image/jpeg",
      sha256: "d".repeat(64),
    });
    expect(dup.warnings.some((w) => w.code === "DUPLICATE_PAYMENT_PROOF")).toBe(true);
  });

  test("QUOTA_EXCEEDED gracefully falls back to manual entry without crashing", async () => {
    const extractor = new TieredDocumentExtractor({
      dedupe: {
        hasAttachmentSha256: async () => false,
        recordPaymentProof: async () => ({ duplicate: false }),
      },
      quota: {
        checkAndConsume: async () => ({ allowed: false, remaining: 0 }),
      },
      visionProvider: {
        extractFromDocument: async () => {
          throw new Error("should not call LLM when quota exceeded");
        },
      },
    });

    const res = await extractor.extract({
      orgId,
      entityId,
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
      sha256: "e".repeat(64),
    });
    expect(res.amount).toBe("0.00");
    expect(res.rawFields.quotaExceeded).toBe(true);
    expect(
      res.warnings.some((w) => w.code === "LOW_CONFIDENCE" && w.message.includes("QUOTA_EXCEEDED")),
    ).toBe(true);
  });
});
