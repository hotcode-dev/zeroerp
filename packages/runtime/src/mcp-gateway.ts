import {
  type DraftEnvelope,
  type FiscalDate,
  type ModuleSlug,
  newUuidV7,
  type UUIDv7,
} from "@zeroerp/contracts";
import type { McpGatewayPort, TrialBalanceRow } from "@zeroerp/contracts/server";
import { runInOrgTx, type ZeroErpKysely } from "@zeroerp/db";
import { LedgerQueryService } from "@zeroerp/ledger";
import {
  computeDraftContentSha256,
  computeFieldDiffs,
  DraftConflictError,
  type DraftService,
} from "./drafts.service.ts";

/**
 * Redacts sensitive Thai PII (13-digit National ID, bank account numbers) before
 * returning read projections to third-party LLM providers over MCP.
 */
export function maskTaxId(taxId: string | null): string | null {
  if (!taxId) return null;
  if (taxId.length <= 4) return "****";
  return `${"*".repeat(taxId.length - 4)}${taxId.slice(-4)}`;
}

/**
 * Strictly backed by the `zeroerp_mcp_ro_draft` pool with both `org_id` and `entity_id`
 * RLS enforced on every transaction. Never uses `zeroerp_app` or `zeroerp_ledger_writer`.
 */
export class DbMcpGateway implements McpGatewayPort {
  constructor(
    private readonly mcpDb: ZeroErpKysely,
    private readonly drafts: DraftService,
    public readonly orgId: UUIDv7,
    public readonly entityId: UUIDv7,
    private readonly apiKeyId: string,
  ) {}

  async getTrialBalance(fromDate: FiscalDate, toDate: FiscalDate): Promise<TrialBalanceRow[]> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const res = await new LedgerQueryService(tx).getTrialBalance(
          this.entityId,
          fromDate,
          toDate,
        );
        return res.rows;
      },
      { entityId: this.entityId },
    );
  }

  async listDocuments(input: {
    docType?: string;
    status?: string;
    limit: number;
  }): Promise<Record<string, unknown>[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        let q = tx
          .selectFrom("ops.commercial_documents")
          .select([
            "id",
            "doc_type",
            "doc_number",
            "status",
            "issue_date",
            "tax_date",
            "currency",
            "grand_total_tx",
            "open_balance_tx",
            "tax_regime",
          ])
          .where("entity_id", "=", this.entityId);
        if (input.docType) q = q.where("doc_type", "=", input.docType);
        if (input.status) q = q.where("status", "=", input.status);
        return q.orderBy("issue_date", "desc").limit(safeLimit).execute();
      },
      { entityId: this.entityId },
    );
  }

  async listPendingDrafts(input: { limit: number }): Promise<DraftEnvelope[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const rows = await tx
          .selectFrom("sys.drafts")
          .selectAll()
          .where("entity_id", "=", this.entityId)
          .where("status", "=", "pending")
          .orderBy("created_at", "desc")
          .limit(safeLimit)
          .execute();
        return rows.map((r) => this.drafts.toEnvelope(r));
      },
      { entityId: this.entityId },
    );
  }

  async searchContacts(input: {
    query: string;
    limit: number;
  }): Promise<Record<string, unknown>[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 100);
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const rows = await tx
          .selectFrom("ops.contacts")
          .select([
            "id",
            "contact_type",
            "legal_type",
            "name",
            "name_local",
            "tax_id",
            "bank_account_last4",
          ])
          .where("entity_id", "=", this.entityId)
          .where("is_active", "=", true)
          .where("name", "ilike", `%${input.query}%`)
          .limit(safeLimit)
          .execute();

        return rows.map((r) => ({
          id: r.id,
          contactType: r.contact_type,
          legalType: r.legal_type,
          name: r.name,
          nameLocal: r.name_local,
          taxIdMasked: maskTaxId(r.tax_id),
          bankAccountLast4: r.bank_account_last4 ? `****${r.bank_account_last4}` : null,
        }));
      },
      { entityId: this.entityId },
    );
  }

  async stageDraft(input: {
    moduleId: ModuleSlug;
    kind: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<DraftEnvelope> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const evaluated = await this.drafts.evaluateRisk(tx, {
          entityId: this.entityId,
          payload: input.payload,
        });
        const id = newUuidV7();
        const sha = computeDraftContentSha256(input.payload);
        const row = await tx
          .insertInto("sys.drafts")
          .values({
            id,
            org_id: this.orgId,
            entity_id: this.entityId,
            module_id: input.moduleId,
            kind: input.kind,
            schema_version: 1,
            version: 1,
            status: "pending",
            risk_tier: evaluated.riskTier,
            warnings_jsonb: JSON.stringify(evaluated.warnings),
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: sha,
            source_actor: "agent_mcp",
            source_channel: "mcp",
            idempotency_key: input.idempotencyKey ?? null,
          })
          .returningAll()
          .executeTakeFirstOrThrow();

        await tx
          .insertInto("sys.draft_revisions")
          .values({
            id: newUuidV7(),
            org_id: this.orgId,
            entity_id: this.entityId,
            draft_id: id,
            version: 1,
            actor_type: "agent_mcp",
            actor_id: this.apiKeyId,
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: sha,
          })
          .execute();

        return this.drafts.toEnvelope(row);
      },
      { entityId: this.entityId },
    );
  }

  async updateDraft(input: {
    draftId: UUIDv7;
    expectedVersion: number;
    payload: Record<string, unknown>;
  }): Promise<DraftEnvelope> {
    return runInOrgTx(
      this.mcpDb,
      this.orgId,
      async (tx) => {
        const current = await tx
          .selectFrom("sys.drafts")
          .selectAll()
          .where("entity_id", "=", this.entityId)
          .where("id", "=", input.draftId)
          .forUpdate()
          .executeTakeFirstOrThrow();

        const actualPayload = (
          typeof current.payload_jsonb === "string"
            ? JSON.parse(current.payload_jsonb)
            : current.payload_jsonb
        ) as Record<string, unknown>;

        if (current.version !== input.expectedVersion || current.status !== "pending") {
          throw new DraftConflictError({
            code: "DRAFT_VERSION_CONFLICT",
            draftId: input.draftId,
            expectedVersion: input.expectedVersion,
            actualVersion: current.version,
            actualContentSha256: current.content_sha256,
            diffs: computeFieldDiffs(input.payload, actualPayload),
          });
        }

        const nextVer = current.version + 1;
        const nextSha = computeDraftContentSha256(input.payload);
        const updated = await tx
          .updateTable("sys.drafts")
          .set({
            version: nextVer,
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: nextSha,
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
            org_id: this.orgId,
            entity_id: this.entityId,
            draft_id: input.draftId,
            version: nextVer,
            actor_type: "agent_mcp",
            actor_id: this.apiKeyId,
            payload_jsonb: JSON.stringify(input.payload),
            content_sha256: nextSha,
            diff_summary_jsonb: JSON.stringify(computeFieldDiffs(actualPayload, input.payload)),
          })
          .execute();

        return this.drafts.toEnvelope(updated);
      },
      { entityId: this.entityId },
    );
  }
}
