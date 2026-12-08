import type { CurrencyCode, DecimalString, DraftWarning, FiscalDate } from "@zeroerp/contracts";
import type {
  AttachmentDedupePort,
  DocumentExtractorPort,
  ExtractedDraftCandidate,
  OpenDocumentMatchPort,
  PaymentProofExtractorPort,
  PaymentProofVerifierPort,
  UsageQuotaPort,
} from "@zeroerp/contracts/server";
import { extractText } from "unpdf";
import type { VisionExtractionResult, VisionProvider } from "./vision-provider.ts";

export interface TieredExtractorDeps {
  dedupe: AttachmentDedupePort;
  quota: UsageQuotaPort;
  paymentProofExtractor?: PaymentProofExtractorPort;
  paymentProofVerifier?: PaymentProofVerifierPort;
  openDocMatcher?: OpenDocumentMatchPort;
  visionProvider?: VisionProvider;
  primaryModel?: string;
  escalationModel?: string;
  confidenceThreshold?: number;
}

const DEFAULT_PRIMARY_MODEL = "gemini-2.5-flash";
const DEFAULT_ESCALATION_MODEL = "gemini-2.5-pro";
const DEFAULT_CONFIDENCE_THRESHOLD = 0.85;

/**
 * Parses common structured fields from digital PDF text without invoking any LLM tokens.
 */
export function parseDigitalPdfText(text: string): Partial<VisionExtractionResult> | null {
  const cleaned = text.replace(/\r/g, "\n").trim();
  if (cleaned.length < 15) return null;

  const dateMatch = cleaned.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  const taxIdMatch = cleaned.match(/\b(\d{13})\b/);
  const totalMatch = cleaned.match(
    /(?:grand\s*total|total\s*amount|total|amount\s*due|ยอดรวม(?:สุทธิ)?)\s*[:\-]?\s*(?:THB|USD|EUR|SGD|฿|\$)?\s*([\d,]+\.\d{2})/i,
  );
  const currencyMatch = cleaned.match(/\b(THB|USD|EUR|SGD|GBP|JPY)\b/);
  const docNoMatch = cleaned.match(
    /(?:invoice|receipt|bill|tax\s*invoice)\s*(?:no\.?|#)\s*[:\-]?\s*([A-Z0-9\-\/]{3,32})/i,
  );
  const firstLine = cleaned
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length >= 3 && l.length <= 80 && !/^(invoice|receipt|tax invoice)/i.test(l));

  if (!totalMatch?.[1]) return null;

  const amount = totalMatch[1].replace(/,/g, "");
  return {
    ...(firstLine ? { vendorName: firstLine } : {}),
    ...(taxIdMatch?.[1] ? { vendorTaxId: taxIdMatch[1] } : {}),
    ...(dateMatch?.[1] ? { docDate: dateMatch[1] } : {}),
    ...(docNoMatch?.[1] ? { docNumber: docNoMatch[1] } : {}),
    currency: (currencyMatch?.[1] as CurrencyCode | undefined) ?? "THB",
    amount,
    confidence: dateMatch && firstLine ? 0.92 : 0.78,
  };
}

/**
 * 4-tier receipt/invoice extractor strictly consuming injected Layer 0 ports:
 *   Tier 0: SHA-256 attachment dedupe ($0)
 *   Tier 1: Pack payment proof (Mini-QR) + `unpdf` digital text ($0)
 *   Tier 2: `gemini-2.5-flash` structured vision (quota-gated)
 *   Tier 3: `gemini-2.5-pro` escalation when confidence < 0.85 (quota-gated)
 */
export class TieredDocumentExtractor implements DocumentExtractorPort {
  private readonly primaryModel: string;
  private readonly escalationModel: string;
  private readonly threshold: number;

  constructor(private readonly deps: TieredExtractorDeps) {
    this.primaryModel = deps.primaryModel ?? DEFAULT_PRIMARY_MODEL;
    this.escalationModel = deps.escalationModel ?? DEFAULT_ESCALATION_MODEL;
    this.threshold = deps.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
  }

  async extract(input: {
    orgId: string;
    entityId: string;
    bytes: Uint8Array;
    mimeType: string;
    filename?: string;
    sha256: string;
  }): Promise<ExtractedDraftCandidate> {
    const warnings: DraftWarning[] = [];
    const rawFields: Record<string, unknown> = {
      tierUsed: "none",
      filename: input.filename ?? null,
    };

    // Tier 0: Exact SHA-256 duplicate check ($0)
    const alreadySeen = await this.deps.dedupe.hasAttachmentSha256(
      input.orgId,
      input.entityId,
      input.sha256,
    );
    if (alreadySeen) {
      warnings.push({
        code: "DUPLICATE_ATTACHMENT",
        message: "This exact receipt/document file has already been uploaded.",
      });
    }

    // Tier 1A: Pack payment proof extraction (e.g. PromptPay Mini-QR) ($0)
    let verifiedAmount: DecimalString | undefined;
    let verifiedDate: FiscalDate | undefined;
    if (this.deps.paymentProofExtractor) {
      const proof = await this.deps.paymentProofExtractor.extract(input.bytes, input.mimeType);
      if (proof) {
        rawFields.paymentProof = proof;
        const verification = this.deps.paymentProofVerifier
          ? await this.deps.paymentProofVerifier.verify(proof)
          : { status: "unverified_qr_fallback" as const };

        rawFields.paymentProofVerification = verification;
        if (verification.status === "unverified_qr_fallback") {
          warnings.push({
            code: "UNVERIFIED_QR_FALLBACK",
            message:
              "Bank slip Mini-QR parsed locally without cryptographic bank verification; verify visible amount manually.",
            field: "amount",
          });
        } else if (verification.status === "failed") {
          warnings.push({
            code: "LOW_CONFIDENCE",
            message: "Payment proof verification failed.",
            field: "amount",
          });
        } else {
          verifiedAmount = verification.verifiedAmount;
          verifiedDate = verification.verifiedDate;
        }

        const recorded = await this.deps.dedupe.recordPaymentProof({
          orgId: input.orgId,
          entityId: input.entityId,
          proofKind: proof.proofKind,
          externalRef: proof.externalRef,
          verificationStatus: verification.status,
          attachmentSha256: input.sha256,
          rawPayload: proof.rawPayload,
        });
        if (recorded.duplicate) {
          warnings.push({
            code: "DUPLICATE_PAYMENT_PROOF",
            message: `Payment proof reference '${proof.externalRef}' was already recorded.`,
          });
        }
      }
    }

    // Tier 1B: Digital PDF text extraction ($0)
    let digitalText = "";
    let candidate: Partial<VisionExtractionResult> | null = null;
    if (input.mimeType === "application/pdf") {
      try {
        const extracted = await extractText(input.bytes.slice());
        digitalText = Array.isArray(extracted.text)
          ? extracted.text.join("\n")
          : String(extracted.text ?? "");
        candidate = parseDigitalPdfText(digitalText);
        if (candidate) {
          rawFields.tierUsed = "tier1_pdf_text";
        }
      } catch {
        // Scanned or malformed PDF falls through to Tier 2 vision.
      }
    }

    // Tier 2 & Tier 3: Quota-gated Vision LLM extraction when Tier 1 is incomplete or low confidence
    const needsVision =
      !candidate?.amount ||
      !candidate.docDate ||
      !candidate.vendorName ||
      (candidate.confidence ?? 0) < this.threshold;

    if (needsVision && this.deps.visionProvider) {
      const q1 = await this.deps.quota.checkAndConsume({
        orgId: input.orgId,
        entityId: input.entityId,
        metric: "vision_extract",
        units: 1,
      });

      if (!q1.allowed) {
        rawFields.quotaExceeded = true;
        rawFields.tierUsed = "quota_fallback";
        warnings.push({
          code: "LOW_CONFIDENCE",
          message: "QUOTA_EXCEEDED: Monthly Vision OCR quota reached; complete fields manually.",
        });
      } else {
        const t2 = await this.deps.visionProvider.extractFromDocument({
          bytes: input.bytes,
          mimeType: input.mimeType,
          model: this.primaryModel,
          ...(digitalText ? { extractedTextHint: digitalText } : {}),
        });
        candidate = t2.result;
        rawFields.tierUsed = "tier2_flash";
        rawFields.inputTokens = t2.inputTokens;
        rawFields.outputTokens = t2.outputTokens;

        // Tier 3 escalation when confidence < threshold
        if (t2.result.confidence < this.threshold && this.escalationModel !== this.primaryModel) {
          const q2 = await this.deps.quota.checkAndConsume({
            orgId: input.orgId,
            entityId: input.entityId,
            metric: "vision_escalate",
            units: 1,
          });
          if (q2.allowed) {
            const t3 = await this.deps.visionProvider.extractFromDocument({
              bytes: input.bytes,
              mimeType: input.mimeType,
              model: this.escalationModel,
              ...(digitalText ? { extractedTextHint: digitalText } : {}),
            });
            if (t3.result.confidence >= t2.result.confidence) {
              candidate = t3.result;
              rawFields.tierUsed = "tier3_pro";
            }
            rawFields.escalated = true;
            rawFields.escalationInputTokens = t3.inputTokens;
            rawFields.escalationOutputTokens = t3.outputTokens;
          }
        }
      }
    }

    const finalAmount: DecimalString = verifiedAmount ?? candidate?.amount ?? "0.00";
    const finalDate: FiscalDate | undefined = verifiedDate ?? candidate?.docDate;
    const finalCurrency: CurrencyCode = candidate?.currency ?? "THB";
    const finalConfidence = verifiedAmount && verifiedDate ? 0.99 : (candidate?.confidence ?? 0);

    if (finalConfidence < this.threshold && !warnings.some((w) => w.code === "LOW_CONFIDENCE")) {
      warnings.push({
        code: "LOW_CONFIDENCE",
        message: `Extraction confidence (${finalConfidence.toFixed(2)}) is below ${this.threshold.toFixed(2)}.`,
      });
    }

    if (candidate?.lines) {
      rawFields.lines = candidate.lines;
    }

    // Match payment slip against open documents when matcher port is available
    let matchedOpenDocumentId: string | undefined;
    if (this.deps.openDocMatcher && finalDate && finalAmount !== "0.00") {
      const matches = await this.deps.openDocMatcher.findCandidateMatches({
        orgId: input.orgId,
        entityId: input.entityId,
        amount: finalAmount,
        currency: finalCurrency,
        slipDate: finalDate,
      });
      if (matches[0]) {
        matchedOpenDocumentId = matches[0].documentId;
        rawFields.matchedOpenDocument = matches[0];
      }
    }

    return {
      ...(candidate?.vendorName ? { vendorName: candidate.vendorName } : {}),
      ...(candidate?.vendorTaxId ? { vendorTaxId: candidate.vendorTaxId } : {}),
      ...(finalDate ? { docDate: finalDate } : {}),
      ...(candidate?.docNumber ? { docNumber: candidate.docNumber } : {}),
      currency: finalCurrency,
      amount: finalAmount,
      confidence: finalConfidence,
      warnings,
      rawFields,
      ...(matchedOpenDocumentId ? { matchedOpenDocumentId } : {}),
    };
  }
}
