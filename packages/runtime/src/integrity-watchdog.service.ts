import type { UUIDv7 } from "@zeroerp/contracts";
import type { BlobStore } from "@zeroerp/contracts/server";
import { runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import type { LedgerAuditResult, LedgerIntegrityAuditor } from "@zeroerp/ledger";
import Decimal from "decimal.js";

export interface FullIntegrityReport {
  ok: boolean;
  ledger: LedgerAuditResult;
  arVariance: string;
  apVariance: string;
  sequenceGaps: Array<{
    docType: string;
    periodKey: string;
    expected: number;
    actualCount: number;
  }>;
  missingBlobs: string[];
}

/**
 * Layer 3 cross-schema Integrity Watchdog & CLI auditor.
 * Combines `packages/ledger` invariants with `ops.*` AR/AP subledger equality,
 * `ops.document_sequences` gap checks, and incremental/sampled `BlobStore` checks.
 */
export class IntegrityWatchdogService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly ledgerAuditor: LedgerIntegrityAuditor,
    private readonly blobStore: BlobStore,
  ) {}

  async verifyEntity(orgId: UUIDv7, entityId: UUIDv7): Promise<FullIntegrityReport> {
    const result = await runInOrgTx(this.db, orgId, async (tx) => {
      const ledger = await this.ledgerAuditor.auditEntity(tx, entityId);

      // Compare ops open AR/AP (functional currency approximation for single-currency / booked base)
      const opsSub = await sql<{ doc_type: string; open_base: string }>`
        SELECT
          doc_type,
          COALESCE(SUM(ROUND(open_balance_tx * fx_rate, 2)), 0)::text AS open_base
        FROM ops.commercial_documents
        WHERE entity_id = ${entityId}::uuid
          AND status IN ('posted', 'partially_paid')
          AND doc_type IN ('invoice', 'bill')
        GROUP BY doc_type
      `.execute(tx);

      const opsAr = new Decimal(
        opsSub.rows.find((r) => r.doc_type === "invoice")?.open_base ?? "0",
      );
      const opsAp = new Decimal(opsSub.rows.find((r) => r.doc_type === "bill")?.open_base ?? "0");
      const ledgerAr = new Decimal(ledger.controlBalances.AR_CONTROL ?? "0");
      const ledgerAp = new Decimal(ledger.controlBalances.AP_CONTROL ?? "0").negated();

      const arVariance = opsAr.minus(ledgerAr).toFixed(2);
      const apVariance = opsAp.minus(ledgerAp).toFixed(2);

      // Check statutory tax_documents sequence counts vs ops.document_sequences.last_seq.
      const seqs = await tx
        .selectFrom("ops.document_sequences")
        .select(["doc_type", "period_key", "last_seq"])
        .where("entity_id", "=", entityId)
        .where("doc_type", "in", ["tax_invoice", "tax_credit_note", "wht_certificate"])
        .execute();

      const sequenceGaps: FullIntegrityReport["sequenceGaps"] = [];
      for (const s of seqs) {
        const countRes = await sql<{ cnt: string }>`
          SELECT COUNT(*)::text AS cnt
          FROM ops.tax_documents
          WHERE entity_id = ${entityId}::uuid
            AND doc_type = ${s.doc_type}
        `.execute(tx);
        const actualCount = Number.parseInt(countRes.rows[0]?.cnt ?? "0", 10);
        if (actualCount !== s.last_seq) {
          sequenceGaps.push({
            docType: s.doc_type,
            periodKey: s.period_key,
            expected: s.last_seq,
            actualCount,
          });
        }
      }

      // Check recent attachment blobs (last 50 posted/uploaded).
      const attachments = await tx
        .selectFrom("ops.attachments")
        .select("blob_key")
        .where("entity_id", "=", entityId)
        .orderBy("created_at", "desc")
        .limit(50)
        .execute();

      return {
        ledger,
        arVariance,
        apVariance,
        sequenceGaps,
        blobKeys: attachments.map((a) => a.blob_key),
      };
    });

    const missingBlobs: string[] = [];
    for (const key of result.blobKeys) {
      if (!(await this.blobStore.exists(key))) {
        missingBlobs.push(key);
      }
    }

    const ok = result.ledger.ok && result.sequenceGaps.length === 0 && missingBlobs.length === 0;

    return {
      ok,
      ledger: result.ledger,
      arVariance: result.arVariance,
      apVariance: result.apVariance,
      sequenceGaps: result.sequenceGaps,
      missingBlobs,
    };
  }
}
