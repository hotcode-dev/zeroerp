import {
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  newUuidV7,
} from "@zeroerp/contracts";
import { type DbTx, sql } from "@zeroerp/db";
import type { ParsedStatementRow, StatementCustomMapper } from "./statement-parser.ts";

export interface BankAccountRow {
  id: string;
  org_id: string;
  entity_id: string;
  name: string;
  institution_code: string;
  account_number_last4: string | null;
  currency: string;
  gl_account_id: string;
  preset_id: string | null;
  custom_mapper_jsonb: unknown;
  opening_balance_tx: string;
  opening_balance_date: string;
  is_active: boolean;
  created_at: Date;
}

export interface BankStatementImportRow {
  id: string;
  org_id: string;
  entity_id: string;
  bank_account_id: string;
  source_format: string;
  preset_used: string;
  original_filename: string;
  file_sha256: string;
  period_start: string | null;
  period_end: string | null;
  statement_opening_tx: string | null;
  statement_closing_tx: string | null;
  row_count: number;
  status: string;
  imported_by_user_id: string | null;
  created_at: Date;
  rolled_back_at: Date | null;
}

export interface BankStatementLineRow {
  id: string;
  org_id: string;
  entity_id: string;
  bank_account_id: string;
  import_id: string;
  row_no: number;
  txn_date: string;
  value_date: string | null;
  description: string;
  reference: string | null;
  signed_amount_tx: string;
  running_balance_tx: string | null;
  currency: string;
  line_fingerprint: string;
  status: string;
  ignore_reason: string | null;
  raw_row_jsonb: unknown;
  created_at: Date;
}

export interface BankReconciliationLinkRow {
  id: string;
  org_id: string;
  entity_id: string;
  statement_line_id: string;
  journal_line_id: string;
  allocated_amount_tx: string;
  link_status: string;
  reconciled_by_user_id: string;
  reconciled_at: Date;
  unreconciled_by_user_id: string | null;
  unreconciled_at: Date | null;
  unreconcile_reason: string | null;
}

export class BankAccountsService {
  async listBankAccounts(
    tx: DbTx,
    entityId: string,
    opts?: { activeOnly?: boolean },
  ): Promise<BankAccountRow[]> {
    let q = tx.selectFrom("ops.bank_accounts").selectAll().where("entity_id", "=", entityId);
    if (opts?.activeOnly) {
      q = q.where("is_active", "=", true);
    }
    return q.orderBy("created_at", "asc").execute();
  }

  async getBankAccount(
    tx: DbTx,
    entityId: string,
    bankAccountId: string,
  ): Promise<BankAccountRow | undefined> {
    return tx
      .selectFrom("ops.bank_accounts")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", bankAccountId)
      .executeTakeFirst();
  }

  async getBankAccountByGlAccountId(
    tx: DbTx,
    entityId: string,
    glAccountId: string,
  ): Promise<BankAccountRow | undefined> {
    return tx
      .selectFrom("ops.bank_accounts")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("gl_account_id", "=", glAccountId)
      .executeTakeFirst();
  }

  async createBankAccount(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      name: string;
      institutionCode: string;
      accountNumberLast4?: string;
      currency: CurrencyCode;
      glAccountId: string;
      presetId?: string;
      customMapper?: StatementCustomMapper;
      openingBalanceTx: DecimalString;
      openingBalanceDate: FiscalDate;
    },
  ): Promise<BankAccountRow> {
    const id = newUuidV7();
    return tx
      .insertInto("ops.bank_accounts")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        name: input.name,
        institution_code: input.institutionCode,
        account_number_last4: input.accountNumberLast4 ?? null,
        currency: input.currency,
        gl_account_id: input.glAccountId,
        preset_id: input.presetId ?? null,
        custom_mapper_jsonb: input.customMapper ? JSON.stringify(input.customMapper) : null,
        opening_balance_tx: input.openingBalanceTx,
        opening_balance_date: input.openingBalanceDate,
        is_active: true,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async updateBankAccount(
    tx: DbTx,
    entityId: string,
    bankAccountId: string,
    patch: {
      name?: string;
      accountNumberLast4?: string | null;
      presetId?: string | null;
      customMapper?: StatementCustomMapper | null;
      isActive?: boolean;
    },
  ): Promise<BankAccountRow | undefined> {
    const updateValues: Record<string, unknown> = {};
    if (patch.name !== undefined) updateValues.name = patch.name;
    if (patch.accountNumberLast4 !== undefined) {
      updateValues.account_number_last4 = patch.accountNumberLast4;
    }
    if (patch.presetId !== undefined) updateValues.preset_id = patch.presetId;
    if (patch.customMapper !== undefined) {
      updateValues.custom_mapper_jsonb =
        patch.customMapper === null ? null : JSON.stringify(patch.customMapper);
    }
    if (patch.isActive !== undefined) updateValues.is_active = patch.isActive;

    if (Object.keys(updateValues).length === 0) {
      return this.getBankAccount(tx, entityId, bankAccountId);
    }

    return tx
      .updateTable("ops.bank_accounts")
      .set(updateValues)
      .where("entity_id", "=", entityId)
      .where("id", "=", bankAccountId)
      .returningAll()
      .executeTakeFirst();
  }

  async findActiveImportBySha256(
    tx: DbTx,
    entityId: string,
    bankAccountId: string,
    fileSha256: string,
  ): Promise<BankStatementImportRow | undefined> {
    return tx
      .selectFrom("ops.bank_statement_imports")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("bank_account_id", "=", bankAccountId)
      .where("file_sha256", "=", fileSha256)
      .where("status", "=", "active")
      .executeTakeFirst();
  }

  async findExistingFingerprints(
    tx: DbTx,
    entityId: string,
    bankAccountId: string,
    fingerprints: readonly string[],
  ): Promise<Set<string>> {
    if (fingerprints.length === 0) return new Set();
    const res = await tx
      .selectFrom("ops.bank_statement_lines")
      .select("line_fingerprint")
      .where("entity_id", "=", entityId)
      .where("bank_account_id", "=", bankAccountId)
      .where("status", "<>", "rolled_back")
      .where("line_fingerprint", "in", [...fingerprints])
      .execute();
    return new Set(res.map((r) => r.line_fingerprint));
  }

  async listImports(
    tx: DbTx,
    entityId: string,
    bankAccountId: string,
  ): Promise<BankStatementImportRow[]> {
    return tx
      .selectFrom("ops.bank_statement_imports")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("bank_account_id", "=", bankAccountId)
      .orderBy("created_at", "desc")
      .execute();
  }

  async getImport(
    tx: DbTx,
    entityId: string,
    importId: string,
  ): Promise<BankStatementImportRow | undefined> {
    return tx
      .selectFrom("ops.bank_statement_imports")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", importId)
      .executeTakeFirst();
  }

  async createImport(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      bankAccountId: string;
      sourceFormat: "csv" | "ofx" | "camt053" | "connector";
      presetUsed: string;
      originalFilename: string;
      fileSha256: string;
      periodStart: FiscalDate | null;
      periodEnd: FiscalDate | null;
      statementOpeningTx?: DecimalString | null;
      statementClosingTx?: DecimalString | null;
      rowCount: number;
      importedByUserId: string | null;
    },
  ): Promise<BankStatementImportRow> {
    const id = newUuidV7();
    return tx
      .insertInto("ops.bank_statement_imports")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        bank_account_id: input.bankAccountId,
        source_format: input.sourceFormat,
        preset_used: input.presetUsed,
        original_filename: input.originalFilename,
        file_sha256: input.fileSha256,
        period_start: input.periodStart,
        period_end: input.periodEnd,
        statement_opening_tx: input.statementOpeningTx ?? null,
        statement_closing_tx: input.statementClosingTx ?? null,
        row_count: input.rowCount,
        status: "active",
        imported_by_user_id: input.importedByUserId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async insertStatementLines(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      bankAccountId: string;
      importId: string;
      rows: readonly ParsedStatementRow[];
    },
  ): Promise<{ importedCount: number; skippedDuplicates: number; insertedIds: string[] }> {
    if (input.rows.length === 0) {
      return { importedCount: 0, skippedDuplicates: 0, insertedIds: [] };
    }

    const insertedIds: string[] = [];
    // Chunk bulk inserts for PostgreSQL parameter limit safety (<= 250 rows per chunk)
    const chunkSize = 250;
    for (let offset = 0; offset < input.rows.length; offset += chunkSize) {
      const chunk = input.rows.slice(offset, offset + chunkSize);
      const values = chunk.map((r) => ({
        id: newUuidV7(),
        org_id: input.orgId,
        entity_id: input.entityId,
        bank_account_id: input.bankAccountId,
        import_id: input.importId,
        row_no: r.rowNo,
        txn_date: r.txnDate,
        value_date: r.valueDate,
        description: r.description,
        reference: r.reference,
        signed_amount_tx: r.signedAmountTx,
        running_balance_tx: r.runningBalanceTx,
        currency: r.currency,
        line_fingerprint: r.lineFingerprint,
        status: "unmatched",
        ignore_reason: null,
        raw_row_jsonb: JSON.stringify(r.rawRow),
      }));

      const inserted = await tx
        .insertInto("ops.bank_statement_lines")
        .values(values)
        .onConflict((oc) =>
          oc
            .columns(["entity_id", "bank_account_id", "line_fingerprint"])
            .where("status", "<>", "rolled_back")
            .doNothing(),
        )
        .returning("id")
        .execute();

      for (const row of inserted) {
        insertedIds.push(row.id);
      }
    }

    const importedCount = insertedIds.length;
    const skippedDuplicates = input.rows.length - importedCount;
    return { importedCount, skippedDuplicates, insertedIds };
  }

  async countActiveLinksForImport(tx: DbTx, entityId: string, importId: string): Promise<number> {
    const res = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM ops.bank_reconciliation_links brl
      JOIN ops.bank_statement_lines bsl
        ON bsl.entity_id = brl.entity_id AND bsl.id = brl.statement_line_id
      WHERE bsl.entity_id = ${entityId}::uuid
        AND bsl.import_id = ${importId}::uuid
        AND brl.link_status = 'active'
    `.execute(tx);
    return Number.parseInt(res.rows[0]?.cnt ?? "0", 10);
  }

  async rollbackImport(
    tx: DbTx,
    entityId: string,
    importId: string,
  ): Promise<{ linesCount: number }> {
    const updatedLines = await tx
      .updateTable("ops.bank_statement_lines")
      .set({ status: "rolled_back" })
      .where("entity_id", "=", entityId)
      .where("import_id", "=", importId)
      .where("status", "<>", "rolled_back")
      .returning("id")
      .execute();

    await tx
      .updateTable("ops.bank_statement_imports")
      .set({ status: "rolled_back", rolled_back_at: new Date() })
      .where("entity_id", "=", entityId)
      .where("id", "=", importId)
      .execute();

    return { linesCount: updatedLines.length };
  }

  async listStatementLines(
    tx: DbTx,
    entityId: string,
    bankAccountId: string,
    opts?: { statuses?: readonly string[]; asOfDate?: FiscalDate },
  ): Promise<BankStatementLineRow[]> {
    let q = tx
      .selectFrom("ops.bank_statement_lines")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("bank_account_id", "=", bankAccountId)
      .where("status", "<>", "rolled_back");

    if (opts?.statuses && opts.statuses.length > 0) {
      q = q.where("status", "in", [...opts.statuses]);
    }
    if (opts?.asOfDate) {
      q = q.where("txn_date", "<=", opts.asOfDate);
    }

    return q.orderBy("txn_date", "asc").orderBy("row_no", "asc").execute();
  }

  async getStatementLine(
    tx: DbTx,
    entityId: string,
    statementLineId: string,
  ): Promise<BankStatementLineRow | undefined> {
    return tx
      .selectFrom("ops.bank_statement_lines")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", statementLineId)
      .executeTakeFirst();
  }

  async countActiveLinksForStatementLine(
    tx: DbTx,
    entityId: string,
    statementLineId: string,
  ): Promise<number> {
    const res = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt
      FROM ops.bank_reconciliation_links
      WHERE entity_id = ${entityId}::uuid
        AND statement_line_id = ${statementLineId}::uuid
        AND link_status = 'active'
    `.execute(tx);
    return Number.parseInt(res.rows[0]?.cnt ?? "0", 10);
  }

  async ignoreStatementLine(
    tx: DbTx,
    entityId: string,
    statementLineId: string,
    reason: string,
  ): Promise<void> {
    await tx
      .updateTable("ops.bank_statement_lines")
      .set({ status: "ignored", ignore_reason: reason })
      .where("entity_id", "=", entityId)
      .where("id", "=", statementLineId)
      .execute();
  }

  /**
   * Locks statement line rows in deterministic ascending UUID order to prevent
   * concurrent deadlocks across multi-link reconciliation transactions.
   */
  async lockStatementLinesForUpdate(
    tx: DbTx,
    entityId: string,
    statementLineIds: readonly string[],
  ): Promise<BankStatementLineRow[]> {
    const sortedUnique = [...new Set(statementLineIds)].sort();
    if (sortedUnique.length === 0) return [];
    const res = await sql<BankStatementLineRow>`
      SELECT *
      FROM ops.bank_statement_lines
      WHERE entity_id = ${entityId}::uuid
        AND id = ANY(${sortedUnique}::uuid[])
      ORDER BY id ASC
      FOR UPDATE
    `.execute(tx);
    return res.rows;
  }

  async createReconciliationLink(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      statementLineId: string;
      journalLineId: string;
      allocatedAmountTx: DecimalString;
      reconciledByUserId: string;
    },
  ): Promise<BankReconciliationLinkRow> {
    const id = newUuidV7();
    return tx
      .insertInto("ops.bank_reconciliation_links")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        statement_line_id: input.statementLineId,
        journal_line_id: input.journalLineId,
        allocated_amount_tx: input.allocatedAmountTx,
        link_status: "active",
        reconciled_by_user_id: input.reconciledByUserId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async getReconciliationLink(
    tx: DbTx,
    entityId: string,
    linkId: string,
  ): Promise<BankReconciliationLinkRow | undefined> {
    return tx
      .selectFrom("ops.bank_reconciliation_links")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("id", "=", linkId)
      .executeTakeFirst();
  }

  async listActiveLinksForStatementLines(
    tx: DbTx,
    entityId: string,
    statementLineIds: readonly string[],
  ): Promise<BankReconciliationLinkRow[]> {
    if (statementLineIds.length === 0) return [];
    return tx
      .selectFrom("ops.bank_reconciliation_links")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("link_status", "=", "active")
      .where("statement_line_id", "in", [...statementLineIds])
      .execute();
  }

  async listActiveLinksForJournalLines(
    tx: DbTx,
    entityId: string,
    journalLineIds: readonly string[],
  ): Promise<BankReconciliationLinkRow[]> {
    if (journalLineIds.length === 0) return [];
    return tx
      .selectFrom("ops.bank_reconciliation_links")
      .selectAll()
      .where("entity_id", "=", entityId)
      .where("link_status", "=", "active")
      .where("journal_line_id", "in", [...journalLineIds])
      .execute();
  }

  async unreconcileLink(
    tx: DbTx,
    entityId: string,
    linkId: string,
    actorUserId: string,
    reason: string,
  ): Promise<BankReconciliationLinkRow | undefined> {
    return tx
      .updateTable("ops.bank_reconciliation_links")
      .set({
        link_status: "unreconciled",
        unreconciled_by_user_id: actorUserId,
        unreconciled_at: new Date(),
        unreconcile_reason: reason,
      })
      .where("entity_id", "=", entityId)
      .where("id", "=", linkId)
      .where("link_status", "=", "active")
      .returningAll()
      .executeTakeFirst();
  }

  async unreconcileLinksByJournalLineIds(
    tx: DbTx,
    entityId: string,
    journalLineIds: readonly string[],
    actorUserId: string,
    reason: string,
  ): Promise<number> {
    if (journalLineIds.length === 0) return 0;
    const updated = await tx
      .updateTable("ops.bank_reconciliation_links")
      .set({
        link_status: "unreconciled",
        unreconciled_by_user_id: actorUserId,
        unreconciled_at: new Date(),
        unreconcile_reason: reason,
      })
      .where("entity_id", "=", entityId)
      .where("link_status", "=", "active")
      .where("journal_line_id", "in", [...journalLineIds])
      .returning("id")
      .execute();
    return updated.length;
  }

  async createClearingLotLink(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      originatingJournalLineId: string;
      clearingJournalEntryId: string;
    },
  ): Promise<{ id: string }> {
    const id = newUuidV7();
    return tx
      .insertInto("ops.clearing_lot_links")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        originating_journal_line_id: input.originatingJournalLineId,
        clearing_journal_entry_id: input.clearingJournalEntryId,
        status: "active",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  }

  async findActiveClearingLotsByOriginatingLineIds(
    tx: DbTx,
    entityId: string,
    originatingJournalLineIds: readonly string[],
  ): Promise<
    Array<{ id: string; originating_journal_line_id: string; clearing_journal_entry_id: string }>
  > {
    if (originatingJournalLineIds.length === 0) return [];
    return tx
      .selectFrom("ops.clearing_lot_links")
      .select(["id", "originating_journal_line_id", "clearing_journal_entry_id"])
      .where("entity_id", "=", entityId)
      .where("status", "=", "active")
      .where("originating_journal_line_id", "in", [...originatingJournalLineIds])
      .execute();
  }

  async reverseClearingLotsByClearingEntryId(
    tx: DbTx,
    entityId: string,
    clearingJournalEntryId: string,
  ): Promise<number> {
    const updated = await tx
      .updateTable("ops.clearing_lot_links")
      .set({ status: "reversed", reversed_at: new Date() })
      .where("entity_id", "=", entityId)
      .where("clearing_journal_entry_id", "=", clearingJournalEntryId)
      .where("status", "=", "active")
      .returning("id")
      .execute();
    return updated.length;
  }

  async listActiveClearingLotOriginatingLineIds(tx: DbTx, entityId: string): Promise<Set<string>> {
    const rows = await tx
      .selectFrom("ops.clearing_lot_links")
      .select("originating_journal_line_id")
      .where("entity_id", "=", entityId)
      .where("status", "=", "active")
      .execute();
    return new Set(rows.map((r) => r.originating_journal_line_id));
  }
}
