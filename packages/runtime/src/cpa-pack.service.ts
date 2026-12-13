import { Readable } from "node:stream";
import { type FiscalDate, type UUIDv7, UuidSchema } from "@zeroerp/contracts";
import type { BlobStore, PersistedTaxLineSnapshot } from "@zeroerp/contracts/server";
import type { BankAccountsService } from "@zeroerp/core";
import { sql, type ZeroErpKysely } from "@zeroerp/db";
import {
  LedgerDomainError,
  type LedgerIntegrityAuditor,
  LedgerQueryService,
} from "@zeroerp/ledger";
import Decimal from "decimal.js";
import yazl from "yazl";
import type {
  BankReconciliationService,
  BankReconciliationSummary,
} from "./bank-reconciliation.service.ts";
import { listTaxSnapshotsInTx, runSqlWatchdogInTx } from "./close-cockpit.service.ts";
import type { FullIntegrityReport } from "./integrity-watchdog.service.ts";
import type { LocalizationPackRegistry } from "./pack-registry.ts";

const UTF8_BOM = "\uFEFF";
const SIGNED_NUMERIC_RE = /^[+-]?\d+(?:\.\d+)?$/;
const PDF_PREFLIGHT_CONCURRENCY = 8;

/**
 * RFC 4180 CSV cell formatter with formula-injection neutralization.
 * Prefixes non-numeric text starting with `=`, `+`, `-`, or `@` with a leading `'`,
 * while leaving signed numeric strings (e.g. `-100.00`) unprefixed.
 */
export function formatSafeCsvCell(val: string | number | undefined | null): string {
  const raw = String(val ?? "");
  const safe = /^[=+\-@]/.test(raw) && !SIGNED_NUMERIC_RE.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function buildUtf8BomCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): Buffer {
  const lines = [
    headers.map(formatSafeCsvCell).join(","),
    ...rows.map((r) => r.map(formatSafeCsvCell).join(",")),
  ];
  return Buffer.from(`${UTF8_BOM}${lines.join("\r\n")}\r\n`, "utf8");
}

function sanitizeZipFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_");
}

/**
 * Lazily opens a `BlobStore.getStream()` only when `yazl` starts reading this entry,
 * keeping open file descriptors and RSS flat (`<= 512 MB`) even across hundreds of PDFs.
 */
function createLazyBlobReadStream(blobStore: BlobStore, blobKey: string): Readable {
  let innerReader: {
    read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
    cancel(): Promise<void>;
    releaseLock(): void;
  } | null = null;
  let started = false;

  return new Readable({
    async read() {
      try {
        if (!started) {
          started = true;
          const webStream = await blobStore.getStream(blobKey);
          if (!webStream) {
            this.push(null);
            return;
          }
          innerReader = webStream.getReader();
        }
        if (!innerReader) {
          this.push(null);
          return;
        }
        const { done, value } = await innerReader.read();
        if (done || !value) {
          innerReader.releaseLock();
          innerReader = null;
          this.push(null);
        } else {
          this.push(Buffer.from(value));
        }
      } catch (err) {
        if (innerReader) {
          await innerReader.cancel().catch(() => {});
          innerReader = null;
        }
        this.destroy(err instanceof Error ? err : new Error(String(err)));
      }
    },
    destroy(err, cb) {
      if (innerReader) {
        void innerReader.cancel().finally(() => {
          innerReader = null;
          cb(err);
        });
      } else {
        cb(err);
      }
    },
  });
}

async function preflightPdfReadiness(
  blobStore: BlobStore,
  docs: ReadonlyArray<{
    docNumber: string;
    docType: string;
    pdfSha256: string | null;
    blobKey: string | null;
  }>,
): Promise<{
  ready: Array<{ entryPath: string; blobKey: string; docNumber: string }>;
  skipped: string[];
}> {
  const ready: Array<{ entryPath: string; blobKey: string; docNumber: string }> = [];
  const skipped: string[] = [];
  const toCheck: Array<{ docNumber: string; docType: string; blobKey: string }> = [];

  for (const d of docs) {
    if (!d.pdfSha256 || !d.blobKey) {
      skipped.push(`${d.docNumber} (${d.docType}): PDF not rendered yet`);
    } else {
      toCheck.push({ docNumber: d.docNumber, docType: d.docType, blobKey: d.blobKey });
    }
  }

  let cursor = 0;
  const workerCount = Math.min(PDF_PREFLIGHT_CONCURRENCY, toCheck.length);
  const usedNames = new Set<string>();

  async function worker() {
    while (cursor < toCheck.length) {
      const idx = cursor;
      cursor += 1;
      const item = toCheck[idx];
      if (!item) continue;
      const exists = await blobStore.exists(item.blobKey);
      if (!exists) {
        skipped.push(`${item.docNumber} (${item.docType}): cached PDF blob missing`);
        continue;
      }
      const base = sanitizeZipFilename(item.docNumber);
      let candidate = `${base}.pdf`;
      let suffix = 1;
      while (usedNames.has(candidate)) {
        candidate = `${base}_${suffix}.pdf`;
        suffix += 1;
      }
      usedNames.add(candidate);
      ready.push({
        entryPath: `08-tax-documents/${candidate}`,
        blobKey: item.blobKey,
        docNumber: item.docNumber,
      });
    }
  }

  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }
  ready.sort((a, b) => a.entryPath.localeCompare(b.entryPath));
  skipped.sort();
  return { ready, skipped };
}

export interface StreamingCpaPackResult {
  filename: string;
  stream: ReadableStream<Uint8Array>;
  metadata: {
    entityName: string;
    periodName: string;
    periodStatus: string;
    trialBalanceSha256: string;
    watchdogOk: boolean;
    includedPdfCount: number;
    skippedPdfCount: number;
    statutoryReportIds: string[];
  };
}

/**
 * Synchronous 3-Phase Streaming CPA Review Pack ZIP Builder (`yazl`):
 * - Phase 1: Single `REPEATABLE READ` read-only TX (`30,000 ms` timeout) → releases DB connection.
 * - Phase 2: Out-of-TX pre-flight `BlobStore.exists()` readiness check (concurrency 8) + pack `.xlsx`.
 * - Phase 3: Streamed `yazl` ZIP with UTF-8 BOM formula-safe CSVs, dynamic `pack.statutoryReports`
 *   workbooks, Watchdog JSON, and lazy one-at-a-time PDF blob streams (`RSS <= 512 MB`).
 */
export class CpaPackService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly blobStore: BlobStore,
    private readonly bankAccounts: BankAccountsService,
    private readonly bankReconciliation: BankReconciliationService,
    private readonly ledgerAuditor: LedgerIntegrityAuditor,
    private readonly packRegistry: LocalizationPackRegistry,
  ) {}

  async buildStreamingCpaPack(
    orgId: UUIDv7,
    entityId: UUIDv7,
    periodId: UUIDv7,
  ): Promise<StreamingCpaPackResult> {
    const validOrgId = UuidSchema.parse(orgId);

    // ── Phase 1: Single REPEATABLE READ read-only transaction (30s timeout), then release DB ─
    const snapshot = await this.db
      .transaction()
      .setIsolationLevel("repeatable read")
      .setAccessMode("read only")
      .execute(async (tx) => {
        await sql`SELECT set_config('app.current_org_id', ${validOrgId}, true)`.execute(tx);
        await sql`SELECT set_config('statement_timeout', '30000ms', true)`.execute(tx);

        const entity = await tx
          .selectFrom("sys.entities")
          .select([
            "id",
            "legal_name",
            "functional_currency",
            "active_pack_id",
            "branch_code",
            "tax_id",
          ])
          .where("id", "=", entityId)
          .executeTakeFirstOrThrow();
        const period = await tx
          .selectFrom("ledger.fiscal_periods")
          .select(["id", "name", "start_date", "end_date", "status"])
          .where("entity_id", "=", entityId)
          .where("id", "=", periodId)
          .executeTakeFirst();

        if (!period) {
          throw new LedgerDomainError({
            code: "LEDGER_PERIOD_NOT_FOUND",
            userMessage: "Fiscal period not found.",
            technicalDetail: `periodId=${periodId}`,
            recoveryHint: "Select an existing fiscal period to export the CPA Review Pack.",
            fixTarget: "open_period_picker",
          });
        }

        const startDate = period.start_date as FiscalDate;
        const endDate = period.end_date as FiscalDate;
        const taxMonth = startDate.slice(0, 7);
        const query = new LedgerQueryService(tx);

        const trialBalance = await query.getTrialBalance(entityId, startDate, endDate);
        const pnl = await query.getProfitAndLoss(entityId, startDate, endDate);
        const balanceSheet = await query.getBalanceSheet(entityId, endDate);
        const glLinesRes = await sql<{
          entry_date: string;
          entry_id: string;
          entry_type: string;
          source_type: string;
          account_code: string;
          account_name_en: string;
          tx_currency: string;
          tx_debit: string;
          tx_credit: string;
          fx_rate: string;
          fx_rate_type: string;
          fx_rate_source: string;
          fx_rate_date: string;
          base_debit: string;
          base_credit: string;
        }>`
          SELECT
            je.entry_date::text,
            je.id::text AS entry_id,
            je.entry_type,
            je.source_type,
            a.code AS account_code,
            a.name_en AS account_name_en,
            jl.tx_currency,
            jl.tx_debit::text,
            jl.tx_credit::text,
            jl.fx_rate::text,
            jl.fx_rate_type,
            jl.fx_rate_source,
            jl.fx_rate_date::text,
            jl.base_debit::text,
            jl.base_credit::text
          FROM ledger.journal_lines jl
          JOIN ledger.journal_entries je
            ON je.entity_id = jl.entity_id AND je.id = jl.entry_id
          JOIN ledger.accounts a
            ON a.entity_id = jl.entity_id AND a.id = jl.account_id
          WHERE jl.entity_id = ${entityId}::uuid
            AND je.entry_date BETWEEN ${startDate}::date AND ${endDate}::date
          ORDER BY je.entry_date ASC, je.id ASC, jl.id ASC
        `.execute(tx);
        const rawBankAccounts = await this.bankAccounts.listBankAccounts(tx, entityId, {
          activeOnly: true,
        });
        const taxSnapshots = await listTaxSnapshotsInTx(tx, {
          entityId,
          taxMonth,
          includeAmendments: true,
        });
        const watchdog = await runSqlWatchdogInTx(tx, this.ledgerAuditor, entityId);
        const taxDocsRes = await sql<{
          doc_number: string;
          doc_type: string;
          pdf_attachment_sha256: string | null;
          blob_key: string | null;
        }>`
          SELECT
            td.doc_number,
            td.doc_type,
            td.pdf_attachment_sha256,
            (
              SELECT a.blob_key
              FROM ops.attachments a
              WHERE a.entity_id = td.entity_id
                AND a.sha256 = td.pdf_attachment_sha256
              ORDER BY a.created_at DESC
              LIMIT 1
            ) AS blob_key
          FROM ops.tax_documents td
          WHERE td.entity_id = ${entityId}::uuid
            AND td.issue_date BETWEEN ${startDate}::date AND ${endDate}::date
          ORDER BY td.issue_date ASC, td.doc_number ASC
        `.execute(tx);

        const bankSummaries: BankReconciliationSummary[] = [];
        for (const ba of rawBankAccounts) {
          bankSummaries.push(
            await this.bankReconciliation.computeBankSummaryInTx(tx, entityId, ba, endDate),
          );
        }

        return {
          entity,
          period: {
            id: period.id,
            name: period.name,
            startDate,
            endDate,
            status: period.status,
            taxMonth,
          },
          trialBalance,
          pnl,
          balanceSheet,
          glLines: glLinesRes.rows,
          bankSummaries,
          taxSnapshots: taxSnapshots as PersistedTaxLineSnapshot[],
          watchdog: watchdog as FullIntegrityReport,
          taxDocs: taxDocsRes.rows.map((r) => ({
            docNumber: r.doc_number,
            docType: r.doc_type,
            pdfSha256: r.pdf_attachment_sha256,
            blobKey: r.blob_key,
          })),
        };
      });

    // ── Phase 2: Out-of-TX PDF readiness pre-flight & dynamic pack statutory workbooks ───────
    const pdfPreflight = await preflightPdfReadiness(this.blobStore, snapshot.taxDocs);

    const pack = this.packRegistry.has(snapshot.entity.active_pack_id)
      ? this.packRegistry.get(snapshot.entity.active_pack_id)
      : undefined;

    const statutoryBuffers: Array<{ id: string; entryPath: string; buffer: Buffer }> = [];
    const rdPrepBuffers: Array<{
      id: string;
      entryPath: string;
      buffer: Buffer;
      warningCount: number;
    }> = [];
    if (pack) {
      const filingMeta = {
        ...(snapshot.entity.tax_id ? { payerTaxId: snapshot.entity.tax_id } : {}),
        payerBranch: snapshot.entity.branch_code,
        payerLegalName: snapshot.entity.legal_name,
        taxMonth: snapshot.period.taxMonth,
      };
      for (const report of pack.statutoryReports) {
        if (report.formatXlsx) {
          const bytes = await report.formatXlsx(snapshot.taxSnapshots);
          statutoryBuffers.push({
            id: report.id,
            entryPath: `05-statutory/${sanitizeZipFilename(report.id)}.xlsx`,
            buffer: Buffer.from(bytes),
          });
        } else {
          const csv = report.formatCsv(snapshot.taxSnapshots);
          statutoryBuffers.push({
            id: report.id,
            entryPath: `05-statutory/${sanitizeZipFilename(report.id)}.csv`,
            buffer: Buffer.from(csv, "utf8"),
          });
        }
        if (report.formatText) {
          const txt = report.formatText(snapshot.taxSnapshots, filingMeta);
          if (txt.content.length > 0) {
            rdPrepBuffers.push({
              id: report.id,
              entryPath: `06-rd-prep/${sanitizeZipFilename(report.id)}-${sanitizeZipFilename(snapshot.period.taxMonth)}.txt`,
              buffer: Buffer.from(txt.content, "utf8"),
              warningCount: txt.warnings.length,
            });
          }
        }
      }
    }

    // ── Phase 3: Build streaming yazl ZIP ────────────────────────────────────────────────────
    const readmeLines = [
      `ZeroERP CPA Review Pack`,
      `=======================`,
      `Entity: ${snapshot.entity.legal_name} (Branch ${snapshot.entity.branch_code})`,
      `Functional Currency: ${snapshot.entity.functional_currency}`,
      `Localization Pack: ${snapshot.entity.active_pack_id}`,
      `Period: ${snapshot.period.name} (${snapshot.period.startDate} to ${snapshot.period.endDate})`,
      `Period Status: ${snapshot.period.status}`,
      `Generated At: ${new Date().toISOString()}`,
      `Trial Balance SHA-256: ${snapshot.trialBalance.sha256Digest}`,
      `Integrity Watchdog: ${snapshot.watchdog.ok ? "PASS" : "ISSUES DETECTED"} (AR var=${snapshot.watchdog.arVariance}, AP var=${snapshot.watchdog.apVariance}, seqGaps=${snapshot.watchdog.sequenceGaps.length})`,
      ``,
      `Contents:`,
      `- 01-trial-balance.csv (${snapshot.trialBalance.rows.length} accounts)`,
      `- 02-general-ledger.csv (${snapshot.glLines.length} journal lines)`,
      `- 03-pnl-balance-sheet.csv`,
      `- 04-bank-reconciliation.csv (${snapshot.bankSummaries.length} bank accounts)`,
      ...statutoryBuffers.map((s) => `- ${s.entryPath}`),
      ...rdPrepBuffers.map(
        (r) =>
          `- ${r.entryPath}${r.warningCount > 0 ? ` (${r.warningCount} validation warning(s))` : ""}`,
      ),
      `- 07-watchdog-integrity.json`,
      `- 08-tax-documents/ (${pdfPreflight.ready.length} PDF(s) included)`,
      ``,
      `Skipped Tax Document PDFs (${pdfPreflight.skipped.length}):`,
      ...(pdfPreflight.skipped.length === 0
        ? ["(none)"]
        : pdfPreflight.skipped.map((s) => `- ${s}`)),
      ``,
    ];

    const tbCsv = buildUtf8BomCsv(
      [
        "code",
        "name_en",
        "name_local",
        "account_type",
        "opening_debit",
        "opening_credit",
        "period_debit",
        "period_credit",
        "closing_debit",
        "closing_credit",
      ],
      snapshot.trialBalance.rows.map((r) => [
        r.code,
        r.nameEn,
        r.nameLocal ?? "",
        r.accountType,
        r.openingDebit,
        r.openingCredit,
        r.periodDebit,
        r.periodCredit,
        r.closingDebit,
        r.closingCredit,
      ]),
    );

    const glCsv = buildUtf8BomCsv(
      [
        "entry_date",
        "entry_id",
        "entry_type",
        "source_type",
        "account_code",
        "account_name_en",
        "tx_currency",
        "tx_debit",
        "tx_credit",
        "fx_rate",
        "fx_rate_type",
        "fx_rate_source",
        "fx_rate_date",
        "base_debit",
        "base_credit",
      ],
      snapshot.glLines.map((l) => [
        l.entry_date,
        l.entry_id,
        l.entry_type,
        l.source_type,
        l.account_code,
        l.account_name_en,
        l.tx_currency,
        l.tx_debit,
        l.tx_credit,
        l.fx_rate,
        l.fx_rate_type,
        l.fx_rate_source,
        l.fx_rate_date,
        l.base_debit,
        l.base_credit,
      ]),
    );

    const pnlBsRows: Array<Array<string>> = [
      ["SECTION", "CODE", "ACCOUNT_NAME", "AMOUNT_BASE"],
      ...snapshot.pnl.revenue.map((r) => [
        "PNL_REVENUE",
        r.code,
        r.nameEn,
        new Decimal(r.periodCredit).minus(r.periodDebit).toFixed(2),
      ]),
      ["PNL_SUMMARY", "", "Total Revenue", snapshot.pnl.totalRevenue],
      ...snapshot.pnl.expenses.map((r) => [
        "PNL_EXPENSE",
        r.code,
        r.nameEn,
        new Decimal(r.periodDebit).minus(r.periodCredit).toFixed(2),
      ]),
      ["PNL_SUMMARY", "", "Total Expenses", snapshot.pnl.totalExpenses],
      ["PNL_SUMMARY", "", "Net Income", snapshot.pnl.netIncome],
      ...snapshot.balanceSheet.assets.map((r) => [
        "BS_ASSET",
        r.code,
        r.nameEn,
        new Decimal(r.closingDebit).minus(r.closingCredit).toFixed(2),
      ]),
      ["BS_SUMMARY", "", "Total Assets", snapshot.balanceSheet.totalAssets],
      ...snapshot.balanceSheet.liabilities.map((r) => [
        "BS_LIABILITY",
        r.code,
        r.nameEn,
        new Decimal(r.closingCredit).minus(r.closingDebit).toFixed(2),
      ]),
      ["BS_SUMMARY", "", "Total Liabilities", snapshot.balanceSheet.totalLiabilities],
      ...snapshot.balanceSheet.equity.map((r) => [
        "BS_EQUITY",
        r.code,
        r.nameEn,
        new Decimal(r.closingCredit).minus(r.closingDebit).toFixed(2),
      ]),
      ["BS_SUMMARY", "", "Current Earnings", snapshot.balanceSheet.currentEarnings],
      ["BS_SUMMARY", "", "Total Equity", snapshot.balanceSheet.totalEquity],
    ];
    const pnlBsCsv = buildUtf8BomCsv(pnlBsRows[0]!, pnlBsRows.slice(1));

    const bankReconCsv = buildUtf8BomCsv(
      [
        "bank_account_name",
        "currency",
        "as_of_date",
        "opening_balance_tx",
        "statement_closing_tx",
        "ledger_cash_closing_tx",
        "unreconciled_statement_lines_tx",
        "unlinked_in_transit_book_tx",
        "variance_tx",
        "unmatched_count",
        "partially_matched_count",
        "matched_count",
        "ignored_count",
      ],
      snapshot.bankSummaries.map((b) => [
        b.bankAccountName,
        b.currency,
        b.asOfDate,
        b.openingBalanceTx,
        b.statementClosingTx,
        b.ledgerCashClosingTx,
        b.unreconciledStatementLinesTx,
        b.unlinkedInTransitBookTx,
        b.varianceTx,
        b.unmatchedCount,
        b.partiallyMatchedCount,
        b.matchedCount,
        b.ignoredCount,
      ]),
    );

    const watchdogJson = Buffer.from(
      `${JSON.stringify(
        {
          periodId: snapshot.period.id,
          periodName: snapshot.period.name,
          periodStatus: snapshot.period.status,
          trialBalanceSha256: snapshot.trialBalance.sha256Digest,
          watchdog: snapshot.watchdog,
          skippedTaxDocumentPdfs: pdfPreflight.skipped,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const zipfile = new yazl.ZipFile();
    zipfile.addBuffer(Buffer.from(readmeLines.join("\r\n"), "utf8"), "00-README.txt");
    zipfile.addBuffer(tbCsv, "01-trial-balance.csv");
    zipfile.addBuffer(glCsv, "02-general-ledger.csv");
    zipfile.addBuffer(pnlBsCsv, "03-pnl-balance-sheet.csv");
    zipfile.addBuffer(bankReconCsv, "04-bank-reconciliation.csv");
    for (const s of statutoryBuffers) {
      zipfile.addBuffer(s.buffer, s.entryPath);
    }
    for (const r of rdPrepBuffers) {
      zipfile.addBuffer(r.buffer, r.entryPath);
    }
    zipfile.addBuffer(watchdogJson, "07-watchdog-integrity.json");
    for (const pdf of pdfPreflight.ready) {
      zipfile.addReadStream(createLazyBlobReadStream(this.blobStore, pdf.blobKey), pdf.entryPath);
    }
    zipfile.end();

    const stream = Readable.toWeb(
      zipfile.outputStream as Readable,
    ) as unknown as ReadableStream<Uint8Array>;

    const safePeriod = sanitizeZipFilename(snapshot.period.name);
    return {
      filename: `zeroerp-cpa-pack-${safePeriod}.zip`,
      stream,
      metadata: {
        entityName: snapshot.entity.legal_name,
        periodName: snapshot.period.name,
        periodStatus: snapshot.period.status,
        trialBalanceSha256: snapshot.trialBalance.sha256Digest,
        watchdogOk: snapshot.watchdog.ok,
        includedPdfCount: pdfPreflight.ready.length,
        skippedPdfCount: pdfPreflight.skipped.length,
        statutoryReportIds: statutoryBuffers.map((s) => s.id),
      },
    };
  }
}
