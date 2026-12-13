import { OpenAPIHono } from "@hono/zod-openapi";
import { MAX_ATTACHMENT_BYTES } from "@zeroerp/core";
import { type PgBoss, runInOrgTx, toPgBossDb } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";

export function createAttachmentRoutes(runtime: ZeroErpRuntime | null, boss?: PgBoss) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.use("*", requireEntity(db), async (c, next) => {
    const perm = c.req.method === "GET" ? "attachments:read" : "attachments:write";
    return requirePermission(perm)(c, next);
  });

  app.post("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const form = await c.req.formData();
    const file = form.get("file");
    const triggerOcr = form.get("extract") === "true" || form.get("extract") === "1";

    if (!(file instanceof File)) {
      return c.json({ code: "FILE_REQUIRED", message: "Multipart field 'file' is required." }, 400);
    }
    if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
      return c.json(
        {
          code: "FILE_SIZE_INVALID",
          message: `Attachment size must be between 1 byte and ${MAX_ATTACHMENT_BYTES} bytes.`,
        },
        413,
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await runInOrgTx(db, p.orgId, async (tx) => {
      const res = await runtime.attachments.upload(tx, {
        orgId: p.orgId,
        entityId,
        bytes,
        mimeType: file.type || "application/octet-stream",
        originalFilename: file.name,
        uploadedByActor: `human:${p.userId}`,
      });
      if (triggerOcr && boss) {
        await boss.send(
          "ocr.extract",
          {
            orgId: p.orgId,
            entityId,
            blobKey: res.blobKey,
            sha256: res.sha256,
            mimeType: file.type || "application/octet-stream",
            filename: file.name,
            sourceChannel: "web",
            traceId: c.get("traceId"),
          },
          { db: toPgBossDb(tx) },
        );
      }
      return res;
    });

    return c.json(stored, 201);
  });

  app.get("/:sha256", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const sha256 = c.req.param("sha256");

    const row = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("ops.attachments")
        .select(["blob_key", "mime_type", "original_filename"])
        .where("entity_id", "=", entityId)
        .where("sha256", "=", sha256)
        .executeTakeFirst(),
    );
    if (!row) {
      return c.json({ code: "ATTACHMENT_NOT_FOUND", message: "Attachment not found." }, 404);
    }

    const stream = await runtime.blobStore.getStream(row.blob_key);
    if (!stream) {
      return c.json(
        { code: "BLOB_MISSING", message: "Attachment blob missing from storage." },
        404,
      );
    }

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": row.mime_type,
        "content-disposition": `inline; filename="${(row.original_filename ?? sha256).replace(/"/g, "")}"`,
        "cache-control": "private, max-age=3600",
      },
    });
  });

  return app;
}
