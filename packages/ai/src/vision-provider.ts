import { GoogleGenAI } from "@google/genai";
import { CurrencyCodeSchema, DecimalStringSchema, FiscalDateSchema } from "@zeroerp/contracts";
import sharp from "sharp";
import { z } from "zod";

export const VisionExtractedLineSchema = z.object({
  description: z.string().min(1),
  amount: DecimalStringSchema,
});

export const VisionExtractionSchema = z.object({
  vendorName: z.string().min(1).optional(),
  vendorTaxId: z.string().min(1).optional(),
  docDate: FiscalDateSchema.optional(),
  docNumber: z.string().min(1).optional(),
  currency: CurrencyCodeSchema.default("THB"),
  amount: DecimalStringSchema,
  confidence: z.number().min(0).max(1),
  lines: z.array(VisionExtractedLineSchema).optional(),
});

export type VisionExtractionResult = z.infer<typeof VisionExtractionSchema>;

export interface VisionProviderOutput {
  result: VisionExtractionResult;
  inputTokens: number;
  outputTokens: number;
}

export interface VisionProvider {
  extractFromDocument(input: {
    bytes: Uint8Array;
    mimeType: string;
    model: string;
    extractedTextHint?: string;
  }): Promise<VisionProviderOutput>;
}

const MAX_IMAGE_DIMENSION = 2048;

const EXTRACTION_PROMPT = [
  "Extract structured accounting receipt/invoice fields as strict JSON.",
  "Return ONLY a JSON object with keys: vendorName (string, optional), vendorTaxId (string, optional),",
  "docDate (YYYY-MM-DD, optional), docNumber (string, optional), currency (3-letter ISO code, default THB),",
  "amount (decimal string, e.g. '1250.00'), confidence (number 0..1),",
  "lines (array of { description, amount }, optional).",
  "Never invent values not visible in the document; lower confidence below 0.85 when any core field is uncertain.",
].join(" ");

/**
 * Downscales large mobile photos to max 2048px longest edge to prevent worker OOM and lower token cost.
 */
export async function downscaleImageIfNeeded(
  bytes: Uint8Array,
  mimeType: string,
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (!mimeType.startsWith("image/") || mimeType === "image/svg+xml") {
    return { bytes, mimeType };
  }
  try {
    const img = sharp(bytes);
    const meta = await img.metadata();
    if (
      (meta.width && meta.width > MAX_IMAGE_DIMENSION) ||
      (meta.height && meta.height > MAX_IMAGE_DIMENSION)
    ) {
      const resized = await img
        .resize({
          width: MAX_IMAGE_DIMENSION,
          height: MAX_IMAGE_DIMENSION,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: 85 })
        .toBuffer();
      return { bytes: new Uint8Array(resized), mimeType: "image/jpeg" };
    }
  } catch {
    // Non-decodable/synthetic image bytes pass through untouched.
  }
  return { bytes, mimeType };
}

export class GeminiVisionProvider implements VisionProvider {
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async extractFromDocument(input: {
    bytes: Uint8Array;
    mimeType: string;
    model: string;
    extractedTextHint?: string;
  }): Promise<VisionProviderOutput> {
    const prepared = await downscaleImageIfNeeded(input.bytes, input.mimeType);
    const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [
      {
        text: input.extractedTextHint
          ? `${EXTRACTION_PROMPT}\n\nExtracted text hint:\n${input.extractedTextHint.slice(0, 4000)}`
          : EXTRACTION_PROMPT,
      },
      {
        inlineData: {
          data: Buffer.from(prepared.bytes).toString("base64"),
          mimeType: prepared.mimeType,
        },
      },
    ];

    const response = await this.ai.models.generateContent({
      model: input.model,
      contents: [{ role: "user", parts }],
      config: {
        responseMimeType: "application/json",
        temperature: 0,
      },
    });

    const rawText = response.text ?? "{}";
    const parsed = VisionExtractionSchema.parse(JSON.parse(rawText));
    return {
      result: parsed,
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }
}
