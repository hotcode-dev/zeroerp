import type { DbTx } from "@zeroerp/db";

/**
 * Fetches a single `ops.attachments` row by entity + sha256 for attachment
 * download. Shared by the module-route attachments port (`app.ts`) and the
 * REST `GET /api/v1/attachments/:sha256` route; callers keep their own
 * not-found handling.
 */
export async function findAttachmentRowBySha256(tx: DbTx, entityId: string, sha256: string) {
  return tx
    .selectFrom("ops.attachments")
    .select(["blob_key", "mime_type", "original_filename"])
    .where("entity_id", "=", entityId)
    .where("sha256", "=", sha256)
    .executeTakeFirst();
}
