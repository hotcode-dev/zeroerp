import type { FiscalDate, UUIDv7 } from "@zeroerp/contracts";
import type { BlobStore } from "@zeroerp/contracts/server";
import { type DbTx, runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import type { LedgerAuditResult, LedgerIntegrityAuditor } from "@zeroerp/ledger";
import Decimal from "decimal.js";

export interface FullIntegrityReport {
  ok: boolean;
  ledger: LedgerAuditResult;
  arVariance: string;
  apVariance: string;
  sequenceGaps: Array<{
    docType: string;
    branchCode: string;
    periodKey: string;
    expected: number;
    actualCount: number;
  }>;
  missingBlobs: string[];
}

export interface VerifyEntityOptions {
  checkBlobs?: boolean;
  periodDateRange?: {
    from: FiscalDate;
    to: FiscalDate;
  };
}

const BLOB_CHECK_CONCURRENCY = 8;

async function checkBlobsWithBoundedConcurrency(
  blobStore: BlobStore,
  blobKeys: readonly string[],
): Promise<string[]> {
  const missing: string[] = [];
  if (blobKeys.length === 0) return missing;

  let cursor = 0;
  const workerCount = Math.min(BLOB_CHECK_CONCURRENCY, blobKeys.length);

  async function runWorker() {
    while (cursor < blobKeys.length) {
      const idx = cursor;
      cursor += 1;
      const key = blobKeys[idx];
      if (!key) continue;
      if (!(await blobStore.exists(key))) {
        missing.push(key);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return missing;
}

/**
 * Layer 3 cross-schema Integrity Watchdog & CLI auditor (continuous structural invariants only).
 * Combines `packages/ledger` invariants with exact `open_balance_base` AR/AP subledger parity,
 * period-key + branch-scoped outbound `ops.document_sequences` checks, and out-of-TX bounded-concurrency
 * `BlobStore` existence checks.
 */
export class IntegrityWatchdogService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly ledgerAuditor: LedgerIntegrityAuditor,
    private readonly blobStore: BlobStore,
  ) {}

  async verifyEntity(
    orgId: UUIDv7,
    entityId: UUIDv7,
    opts?: VerifyEntityOptions,
  ): Promise<FullIntegrityReport> {
    const checkBlobs = opts?.checkBlobs ?? true;

    const result = await runInOrgTx(this.db, orgId, async (tx) => {
      const { ledger, arVariance, apVariance, sequenceGaps } = await runSqlWatchdogInTx(
        tx,
        this.ledgerAuditor,
        entityId,
      );

      // Collect blob keys inside TX only when blob verification is requested; existence checks run outside TX.
      let blobKeys: string[] = [];
      if (checkBlobs) {
        if (opts?.periodDateRange) {
          const { from, to } = opts.periodDateRange;
          const periodBlobs = await sql<{ blob_key: string }>`
            SELECT DISTINCT a.blob_key
            FROM ops.attachments a
            WHERE a.entity_id = ${entityId}::uuid
              AND a.sha256 IN (
                SELECT attachment_sha256
                FROM ops.commercial_documents
                WHERE entity_id = ${entityId}::uuid
                  AND issue_date BETWEEN ${from}::date AND ${to}::date
                  AND attachment_sha256 IS NOT NULL
                UNION
                SELECT attachment_sha256
                FROM ops.payments
                WHERE entity_id = ${entityId}::uuid
                  AND payment_date BETWEEN ${from}::date AND ${to}::date
                  AND attachment_sha256 IS NOT NULL
                UNION
                SELECT pdf_attachment_sha256
                FROM ops.tax_documents
                WHERE entity_id = ${entityId}::uuid
                  AND issue_date BETWEEN ${from}::date AND ${to}::date
                  AND pdf_attachment_sha256 IS NOT NULL
              )
          `.execute(tx);
          blobKeys = periodBlobs.rows.map((r) => r.blob_key);
        } else {
          const attachments = await tx
            .selectFrom("ops.attachments")
            .select("blob_key")
            .where("entity_id", "=", entityId)
            .orderBy("created_at", "desc")
            .limit(50)
            .execute();
          blobKeys = attachments.map((a) => a.blob_key);
        }
      }

      return {
        ledger,
        arVariance,
        apVariance,
        sequenceGaps,
        blobKeys,
      };
    });

    const missingBlobs = checkBlobs
      ? await checkBlobsWithBoundedConcurrency(this.blobStore, result.blobKeys)
      : [];

    const ok =
      result.ledger.ok &&
      result.arVariance === "0.00" &&
      result.apVariance === "0.00" &&
      result.sequenceGaps.length === 0 &&
      (!checkBlobs || missingBlobs.length === 0);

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

/**
 * Shared SQL-only Watchdog check executed inside an active DB transaction
 * (`checkBlobs: false` semantics for sub-300ms Close Cockpit & REPEATABLE READ CPA Pack).
 */
export async function runSqlWatchdogInTx(
  tx: DbTx,
  ledgerAuditor: LedgerIntegrityAuditor,
  entityId: UUIDv7,
): Promise<FullIntegrityReport> {
  const ledger = await ledgerAuditor.auditEntity(tx, entityId);

  const opsSub = await sql<{ doc_type: string; open_base: string }>`
    SELECT
      doc_type,
      COALESCE(SUM(open_balance_base), 0)::text AS open_base
    FROM ops.commercial_documents
    WHERE entity_id = ${entityId}::uuid
      AND status IN ('posted', 'partially_paid')
      AND doc_type IN ('invoice', 'bill')
    GROUP BY doc_type
  `.execute(tx);

  const opsAr = new Decimal(opsSub.rows.find((r) => r.doc_type === "invoice")?.open_base ?? "0");
  const opsAp = new Decimal(opsSub.rows.find((r) => r.doc_type === "bill")?.open_base ?? "0");
  const ledgerAr = new Decimal(ledger.controlBalances.AR_CONTROL ?? "0");
  const ledgerAp = new Decimal(ledger.controlBalances.AP_CONTROL ?? "0").negated();

  const arVariance = opsAr.minus(ledgerAr).toFixed(2);
  const apVariance = opsAp.minus(ledgerAp).toFixed(2);

  const seqs = await tx
    .selectFrom("ops.document_sequences")
    .select(["doc_type", "branch_code", "period_key", "last_seq"])
    .where("entity_id", "=", entityId)
    .where("doc_type", "in", ["tax_invoice", "tax_credit_note", "wht_certificate"])
    .execute();

  const sequenceGaps: FullIntegrityReport["sequenceGaps"] = [];
  for (const s of seqs) {
    const periodFormat = s.doc_type === "wht_certificate" ? "YYYY" : "YYYYMM";
    const countRes = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM ops.tax_documents td
      JOIN ops.commercial_documents cd
        ON cd.entity_id = td.entity_id
       AND cd.id = td.commercial_document_id
      WHERE td.entity_id = ${entityId}::uuid
        AND td.doc_type = ${s.doc_type}
        AND to_char(td.issue_date, ${periodFormat}) = ${s.period_key}
        AND COALESCE(td.issuer_snapshot_jsonb->>'branchCode', '00000') = ${s.branch_code}
        AND (td.doc_type = 'wht_certificate' OR cd.doc_type <> 'bill')
    `.execute(tx);
    const actualCount = Number.parseInt(countRes.rows[0]?.cnt ?? "0", 10);
    if (actualCount !== s.last_seq) {
      sequenceGaps.push({
        docType: s.doc_type,
        branchCode: s.branch_code,
        periodKey: s.period_key,
        expected: s.last_seq,
        actualCount,
      });
    }
  }

  const ok =
    ledger.ok && arVariance === "0.00" && apVariance === "0.00" && sequenceGaps.length === 0;

  return {
    ok,
    ledger,
    arVariance,
    apVariance,
    sequenceGaps,
    missingBlobs: [],
  };
}
