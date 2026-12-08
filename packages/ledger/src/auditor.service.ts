import type { SystemAccountRole } from "@zeroerp/contracts";
import { type DbTx, sql } from "@zeroerp/db";
import Decimal from "decimal.js";

export interface LedgerAuditResult {
  ok: boolean;
  unbalancedEntries: string[];
  trialBalanceNet: string;
  controlBalances: Partial<Record<SystemAccountRole, string>>;
  referencedAttachmentSha256s: string[];
}

/**
 * Strictly `ledger.*`-scoped integrity auditor (zero `ops.*` queries).
 * Cross-schema AR/AP control reconciliation and sequence-gap auditing run in
 * Layer 3 `packages/runtime/src/integrity-watchdog.service.ts`.
 */
export class LedgerIntegrityAuditor {
  async auditEntity(tx: DbTx, entityId: string): Promise<LedgerAuditResult> {
    const unbalanced = await sql<{ entry_id: string }>`
      SELECT entry_id
      FROM ledger.journal_lines
      WHERE entity_id = ${entityId}::uuid
      GROUP BY entry_id
      HAVING COALESCE(SUM(base_debit), 0) <> COALESCE(SUM(base_credit), 0)
         OR COUNT(*) < 2
    `.execute(tx);

    const tbNet = await sql<{ dr: string; cr: string }>`
      SELECT
        COALESCE(SUM(base_debit), 0)::text AS dr,
        COALESCE(SUM(base_credit), 0)::text AS cr
      FROM ledger.journal_lines
      WHERE entity_id = ${entityId}::uuid
    `.execute(tx);

    const net = new Decimal(tbNet.rows[0]?.dr ?? "0").minus(tbNet.rows[0]?.cr ?? "0");

    const controls = await sql<{ role: string; net: string }>`
      SELECT
        esa.role,
        (COALESCE(SUM(jl.base_debit), 0) - COALESCE(SUM(jl.base_credit), 0))::text AS net
      FROM ledger.entity_system_accounts esa
      LEFT JOIN ledger.journal_lines jl
        ON jl.entity_id = esa.entity_id AND jl.account_id = esa.account_id
      WHERE esa.entity_id = ${entityId}::uuid
        AND esa.role IN ('AR_CONTROL', 'AP_CONTROL', 'CASH_DEFAULT')
      GROUP BY esa.role
    `.execute(tx);

    const controlBalances: Partial<Record<SystemAccountRole, string>> = {};
    for (const c of controls.rows) {
      controlBalances[c.role as SystemAccountRole] = new Decimal(c.net).toFixed(2);
    }

    const attachments = await tx
      .selectFrom("ledger.journal_entries")
      .select("attachment_sha256")
      .where("entity_id", "=", entityId)
      .where("attachment_sha256", "is not", null)
      .distinct()
      .execute();

    const unbalancedEntries = unbalanced.rows.map((r) => r.entry_id);
    return {
      ok: unbalancedEntries.length === 0 && net.isZero(),
      unbalancedEntries,
      trialBalanceNet: net.toFixed(2),
      controlBalances,
      referencedAttachmentSha256s: attachments
        .map((a) => a.attachment_sha256)
        .filter((s): s is string => s !== null),
    };
  }
}
