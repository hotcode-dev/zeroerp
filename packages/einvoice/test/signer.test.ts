import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { DevEphemeralDocumentSigner, PemXmlDocumentSigner } from "../src/index.ts";

/**
 * Test-only self-signed fixture certificate (public material). The matching private key is
 * deliberately NOT used here: these tests assert signature-block STRUCTURE, per-signer
 * metadata, and cross-signer pipeline identity. Cryptographic round-trip verification of the
 * shared `signEnveloped` signing pipeline is already covered by the Dev-signer sign→verify→
 * tamper test in einvoice.test.ts, so a fresh runtime key per signer is sufficient here.
 */
const TEST_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDTTCCAjWgAwIBAgIUKtore+1IVybc7FwBd4A0ZPR1MOgwDQYJKoZIhvcNAQEL
BQAwNTEhMB8GA1UEAwwYWmVyb0VSUCBVbml0IFRlc3QgU2lnbmVyMRAwDgYDVQQK
DAdaZXJvRVJQMCAXDTI3MDEwMTE0NTczOFoYDzIxMjYxMjA4MTQ1NzM4WjA1MSEw
HwYDVQQDDBhaZXJvRVJQIFVuaXQgVGVzdCBTaWduZXIxEDAOBgNVBAoMB1plcm9F
UlAwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCoA+NbwSgQivoVbNIA
3URgqAzJbnm71hdWWojMAl3n7sCSe6Tkv/pLIWNeswnzCRJxTj3aNenUKpVnPp9A
NGPXahGvCRZgy8AD9XpgI8mFV1w884fTgcAH/sW1Ktt/vgp0PYTlTwQHKD7na2UR
q7MHw4RWn01FfSriBBw3cHLaY42z+04IbTvKyv4qmVdu+D1IjCjPsSc4BqAHvjM7
Q4csPuIYFxR4rbUfL9dle2iYLZw3YZfmXV8hxvLxzr/2FPlRMbj0OSYGNX8FMqNO
R9Wptu8wDN3dwNsItxIjoPPEpNAgyy46WWVlq55D9xuPiE3ieJAhGg2b89XCEQfV
j0BRAgMBAAGjUzBRMB0GA1UdDgQWBBTL2B8oVRPYLqIE9nrC5jyVrYhPfzAfBgNV
HSMEGDAWgBTL2B8oVRPYLqIE9nrC5jyVrYhPfzAPBgNVHRMBAf8EBTADAQH/MA0G
CSqGSIb3DQEBCwUAA4IBAQAHnHODJnCJ4cJ85b9r/IC9JgtwkZPiufdp5pHSk2sD
kA9LcO4VzHboKseH4FzhcBxFJrogTwXn6ivwJ0C/jAWqflBhIdgOk1R0RivC0wWY
fKD3IVmxz5N6aNLfElkErwav688jj/Wbux/H+Xwmt8fRqr+OkMzACHE8MuRii3BZ
Q+em+OH0HO3TCd3FqHUikeD9bZx+8w6iX7GLVx/ht8GMpyRhnsIgf7x9HA4TBZO7
Pj+kt8o/NOmgrI+q54xYauKBa2jUhf7hxKZN8tOob3lCGtr9f0avi2wzMHdewjcY
/05Tfm3QsMIH29WBj4OA7DzpA9cywuGmxmay8glE1uw5
-----END CERTIFICATE-----`;

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?><Invoice><ID>INV-001</ID><Total>1070.00</Total></Invoice>`;

function freshPrivateKeyPem(): string {
  return generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
}

function signedInfoOf(signedXml: string): string {
  return /<ds:SignedInfo\b[\s\S]*?<\/ds:SignedInfo>/.exec(signedXml)?.[0] ?? "";
}

describe("einvoice signers — shared signEnveloped pipeline (Pem vs DevEphemeral dedupe)", () => {
  test("PemXmlDocumentSigner emits X509Certificate KeyInfo (no KeyName) with cert-derived metadata", async () => {
    const signer = new PemXmlDocumentSigner({
      certPem: TEST_CERT_PEM,
      privateKeyPem: freshPrivateKeyPem(),
    });
    const x509 = new X509Certificate(TEST_CERT_PEM);
    const { signedXml, signatureFingerprint, certSubject } = await signer.signXml(SAMPLE_XML);

    expect(signedXml).toContain("<ds:Signature");
    expect(signedXml).toContain("<ds:X509Certificate>");
    expect(signedXml).not.toContain("<ds:KeyName>");
    expect(signatureFingerprint).toBe(x509.fingerprint256.replace(/:/g, "").toLowerCase());
    expect(certSubject).toBe(x509.subject);
  });

  test("both signers share one digest/canonicalization pipeline — SignedInfo is byte-identical; KeyInfo shapes stay distinct", async () => {
    const pem = new PemXmlDocumentSigner({
      certPem: TEST_CERT_PEM,
      privateKeyPem: freshPrivateKeyPem(),
    });
    const dev = new DevEphemeralDocumentSigner();

    const pemOut = await pem.signXml(SAMPLE_XML);
    const devOut = await dev.signXml(SAMPLE_XML);

    // Same input XML ⇒ identical SignedInfo (digest + canonicalization) regardless of signer,
    // proving the shared pipeline cannot drift between the two implementations.
    const pemInfo = signedInfoOf(pemOut.signedXml);
    const devInfo = signedInfoOf(devOut.signedXml);
    expect(pemInfo).not.toBe("");
    expect(pemInfo).toBe(devInfo);

    // Each signer keeps its distinct, correct KeyInfo shape.
    expect(pemOut.signedXml).toContain("<ds:X509Certificate>");
    expect(pemOut.signedXml).not.toContain("<ds:KeyName>");
    expect(devOut.signedXml).toContain("<ds:KeyName>");
    expect(devOut.signedXml).toContain("<ds:X509Certificate>");
  });
});
