import type {
  CurrencyCode,
  DecimalString,
  FiscalDate,
  FiscalPeriodStatus,
  TaxRegime,
  UUIDv7,
} from "@zeroerp/contracts";
import type { PersistedTaxLineSnapshot, TaxReminderItem } from "@zeroerp/contracts/server";
import type { BankAccountsService, TaxRegistrationService } from "@zeroerp/core";
import { type DbTx, runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import {
  type FiscalPeriodService,
  LedgerDomainError,
  type LedgerIntegrityAuditor,
} from "@zeroerp/ledger";
import Decimal from "decimal.js";
import type {
  BankReconciliationService,
  BankReconciliationSummary,
} from "./bank-reconciliation.service.ts";
import type {
  FullIntegrityReport,
  IntegrityWatchdogService,
} from "./integrity-watchdog.service.ts";
import type { LocalizationPackRegistry } from "./pack-registry.ts";

export interface AgingBuckets {
  current: DecimalString;
  days1To30: DecimalString;
  days31To60: DecimalString;
  days61To90: DecimalString;
  days90Plus: DecimalString;
  totalBase: DecimalString;
  openCount: number;
}

export interface DashboardBankAccountRow {
  bankAccountId: string;
  name: string;
  institutionCode: string;
  currency: CurrencyCode;
  glAccountId: string;
  glAccountCode: string;
  ledgerBalanceTx: DecimalString;
  statementClosingTx: DecimalString;
  unmatchedCount: number;
  inTransitBookCount: number;
  inTransitBookTx: DecimalString;
  varianceTx: DecimalString;
}

export interface DashboardPeriodInfo {
  id: string;
  name: string;
  startDate: FiscalDate;
  endDate: FiscalDate;
  status: FiscalPeriodStatus;
}

export interface CloseReadinessChecks {
  pendingDraftsCount: number;
  unmatchedStatementLinesCount: number;
  maxBankVarianceTx: DecimalString;
  watchdogOk: boolean;
  periodSnapshotToken: string;
  isNilMonth: boolean;
  canSoftClose: boolean;
  canLock: boolean;
  lastBackupVerifiedAt: string | null;
}

export interface DashboardSummary {
  mode: "day0" | "active";
  entityId: string;
  legalName: string;
  functionalCurrency: CurrencyCode;
  taxRegime: TaxRegime;
  activePeriod: DashboardPeriodInfo | null;
  periods: DashboardPeriodInfo[];
  bankAccounts: DashboardBankAccountRow[];
  arAging: AgingBuckets;
  apAging: AgingBuckets;
  taxReminders: TaxReminderItem[];
  readiness: CloseReadinessChecks;
}

export interface TransitionPeriodWithGatesInput {
  orgId: UUIDv7;
  entityId: UUIDv7;
  periodId: UUIDv7;
  nextStatus: FiscalPeriodStatus;
  actorUserId: UUIDv7;
  expectedPeriodSnapshotToken?: string;
  nilMonthConfirmed?: boolean;
}

export interface PeriodCloseGateResult {
  pendingDraftsCount: number;
  unmatchedStatementLinesCount: number;
  maxBankVarianceTx: DecimalString;
  bankSummaries: Array<{
    glAccountCode: string;
    institutionCode: string;
    summary: BankReconciliationSummary;
  }>;
  watchdog: FullIntegrityReport;
  periodSnapshotToken: string;
  isNilMonth: boolean;
  canSoftClose: boolean;
  canLock: boolean;
  blockers: string[];
}

function daysOverdue(dueDate: string, asOfDate: string): number {
  const [dy, dm, dd] = dueDate.split("-").map((v) => Number.parseInt(v, 10));
  const [ay, am, ad] = asOfDate.split("-").map((v) => Number.parseInt(v, 10));
  const dueMs = Date.UTC(dy!, dm! - 1, dd!);
  const asOfMs = Date.UTC(ay!, am! - 1, ad!);
  return Math.floor((asOfMs - dueMs) / 86_400_000);
}

function emptyAging(): AgingBuckets {
  return {
    current: "0.00",
    days1To30: "0.00",
    days31To60: "0.00",
    days61To90: "0.00",
    days90Plus: "0.00",
    totalBase: "0.00",
    openCount: 0,
  };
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

/**
 * Shared persisted tax snapshot loader inside an active DB transaction.
 * Excludes reversed payments (`ops.payments.status = 'reversed'`) and enriches
 * `currency`, `taxableBaseTx`, `fxRate`, and `taxBorneBy`.
 */
export async function listTaxSnapshotsInTx(
  tx: DbTx,
  input: {
    entityId: UUIDv7;
    taxMonth: string;
    taxTypes?: readonly string[];
    includeAmendments?: boolean;
  },
): Promise<PersistedTaxLineSnapshot[]> {
  let q = tx
    .selectFrom("ops.document_tax_lines as dtl")
    .innerJoin("ops.commercial_documents as cd", (join) =>
      join.onRef("cd.entity_id", "=", "dtl.entity_id").onRef("cd.id", "=", "dtl.document_id"),
    )
    .leftJoin("ops.tax_documents as td", (join) =>
      join.onRef("td.entity_id", "=", "dtl.entity_id").onRef("td.id", "=", "dtl.tax_document_id"),
    )
    .leftJoin("ops.payments as p", (join) =>
      join.onRef("p.entity_id", "=", "dtl.entity_id").onRef("p.id", "=", "dtl.payment_id"),
    )
    .leftJoin("ops.contacts as c", (join) =>
      join.onRef("c.entity_id", "=", "cd.entity_id").onRef("c.id", "=", "cd.contact_id"),
    )
    .select([
      "dtl.document_id",
      "cd.doc_number",
      "cd.currency as doc_currency",
      "cd.fx_rate as doc_fx_rate",
      "p.settlement_fx_rate as pay_fx_rate",
      "td.doc_number as tax_doc_no",
      "td.status as tax_doc_status",
      "dtl.tax_type",
      "dtl.tax_rate",
      "dtl.taxable_base_tx",
      "dtl.taxable_base_base_ccy",
      "dtl.tax_amount_base_ccy",
      "dtl.tax_point_date",
      "dtl.tax_month",
      "dtl.tax_reporting_action",
      "dtl.wht_income_type",
      "dtl.pnd_form",
      "dtl.counterparty_tax_id_snapshot",
      "dtl.counterparty_branch_snapshot",
      "dtl.counterparty_name_snapshot",
      sql<string | null>`c.ext->>'countryCode'`.as("counterparty_country"),
      sql<string | null>`(
        SELECT cdl.tax_borne_by
        FROM ops.commercial_document_lines cdl
        WHERE cdl.entity_id = dtl.entity_id
          AND cdl.document_id = dtl.document_id
        ORDER BY cdl.line_no ASC
        LIMIT 1
      )`.as("doc_tax_borne_by"),
    ])
    .where("dtl.entity_id", "=", input.entityId)
    .where("dtl.tax_month", "=", input.taxMonth)
    .where((eb) =>
      eb.or([
        eb("p.status", "is", null),
        eb("p.status", "<>", "reversed"),
        eb("td.status", "=", "cancelled"),
      ]),
    );

  if (input.taxTypes && input.taxTypes.length > 0) {
    q = q.where("dtl.tax_type", "in", [...input.taxTypes]);
  }
  if (!input.includeAmendments) {
    q = q.where("dtl.tax_reporting_action", "=", "normal");
  }

  const rows = await q.orderBy("dtl.tax_point_date", "asc").execute();
  return rows.map((r) => ({
    documentId: r.document_id,
    docNumber: r.doc_number,
    ...(r.tax_doc_no ? { taxDocumentNo: r.tax_doc_no } : {}),
    ...(r.tax_doc_status ? { taxDocumentStatus: r.tax_doc_status as "issued" | "cancelled" } : {}),
    taxType: r.tax_type,
    taxRate: r.tax_rate,
    currency: r.doc_currency as CurrencyCode,
    taxableBaseTx: r.taxable_base_tx,
    fxRate: r.pay_fx_rate ?? r.doc_fx_rate,
    taxableBaseBaseCcy: r.taxable_base_base_ccy,
    taxAmountBaseCcy: r.tax_amount_base_ccy,
    taxPointDate: r.tax_point_date,
    taxMonth: r.tax_month,
    taxReportingAction: r.tax_reporting_action as "normal" | "prior_period_amendment",
    ...(r.doc_tax_borne_by
      ? { taxBorneBy: r.doc_tax_borne_by as "payee" | "payer_one_time" | "payer_recurring" }
      : {}),
    ...(r.wht_income_type ? { whtIncomeType: r.wht_income_type } : {}),
    ...(r.pnd_form ? { pndForm: r.pnd_form as "pnd3" | "pnd53" | "pnd54" } : {}),
    ...(r.counterparty_tax_id_snapshot
      ? { counterpartyTaxId: r.counterparty_tax_id_snapshot }
      : {}),
    ...(r.counterparty_branch_snapshot
      ? { counterpartyBranch: r.counterparty_branch_snapshot }
      : {}),
    ...(r.counterparty_country ? { counterpartyCountry: r.counterparty_country } : {}),
    counterpartyName: r.counterparty_name_snapshot,
  }));
}

/**
 * Layer 3 stateless Close Cockpit summary aggregator & concurrency-safe period lock orchestrator.
 * Zero checklist tables — every close readiness metric is derived live from PostgreSQL.
 */
export class CloseCockpitService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly bankAccounts: BankAccountsService,
    private readonly bankReconciliation: BankReconciliationService,
    private readonly periods: FiscalPeriodService,
    private readonly taxRegistrations: TaxRegistrationService,
    private readonly ledgerAuditor: LedgerIntegrityAuditor,
    private readonly packRegistry: LocalizationPackRegistry,
    private readonly watchdog: IntegrityWatchdogService,
  ) {}

  async evaluatePeriodCloseGatesInTx(
    tx: DbTx,
    entityId: UUIDv7,
    period: DashboardPeriodInfo,
  ): Promise<PeriodCloseGateResult> {
    const pendingDraftRes = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM sys.drafts
      WHERE entity_id = ${entityId}::uuid
        AND status = 'pending'
    `.execute(tx);
    const periodEntriesRes = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM ledger.journal_entries
      WHERE entity_id = ${entityId}::uuid
        AND entry_date BETWEEN ${period.startDate}::date AND ${period.endDate}::date
    `.execute(tx);
    const periodStmtRes = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM ops.bank_statement_lines
      WHERE entity_id = ${entityId}::uuid
        AND status <> 'rolled_back'
        AND txn_date BETWEEN ${period.startDate}::date AND ${period.endDate}::date
    `.execute(tx);
    const rawBankAccounts = await this.bankAccounts.listBankAccounts(tx, entityId, {
      activeOnly: true,
    });
    const glAcctCodes = await tx
      .selectFrom("ledger.accounts")
      .select(["id", "code"])
      .where("entity_id", "=", entityId)
      .execute();

    const codeById = new Map(glAcctCodes.map((a) => [a.id, a.code]));
    const bankSummaries: PeriodCloseGateResult["bankSummaries"] = [];
    let unmatchedStatementLinesCount = 0;
    let maxVarianceAbs = new Decimal(0);

    for (const ba of rawBankAccounts) {
      const summary = await this.bankReconciliation.computeBankSummaryInTx(
        tx,
        entityId,
        ba,
        period.endDate,
      );
      bankSummaries.push({
        glAccountCode: codeById.get(ba.gl_account_id) ?? "",
        institutionCode: ba.institution_code,
        summary,
      });
      unmatchedStatementLinesCount += summary.unmatchedCount + summary.partiallyMatchedCount;
      const absVar = new Decimal(summary.varianceTx).abs();
      if (absVar.gt(maxVarianceAbs)) {
        maxVarianceAbs = absVar;
      }
    }

    const watchdog = await runSqlWatchdogInTx(tx, this.ledgerAuditor, entityId);
    const periodSnapshotToken = await this.periods.computePeriodSnapshotToken(
      tx,
      entityId,
      period.startDate,
      period.endDate,
    );

    const pendingDraftsCount = Number.parseInt(pendingDraftRes.rows[0]?.cnt ?? "0", 10);
    const periodEntriesCount = Number.parseInt(periodEntriesRes.rows[0]?.cnt ?? "0", 10);
    const periodStmtCount = Number.parseInt(periodStmtRes.rows[0]?.cnt ?? "0", 10);
    const isNilMonth = periodEntriesCount === 0 && periodStmtCount === 0;
    const maxBankVarianceTx = maxVarianceAbs.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

    const blockers: string[] = [];
    if (pendingDraftsCount > 0) {
      blockers.push(`${pendingDraftsCount} pending draft(s) require approval or rejection.`);
    }
    if (unmatchedStatementLinesCount > 0) {
      blockers.push(
        `${unmatchedStatementLinesCount} bank statement line(s) are unmatched or partially matched.`,
      );
    }
    if (maxBankVarianceTx !== "0.00") {
      blockers.push(`Bank reconciliation variance is non-zero (${maxBankVarianceTx}).`);
    }
    if (!watchdog.ok) {
      blockers.push(
        `Integrity Watchdog reported discrepancies (AR variance=${watchdog.arVariance}, AP variance=${watchdog.apVariance}, sequenceGaps=${watchdog.sequenceGaps.length}).`,
      );
    }

    const gatesGreen = blockers.length === 0;
    return {
      pendingDraftsCount,
      unmatchedStatementLinesCount,
      maxBankVarianceTx,
      bankSummaries,
      watchdog,
      periodSnapshotToken,
      isNilMonth,
      canSoftClose: period.status === "open" && gatesGreen,
      canLock: period.status === "soft_closed" && gatesGreen,
      blockers,
    };
  }

  /**
   * Computes the stateless Close Cockpit summary in ONE read-only `runInOrgTx` transaction
   * (with `{ checkBlobs: false }` SQL Watchdog checks for `< 300 ms` p95 latency).
   */
  async getDashboardSummary(
    orgId: UUIDv7,
    entityId: UUIDv7,
    periodId?: UUIDv7,
  ): Promise<DashboardSummary> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const entity = await tx
        .selectFrom("sys.entities")
        .select(["id", "legal_name", "functional_currency", "active_pack_id"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow();
      const rawPeriods = await tx
        .selectFrom("ledger.fiscal_periods")
        .select(["id", "name", "start_date", "end_date", "status"])
        .where("entity_id", "=", entityId)
        .orderBy("start_date", "desc")
        .execute();
      const totalEntriesRes = await sql<{ cnt: string }>`
        SELECT COUNT(*)::text AS cnt
        FROM ledger.journal_entries
        WHERE entity_id = ${entityId}::uuid
      `.execute(tx);
      const lastBackupRes = await sql<{ created_at: string }>`
        SELECT created_at::text
        FROM sys.audit_log
        WHERE entity_id = ${entityId}::uuid
          AND action = 'backup.verified'
        ORDER BY created_at DESC
        LIMIT 1
      `.execute(tx);

      const periods: DashboardPeriodInfo[] = rawPeriods.map((p) => ({
        id: p.id,
        name: p.name,
        startDate: p.start_date as FiscalDate,
        endDate: p.end_date as FiscalDate,
        status: p.status as FiscalPeriodStatus,
      }));

      const activePeriod =
        (periodId ? periods.find((p) => p.id === periodId) : undefined) ??
        periods.find((p) => p.status === "open" || p.status === "soft_closed") ??
        periods[0] ??
        null;

      const todayIso = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const asOfDate: FiscalDate = activePeriod?.endDate ?? (todayIso as FiscalDate);
      const taxMonth = (activePeriod?.startDate ?? todayIso).slice(0, 7);

      const resolvedRegime = await this.taxRegistrations.resolveRegimeOnDate(
        tx,
        entityId,
        asOfDate,
      );
      const taxRegime: TaxRegime = resolvedRegime.taxRegime;

      // Evaluate period gates (or fallback metrics if no period defined yet)
      let bankAccounts: DashboardBankAccountRow[] = [];
      let readiness: CloseReadinessChecks;
      const lastBackupVerifiedAt = lastBackupRes.rows[0]?.created_at ?? null;

      if (activePeriod) {
        const gates = await this.evaluatePeriodCloseGatesInTx(tx, entityId, activePeriod);
        bankAccounts = gates.bankSummaries.map((b) => ({
          bankAccountId: b.summary.bankAccountId,
          name: b.summary.bankAccountName,
          institutionCode: b.institutionCode,
          currency: b.summary.currency,
          glAccountId: b.summary.glAccountId,
          glAccountCode: b.glAccountCode,
          ledgerBalanceTx: b.summary.ledgerCashClosingTx,
          statementClosingTx: b.summary.statementClosingTx,
          unmatchedCount: b.summary.unmatchedCount + b.summary.partiallyMatchedCount,
          inTransitBookCount: b.summary.outstandingInTransitItems.length,
          inTransitBookTx: b.summary.unlinkedInTransitBookTx,
          varianceTx: b.summary.varianceTx,
        }));
        readiness = {
          pendingDraftsCount: gates.pendingDraftsCount,
          unmatchedStatementLinesCount: gates.unmatchedStatementLinesCount,
          maxBankVarianceTx: gates.maxBankVarianceTx,
          watchdogOk: gates.watchdog.ok,
          periodSnapshotToken: gates.periodSnapshotToken,
          isNilMonth: gates.isNilMonth,
          canSoftClose: gates.canSoftClose,
          canLock: gates.canLock,
          lastBackupVerifiedAt,
        };
      } else {
        const pendingRes = await sql<{ cnt: string }>`
          SELECT COUNT(*)::text AS cnt
          FROM sys.drafts
          WHERE entity_id = ${entityId}::uuid AND status = 'pending'
        `.execute(tx);
        const watchdog = await runSqlWatchdogInTx(tx, this.ledgerAuditor, entityId);
        readiness = {
          pendingDraftsCount: Number.parseInt(pendingRes.rows[0]?.cnt ?? "0", 10),
          unmatchedStatementLinesCount: 0,
          maxBankVarianceTx: "0.00",
          watchdogOk: watchdog.ok,
          periodSnapshotToken: "0:",
          isNilMonth: true,
          canSoftClose: false,
          canLock: false,
          lastBackupVerifiedAt,
        };
      }

      // Compute AR & AP aging from open ops.commercial_documents using COALESCE(due_date, issue_date + 30)
      const openDocs = await sql<{
        doc_type: string;
        effective_due: string;
        open_balance_base: string;
      }>`
        SELECT
          doc_type,
          COALESCE(due_date, (issue_date + INTERVAL '30 days')::date)::text AS effective_due,
          open_balance_base::text
        FROM ops.commercial_documents
        WHERE entity_id = ${entityId}::uuid
          AND status IN ('posted', 'partially_paid')
          AND doc_type IN ('invoice', 'bill')
          AND issue_date <= ${asOfDate}::date
      `.execute(tx);

      const arAcc = {
        current: new Decimal(0),
        days1To30: new Decimal(0),
        days31To60: new Decimal(0),
        days61To90: new Decimal(0),
        days90Plus: new Decimal(0),
        totalBase: new Decimal(0),
        openCount: 0,
      };
      const apAcc = {
        current: new Decimal(0),
        days1To30: new Decimal(0),
        days31To60: new Decimal(0),
        days61To90: new Decimal(0),
        days90Plus: new Decimal(0),
        totalBase: new Decimal(0),
        openCount: 0,
      };

      for (const row of openDocs.rows) {
        const target = row.doc_type === "invoice" ? arAcc : apAcc;
        const amt = new Decimal(row.open_balance_base);
        const overdue = daysOverdue(row.effective_due, asOfDate);
        target.openCount += 1;
        target.totalBase = target.totalBase.plus(amt);
        if (overdue <= 0) target.current = target.current.plus(amt);
        else if (overdue <= 30) target.days1To30 = target.days1To30.plus(amt);
        else if (overdue <= 60) target.days31To60 = target.days31To60.plus(amt);
        else if (overdue <= 90) target.days61To90 = target.days61To90.plus(amt);
        else target.days90Plus = target.days90Plus.plus(amt);
      }

      const toAging = (a: typeof arAcc): AgingBuckets =>
        a.openCount === 0
          ? emptyAging()
          : {
              current: a.current.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              days1To30: a.days1To30.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              days31To60: a.days31To60.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              days61To90: a.days61To90.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              days90Plus: a.days90Plus.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              totalBase: a.totalBase.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              openCount: a.openCount,
            };

      // Statutory tax reminders via active LocalizationPack
      const snapshots = await listTaxSnapshotsInTx(tx, {
        entityId,
        taxMonth,
        includeAmendments: true,
      });
      const deferredVatRes = await sql<{ cnt: string; total_base: string }>`
        SELECT
          COUNT(DISTINCT dtl.document_id)::text AS cnt,
          COALESCE(SUM(dtl.tax_amount_base_ccy), 0)::text AS total_base
        FROM ops.document_tax_lines dtl
        JOIN ops.commercial_documents cd
          ON cd.entity_id = dtl.entity_id AND cd.id = dtl.document_id
        WHERE dtl.entity_id = ${entityId}::uuid
          AND dtl.tax_type = 'vat_input_deferred'
          AND dtl.tax_month <= ${taxMonth}
          AND cd.status NOT IN ('voided', 'superseded')
          AND NOT EXISTS (
            SELECT 1
            FROM ops.document_tax_lines claimed
            WHERE claimed.entity_id = dtl.entity_id
              AND claimed.document_id = dtl.document_id
              AND claimed.tax_type = 'vat_input'
          )
      `.execute(tx);

      const pack = this.packRegistry.has(entity.active_pack_id)
        ? this.packRegistry.get(entity.active_pack_id)
        : undefined;

      const taxReminders: TaxReminderItem[] = pack?.computeTaxReminders
        ? [
            ...pack.computeTaxReminders({
              taxRegime,
              taxMonth,
              snapshots,
              deferredInputVatDocCount: Number.parseInt(deferredVatRes.rows[0]?.cnt ?? "0", 10),
              deferredInputVatBase: deferredVatRes.rows[0]?.total_base ?? "0.00",
            }),
          ]
        : [];

      const totalPostedEntries = Number.parseInt(totalEntriesRes.rows[0]?.cnt ?? "0", 10);
      const mode: "day0" | "active" =
        bankAccounts.length === 0 || totalPostedEntries === 0 ? "day0" : "active";

      return {
        mode,
        entityId: entity.id,
        legalName: entity.legal_name,
        functionalCurrency: entity.functional_currency as CurrencyCode,
        taxRegime,
        activePeriod,
        periods,
        bankAccounts,
        arAging: toAging(arAcc),
        apAging: toAging(apAcc),
        taxReminders,
        readiness,
      };
    });
  }

  /**
   * Concurrency-safe fiscal period transition (`open <-> soft_closed -> locked`):
   * 1. Runs out-of-TX period-scoped `BlobStore` check before taking DB locks.
   * 2. Acquires `FOR UPDATE` on `ledger.fiscal_periods`, verifies `expectedPeriodSnapshotToken`
   *    on `soft_closed -> locked` (`PERIOD_CONCURRENT_POSTING`), re-verifies all close gates
   *    (`CLOSE_GATE_FAILED`), and transitions status atomically.
   */
  async transitionPeriodStatusWithGates(
    input: TransitionPeriodWithGatesInput,
  ): Promise<{ id: string; status: FiscalPeriodStatus; periodSnapshotToken: string }> {
    const periodInfo = await runInOrgTx(this.db, input.orgId, (tx) =>
      tx
        .selectFrom("ledger.fiscal_periods")
        .select(["id", "name", "start_date", "end_date", "status"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.periodId)
        .executeTakeFirst(),
    );

    if (!periodInfo) {
      throw new LedgerDomainError({
        code: "LEDGER_PERIOD_NOT_FOUND",
        userMessage: "Fiscal period not found.",
        technicalDetail: `periodId=${input.periodId}`,
        recoveryHint: "Select an existing fiscal period.",
        fixTarget: "open_period_picker",
      });
    }

    // Out-of-TX period-scoped blob readiness check for soft_closed and locked transitions
    if (input.nextStatus === "soft_closed" || input.nextStatus === "locked") {
      const blobAudit = await this.watchdog.verifyEntity(input.orgId, input.entityId, {
        checkBlobs: true,
        periodDateRange: {
          from: periodInfo.start_date as FiscalDate,
          to: periodInfo.end_date as FiscalDate,
        },
      });
      if (blobAudit.missingBlobs.length > 0) {
        throw new LedgerDomainError({
          code: "CLOSE_GATE_FAILED",
          userMessage: `Cannot transition period to ${input.nextStatus}: ${blobAudit.missingBlobs.length} period attachment blob(s) are missing from storage.`,
          technicalDetail: `missingBlobs=${blobAudit.missingBlobs.join(",")}`,
          recoveryHint: "Restore missing attachment blobs from backup before closing this period.",
          fixTarget: "none",
        });
      }
    }

    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const locked = await tx
        .selectFrom("ledger.fiscal_periods")
        .select(["id", "name", "start_date", "end_date", "status"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.periodId)
        .forUpdate()
        .executeTakeFirst();

      if (!locked) {
        throw new LedgerDomainError({
          code: "LEDGER_PERIOD_NOT_FOUND",
          userMessage: "Fiscal period not found.",
          technicalDetail: `periodId=${input.periodId}`,
          recoveryHint: "Select an existing fiscal period.",
          fixTarget: "open_period_picker",
        });
      }

      if (locked.status === "locked") {
        throw new LedgerDomainError({
          code: "LEDGER_PERIOD_LOCKED",
          userMessage: "This fiscal period is permanently locked and cannot be modified.",
          technicalDetail: `periodId=${input.periodId}, currentStatus=locked`,
          recoveryHint:
            "Post an adjustment or Edit & Correct reversal into the current open period.",
          fixTarget: "open_period_picker",
        });
      }

      if (input.nextStatus === "locked" && locked.status !== "soft_closed") {
        throw new LedgerDomainError({
          code: "CLOSE_GATE_FAILED",
          userMessage:
            "Period must be Soft Closed (Ready for CPA Review) before it can be permanently locked.",
          technicalDetail: `periodId=${input.periodId}, currentStatus=${locked.status}`,
          recoveryHint: "Run Soft Close first, review the CPA Pack, then Finalize & Lock.",
          fixTarget: "open_period_picker",
        });
      }

      const periodView: DashboardPeriodInfo = {
        id: locked.id,
        name: locked.name,
        startDate: locked.start_date as FiscalDate,
        endDate: locked.end_date as FiscalDate,
        status: locked.status as FiscalPeriodStatus,
      };

      if (input.nextStatus === "locked") {
        const currentToken = await this.periods.computePeriodSnapshotToken(
          tx,
          input.entityId,
          periodView.startDate,
          periodView.endDate,
        );
        if (
          !input.expectedPeriodSnapshotToken ||
          input.expectedPeriodSnapshotToken !== currentToken
        ) {
          throw new LedgerDomainError({
            code: "PERIOD_CONCURRENT_POSTING",
            userMessage:
              "New journal entries were posted into this period since you opened the close summary.",
            technicalDetail: `expected=${input.expectedPeriodSnapshotToken ?? "<missing>"}, actual=${currentToken}`,
            recoveryHint:
              "Reload the Close Cockpit and review the updated period totals before locking.",
            fixTarget: "open_period_picker",
          });
        }
      }

      if (input.nextStatus === "soft_closed" || input.nextStatus === "locked") {
        const gates = await this.evaluatePeriodCloseGatesInTx(tx, input.entityId, periodView);
        if (gates.blockers.length > 0) {
          throw new LedgerDomainError({
            code: "CLOSE_GATE_FAILED",
            userMessage: `Period close gate failed: ${gates.blockers.join(" ")}`,
            technicalDetail: JSON.stringify({
              pendingDraftsCount: gates.pendingDraftsCount,
              unmatchedStatementLinesCount: gates.unmatchedStatementLinesCount,
              maxBankVarianceTx: gates.maxBankVarianceTx,
              watchdogOk: gates.watchdog.ok,
              blockers: gates.blockers,
            }),
            recoveryHint:
              "Resolve all pending drafts, unmatched bank lines, and variances before closing.",
            fixTarget: "open_period_picker",
          });
        }
        if (gates.isNilMonth && input.nilMonthConfirmed === false) {
          throw new LedgerDomainError({
            code: "CLOSE_GATE_FAILED",
            userMessage: "Nil-Month close requires explicit confirmation before closing.",
            technicalDetail: `periodId=${input.periodId}, isNilMonth=true`,
            recoveryHint: "Confirm the Nil-Month declaration checkbox and retry.",
            fixTarget: "open_period_picker",
          });
        }
      }

      return this.periods.transitionStatus(tx, {
        entityId: input.entityId,
        periodId: input.periodId,
        nextStatus: input.nextStatus,
        actorUserId: input.actorUserId,
        ...(input.expectedPeriodSnapshotToken !== undefined
          ? { expectedPeriodSnapshotToken: input.expectedPeriodSnapshotToken }
          : {}),
      });
    });
  }
}
