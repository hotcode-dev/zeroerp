import { describe, expect, test } from "bun:test";
import { PDFDocument } from "pdf-lib";
import {
  assertSafeHttpsEndpoint,
  createDocumentSignerFromEnv,
  DevEphemeralDocumentSigner,
  HttpPeppolAccessPointTransport,
  PdfLibPdfA3Embedder,
  verifyEnvelopedXmlSignature,
} from "../src/index.ts";

describe("Phase 2C.2 — @zeroerp/einvoice (PDF/A-3 COS, XMLDSig, PEPPOL SSRF)", () => {
  test("embeds XML into PDF/A-3 with /AF catalog array and /AFRelationship /Alternative", async () => {
    const basePdf = await PDFDocument.create();
    basePdf.addPage([595, 842]);
    const baseBytes = await basePdf.save({ useObjectStreams: false });

    const embedder = new PdfLibPdfA3Embedder();
    const xmlBytes = new TextEncoder().encode("<Invoice><ID>INV-001</ID></Invoice>");
    const embeddedBytes = await embedder.embedXml(baseBytes, {
      filename: "ETDA-invoice.xml",
      xmlBytes,
      mimeType: "application/xml",
      description: "ETDA e-Tax Invoice XML",
    });

    const rawText = new TextDecoder("latin1").decode(embeddedBytes);
    expect(rawText).toContain("/AF");
    expect(rawText).toContain("/AFRelationship /Alternative");
    expect(rawText).toContain("ETDA-invoice.xml");
    expect(rawText).toContain("/EmbeddedFile");
  });

  test("signs and verifies enveloped XMLDSig and detects tampering", async () => {
    const signer = new DevEphemeralDocumentSigner();
    const xml = `<?xml version="1.0" encoding="UTF-8"?><Invoice><ID>INV-001</ID><Total>1070.00</Total></Invoice>`;
    const { signedXml, signatureFingerprint } = await signer.signXml(xml);

    expect(signatureFingerprint).toHaveLength(64);
    expect(signedXml).toContain("<ds:Signature");
    expect(verifyEnvelopedXmlSignature(signedXml, signer.getPublicKeyPem())).toBe(true);

    const tampered = signedXml.replace("1070.00", "9999.00");
    expect(verifyEnvelopedXmlSignature(tampered, signer.getPublicKeyPem())).toBe(false);
  });

  test("fails closed in production when no PEM signer or explicit dev override is set", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevAllow = process.env.ZEROERP_EINVOICE_ALLOW_DEV_SIGNER;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.ZEROERP_EINVOICE_ALLOW_DEV_SIGNER;
      expect(createDocumentSignerFromEnv()).toBeNull();
    } finally {
      if (prevEnv !== undefined) {
        process.env.NODE_ENV = prevEnv;
      } else {
        delete process.env.NODE_ENV;
      }
      if (prevAllow !== undefined) process.env.ZEROERP_EINVOICE_ALLOW_DEV_SIGNER = prevAllow;
    }
  });

  test("blocks non-HTTPS and private IP SSRF endpoints, and supports deterministic mock transport", async () => {
    await expect(assertSafeHttpsEndpoint("http://ap.example.com/submit")).rejects.toThrow(
      "SSRF_BLOCKED",
    );
    await expect(assertSafeHttpsEndpoint("https://169.254.169.254/latest")).rejects.toThrow(
      "SSRF_BLOCKED",
    );
    await expect(assertSafeHttpsEndpoint("https://127.0.0.1/submit")).rejects.toThrow(
      "SSRF_BLOCKED",
    );

    const transport = new HttpPeppolAccessPointTransport();
    const res = await transport.submit({
      idempotencyKey: "a".repeat(64),
      format: "ubl21_peppol",
      xmlBytes: new TextEncoder().encode("<Invoice/>"),
      recipientEndpointId: "0088:1234567890123",
    });
    expect(res.status).toBe("submitted");
    expect(res.transportRef).toStartWith("mock-ubl21_peppol-");
  });
});
