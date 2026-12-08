import type { DocumentExtractorPort, ExtractedDraftCandidate } from "@zeroerp/contracts/server";

/**
 * Deterministic zero-cost extractor for `ZEROERP_AI_MODE=mock`, local dev, and automated E2E tests.
 */
export class MockDocumentExtractor implements DocumentExtractorPort {
  async extract(input: {
    orgId: string;
    entityId: string;
    bytes: Uint8Array;
    mimeType: string;
    filename?: string;
    sha256: string;
  }): Promise<ExtractedDraftCandidate> {
    const today = new Date().toISOString().slice(0, 10);
    const shortHash = input.sha256.slice(0, 6).toUpperCase();
    const isLowConfidence = input.filename?.toLowerCase().includes("blurry") ?? false;

    return {
      vendorName: "Demo Cloud Vendor",
      docDate: today,
      docNumber: `MOCK-${shortHash}`,
      currency: "THB",
      amount: "1250.00",
      confidence: isLowConfidence ? 0.62 : 0.96,
      warnings: isLowConfidence
        ? [
            {
              code: "LOW_CONFIDENCE",
              message: "Mock blurry receipt triggered low-confidence review.",
              field: "amount",
            },
          ]
        : [],
      rawFields: {
        extractor: "mock",
        filename: input.filename ?? null,
        lines: [{ description: "Demo Cloud Hosting", amount: "1250.00" }],
      },
    };
  }
}
