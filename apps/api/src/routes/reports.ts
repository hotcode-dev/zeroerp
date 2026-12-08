import { OpenAPIHono } from "@hono/zod-openapi";
import type { StatutoryDocKind } from "@zeroerp/contracts/server";
import { runInOrgTx } from "@zeroerp/db";
import { TypstPdfRenderer, type ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requireHuman,
} from "../middleware/auth.ts";

export function createReportRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;
  const pdfRenderer = new TypstPdfRenderer();

  app.use("*", requireHuman("accountant"), requireEntity(db));

  /**
   * GET /api/v1/reports/statutory/:reportId?taxMonth=YYYY-MM&format=xlsx|csv&includeAmendments=true|false
   */
  app.get("/statutory/:reportId", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const reportId = c.req.param("reportId");
    const taxMonth = c.req.query("taxMonth") ?? new Date().toISOString().slice(0, 7);
    const format = c.req.query("format") === "csv" ? "csv" : "xlsx";
    const includeAmendments =
      c.req.query("includeAmendments") === "true" || reportId === "amendments";

    const entity = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("sys.entities")
        .select(["active_pack_id"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow(),
    );
    const pack = runtime.moduleRegistry.getLocalizationPack(entity.active_pack_id);
    const report = pack.statutoryReports.find((r) => r.id === reportId);
    if (!report) {
      return c.json(
        { code: "STATUTORY_REPORT_NOT_FOUND", message: `Unknown statutory report '${reportId}'.` },
        404,
      );
    }

    const snapshots = await runtime.createTaxSnapshotPort(p.orgId).listTaxLinesByMonth({
      entityId,
      taxMonth,
      includeAmendments,
    });

    if (format === "csv" || !report.formatXlsx) {
      const csv = report.formatCsv(snapshots);
      return new Response(csv, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${reportId}-${taxMonth}.csv"`,
        },
      });
    }

    const xlsx = await report.formatXlsx(snapshots);
    return new Response(Buffer.from(xlsx), {
      status: 200,
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${reportId}-${taxMonth}.xlsx"`,
      },
    });
  });

  /**
   * GET /api/v1/reports/tax-documents/:id/pdf (aliased at /api/v1/tax-documents/:id/pdf)
   */
  app.get("/tax-documents/:id/pdf", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const taxDocId = c.req.param("id");

    const loaded = await runInOrgTx(db, p.orgId, async (tx) => {
      const td = await tx
        .selectFrom("ops.tax_documents")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("id", "=", taxDocId)
        .executeTakeFirst();
      if (!td) return null;
      const doc = await tx
        .selectFrom("ops.commercial_documents")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("id", "=", td.commercial_document_id)
        .executeTakeFirstOrThrow();
      const lines = await tx
        .selectFrom("ops.commercial_document_lines")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("document_id", "=", doc.id)
        .orderBy("line_no", "asc")
        .execute();
      const contact = await tx
        .selectFrom("ops.contacts")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("id", "=", doc.contact_id)
        .executeTakeFirstOrThrow();
      const entity = await tx
        .selectFrom("sys.entities")
        .selectAll()
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow();
      return { td, doc, lines, contact, entity };
    });

    if (!loaded) {
      return c.json({ code: "TAX_DOCUMENT_NOT_FOUND", message: "Tax document not found." }, 404);
    }

    // Serve cached PDF from BlobStore if already rendered
    if (loaded.td.pdf_attachment_sha256) {
      const blobKey = `${p.orgId}/${entityId}/${loaded.td.pdf_attachment_sha256}`;
      const stream = await runtime.blobStore.getStream(blobKey);
      if (stream) {
        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "application/pdf",
            "content-disposition": `inline; filename="${loaded.td.doc_number}.pdf"`,
          },
        });
      }
    }

    const pack = runtime.moduleRegistry.getLocalizationPack(loaded.doc.pack_id);
    if (!pack.resolveDocumentTemplate) {
      return c.json(
        { code: "PDF_TEMPLATE_UNAVAILABLE", message: "Pack provides no Typst template." },
        422,
      );
    }

    const kindMap: Record<string, StatutoryDocKind> = {
      tax_invoice: "tax_invoice_receipt",
      tax_credit_note: "credit_note",
      wht_certificate: "wht_50_tawi",
    };
    const spec = pack.resolveDocumentTemplate(kindMap[loaded.td.doc_type] ?? "invoice");

    const pdfBytes = await pdfRenderer.render({
      templatePath: spec.templatePath,
      rootDir: spec.rootDir,
      fontDirs: spec.fontDirs,
      data: {
        docNumber: loaded.td.doc_number,
        issueDate: loaded.td.issue_date,
        issueDateBe: pack.formatters.formatLegalDate(loaded.td.issue_date, "th"),
        paymentDateBe: pack.formatters.formatLegalDate(loaded.td.issue_date, "th"),
        issuerName: loaded.entity.legal_name,
        issuerNameLocal: loaded.entity.legal_name_local,
        issuerTaxId: loaded.entity.tax_id ?? "-",
        issuerBranchLabel:
          pack.formatters.formatSubUnitCode?.(loaded.entity.branch_code ?? "00000", "th") ??
          "สำนักงานใหญ่",
        counterpartyName: loaded.contact.name_local ?? loaded.contact.name,
        counterpartyTaxId: loaded.contact.tax_id ?? "-",
        counterpartyBranchLabel:
          pack.formatters.formatSubUnitCode?.(loaded.contact.sub_unit_code ?? "00000", "th") ??
          "สำนักงานใหญ่",
        currency: loaded.doc.currency,
        subtotalTx: loaded.doc.subtotal_tx,
        taxTotalTx: loaded.doc.tax_total_tx,
        grandTotalTx: loaded.doc.grand_total_tx,
        paidBaseThb: loaded.doc.grand_total_base,
        whtAmountThb: loaded.doc.tax_total_tx,
        amountInWords: pack.formatters.formatAmountInWords(
          loaded.doc.grand_total_tx,
          loaded.doc.currency,
          "th",
        ),
        amountInWordsTh: pack.formatters.formatAmountInWords(loaded.doc.tax_total_tx, "THB", "th"),
        lines: loaded.lines.map((l) => ({
          description: l.description,
          lineAmountTx: l.line_amount_tx,
        })),
      },
    });

    const put = await runtime.blobStore.put(p.orgId, entityId, pdfBytes, "application/pdf");
    await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .updateTable("ops.tax_documents")
        .set({ pdf_attachment_sha256: put.sha256 })
        .where("entity_id", "=", entityId)
        .where("id", "=", taxDocId)
        .execute(),
    );

    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${loaded.td.doc_number}.pdf"`,
      },
    });
  });

  return app;
}
