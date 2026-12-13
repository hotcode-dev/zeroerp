import { createHash } from "node:crypto";
import { newUuidV7, type UUIDv7 } from "@zeroerp/contracts";
import type {
  BlobStore,
  DocumentSignerPort,
  EInvoiceDocumentInput,
  EInvoiceFormat,
  EInvoiceSubmissionStatus,
  EInvoiceTransportPort,
  PdfA3EmbedderPort,
  PdfRendererPort,
} from "@zeroerp/contracts/server";
import { runInOrgTx, type ZeroErpKysely } from "@zeroerp/db";
import type { LocalizationPackRegistry } from "./pack-registry.ts";

export class EInvoiceServiceError extends Error {
  constructor(
    readonly code:
      | "DOCUMENT_NOT_FOUND"
      | "EINVOICE_NOT_SUPPORTED"
      | "EINVOICE_ALREADY_SUBMITTED"
      | "EINVOICE_NOT_FOUND"
      | "EINVOICE_PDFA3_NOT_AVAILABLE"
      | "EINVOICE_SIGNER_UNAVAILABLE",
    message: string,
    readonly httpStatus: 404 | 409 | 422 | 503,
  ) {
    super(message);
    this.name = "EInvoiceServiceError";
  }
}

export interface EInvoiceSubmissionRecord {
  id: UUIDv7;
  orgId: UUIDv7;
  entityId: UUIDv7;
  commercialDocumentId: UUIDv7;
  format: EInvoiceFormat;
  status: EInvoiceSubmissionStatus;
  xmlBlobKey: string;
  pdfa3BlobKey: string | null;
  xmlSha256: string;
  signatureFingerprint: string | null;
  transportRef: string | null;
  warnings: string[];
  validationReport: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

const ELIGIBLE_DOC_STATUSES = new Set(["posted", "partially_paid", "paid"]);

function toIsoString(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapSubmissionRow(row: {
  id: string;
  org_id: string;
  entity_id: string;
  commercial_document_id: string;
  format: string;
  status: string;
  xml_blob_key: string;
  pdfa3_blob_key: string | null;
  xml_sha256: string;
  signature_fingerprint: string | null;
  transport_ref: string | null;
  warnings_jsonb: unknown;
  validation_report_jsonb: unknown;
  created_at: Date | string;
  updated_at: Date | string;
}): EInvoiceSubmissionRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    entityId: row.entity_id,
    commercialDocumentId: row.commercial_document_id,
    format: row.format as EInvoiceFormat,
    status: row.status as EInvoiceSubmissionStatus,
    xmlBlobKey: row.xml_blob_key,
    pdfa3BlobKey: row.pdfa3_blob_key,
    xmlSha256: row.xml_sha256,
    signatureFingerprint: row.signature_fingerprint,
    transportRef: row.transport_ref,
    warnings: Array.isArray(row.warnings_jsonb) ? (row.warnings_jsonb as string[]) : [],
    validationReport:
      row.validation_report_jsonb && typeof row.validation_report_jsonb === "object"
        ? (row.validation_report_jsonb as Record<string, unknown>)
        : {},
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export class EInvoiceService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly blobStore: BlobStore,
    private readonly packRegistry: LocalizationPackRegistry,
    private readonly adapters: {
      pdfRenderer?: PdfRendererPort;
      pdfA3Embedder?: PdfA3EmbedderPort;
      documentSigner?: DocumentSignerPort | null;
      eInvoiceTransport?: EInvoiceTransportPort;
    } = {},
  ) {}

  async getLatestSubmission(
    orgId: UUIDv7,
    entityId: UUIDv7,
    documentId: UUIDv7,
  ): Promise<EInvoiceSubmissionRecord | null> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const row = await tx
        .selectFrom("ops.einvoice_submissions")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("commercial_document_id", "=", documentId)
        .orderBy("created_at", "desc")
        .executeTakeFirst();
      return row ? mapSubmissionRow(row) : null;
    });
  }

  private async readBlobBytes(blobKey: string): Promise<Uint8Array> {
    const stream = await this.blobStore.getStream(blobKey);
    if (!stream) {
      throw new EInvoiceServiceError(
        "EINVOICE_NOT_FOUND",
        "Archived e-invoice blob not found.",
        404,
      );
    }
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async getXmlBytes(
    orgId: UUIDv7,
    entityId: UUIDv7,
    documentId: UUIDv7,
  ): Promise<{ bytes: Uint8Array; filename: string; sha256: string }> {
    const sub = await this.getLatestSubmission(orgId, entityId, documentId);
    if (!sub) {
      throw new EInvoiceServiceError(
        "EINVOICE_NOT_FOUND",
        "No e-invoice has been generated for this document.",
        404,
      );
    }
    const bytes = await this.readBlobBytes(sub.xmlBlobKey);
    const filename =
      sub.format === "etda_cii_pdfa3"
        ? `ETDA-${documentId.slice(-8)}.xml`
        : `UBL21-${documentId.slice(-8)}.xml`;
    return { bytes, filename, sha256: sub.xmlSha256 };
  }

  async getPdfA3Bytes(
    orgId: UUIDv7,
    entityId: UUIDv7,
    documentId: UUIDv7,
  ): Promise<{ bytes: Uint8Array; filename: string }> {
    const sub = await this.getLatestSubmission(orgId, entityId, documentId);
    if (!sub) {
      throw new EInvoiceServiceError(
        "EINVOICE_NOT_FOUND",
        "No e-invoice has been generated for this document.",
        404,
      );
    }
    if (!sub.pdfa3BlobKey) {
      throw new EInvoiceServiceError(
        "EINVOICE_PDFA3_NOT_AVAILABLE",
        "PDF/A-3 artifact is not available for this e-invoice format.",
        404,
      );
    }
    const bytes = await this.readBlobBytes(sub.pdfa3BlobKey);
    return { bytes, filename: `einvoice-${documentId.slice(-8)}-pdfa3.pdf` };
  }

  async generateOrSubmit(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    documentId: UUIDv7;
    userId: UUIDv7;
    regenerate?: boolean;
    transmit?: boolean;
    recipientEndpointId?: string;
  }): Promise<{ submission: EInvoiceSubmissionRecord; created: boolean }> {
    const regenerate = Boolean(input.regenerate);
    const transmit = Boolean(input.transmit);

    // 1. Load document snapshot, lines, tax lines, entity, counterparty, and existing active submission
    const loaded = await runInOrgTx(this.db, input.orgId, async (tx) => {
      const doc = await tx
        .selectFrom("ops.commercial_documents")
        .selectAll()
        .where("id", "=", input.documentId)
        .where("entity_id", "=", input.entityId)
        .executeTakeFirst();
      if (!doc) {
        throw new EInvoiceServiceError("DOCUMENT_NOT_FOUND", "Commercial document not found.", 404);
      }
      if (!ELIGIBLE_DOC_STATUSES.has(doc.status)) {
        throw new EInvoiceServiceError(
          "EINVOICE_NOT_SUPPORTED",
          `E-invoices can only be generated for posted or paid documents (current status: ${doc.status}).`,
          422,
        );
      }

      const entity = await tx
        .selectFrom("sys.entities")
        .selectAll()
        .where("id", "=", input.entityId)
        .executeTakeFirstOrThrow();

      const contact = await tx
        .selectFrom("ops.contacts")
        .selectAll()
        .where("id", "=", doc.contact_id)
        .where("entity_id", "=", input.entityId)
        .executeTakeFirstOrThrow();

      const lines = await tx
        .selectFrom("ops.commercial_document_lines")
        .selectAll()
        .where("document_id", "=", doc.id)
        .orderBy("line_no", "asc")
        .execute();

      const taxLines = await tx
        .selectFrom("ops.document_tax_lines")
        .selectAll()
        .where("document_id", "=", doc.id)
        .execute();

      const pack = this.packRegistry.get(doc.pack_id);
      if (!pack.eInvoiceSerializer) {
        throw new EInvoiceServiceError(
          "EINVOICE_NOT_SUPPORTED",
          `Localization pack '${doc.pack_id}' does not support e-invoicing.`,
          422,
        );
      }

      const existing = await tx
        .selectFrom("ops.einvoice_submissions")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("commercial_document_id", "=", doc.id)
        .where("format", "=", pack.eInvoiceSerializer.format)
        .where("status", "<>", "rejected")
        .executeTakeFirst();

      return { doc, entity, contact, lines, taxLines, pack, existing };
    });

    const serializer = loaded.pack.eInvoiceSerializer!;
    const format = serializer.format;

    // 2. Check reuse / conflict rules
    if (loaded.existing) {
      if (regenerate && ["submitted", "accepted", "submitting"].includes(loaded.existing.status)) {
        throw new EInvoiceServiceError(
          "EINVOICE_ALREADY_SUBMITTED",
          "Cannot regenerate an e-invoice that is already submitting, submitted, or accepted.",
          409,
        );
      }
      if (!regenerate) {
        let current = mapSubmissionRow(loaded.existing);
        if (transmit && (current.status === "generated" || current.status === "signed")) {
          current = await this.transmitExisting(input.orgId, current, input.recipientEndpointId);
        }
        return { submission: current, created: false };
      }
    }

    // 3. Serialize XML (pure, deterministic)
    const issuerSnap = (loaded.doc.issuer_snapshot_jsonb ?? {}) as Record<string, unknown>;
    const docExt = (loaded.doc.ext ?? {}) as Record<string, unknown>;
    const contactExt = (loaded.contact.ext ?? {}) as Record<string, unknown>;
    const serializerInput: EInvoiceDocumentInput = {
      documentId: loaded.doc.id,
      docNumber: loaded.doc.doc_number,
      docType: loaded.doc.doc_type as EInvoiceDocumentInput["docType"],
      issueDate: String(loaded.doc.issue_date).slice(0, 10),
      ...(loaded.doc.due_date ? { dueDate: String(loaded.doc.due_date).slice(0, 10) } : {}),
      currency: loaded.doc.currency,
      taxRegime: loaded.doc.tax_regime as EInvoiceDocumentInput["taxRegime"],
      subtotalTx: String(loaded.doc.subtotal_tx),
      taxTotalTx: String(loaded.doc.tax_total_tx),
      grandTotalTx: String(loaded.doc.grand_total_tx),
      ...(typeof docExt.notes === "string" ? { notes: docExt.notes } : {}),
      seller: {
        legalName: String(issuerSnap.legalName ?? loaded.entity.legal_name),
        ...(typeof issuerSnap.taxId === "string" || loaded.entity.tax_id
          ? { taxId: String(issuerSnap.taxId ?? loaded.entity.tax_id) }
          : {}),
        branchCode: String(issuerSnap.branchCode ?? loaded.entity.branch_code ?? "00000"),
        ...(typeof issuerSnap.address === "string" ? { address: issuerSnap.address } : {}),
        countryCode: loaded.pack.countryCode === "XX" ? "US" : loaded.pack.countryCode,
      },
      buyer: {
        legalName: loaded.contact.name,
        ...(loaded.contact.tax_id ? { taxId: loaded.contact.tax_id } : {}),
        ...(typeof contactExt.branchCode === "string" ? { branchCode: contactExt.branchCode } : {}),
        ...(typeof contactExt.address === "string" ? { address: contactExt.address } : {}),
        ...(typeof contactExt.countryCode === "string"
          ? { countryCode: contactExt.countryCode }
          : {}),
        ...(typeof contactExt.peppolEndpointId === "string"
          ? { peppolEndpointId: contactExt.peppolEndpointId }
          : {}),
        ...(typeof contactExt.peppolSchemeId === "string"
          ? { peppolSchemeId: contactExt.peppolSchemeId }
          : {}),
      },
      lines: loaded.lines.map((l) => ({
        lineNo: l.line_no,
        description: l.description,
        quantity: String(l.quantity),
        unitPriceTx: String(l.unit_price_tx),
        lineAmountTx: String(l.line_amount_tx),
      })),
      taxLines: loaded.taxLines.map((t) => ({
        taxType: t.tax_type,
        taxRate: String(t.tax_rate),
        taxableBaseTx: String(t.taxable_base_tx),
        taxAmountTx: String(t.tax_amount_tx),
      })),
    };

    let serialized: ReturnType<typeof serializer.serialize>;
    try {
      serialized = serializer.serialize(serializerInput);
    } catch (err) {
      throw new EInvoiceServiceError(
        "EINVOICE_NOT_SUPPORTED",
        err instanceof Error ? err.message : "Document cannot be serialized to e-invoice XML.",
        422,
      );
    }

    // 4. Sign XML when DocumentSignerPort is configured
    let finalXml = serialized.xml;
    let signatureFingerprint: string | null = null;
    let status: EInvoiceSubmissionStatus = "generated";
    const validationReport: Record<string, unknown> = {
      format,
      xmlFilename: serialized.xmlFilename,
    };

    if (this.adapters.documentSigner) {
      const signed = await this.adapters.documentSigner.signXml(serialized.xml);
      finalXml = signed.signedXml;
      signatureFingerprint = signed.signatureFingerprint;
      status = "signed";
      validationReport.signerId = this.adapters.documentSigner.signerId;
      validationReport.certSubject = signed.certSubject;
    }

    const xmlBytes = new TextEncoder().encode(finalXml);
    const xmlPut = await this.blobStore.put(
      input.orgId,
      input.entityId,
      xmlBytes,
      "application/xml",
    );

    // 5. Render Typst PDF/A-3b & embed XML only for ETDA PDF/A-3 when template + renderer + embedder exist
    let pdfa3BlobKey: string | null = null;
    if (
      format === "etda_cii_pdfa3" &&
      loaded.pack.resolveDocumentTemplate &&
      this.adapters.pdfRenderer &&
      this.adapters.pdfA3Embedder
    ) {
      const templateKind =
        loaded.doc.doc_type === "credit_note"
          ? "credit_note"
          : loaded.doc.doc_type === "receipt"
            ? "tax_invoice_receipt"
            : "invoice";
      const templateSpec = loaded.pack.resolveDocumentTemplate(templateKind);
      try {
        const rawPdfA3 = await this.adapters.pdfRenderer.render({
          templatePath: templateSpec.templatePath,
          rootDir: templateSpec.rootDir,
          fontDirs: templateSpec.fontDirs,
          data: this.buildCommercialDocumentPdfData(serializerInput),
          pdfStandard: "a-3b",
        });
        const embeddedPdf = await this.adapters.pdfA3Embedder.embedXml(rawPdfA3, {
          filename: serialized.xmlFilename,
          xmlBytes,
          mimeType: "application/xml",
          description: `ZeroERP ${format} E-Invoice XML`,
        });
        const pdfPut = await this.blobStore.put(
          input.orgId,
          input.entityId,
          embeddedPdf,
          "application/pdf",
        );
        pdfa3BlobKey = pdfPut.blobKey;
        validationReport.pdfA3Embedded = true;
      } catch (err) {
        validationReport.pdfA3Warning =
          err instanceof Error ? err.message : "Typst PDF/A-3 render skipped.";
      }
    }

    const idempotencyKey = createHash("sha256")
      .update(`${input.entityId}:${input.documentId}:${format}:${xmlPut.sha256}`)
      .digest("hex");

    // 6. Persist submission atomically
    const { saved, created } = await runInOrgTx(this.db, input.orgId, async (tx) => {
      const lockedExisting = await tx
        .selectFrom("ops.einvoice_submissions")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("commercial_document_id", "=", input.documentId)
        .where("format", "=", format)
        .where("status", "<>", "rejected")
        .forUpdate()
        .executeTakeFirst();

      if (lockedExisting) {
        if (["submitted", "accepted", "submitting"].includes(lockedExisting.status)) {
          throw new EInvoiceServiceError(
            "EINVOICE_ALREADY_SUBMITTED",
            "Cannot regenerate an e-invoice that is already submitted or accepted.",
            409,
          );
        }
        const updated = await tx
          .updateTable("ops.einvoice_submissions")
          .set({
            status,
            xml_blob_key: xmlPut.blobKey,
            pdfa3_blob_key: pdfa3BlobKey,
            xml_sha256: xmlPut.sha256,
            signature_fingerprint: signatureFingerprint,
            idempotency_key: idempotencyKey,
            warnings_jsonb: JSON.stringify(serialized.warnings),
            validation_report_jsonb: JSON.stringify(validationReport),
          })
          .where("id", "=", lockedExisting.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        return { saved: mapSubmissionRow(updated), created: false };
      }

      const inserted = await tx
        .insertInto("ops.einvoice_submissions")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          commercial_document_id: input.documentId,
          format,
          status,
          xml_blob_key: xmlPut.blobKey,
          pdfa3_blob_key: pdfa3BlobKey,
          xml_sha256: xmlPut.sha256,
          signature_fingerprint: signatureFingerprint,
          idempotency_key: idempotencyKey,
          warnings_jsonb: JSON.stringify(serialized.warnings),
          validation_report_jsonb: JSON.stringify(validationReport),
          created_by_user_id: input.userId,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return { saved: mapSubmissionRow(inserted), created: true };
    });

    // 7. Optional external transport submission OUTSIDE any DB transaction
    if (transmit) {
      const submitted = await this.transmitExisting(input.orgId, saved, input.recipientEndpointId);
      return { submission: submitted, created };
    }
    return { submission: saved, created };
  }

  private async transmitExisting(
    orgId: UUIDv7,
    submission: EInvoiceSubmissionRecord,
    recipientEndpointId?: string,
  ): Promise<EInvoiceSubmissionRecord> {
    if (!this.adapters.eInvoiceTransport) {
      return submission;
    }

    // Mark submitting in a short DB tx before external HTTP call
    await runInOrgTx(this.db, orgId, async (tx) => {
      await tx
        .updateTable("ops.einvoice_submissions")
        .set({ status: "submitting" })
        .where("id", "=", submission.id)
        .execute();
    });

    const xmlBytes = await this.readBlobBytes(submission.xmlBlobKey);
    const pdfA3Bytes = submission.pdfa3BlobKey
      ? await this.readBlobBytes(submission.pdfa3BlobKey)
      : undefined;

    const result = await this.adapters.eInvoiceTransport.submit({
      idempotencyKey: createHash("sha256")
        .update(`${submission.id}:${submission.xmlSha256}`)
        .digest("hex"),
      format: submission.format,
      xmlBytes,
      ...(pdfA3Bytes ? { pdfA3Bytes } : {}),
      ...(recipientEndpointId ? { recipientEndpointId } : {}),
    });

    const updated = await runInOrgTx(this.db, orgId, async (tx) => {
      return tx
        .updateTable("ops.einvoice_submissions")
        .set({
          status: result.status,
          transport_ref: result.transportRef,
          validation_report_jsonb: JSON.stringify({
            ...submission.validationReport,
            transportId: this.adapters.eInvoiceTransport!.transportId,
            transportDetail: result.detail ?? {},
          }),
        })
        .where("id", "=", submission.id)
        .returningAll()
        .executeTakeFirstOrThrow();
    });

    return mapSubmissionRow(updated);
  }

  private buildCommercialDocumentPdfData(input: EInvoiceDocumentInput): Record<string, unknown> {
    return {
      doc_number: input.docNumber,
      doc_type: input.docType,
      issue_date: input.issueDate,
      due_date: input.dueDate ?? "",
      currency: input.currency,
      issuer: {
        legal_name: input.seller.legalName,
        tax_id: input.seller.taxId ?? "",
        branch_code: input.seller.branchCode ?? "00000",
        address: input.seller.address ?? "",
      },
      counterparty: {
        name: input.buyer.legalName,
        tax_id: input.buyer.taxId ?? "",
        branch_code: input.buyer.branchCode ?? "00000",
        address: input.buyer.address ?? "",
      },
      lines: input.lines.map((l) => ({
        line_no: l.lineNo,
        description: l.description,
        quantity: l.quantity,
        unit_price: l.unitPriceTx,
        amount: l.lineAmountTx,
      })),
      subtotal: input.subtotalTx,
      tax_total: input.taxTotalTx,
      grand_total: input.grandTotalTx,
      notes: input.notes ?? "",
    };
  }
}
