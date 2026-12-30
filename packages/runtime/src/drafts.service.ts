import { createHash } from "node:crypto";
import {
  type ActorType,
  type DraftConflictDiff,
  type DraftEnvelope,
  type DraftRiskTier,
  type DraftStatus,
  type DraftWarning,
  type ModuleSlug,
  newUuidV7,
  type UUIDv7,
} from "@zeroerp/contracts";
import { type DbTx, runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import Decimal from "decimal.js";
import type { UpcasterRegistry } from "./upcasters.ts";

export const LOW_CONFIDENCE_THRESHOLD = 0.85;
export const OUTLIER_MULTIPLIER = new Decimal(3);
export const OUTLIER_MIN_HISTORY = 5;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function computeDraftContentSha256(payload: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export function computeFieldDiffs(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
): Array<{ field: string; expected: unknown; actual: unknown }> {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  const diffs: Array<{ field: string; expected: unknown; actual: unknown }> = [];
  for (const k of keys) {
    if (canonicalJson(expected[k]) !== canonicalJson(actual[k])) {
      diffs.push({ field: k, expected: expected[k], actual: actual[k] });
    }
  }
  return diffs;
}

export class DraftConflictError extends Error {
  readonly conflict: DraftConflictDiff;

  constructor(conflict: DraftConflictDiff) {
    super(`DRAFT_VERSION_CONFLICT on draft ${conflict.draftId}`);
    this.name = "DraftConflictError";
    this.conflict = conflict;
  }
}

export function draftVersionConflictError(
  input: { draftId: UUIDv7; expectedVersion: number; payload: Record<string, unknown> },
  current: { version: number; content_sha256: string },
  actualPayload: Record<string, unknown>,
): DraftConflictError {
  return new DraftConflictError({
    code: "DRAFT_VERSION_CONFLICT",
    draftId: input.draftId,
    expectedVersion: input.expectedVersion,
    actualVersion: current.version,
    actualContentSha256: current.content_sha256,
    diffs: computeFieldDiffs(input.payload, actualPayload),
  });
}

export class DraftService {
  constructor(private readonly upcasters: UpcasterRegistry) {}

  /**
   * Server-side deterministic risk-tier & warning classifier (cannot be overridden by MCP clients).
   */
  async evaluateRisk(
    tx: DbTx,
    input: {
      entityId: UUIDv7;
      payload: Record<string, unknown>;
      initialWarnings?: readonly DraftWarning[];
      confidence?: number;
      attachmentSha256?: string;
    },
  ): Promise<{ riskTier: DraftRiskTier; warnings: DraftWarning[] }> {
    const warnings: DraftWarning[] = [...(input.initialWarnings ?? [])];

    if (typeof input.confidence === "number" && input.confidence < LOW_CONFIDENCE_THRESHOLD) {
      warnings.push({
        code: "LOW_CONFIDENCE",
        message: `Extraction confidence ${(input.confidence * 100).toFixed(0)}% is below ${LOW_CONFIDENCE_THRESHOLD * 100}% threshold`,
      });
    }

    if (input.attachmentSha256) {
      const dup = await tx
        .selectFrom("sys.drafts")
        .select("id")
        .where("entity_id", "=", input.entityId)
        .where("attachment_sha256", "=", input.attachmentSha256)
        .where("status", "in", ["pending", "posted"])
        .executeTakeFirst();
      if (dup) {
        warnings.push({
          code: "DUPLICATE_ATTACHMENT",
          message: "An identical receipt/slip attachment already exists for this entity.",
        });
      }
    }

    // Amount outlier check: vendor has >= 5 prior posted bills and amount > 3x rolling median.
    const contactId =
      typeof input.payload.contactId === "string" ? input.payload.contactId : undefined;
    const rawAmount = typeof input.payload.amount === "string" ? input.payload.amount : undefined;
    if (contactId && rawAmount && /^\d+(\.\d+)?$/.test(rawAmount)) {
      const hist = await sql<{ median: string | null; cnt: string }>`
        SELECT
          percentile_cont(0.5) WITHIN GROUP (ORDER BY grand_total_tx)::text AS median,
          COUNT(*)::text AS cnt
        FROM ops.commercial_documents
        WHERE entity_id = ${input.entityId}::uuid
          AND contact_id = ${contactId}::uuid
          AND status IN ('posted', 'partially_paid', 'paid')
      `.execute(tx);

      const cnt = Number.parseInt(hist.rows[0]?.cnt ?? "0", 10);
      const medianStr = hist.rows[0]?.median;
      if (cnt >= OUTLIER_MIN_HISTORY && medianStr) {
        const amt = new Decimal(rawAmount);
        const median = new Decimal(medianStr);
        if (median.gt(0) && amt.gt(median.mul(OUTLIER_MULTIPLIER))) {
          warnings.push({
            code: "AMOUNT_OUTLIER",
            field: "amount",
            message: `Amount ${amt.toFixed(2)} exceeds 3x vendor rolling median (${median.toFixed(2)})`,
          });
        }
      }
    }

    // Deduplicate warnings by code
    const seen = new Set<string>();
    const deduped = warnings.filter((w) => {
      const key = `${w.code}:${w.field ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    return {
      riskTier: deduped.length > 0 ? "needs_attention" : "routine",
      warnings: deduped,
    };
  }

  async createDraft(
    db: ZeroErpKysely,
    input: {
      orgId: UUIDv7;
      entityId: UUIDv7;
      moduleId: ModuleSlug;
      kind: string;
      schemaVersion?: number;
      payload: Record<string, unknown>;
      sourceActor: ActorType;
      actorId: string;
      sourceChannel: string;
      externalMessageId?: string;
      attachmentSha256?: string;
      idempotencyKey?: string;
      confidence?: number;
      initialWarnings?: readonly DraftWarning[];
    },
  ): Promise<DraftEnvelope> {
    return runInOrgTx(db, input.orgId, async (tx) => {
      if (input.idempotencyKey) {
        const existing = await tx
          .selectFrom("sys.drafts")
          .selectAll()
          .where("entity_id", "=", input.entityId)
          .where("idempotency_key", "=", input.idempotencyKey)
          .executeTakeFirst();
        if (existing) return this.toEnvelope(existing);
      }

      const { riskTier, warnings } = await this.evaluateRisk(tx, {
        entityId: input.entityId,
        payload: input.payload,
        ...(input.initialWarnings ? { initialWarnings: input.initialWarnings } : {}),
        ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
        ...(input.attachmentSha256 ? { attachmentSha256: input.attachmentSha256 } : {}),
      });

      const id = newUuidV7();
      const contentSha256 = computeDraftContentSha256(input.payload);
      const schemaVersion = input.schemaVersion ?? 1;

      const row = await tx
        .insertInto("sys.drafts")
        .values({
          id,
          org_id: input.orgId,
          entity_id: input.entityId,
          module_id: input.moduleId,
          kind: input.kind,
          schema_version: schemaVersion,
          version: 1,
          status: "pending",
          risk_tier: riskTier,
          warnings_jsonb: JSON.stringify(warnings),
          payload_jsonb: JSON.stringify(input.payload),
          content_sha256: contentSha256,
          source_actor: input.sourceActor,
          source_channel: input.sourceChannel,
          external_message_id: input.externalMessageId ?? null,
          attachment_sha256: input.attachmentSha256 ?? null,
          idempotency_key: input.idempotencyKey ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      await tx
        .insertInto("sys.draft_revisions")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          draft_id: id,
          version: 1,
          actor_type: input.sourceActor,
          actor_id: input.actorId,
          payload_jsonb: JSON.stringify(input.payload),
          content_sha256: contentSha256,
        })
        .execute();

      return this.toEnvelope(row);
    });
  }

  async updateDraft(
    db: ZeroErpKysely,
    input: {
      orgId: UUIDv7;
      entityId: UUIDv7;
      draftId: UUIDv7;
      expectedVersion: number;
      payload: Record<string, unknown>;
      actorType: ActorType;
      actorId: string;
    },
  ): Promise<DraftEnvelope> {
    return runInOrgTx(db, input.orgId, async (tx) => {
      const current = await tx
        .selectFrom("sys.drafts")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.draftId)
        .forUpdate()
        .executeTakeFirstOrThrow();

      const actualPayload = this.parseJsonObject(current.payload_jsonb);
      if (current.version !== input.expectedVersion || current.status !== "pending") {
        throw draftVersionConflictError(input, current, actualPayload);
      }

      const prevWarnings = (
        typeof current.warnings_jsonb === "string"
          ? JSON.parse(current.warnings_jsonb)
          : current.warnings_jsonb
      ) as DraftWarning[];

      const evaluated = await this.evaluateRisk(tx, {
        entityId: input.entityId,
        payload: input.payload,
        // Human edits can clear OCR warnings; agent_mcp edits never remove existing warnings.
        initialWarnings: input.actorType === "human" ? [] : prevWarnings,
      });

      const nextVersion = current.version + 1;
      const nextSha = computeDraftContentSha256(input.payload);
      const updated = await tx
        .updateTable("sys.drafts")
        .set({
          version: nextVersion,
          payload_jsonb: JSON.stringify(input.payload),
          content_sha256: nextSha,
          risk_tier: evaluated.riskTier,
          warnings_jsonb: JSON.stringify(evaluated.warnings),
          updated_at: new Date(),
        })
        .where("id", "=", input.draftId)
        .where("version", "=", input.expectedVersion)
        .returningAll()
        .executeTakeFirstOrThrow();

      await tx
        .insertInto("sys.draft_revisions")
        .values({
          id: newUuidV7(),
          org_id: input.orgId,
          entity_id: input.entityId,
          draft_id: input.draftId,
          version: nextVersion,
          actor_type: input.actorType,
          actor_id: input.actorId,
          payload_jsonb: JSON.stringify(input.payload),
          content_sha256: nextSha,
          diff_summary_jsonb: JSON.stringify(computeFieldDiffs(actualPayload, input.payload)),
        })
        .execute();

      return this.toEnvelope(updated);
    });
  }

  async rejectDraftInTx(tx: DbTx, entityId: UUIDv7, draftId: UUIDv7): Promise<void> {
    await tx
      .updateTable("sys.drafts")
      .set({ status: "rejected", updated_at: new Date() })
      .where("entity_id", "=", entityId)
      .where("id", "=", draftId)
      .where("status", "=", "pending")
      .execute();
  }

  async rejectDraft(
    db: ZeroErpKysely,
    input: { orgId: UUIDv7; entityId: UUIDv7; draftId: UUIDv7 },
  ): Promise<void> {
    await runInOrgTx(db, input.orgId, (tx) =>
      this.rejectDraftInTx(tx, input.entityId, input.draftId),
    );
  }

  async restoreDraftInTx(
    tx: DbTx,
    entityId: UUIDv7,
    draftId: UUIDv7,
  ): Promise<DraftEnvelope | null> {
    const row = await tx
      .updateTable("sys.drafts")
      .set({ status: "pending", updated_at: new Date() })
      .where("entity_id", "=", entityId)
      .where("id", "=", draftId)
      .where("status", "=", "rejected")
      .returningAll()
      .executeTakeFirst();
    return row ? this.toEnvelope(row) : null;
  }

  async restoreDraft(
    db: ZeroErpKysely,
    input: { orgId: UUIDv7; entityId: UUIDv7; draftId: UUIDv7 },
  ): Promise<DraftEnvelope | null> {
    return runInOrgTx(db, input.orgId, (tx) =>
      this.restoreDraftInTx(tx, input.entityId, input.draftId),
    );
  }

  async listInbox(
    db: ZeroErpKysely,
    input: { orgId: UUIDv7; entityId: UUIDv7; limit?: number; includeRejected?: boolean },
  ): Promise<{
    routine: DraftEnvelope[];
    needsAttention: DraftEnvelope[];
    rejected: DraftEnvelope[];
  }> {
    const statuses: Array<"pending" | "rejected"> = input.includeRejected
      ? ["pending", "rejected"]
      : ["pending"];
    const rows = await runInOrgTx(db, input.orgId, (tx) =>
      tx
        .selectFrom("sys.drafts")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("status", "in", statuses)
        .orderBy("created_at", "desc")
        .limit(Math.min(input.limit ?? 100, 200))
        .execute(),
    );

    const envelopes = rows.map((r) => this.toEnvelope(r));
    const pending = envelopes.filter((d) => d.status === "pending");
    return {
      routine: pending.filter((d) => d.riskTier === "routine"),
      needsAttention: pending.filter((d) => d.riskTier === "needs_attention"),
      rejected: envelopes.filter((d) => d.status === "rejected"),
    };
  }

  async getDraftInTx(tx: DbTx, entityId: UUIDv7, draftId: UUIDv7): Promise<DraftEnvelope | null> {
    const row = await tx
      .selectFrom("sys.drafts")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", draftId)
      .executeTakeFirst();
    return row ? this.toEnvelope(row) : null;
  }

  async getDraft(
    db: ZeroErpKysely,
    orgId: UUIDv7,
    entityId: UUIDv7,
    draftId: UUIDv7,
  ): Promise<DraftEnvelope | null> {
    return runInOrgTx(db, orgId, (tx) => this.getDraftInTx(tx, entityId, draftId));
  }

  private parseJsonObject(val: unknown): Record<string, unknown> {
    return (typeof val === "string" ? JSON.parse(val) : (val ?? {})) as Record<string, unknown>;
  }

  toEnvelope(row: {
    id: string;
    org_id: string;
    entity_id: string;
    module_id: string;
    kind: string;
    schema_version: number;
    version: number;
    status: string;
    risk_tier: string;
    warnings_jsonb: unknown;
    payload_jsonb: unknown;
    content_sha256: string;
    source_actor: string;
    source_channel: string;
    external_message_id: string | null;
    attachment_sha256: string | null;
    idempotency_key: string | null;
    committed_ref: string | null;
    expires_at: Date;
    created_at: Date;
    updated_at: Date;
  }): DraftEnvelope {
    const rawPayload = this.parseJsonObject(row.payload_jsonb);
    const upcast = this.upcasters.upcast(row.kind, row.schema_version, rawPayload);
    const warnings = (
      typeof row.warnings_jsonb === "string" ? JSON.parse(row.warnings_jsonb) : row.warnings_jsonb
    ) as DraftWarning[];

    const payload =
      upcast.status === "ok"
        ? upcast.payload
        : { ...rawPayload, _reExtractRequired: true, _reExtractReason: upcast.reason };

    return {
      id: row.id,
      orgId: row.org_id,
      entityId: row.entity_id,
      moduleId: row.module_id,
      kind: row.kind,
      schemaVersion: upcast.status === "ok" ? upcast.schemaVersion : row.schema_version,
      version: row.version,
      status: row.status as DraftStatus,
      riskTier: row.risk_tier as DraftRiskTier,
      warnings,
      payload,
      contentSha256: row.content_sha256,
      sourceActor: row.source_actor,
      sourceChannel: row.source_channel,
      ...(row.external_message_id ? { externalMessageId: row.external_message_id } : {}),
      ...(row.attachment_sha256 ? { attachmentSha256: row.attachment_sha256 } : {}),
      ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
      ...(row.committed_ref ? { committedRef: row.committed_ref } : {}),
      expiresAt: row.expires_at.toISOString(),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}
