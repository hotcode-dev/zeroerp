import { newUuidV7 } from "@zeroerp/contracts";
import type { AttachmentDedupePort, BlobStore } from "@zeroerp/contracts/server";
import type { DbTx, ZeroErpKysely } from "@zeroerp/db";
import { runInOrgTx } from "@zeroerp/db";

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

export class AttachmentService {
  constructor(private readonly blobStore: BlobStore) {}

  async upload(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      bytes: Uint8Array;
      mimeType: string;
      originalFilename?: string;
      uploadedByActor: string;
    },
  ): Promise<{ id: string; sha256: string; blobKey: string; duplicate: boolean }> {
    if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment byteSize must be between 1 and ${MAX_ATTACHMENT_BYTES}`);
    }

    const stored = await this.blobStore.put(
      input.orgId,
      input.entityId,
      input.bytes,
      input.mimeType,
    );

    const existing = await tx
      .selectFrom("ops.attachments")
      .select(["id", "sha256", "blob_key"])
      .where("entity_id", "=", input.entityId)
      .where("sha256", "=", stored.sha256)
      .executeTakeFirst();

    if (existing) {
      return {
        id: existing.id,
        sha256: existing.sha256,
        blobKey: existing.blob_key,
        duplicate: true,
      };
    }

    const id = newUuidV7();
    await tx
      .insertInto("ops.attachments")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        sha256: stored.sha256,
        blob_key: stored.blobKey,
        mime_type: input.mimeType,
        byte_size: stored.byteSize,
        original_filename: input.originalFilename ?? null,
        uploaded_by_actor: input.uploadedByActor,
      })
      .execute();

    return { id, sha256: stored.sha256, blobKey: stored.blobKey, duplicate: false };
  }
}

export class DbAttachmentDedupeAdapter implements AttachmentDedupePort {
  constructor(private readonly db: ZeroErpKysely) {}

  async hasAttachmentSha256(orgId: string, entityId: string, sha256: string): Promise<boolean> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const row = await tx
        .selectFrom("ops.attachments")
        .select("id")
        .where("entity_id", "=", entityId)
        .where("sha256", "=", sha256)
        .executeTakeFirst();
      return Boolean(row);
    });
  }

  async recordPaymentProof(input: {
    orgId: string;
    entityId: string;
    proofKind: string;
    externalRef: string;
    verificationStatus: "verified" | "unverified_qr_fallback" | "failed";
    attachmentSha256: string;
    rawPayload: Record<string, unknown>;
  }): Promise<{ duplicate: boolean }> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const inserted = await tx
        .insertInto("ops.payment_proof_fingerprints")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          proof_kind: input.proofKind,
          external_ref: input.externalRef,
          verification_status: input.verificationStatus,
          attachment_sha256: input.attachmentSha256,
          raw_payload_jsonb: JSON.stringify(input.rawPayload),
        })
        .onConflict((oc) => oc.columns(["entity_id", "proof_kind", "external_ref"]).doNothing())
        .returning("id")
        .executeTakeFirst();
      return { duplicate: !inserted };
    });
  }
}
