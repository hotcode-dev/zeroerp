import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { runInOrgTx } from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import { TypstPdfRenderer, type ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";
import { loadTaxDocumentPdfPayload } from "../services/statutory-pdf.service.ts";

const IntegrityReportResponseSchema = z
  .object({
    ok: z.boolean(),
    ledger: z.object({
      ok: z.boolean(),
      unbalancedEntries: z.array(z.string()),
      controlBalances: z.record(z.string(), z.string()),
      issues: z.array(z.string()),
    }),
    arVariance: z.string(),
    apVariance: z.string(),
    sequenceGaps: z.array(
      z.object({
        docType: z.string(),
        branchCode: z.string(),
        periodKey: z.string(),
        expected: z.number().int(),
        actualCount: z.number().int(),
      }),
    ),
    missingBlobs: z.array(z.string()),
  })
  .openapi("FullIntegrityReport");

const integrityRoute = createRoute({
  method: "get",
  path: "/integrity",
  tags: ["Reports"],
  request: {
    query: z.object({
      checkBlobs: z.enum(["true", "false"]).optional(),
    }),
  },
  responses: {
    200: {
      description: "Entity ledger, AR/AP parity, sequence, and attachment integrity report",
      content: { "application/json": { schema: IntegrityReportResponseSchema } },
    },
    503: { description: "Runtime unavailable" },
  },
});

const StatutoryReportItemSchema = z.object({
  id: z.string(),
  titleEn: z.string(),
  titleLocal: z.string().optional(),
  supportsXlsx: z.boolean(),
  supportsText: z.boolean(),
});

const listStatutoryReportsRoute = createRoute({
  method: "get",
  path: "/statutory",
  tags: ["Reports"],
  responses: {
    200: {
      description: "Active localization pack's statutory reports",
      content: {
        "application/json": {
          schema: z.object({
            packId: z.string(),
            items: z.array(StatutoryReportItemSchema),
          }),
        },
      },
    },
    503: { description: "Runtime unavailable" },
  },
});

const cpaPackRoute = createRoute({
  method: "get",
  path: "/cpa-pack",
  tags: ["Reports"],
  request: {
    query: z.object({
      periodId: z.string().uuid(),
    }),
  },
  responses: {
    200: {
      description: "Streaming 3-phase CPA Review Pack ZIP archive",
      content: {
        "application/zip": {
          schema: z.any().openapi({ format: "binary" }),
        },
      },
    },
    404: { description: "Fiscal period not found" },
    422: { description: "Domain validation error" },
    503: { description: "Runtime unavailable" },
  },
});

async function renderOrServeTaxDocumentPdf(
  runtime: ZeroErpRuntime,
  pdfRenderer: TypstPdfRenderer,
  orgId: string,
  entityId: string,
  taxDocId: string,
): Promise<Response> {
  const db = runtime.db.db;
  const loaded = await loadTaxDocumentPdfPayload(db, runtime, orgId, entityId, taxDocId);
  if (!loaded) {
    return Response.json(
      {
        code: "TAX_DOCUMENT_NOT_FOUND",
        message: "Tax document not found or template unavailable.",
      },
      { status: 404 },
    );
  }

  // Serve cached PDF from BlobStore if already rendered by worker or prior request.
  if (loaded.cachedSha256) {
    const blobKey = `${orgId}/${entityId}/${loaded.cachedSha256}`;
    const stream = await runtime.blobStore.getStream(blobKey);
    if (stream) {
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `inline; filename="${loaded.docNumber}.pdf"`,
        },
      });
    }
  }

  const pdfBytes = await pdfRenderer.render({
    templatePath: loaded.spec.templatePath,
    rootDir: loaded.spec.rootDir,
    fontDirs: loaded.spec.fontDirs,
    data: loaded.data,
  });

  const put = await runtime.blobStore.put(orgId, entityId, pdfBytes, "application/pdf");
  await runInOrgTx(db, orgId, (tx) =>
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
      "content-disposition": `inline; filename="${loaded.docNumber}.pdf"`,
    },
  });
}

export function createTaxDocumentPdfRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const pdfRenderer = new TypstPdfRenderer();

  if (runtime) {
    app.use("*", requireEntity(runtime.db.db), requirePermission("reports:read"));
  }

  app.get("/:id/pdf", async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    return renderOrServeTaxDocumentPdf(runtime, pdfRenderer, p.orgId, entityId, c.req.param("id"));
  });

  return app;
}

export function createReportRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const pdfRenderer = new TypstPdfRenderer();

  if (runtime) {
    app.use("*", requireEntity(runtime.db.db), requirePermission("reports:read"));
  }

  app.openapi(integrityRoute, async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const query = c.req.valid("query");
    const checkBlobs = query.checkBlobs !== "false";
    const report = await runtime.watchdog.verifyEntity(p.orgId, entityId, { checkBlobs });
    return c.json(report, 200);
  });

  app.openapi(cpaPackRoute, async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { periodId } = c.req.valid("query");
    try {
      const pack = await runtime.cpaPack.buildStreamingCpaPack(p.orgId, entityId, periodId);
      return new Response(pack.stream, {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${pack.filename}"`,
          "x-zeroerp-tb-sha256": pack.metadata.trialBalanceSha256,
        },
      });
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        const status = err.structured.code === "LEDGER_PERIOD_NOT_FOUND" ? 404 : 422;
        return c.json(err.structured, status);
      }
      throw err;
    }
  });

  app.openapi(listStatutoryReportsRoute, async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const db = runtime.db.db;
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const entity = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("sys.entities")
        .select(["active_pack_id"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow(),
    );
    const pack = runtime.packRegistry.get(entity.active_pack_id);
    return c.json(
      {
        packId: pack.id,
        items: pack.statutoryReports.map((r) => ({
          id: r.id,
          titleEn: r.titleEn,
          ...(r.titleLocal ? { titleLocal: r.titleLocal } : {}),
          supportsXlsx: Boolean(r.formatXlsx),
          supportsText: Boolean(r.formatText),
        })),
      },
      200,
    );
  });

  /**
   * GET /api/v1/reports/statutory/:reportId?taxMonth=YYYY-MM&format=xlsx|csv&includeAmendments=true|false
   */
  app.get("/statutory/:reportId", async (c) => {
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const db = runtime.db.db;
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const reportId = c.req.param("reportId");
    const taxMonth = c.req.query("taxMonth") ?? new Date().toISOString().slice(0, 7);
    const rawFormat = c.req.query("format");
    const format = rawFormat === "csv" ? "csv" : rawFormat === "txt" ? "txt" : "xlsx";
    const includeAmendments =
      c.req.query("includeAmendments") === "true" || reportId === "amendments";

    const entity = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("sys.entities")
        .select(["active_pack_id", "tax_id", "branch_code", "legal_name"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow(),
    );
    const pack = runtime.packRegistry.get(entity.active_pack_id);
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

    if (format === "txt") {
      if (!report.formatText) {
        return c.json(
          {
            code: "FORMAT_NOT_SUPPORTED",
            message: `Statutory report '${reportId}' does not support text (RD Prep) export.`,
          },
          422,
        );
      }
      const txt = report.formatText(snapshots, {
        ...(entity.tax_id ? { payerTaxId: entity.tax_id } : {}),
        payerBranch: entity.branch_code,
        payerLegalName: entity.legal_name,
        taxMonth,
      });
      return new Response(txt.content, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": `attachment; filename="${reportId}-${taxMonth}-${txt.filenameSuffix}"`,
          "x-zeroerp-filing-warnings": String(txt.warnings.length),
        },
      });
    }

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
    if (!runtime) {
      return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    }
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    return renderOrServeTaxDocumentPdf(runtime, pdfRenderer, p.orgId, entityId, c.req.param("id"));
  });

  return app;
}
