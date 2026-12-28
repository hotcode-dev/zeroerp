import {
  type JournalEntryPlan,
  JournalEntryPlanSchema,
  type JournalLinePlan,
  type LedgerErrorCode,
  newUuidV7,
  type StructuredLedgerError,
} from "@zeroerp/contracts";
import { type DbTx, sql, withLedgerWriterRole } from "@zeroerp/db";
import Decimal from "decimal.js";

const MAX_ROUNDING_RESIDUAL = new Decimal("0.01");

export class LedgerDomainError extends Error {
  readonly structured: StructuredLedgerError;

  constructor(structured: StructuredLedgerError) {
    super(`${structured.code}: ${structured.userMessage}`);
    this.name = "LedgerDomainError";
    this.structured = structured;
  }
}

export function periodNotFoundError(periodId: string): LedgerDomainError {
  return new LedgerDomainError({
    code: "LEDGER_PERIOD_NOT_FOUND",
    userMessage: "Fiscal period not found.",
    technicalDetail: `periodId=${periodId}`,
    recoveryHint: "Select an existing fiscal period.",
    fixTarget: "open_period_picker",
  });
}

const PG_TAG_MAP: Record<
  string,
  {
    code: LedgerErrorCode;
    userMessage: string;
    recoveryHint: string;
    fixTarget: StructuredLedgerError["fixTarget"];
  }
> = {
  LEDGER_IMMUTABLE_ENTRY: {
    code: "LEDGER_IMMUTABLE_ENTRY",
    userMessage: "Posted accounting entries cannot be edited or deleted.",
    recoveryHint: "Use Edit & Correct or Void to post an offsetting reversal.",
    fixTarget: "none",
  },
  LEDGER_POST_COMMIT_APPEND: {
    code: "LEDGER_POST_COMMIT_APPEND",
    userMessage: "Cannot add lines to an already-committed journal entry.",
    recoveryHint: "Create a new adjusting journal entry.",
    fixTarget: "none",
  },
  LEDGER_UNBALANCED_ENTRY: {
    code: "LEDGER_UNBALANCED_ENTRY",
    userMessage: "Debits and credits do not balance.",
    recoveryHint: "Verify line amounts and exchange rates in the draft.",
    fixTarget: "draft_editor",
  },
  LEDGER_PERIOD_NOT_FOUND: {
    code: "LEDGER_PERIOD_NOT_FOUND",
    userMessage: "No fiscal period exists for this accounting date.",
    recoveryHint: "Create an open fiscal period covering this date or select another date.",
    fixTarget: "open_period_picker",
  },
  LEDGER_PERIOD_LOCKED: {
    code: "LEDGER_PERIOD_LOCKED",
    userMessage: "This fiscal period is locked.",
    recoveryHint: "Post the adjustment or correction in the earliest open fiscal period.",
    fixTarget: "open_period_picker",
  },
  LEDGER_PERIOD_SOFT_CLOSED: {
    code: "LEDGER_PERIOD_SOFT_CLOSED",
    userMessage: "This fiscal period is soft-closed for operational postings.",
    recoveryHint: "Move the posting date to an open period or have a CPA post a manual adjustment.",
    fixTarget: "open_period_picker",
  },
  LEDGER_FUNCTIONAL_SCALE_MISMATCH: {
    code: "LEDGER_FUNCTIONAL_SCALE_MISMATCH",
    userMessage: "Base currency amount exceeds the entity decimal precision.",
    recoveryHint: "Round base amounts to the entity functional currency scale.",
    fixTarget: "draft_editor",
  },
  LEDGER_FUNCTIONAL_IDENTITY_MISMATCH: {
    code: "LEDGER_FUNCTIONAL_IDENTITY_MISMATCH",
    userMessage: "Functional-currency line must use exchange rate 1 and identical base/tx amounts.",
    recoveryHint: "Set exchange rate to 1.00 for functional-currency lines.",
    fixTarget: "fx_rate_input",
  },
  LEDGER_INVALID_ADJUSTMENT_LINE: {
    code: "LEDGER_INVALID_ADJUSTMENT_LINE",
    userMessage:
      "Functional-only adjustment lines are allowed only for FX revaluation or rounding variance.",
    recoveryHint: "Check the journal entry type and mapped rounding account.",
    fixTarget: "account_mapper",
  },
  BANK_GL_CURRENCY_MISMATCH: {
    code: "BANK_GL_CURRENCY_MISMATCH",
    userMessage: "This bank account is locked to a different currency.",
    recoveryHint: "Select a bank account matching the transaction currency.",
    fixTarget: "draft_editor",
  },
  FX_MANUAL_OVERRIDE_PROTECTED: {
    code: "FX_MANUAL_OVERRIDE_PROTECTED",
    userMessage: "Manual override exchange rates cannot be overwritten automatically.",
    recoveryHint: "Edit the manual override explicitly if you intend to replace it.",
    fixTarget: "fx_rate_input",
  },
  RECONCILIATION_LOCKED: {
    code: "RECONCILIATION_LOCKED",
    userMessage: "Reconciliation cannot be modified in a soft-closed or locked fiscal period.",
    recoveryHint: "Reopen the soft-closed period before unreconciling.",
    fixTarget: "open_period_picker",
  },
  RECONCILIATION_ACCOUNT_MISMATCH: {
    code: "RECONCILIATION_ACCOUNT_MISMATCH",
    userMessage:
      "Bank statement line and accounting entry do not match in account, currency, or sign.",
    recoveryHint: "Select a matching cash entry on the same bank account and currency.",
    fixTarget: "none",
  },
  RECONCILIATION_OVERALLOCATED: {
    code: "RECONCILIATION_OVERALLOCATED",
    userMessage:
      "Reconciliation allocation exceeds the remaining statement or accounting line amount.",
    recoveryHint: "Reduce the allocated amount so it does not exceed either line.",
    fixTarget: "none",
  },
  RECONCILIATION_IMMUTABLE: {
    code: "RECONCILIATION_IMMUTABLE",
    userMessage: "Reconciliation link fields are immutable once created.",
    recoveryHint: "Unreconcile the link and create a new link instead.",
    fixTarget: "none",
  },
};

export function mapPgErrorToStructured(err: unknown): StructuredLedgerError {
  const pgErr = err as { code?: string; message?: string; constraint?: string };
  const msg = pgErr?.message ?? String(err);

  if (pgErr?.code === "P0001") {
    const tag = msg.split(":")[0]?.trim() ?? "";
    const mapped = PG_TAG_MAP[tag];
    if (mapped) {
      return { ...mapped, technicalDetail: msg };
    }
  }
  if (pgErr?.code === "23505" && pgErr.constraint === "uq_ledger_journal_entries_reverses") {
    return {
      code: "DOUBLE_REVERSAL_CONFLICT",
      userMessage: "This journal entry has already been reversed.",
      technicalDetail: msg,
      recoveryHint: "Refresh the document list to inspect the existing reversal.",
      fixTarget: "none",
    };
  }
  return {
    code: "LEDGER_UNBALANCED_ENTRY",
    userMessage: "Ledger posting failed due to a database constraint.",
    technicalDetail: msg,
    recoveryHint: "Inspect the draft fields and retry.",
    fixTarget: "draft_editor",
  };
}

/**
 * Pure ledger posting engine. Accepts `DbTx` ONLY — never owns a connection pool.
 */
export class LedgerPostingService {
  /**
   * Validates balance with `decimal.js`, appends a `ROUNDING_VARIANCE` balancing line
   * if `0 < |sumBaseDr - sumBaseCr| <= 0.01`, checks subledger control-account reversal rules,
   * and writes `ledger.journal_entries` + `ledger.journal_lines` under `zeroerp_ledger_writer`.
   */
  async postEntry(
    tx: DbTx,
    rawPlan: JournalEntryPlan,
    opts?: { roundingAccountId?: string; functionalCurrency?: string },
  ): Promise<{
    entryId: string;
    roundingApplied: string;
    lineIdsByAccount: Record<string, string[]>;
  }> {
    const plan = JournalEntryPlanSchema.parse(rawPlan);

    // Subledger control-account direct reversal guard.
    if (plan.entryType === "reversal" && !plan.orchestratorAuthorized) {
      const accountIds = [...new Set(plan.lines.map((l) => l.accountId))];
      const controls = await tx
        .selectFrom("ledger.accounts")
        .select(["id", "code", "is_control_account"])
        .where("entity_id", "=", plan.entityId)
        .where("id", "in", accountIds)
        .where("is_control_account", "=", true)
        .execute();

      if (controls.length > 0) {
        throw new LedgerDomainError({
          code: "SUBLEDGER_DIRECT_REVERSAL_FORBIDDEN",
          userMessage:
            "Direct manual reversals against subledger control accounts (AR, AP, Cash, VAT, WHT) are blocked.",
          technicalDetail: `Control accounts touched: ${controls.map((c) => c.code).join(", ")}`,
          recoveryHint: "Use Edit & Correct, Void, or Credit Note on the operational document.",
          fixTarget: "none",
        });
      }
    }

    // Validate balance using decimal.js (never JS number).
    let sumBaseDr = new Decimal(0);
    let sumBaseCr = new Decimal(0);
    for (const line of plan.lines) {
      sumBaseDr = sumBaseDr.plus(new Decimal(line.baseDebit));
      sumBaseCr = sumBaseCr.plus(new Decimal(line.baseCredit));
    }

    const linesToInsert: JournalLinePlan[] = [...plan.lines];
    const diff = sumBaseDr.minus(sumBaseCr);
    let roundingApplied = "0";

    if (!diff.isZero()) {
      const absDiff = diff.abs();
      if (absDiff.gt(MAX_ROUNDING_RESIDUAL)) {
        throw new LedgerDomainError({
          code: "LEDGER_UNBALANCED_ENTRY",
          userMessage: `Journal entry is unbalanced by ${absDiff.toFixed(2)}.`,
          technicalDetail: `sumBaseDr=${sumBaseDr.toFixed(6)}, sumBaseCr=${sumBaseCr.toFixed(6)}`,
          recoveryHint: "Check line amounts and FX conversion before posting.",
          fixTarget: "draft_editor",
        });
      }

      const roundingAccountId =
        opts?.roundingAccountId ??
        (
          await tx
            .selectFrom("ledger.entity_system_accounts")
            .select("account_id")
            .where("entity_id", "=", plan.entityId)
            .where("role", "=", "ROUNDING_VARIANCE")
            .executeTakeFirst()
        )?.account_id;

      if (!roundingAccountId) {
        throw new LedgerDomainError({
          code: "SYSTEM_ACCOUNT_UNMAPPED",
          userMessage: "Rounding variance system account is not mapped for this entity.",
          technicalDetail: "Missing ledger.entity_system_accounts role=ROUNDING_VARIANCE",
          recoveryHint: "Map the ROUNDING_VARIANCE system account in entity settings.",
          fixTarget: "account_mapper",
        });
      }

      const funcCcy =
        opts?.functionalCurrency ??
        (
          await tx
            .selectFrom("sys.entities")
            .select("functional_currency")
            .where("id", "=", plan.entityId)
            .executeTakeFirstOrThrow()
        ).functional_currency;

      const absStr = absDiff.toFixed(2);
      roundingApplied = absStr;
      linesToInsert.push({
        accountId: roundingAccountId,
        txCurrency: funcCcy,
        txDebit: "0",
        txCredit: "0",
        fxRate: "1",
        fxRateType: "identity",
        fxRateSource: "rounding_variance",
        fxRateDate: plan.entryDate,
        baseDebit: diff.isNegative() ? absStr : "0",
        baseCredit: diff.isPositive() ? absStr : "0",
        isFunctionalAdjustment: true,
      });
    }

    const lineIdsByAccount: Record<string, string[]> = {};
    const linesWithIds = linesToInsert.map((l) => {
      const id = newUuidV7();
      const bucket = lineIdsByAccount[l.accountId];
      if (bucket) {
        bucket.push(id);
      } else {
        lineIdsByAccount[l.accountId] = [id];
      }
      return { id, line: l };
    });

    try {
      await withLedgerWriterRole(tx, async (ltx) => {
        await ltx
          .insertInto("ledger.journal_entries")
          .values({
            id: plan.entryId,
            org_id: plan.orgId,
            entity_id: plan.entityId,
            entry_date: plan.entryDate,
            entry_type: plan.entryType,
            reverses_entry_id: plan.reversesEntryId ?? null,
            source_module: plan.sourceModule,
            source_type: plan.sourceType,
            source_event_id: plan.sourceEventId,
            posted_by_actor_type: plan.postedByActorType,
            posted_by_user_id: plan.postedByUserId,
            trace_id: plan.traceId,
            attachment_sha256: plan.attachmentSha256 ?? null,
          })
          .execute();

        await ltx
          .insertInto("ledger.journal_lines")
          .values(
            linesWithIds.map(({ id, line: l }) => ({
              id,
              org_id: plan.orgId,
              entity_id: plan.entityId,
              entry_id: plan.entryId,
              account_id: l.accountId,
              tx_currency: l.txCurrency,
              tx_debit: l.txDebit,
              tx_credit: l.txCredit,
              fx_rate: l.fxRate,
              fx_rate_type: l.fxRateType,
              fx_rate_source: l.fxRateSource,
              fx_rate_date: l.fxRateDate,
              base_debit: l.baseDebit,
              base_credit: l.baseCredit,
              is_functional_adjustment: l.isFunctionalAdjustment,
            })),
          )
          .execute();
      });

      // Validate deferred balance trigger immediately after inserting lines, then restore DEFERRED
      // so subsequent postEntry() calls in the same transaction (e.g. reversal + replacement) work.
      await sql`SET CONSTRAINTS ledger.trg_journal_entries_balanced IMMEDIATE`.execute(tx);
      await sql`SET CONSTRAINTS ledger.trg_journal_entries_balanced DEFERRED`.execute(tx);
    } catch (err) {
      if (err instanceof LedgerDomainError) throw err;
      throw new LedgerDomainError(mapPgErrorToStructured(err));
    }

    return { entryId: plan.entryId, roundingApplied, lineIdsByAccount };
  }
}
