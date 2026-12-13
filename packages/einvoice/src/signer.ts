import {
  createHash,
  createPrivateKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  X509Certificate,
} from "node:crypto";
import { readFileSync } from "node:fs";
import type { DocumentSignerPort } from "@zeroerp/contracts/server";

const XMLDSIG_NS = "http://www.w3.org/2000/09/xmldsig#";

function sha256Base64(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("base64");
}

function stripPemHeaders(pem: string): string {
  return pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
}

function canonicalizeSignedInfo(digestValueB64: string): string {
  return (
    `<ds:SignedInfo xmlns:ds="${XMLDSIG_NS}">` +
    `<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>` +
    `<ds:Reference URI="">` +
    `<ds:Transforms>` +
    `<ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform>` +
    `<ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:Transform>` +
    `</ds:Transforms>` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod>` +
    `<ds:DigestValue>${digestValueB64}</ds:DigestValue>` +
    `</ds:Reference>` +
    `</ds:SignedInfo>`
  );
}

function injectEnvelopedSignature(xml: string, signatureBlock: string): string {
  const lastCloseIdx = xml.lastIndexOf("</");
  if (lastCloseIdx === -1) {
    throw new Error("Invalid XML document: missing root closing tag.");
  }
  return `${xml.slice(0, lastCloseIdx)}${signatureBlock}${xml.slice(lastCloseIdx)}`;
}

/**
 * Native `node:crypto` PEM X.509 XMLDSig signer (RSA-SHA256, enveloped-signature).
 * Operators convert `.p12`/`.pfx` to PEM at provisioning time via `openssl pkcs12`,
 * avoiding legacy PBES1/PBES2 incompatibilities in JS PKCS#12 parsers.
 */
export class PemXmlDocumentSigner implements DocumentSignerPort {
  readonly signerId: string;
  private readonly privateKeyPem: string;
  private readonly certPem: string;
  private readonly certFingerprint: string;
  private readonly certSubject: string;

  constructor(input: {
    signerId?: string;
    certPem: string;
    privateKeyPem: string;
    passphrase?: string;
  }) {
    this.signerId = input.signerId ?? "pem-x509";
    this.certPem = input.certPem;
    const keyObj = createPrivateKey({
      key: input.privateKeyPem,
      ...(input.passphrase ? { passphrase: input.passphrase } : {}),
    });
    this.privateKeyPem = keyObj.export({ type: "pkcs8", format: "pem" }).toString();

    const x509 = new X509Certificate(input.certPem);
    this.certFingerprint = x509.fingerprint256.replace(/:/g, "").toLowerCase();
    this.certSubject = x509.subject;
  }

  async signXml(xml: string): Promise<{
    signedXml: string;
    signatureFingerprint: string;
    certSubject: string;
  }> {
    const normalized = xml.trim();
    const digestB64 = sha256Base64(Buffer.from(normalized, "utf8"));
    const signedInfo = canonicalizeSignedInfo(digestB64);

    const signer = createSign("RSA-SHA256");
    signer.update(signedInfo, "utf8");
    signer.end();
    const sigValueB64 = signer.sign(this.privateKeyPem, "base64");
    const certB64 = stripPemHeaders(this.certPem);

    const signatureBlock =
      `<ds:Signature xmlns:ds="${XMLDSIG_NS}">` +
      signedInfo +
      `<ds:SignatureValue>${sigValueB64}</ds:SignatureValue>` +
      `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certB64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
      `</ds:Signature>`;

    return {
      signedXml: injectEnvelopedSignature(normalized, signatureBlock),
      signatureFingerprint: this.certFingerprint,
      certSubject: this.certSubject,
    };
  }
}

/**
 * Ephemeral in-memory RSA-2048 XMLDSig signer for local development and tests.
 * Fails closed when `NODE_ENV === "production"` unless `ZEROERP_EINVOICE_ALLOW_DEV_SIGNER=true`.
 */
export class DevEphemeralDocumentSigner implements DocumentSignerPort {
  readonly signerId = "dev-ephemeral";
  private readonly privateKeyPem: string;
  private readonly publicKeyPem: string;
  private readonly fingerprint: string;

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    this.publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    this.fingerprint = createHash("sha256").update(this.publicKeyPem).digest("hex");
  }

  getPublicKeyPem(): string {
    return this.publicKeyPem;
  }

  async signXml(xml: string): Promise<{
    signedXml: string;
    signatureFingerprint: string;
    certSubject: string;
  }> {
    const normalized = xml.trim();
    const digestB64 = sha256Base64(Buffer.from(normalized, "utf8"));
    const signedInfo = canonicalizeSignedInfo(digestB64);

    const signer = createSign("RSA-SHA256");
    signer.update(signedInfo, "utf8");
    signer.end();
    const sigValueB64 = signer.sign(this.privateKeyPem, "base64");
    const pubB64 = stripPemHeaders(this.publicKeyPem);

    const signatureBlock =
      `<ds:Signature xmlns:ds="${XMLDSIG_NS}">` +
      signedInfo +
      `<ds:SignatureValue>${sigValueB64}</ds:SignatureValue>` +
      `<ds:KeyInfo><ds:KeyName>dev-ephemeral:${this.fingerprint.slice(0, 16)}</ds:KeyName><ds:X509Data><ds:X509Certificate>${pubB64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
      `</ds:Signature>`;

    return {
      signedXml: injectEnvelopedSignature(normalized, signatureBlock),
      signatureFingerprint: this.fingerprint,
      certSubject: "CN=ZeroERP Dev Ephemeral Signer",
    };
  }
}

/**
 * Verifies an enveloped XMLDSig signature produced by `PemXmlDocumentSigner` or `DevEphemeralDocumentSigner`.
 */
export function verifyEnvelopedXmlSignature(
  signedXml: string,
  publicKeyOrCertPem: string,
): boolean {
  const sigMatch = /<ds:Signature\b[^>]*>([\s\S]*?)<\/ds:Signature>/.exec(signedXml);
  if (!sigMatch) return false;
  const fullSigBlock = sigMatch[0];
  const inner = sigMatch[1] ?? "";
  const signedInfoMatch = /<ds:SignedInfo\b[^>]*>[\s\S]*?<\/ds:SignedInfo>/.exec(inner);
  const digestMatch = /<ds:DigestValue>([^<]+)<\/ds:DigestValue>/.exec(inner);
  const sigValMatch = /<ds:SignatureValue>([^<]+)<\/ds:SignatureValue>/.exec(inner);
  if (!signedInfoMatch || !digestMatch || !sigValMatch) return false;

  const unsignedXml = signedXml.replace(fullSigBlock, "").trim();
  const computedDigest = sha256Base64(Buffer.from(unsignedXml, "utf8"));
  if (computedDigest !== digestMatch[1]?.trim()) return false;

  const verifier = createVerify("RSA-SHA256");
  verifier.update(signedInfoMatch[0], "utf8");
  verifier.end();
  return verifier.verify(publicKeyOrCertPem, sigValMatch[1]!.trim(), "base64");
}

export function createDocumentSignerFromEnv(): DocumentSignerPort | null {
  const certPath = process.env.ZEROERP_EINVOICE_CERT_PEM_PATH?.trim();
  const keyPath = process.env.ZEROERP_EINVOICE_KEY_PEM_PATH?.trim();
  if (certPath && keyPath) {
    return new PemXmlDocumentSigner({
      certPem: readFileSync(certPath, "utf8"),
      privateKeyPem: readFileSync(keyPath, "utf8"),
      ...(process.env.ZEROERP_EINVOICE_KEY_PASSPHRASE
        ? { passphrase: process.env.ZEROERP_EINVOICE_KEY_PASSPHRASE }
        : {}),
    });
  }
  if (
    process.env.NODE_ENV === "production" &&
    process.env.ZEROERP_EINVOICE_ALLOW_DEV_SIGNER !== "true"
  ) {
    // Fail closed in production when no PEM certificate is provisioned
    return null;
  }
  return new DevEphemeralDocumentSigner();
}
