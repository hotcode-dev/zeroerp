import type { PdfA3EmbedderPort } from "@zeroerp/contracts/server";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
} from "pdf-lib";

/**
 * Embeds an e-invoice XML file (e.g. `ETDA-invoice.xml`) into a PDF/A-3b document
 * using low-level `pdf-lib` COS objects:
 * - Writes an embedded file stream (`/Type /EmbeddedFile`, `/Subtype /application#2Fxml`, `/Params << /Size ... /ModDate ... >>`)
 * - Writes a `/Filespec` dictionary with `/F`, `/UF`, `/Desc`, `/AFRelationship /Alternative`, and `/EF << /F ref >>`
 * - Attaches the `/Filespec` ref to both Catalog `/AF` array and `/Names /EmbeddedFiles`
 * - Saves with `{ useObjectStreams: false }` for PDF/A-3b compatibility
 */
export class PdfLibPdfA3Embedder implements PdfA3EmbedderPort {
  async embedXml(
    pdfBytes: Uint8Array,
    input: {
      filename: string;
      xmlBytes: Uint8Array;
      mimeType: string;
      description?: string;
    },
  ): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    const ctx = pdfDoc.context;
    const nowPdfDate = formatPdfDate(new Date());

    // 1. EmbeddedFile stream with /Subtype and /Params
    const encodedSubtype = input.mimeType.replace(/\//g, "#2F");
    const paramsDict = ctx.obj({
      Size: PDFNumber.of(input.xmlBytes.byteLength),
      CreationDate: PDFString.of(nowPdfDate),
      ModDate: PDFString.of(nowPdfDate),
    });
    const efStream = ctx.flateStream(input.xmlBytes, {
      Type: "EmbeddedFile",
      Subtype: encodedSubtype,
      Params: paramsDict,
    });
    const efStreamRef = ctx.register(efStream);

    // 2. Filespec dictionary with /AFRelationship /Alternative
    const filespecDict = ctx.obj({
      Type: "Filespec",
      F: PDFString.of(input.filename),
      UF: PDFHexString.fromText(input.filename),
      Desc: PDFHexString.fromText(input.description ?? "Embedded E-Invoice XML"),
      AFRelationship: PDFName.of("Alternative"),
      EF: ctx.obj({
        F: efStreamRef,
        UF: efStreamRef,
      }),
    });
    const filespecRef = ctx.register(filespecDict);

    // 3. Register in Catalog /AF array
    const existingAf = pdfDoc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
    if (existingAf) {
      existingAf.push(filespecRef);
    } else {
      const afArray = ctx.obj([filespecRef]);
      pdfDoc.catalog.set(PDFName.of("AF"), afArray);
    }

    // 4. Register in Catalog /Names /EmbeddedFiles
    let namesDict = pdfDoc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
    if (!namesDict) {
      namesDict = ctx.obj({});
      pdfDoc.catalog.set(PDFName.of("Names"), namesDict);
    }
    const efNameTree = ctx.obj({
      Names: ctx.obj([PDFHexString.fromText(input.filename), filespecRef]),
    });
    namesDict.set(PDFName.of("EmbeddedFiles"), efNameTree);

    return pdfDoc.save({ useObjectStreams: false });
  }
}

function formatPdfDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** Creates a minimal valid blank PDF (for tests without a Typst binary). */
export async function createMinimalTestPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return doc.save({ useObjectStreams: false });
}
