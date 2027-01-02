import {
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  type FxRateType,
  type HumanPostingActor,
  type LedgerErrorCode,
  newUuidV7,
  todayFiscalDate,
  type UUIDv7,
} from "@zeroerp/contracts";
import type { StatementImportPreset } from "@zeroerp/contracts/server";
import {
  type BankAccountRow,
  type BankAccountsService,
  type BankStatementImportRow,
  type BankStatementLineRow,
  BUILTIN_STATEMENT_PRESETS,
  detectStatementFormat,
  type ParsedStatementResult,
  type ParsedStatementRow,
  parseCamt053Statement,
  parseOfxStatement,
  parseStatementRows,
  type StatementCustomMapper,
  type StatementFileFormat,
  StatementParseError,
  type StatementRowError,
} from "@zeroerp/core";
import { type DbTx, runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import {
  type AccountService,
  LedgerDomainError,
  type LedgerPostingService,
  LedgerQueryService,
} from "@zeroerp/ledger";
import Decimal from "decimal.js";
import type { LocalizationPackRegistry } from "./pack-registry.ts";
import type {
  PostingOrchestrator,
  PostSettlementAllocationInput,
  ResolvedPostingContext,
} from "./posting.orchestrator.ts";

const DEFAULT_WHT_MATCH_RATES: readonly DecimalString[] = ["0.01", "0.02", "0.03", "0.05"];
const EXACT_MATCH_TOLERANCE = new Decimal("0.01");
const WHT_MATCH_TOLERANCE = new Decimal("0.05");

/**
 * Shared pure pre-VAT WHT net-cash matcher used by `openDocumentMatcher` and
 * `BankReconciliationService`. Matches either exact `openBalanceTx` (±0.01) or
 * `openBalanceTx - ROUND(subtotalTx * rate, 2)` (±0.05) across `whtMatchRates`.
 */
export function matchPreVatWhtAmount(input: {
  amountTx: DecimalString;
  openBalanceTx: DecimalString;
  subtotalTx: DecimalString;
  whtMatchRates?: readonly DecimalString[];
}): { matched: boolean; impliedWhtTx: DecimalString } {
  const amt = new Decimal(input.amountTx).abs();
  const openBal = new Decimal(input.openBalanceTx);
  const subtotal = new Decimal(input.subtotalTx);

  if (openBal.minus(amt).abs().lte(EXACT_MATCH_TOLERANCE)) {
    return { matched: true, impliedWhtTx: "0.00" };
  }

  const rates = input.whtMatchRates ?? DEFAULT_WHT_MATCH_RATES;
  for (const r of rates) {
    const expectedWht = subtotal.mul(new Decimal(r)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const expectedNet = openBal.minus(expectedWht);
    if (expectedNet.minus(amt).abs().lte(WHT_MATCH_TOLERANCE)) {
      return { matched: true, impliedWhtTx: expectedWht.toFixed(2) };
    }
  }

  return { matched: false, impliedWhtTx: "0.00" };
}

const RECON_PG_TAGS: readonly LedgerErrorCode[] = [
  "RECONCILIATION_LOCKED",
  "RECONCILIATION_ACCOUNT_MISMATCH",
  "RECONCILIATION_OVERALLOCATED",
  "RECONCILIATION_IMMUTABLE",
  "BANK_GL_CURRENCY_MISMATCH",
];

function mapReconPgError(err: unknown): never {
  const pgErr = err as { code?: string; message?: string };
  if (pgErr?.code === "P0001" && typeof pgErr.message === "string") {
    for (const tag of RECON_PG_TAGS) {
      if (pgErr.message.startsWith(`${tag}:`) || pgErr.message.includes(tag)) {
        throw new LedgerDomainError({
          code: tag,
          userMessage: pgErr.message,
          technicalDetail: pgErr.message,
          recoveryHint:
            tag === "RECONCILIATION_LOCKED"
              ? "Reopen the period if soft_closed; locked periods cannot be unreconciled."
              : "Verify bank account currency, sign, and remaining unallocated amount.",
          fixTarget: tag === "RECONCILIATION_LOCKED" ? "open_period_picker" : "none",
        });
      }
    }
  }
  throw err;
}

function daysBetween(dateA: string, dateB: string): number {
  const [ya, ma, da] = dateA.split("-").map((v) => Number.parseInt(v, 10));
  const [yb, mb, db] = dateB.split("-").map((v) => Number.parseInt(v, 10));
  const ta = Date.UTC(ya!, ma! - 1, da!); // financial-math-ok
  const tb = Date.UTC(yb!, mb! - 1, db!); // financial-math-ok
  return Math.abs(Math.round((ta - tb) / 86_400_000)); // financial-math-ok
}

export interface BankAccountView {
  id: string;
  entityId: string;
  name: string;
  institutionCode: string;
  accountNumberLast4: string | null;
  currency: CurrencyCode;
  glAccountId: string;
  glAccountCode: string;
  glAccountName: string;
  presetId: string | null;
  customMapper: StatementCustomMapper | null;
  openingBalanceTx: DecimalString;
  openingBalanceDate: FiscalDate;
  isActive: boolean;
  createdAt: string;
}

export interface BankReconciliationSummary {
  bankAccountId: string;
  bankAccountName: string;
  glAccountId: string;
  currency: CurrencyCode;
  asOfDate: FiscalDate;
  openingBalanceTx: DecimalString;
  statementClosingTx: DecimalString;
  unreconciledStatementLinesTx: DecimalString;
  bookClearedLaterTx: DecimalString;
  unlinkedInTransitBookTx: DecimalString;
  bankBookedLaterTx: DecimalString;
  ledgerCashClosingTx: DecimalString;
  varianceTx: DecimalString;
  unmatchedCount: number;
  partiallyMatchedCount: number;
  matchedCount: number;
  ignoredCount: number;
  outstandingInTransitItems: Array<{
    journalLineId: string;
    journalEntryId: string;
    entryDate: FiscalDate;
    memo: string | null;
    signedAmountTx: DecimalString;
    unlinkedAmountTx: DecimalString;
  }>;
}

export interface ReconciliationProposal {
  statementLineId: string;
  tier: 1 | 2 | 3 | 4;
  kind:
    | "link_existing_gl"
    | "settle_open_document"
    | "clear_payout_transit"
    | "book_bank_transaction";
  confidence: number;
  targetId: string;
  label: string;
  suggestedAmountTx: DecimalString;
  impliedWhtTx?: DecimalString;
  contactId?: string;
  docType?: string;
  counterAccountId?: string;
  clearedOriginalCurrency?: CurrencyCode;
  clearedOriginalTxAmount?: DecimalString;
  clearedOriginalBaseAmount?: DecimalString;
}

export interface UnmatchedStatementLineView {
  id: string;
  importId: string;
  rowNo: number;
  txnDate: FiscalDate;
  valueDate: FiscalDate | null;
  description: string;
  reference: string | null;
  signedAmountTx: DecimalString;
  allocatedAmountTx: DecimalString;
  remainingAmountTx: DecimalString;
  runningBalanceTx: DecimalString | null;
  currency: CurrencyCode;
  status: string;
  activeLinks: Array<{
    linkId: string;
    journalLineId: string;
    allocatedAmountTx: DecimalString;
  }>;
}

/**
 * Direction-signed reconciliation-link allocation (single source for
 * `settleAndLinkStatementLine` + `bookBankTransactionAndLink`): inbound
 * positive, outbound negated, both fixed at two decimals.
 */
function signedAllocTx(direction: "inbound" | "outbound", amountTx: DecimalString): string {
  return direction === "inbound"
    ? new Decimal(amountTx).abs().toFixed(2)
    : new Decimal(amountTx).abs().negated().toFixed(2);
}

export class StatementValidationError extends Error {
  constructor(
    public readonly code:
      | "STATEMENT_PARSE_ERROR"
      | "STATEMENT_XXE_REJECTED"
      | "STATEMENT_CURRENCY_MISMATCH"
      | "STATEMENT_TOO_LARGE"
      | "STATEMENT_TOO_MANY_ROWS"
      | "STATEMENT_INVALID_OFX"
      | "STATEMENT_INVALID_CAMT053"
      | "STATEMENT_IMPORT_DUPLICATE_FILE"
      | "STATEMENT_IMPORT_HAS_ACTIVE_LINKS"
      | "STATEMENT_IMPORT_NOT_FOUND"
      | (string & {}),
    message: string,
    public readonly httpStatus: 404 | 409 | 422,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "StatementValidationError";
  }
}

/**
 * Shared input contract for the statement-import context: the 7 base fields
 * every statement-import path carries. previewStatementImport intersects it
 * with orgId; commitStatementImport intersects it with orgId plus the
 * commit-specific fields. Single source of truth so the three signatures
 * cannot drift (Ponytail Rung 2).
 */
export interface StatementImportContextInput {
  entityId: UUIDv7;
  bankAccountId: UUIDv7;
  bytes: Uint8Array;
  format: "auto" | StatementFileFormat;
  presetId?: string;
  customMapper?: StatementCustomMapper;
  todayIso?: FiscalDate;
}

/**
 * Layer 3 cross-schema Bank Accounts & CSV Statement Reconciliation orchestrator.
 */
export class BankReconciliationService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly bankAccounts: BankAccountsService,
    private readonly accounts: AccountService,
    private readonly ledgerPosting: LedgerPostingService,
    private readonly orchestrator: PostingOrchestrator,
    private readonly packs: LocalizationPackRegistry,
  ) {}

  resolvePresetsForPack(packId: string): StatementImportPreset[] {
    const map = new Map<string, StatementImportPreset>();
    for (const p of BUILTIN_STATEMENT_PRESETS) {
      map.set(p.id, p);
    }
    if (this.packs.has(packId)) {
      const pack = this.packs.get(packId);
      for (const p of pack.statementPresets ?? []) {
        map.set(p.id, p);
      }
    }
    return [...map.values()];
  }

  private mapBankAccountRow(
    row: BankAccountRow & { gl_account_code: string; gl_account_name: string },
  ): BankAccountView {
    const customMapper =
      row.custom_mapper_jsonb === null || row.custom_mapper_jsonb === undefined
        ? null
        : ((typeof row.custom_mapper_jsonb === "string"
            ? JSON.parse(row.custom_mapper_jsonb)
            : row.custom_mapper_jsonb) as StatementCustomMapper);

    return {
      id: row.id,
      entityId: row.entity_id,
      name: row.name,
      institutionCode: row.institution_code,
      accountNumberLast4: row.account_number_last4,
      currency: row.currency as CurrencyCode,
      glAccountId: row.gl_account_id,
      glAccountCode: row.gl_account_code,
      glAccountName: row.gl_account_name,
      presetId: row.preset_id,
      customMapper,
      openingBalanceTx: new Decimal(row.opening_balance_tx).toFixed(2),
      openingBalanceDate: row.opening_balance_date as FiscalDate,
      isActive: row.is_active,
      createdAt:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  }

  async listBankAccounts(
    orgId: UUIDv7,
    entityId: UUIDv7,
    opts?: { activeOnly?: boolean },
  ): Promise<BankAccountView[]> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      let q = tx
        .selectFrom("ops.bank_accounts as ba")
        .innerJoin("ledger.accounts as a", (join) =>
          join.onRef("a.entity_id", "=", "ba.entity_id").onRef("a.id", "=", "ba.gl_account_id"),
        )
        .select([
          "ba.id",
          "ba.org_id",
          "ba.entity_id",
          "ba.name",
          "ba.institution_code",
          "ba.account_number_last4",
          "ba.currency",
          "ba.gl_account_id",
          "ba.preset_id",
          "ba.custom_mapper_jsonb",
          "ba.opening_balance_tx",
          "ba.opening_balance_date",
          "ba.is_active",
          "ba.created_at",
          "a.code as gl_account_code",
          "a.name_en as gl_account_name",
        ])
        .where("ba.entity_id", "=", entityId);

      if (opts?.activeOnly) {
        q = q.where("ba.is_active", "=", true);
      }
      const rows = await q.orderBy("a.code", "asc").execute();
      return rows.map((r) => this.mapBankAccountRow(r));
    });
  }

  /**
   * Creates a 1:1 `ops.bank_accounts` row paired with the next available 5-digit leaf cash GL
   * account (`11101`, `11102`, ...) locked to `currency`. Posts a balanced `opening_balance` JE
   * when `openingBalanceTx != 0`.
   */
  async createBankAccount(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    name: string;
    institutionCode: string;
    currency: CurrencyCode;
    accountNumberLast4?: string;
    presetId?: string;
    customMapper?: StatementCustomMapper;
    openingBalanceTx: DecimalString;
    openingBalanceDate: FiscalDate;
    openingFxRate?: DecimalString;
    allowOverdraft?: boolean;
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<BankAccountView & { openingJournalEntryId?: UUIDv7 }> {
    const openingDec = new Decimal(input.openingBalanceTx);
    if (openingDec.lt(0) && !input.allowOverdraft) {
      throw new StatementValidationError(
        "STATEMENT_PARSE_ERROR",
        "Negative opening balance requires allowOverdraft = true",
        422,
      );
    }

    // Pre-TX FX resolution if non-zero foreign opening balance.
    let resolvedFx:
      | {
          entity: { functional_currency: string; functional_currency_scale: number };
          fxRate: DecimalString;
          fxType: FxRateType;
          fxDate: FiscalDate;
          fxSource: string;
        }
      | undefined;

    if (!openingDec.isZero()) {
      resolvedFx = await this.orchestrator.resolveEntityAndFxPreTx({
        orgId: input.orgId,
        entityId: input.entityId,
        currency: input.currency,
        txnDate: input.openingBalanceDate,
        side: openingDec.gt(0) ? "ar" : "ap",
        ...(input.openingFxRate ? { explicitFxRate: input.openingFxRate } : {}),
      });
    }

    return runInOrgTx(this.db, input.orgId, async (tx) => {
      // Allocate next non-colliding 5-digit leaf cash GL code starting at 11101.
      const existingCashAccts = await tx
        .selectFrom("ledger.accounts")
        .select("code")
        .where("entity_id", "=", input.entityId)
        .where("code", "like", "111%")
        .execute();

      const usedCodes = new Set(existingCashAccts.map((a) => a.code));
      let nextSeq = 11101;
      while (usedCodes.has(String(nextSeq))) {
        nextSeq = nextSeq + 1; // financial-math-ok
      }
      const glCode = String(nextSeq);

      const glAccount = await this.accounts.createAccount(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        code: glCode,
        nameEn: input.name,
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: false,
        lockedCurrency: input.currency,
      });

      const created = await this.bankAccounts.createBankAccount(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        name: input.name,
        institutionCode: input.institutionCode,
        ...(input.accountNumberLast4 ? { accountNumberLast4: input.accountNumberLast4 } : {}),
        currency: input.currency,
        glAccountId: glAccount.id,
        ...(input.presetId ? { presetId: input.presetId } : {}),
        ...(input.customMapper ? { customMapper: input.customMapper } : {}),
        openingBalanceTx: openingDec.toFixed(2),
        openingBalanceDate: input.openingBalanceDate,
      });

      let openingJournalEntryId: UUIDv7 | undefined;
      if (!openingDec.isZero() && resolvedFx) {
        const scale = resolvedFx.entity.functional_currency_scale;
        const absTx = openingDec.abs();
        const absBase = absTx
          .mul(new Decimal(resolvedFx.fxRate))
          .toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
        const querySvc = new LedgerQueryService(tx);
        const sysAccounts = await querySvc.getSystemAccounts(input.entityId);
        const entryId = newUuidV7();
        const eventId = newUuidV7();

        const isPositive = openingDec.gt(0);
        await this.ledgerPosting.postEntry(tx, {
          entryId,
          orgId: input.orgId,
          entityId: input.entityId,
          entryDate: input.openingBalanceDate,
          entryType: "opening_balance",
          sourceModule: "core.banking",
          sourceType: "ManualJournalPosted",
          sourceEventId: eventId,
          postedByActorType: "human",
          postedByUserId: input.actor.userId,
          traceId: input.correlationId,
          orchestratorAuthorized: true,
          lines: [
            {
              accountId: glAccount.id,
              txCurrency: input.currency,
              txDebit: isPositive ? absTx.toFixed(scale) : "0",
              txCredit: isPositive ? "0" : absTx.toFixed(scale),
              fxRate: resolvedFx.fxRate,
              fxRateType: resolvedFx.fxType,
              fxRateSource: resolvedFx.fxSource,
              fxRateDate: resolvedFx.fxDate,
              baseDebit: isPositive ? absBase.toFixed(scale) : "0",
              baseCredit: isPositive ? "0" : absBase.toFixed(scale),
              isFunctionalAdjustment: false,
            },
            {
              accountId: sysAccounts.OPENING_BALANCE_EQUITY,
              txCurrency: resolvedFx.entity.functional_currency as CurrencyCode,
              txDebit: isPositive ? "0" : absBase.toFixed(scale),
              txCredit: isPositive ? absBase.toFixed(scale) : "0",
              fxRate: "1",
              fxRateType: "identity",
              fxRateSource: "system",
              fxRateDate: input.openingBalanceDate,
              baseDebit: isPositive ? "0" : absBase.toFixed(scale),
              baseCredit: isPositive ? absBase.toFixed(scale) : "0",
              isFunctionalAdjustment: false,
            },
          ],
        });
        openingJournalEntryId = entryId;
      }

      const view = this.mapBankAccountRow({
        ...created,
        gl_account_code: glCode,
        gl_account_name: input.name,
      });
      return {
        ...view,
        ...(openingJournalEntryId ? { openingJournalEntryId } : {}),
      };
    });
  }

  async updateBankAccount(
    orgId: UUIDv7,
    entityId: UUIDv7,
    bankAccountId: UUIDv7,
    patch: {
      name?: string;
      accountNumberLast4?: string | null;
      presetId?: string | null;
      customMapper?: StatementCustomMapper | null;
      isActive?: boolean;
    },
  ): Promise<BankAccountView | null> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const updated = await this.bankAccounts.updateBankAccount(tx, entityId, bankAccountId, patch);
      if (!updated) return null;
      const glAcct = await tx
        .selectFrom("ledger.accounts")
        .select(["code", "name_en"])
        .where("entity_id", "=", entityId)
        .where("id", "=", updated.gl_account_id)
        .executeTakeFirstOrThrow();
      return this.mapBankAccountRow({
        ...updated,
        gl_account_code: glAcct.code,
        gl_account_name: glAcct.name_en,
      });
    });
  }

  private resolveEffectiveMapper(
    bankAccount: BankAccountRow,
    packId: string,
    override?: { presetId?: string; customMapper?: StatementCustomMapper },
  ): { presetUsed: string; mapper: StatementCustomMapper | StatementImportPreset } {
    if (override?.customMapper) {
      return { presetUsed: "custom", mapper: override.customMapper };
    }
    const presets = this.resolvePresetsForPack(packId);
    if (override?.presetId) {
      const found = presets.find((p) => p.id === override.presetId);
      if (!found) {
        throw new StatementValidationError(
          "STATEMENT_PARSE_ERROR",
          `Unknown statement preset "${override.presetId}"`,
          422,
        );
      }
      return { presetUsed: found.id, mapper: found };
    }
    if (bankAccount.custom_mapper_jsonb) {
      const parsed = (
        typeof bankAccount.custom_mapper_jsonb === "string"
          ? JSON.parse(bankAccount.custom_mapper_jsonb)
          : bankAccount.custom_mapper_jsonb
      ) as StatementCustomMapper;
      return { presetUsed: "custom", mapper: parsed };
    }
    if (bankAccount.preset_id) {
      const found = presets.find((p) => p.id === bankAccount.preset_id);
      if (found) {
        return { presetUsed: found.id, mapper: found };
      }
    }
    return { presetUsed: BUILTIN_STATEMENT_PRESETS[0]!.id, mapper: BUILTIN_STATEMENT_PRESETS[0]! };
  }

  private parseBytes(input: {
    bytes: Uint8Array;
    format: "auto" | StatementFileFormat;
    bankAccount: BankAccountRow;
    activePackId: string;
    presetId?: string;
    customMapper?: StatementCustomMapper;
    todayIso?: FiscalDate;
  }): { resolvedFormat: StatementFileFormat; presetUsed: string; parsed: ParsedStatementResult } {
    const head = new TextDecoder("utf-8", { fatal: false }).decode(input.bytes.subarray(0, 4096));
    const resolvedFormat: StatementFileFormat =
      input.format === "auto" ? detectStatementFormat(head) : input.format;

    try {
      if (resolvedFormat === "ofx") {
        return {
          resolvedFormat,
          presetUsed: "ofx",
          parsed: parseOfxStatement(input.bytes, {
            bankAccountId: input.bankAccount.id,
            expectedCurrency: input.bankAccount.currency as CurrencyCode,
            ...(input.todayIso ? { todayIso: input.todayIso } : {}),
          }),
        };
      }
      if (resolvedFormat === "camt053") {
        return {
          resolvedFormat,
          presetUsed: "camt053",
          parsed: parseCamt053Statement(input.bytes, {
            bankAccountId: input.bankAccount.id,
            expectedCurrency: input.bankAccount.currency as CurrencyCode,
            ...(input.todayIso ? { todayIso: input.todayIso } : {}),
          }),
        };
      }

      const { presetUsed, mapper } = this.resolveEffectiveMapper(
        input.bankAccount,
        input.activePackId,
        {
          ...(input.presetId ? { presetId: input.presetId } : {}),
          ...(input.customMapper ? { customMapper: input.customMapper } : {}),
        },
      );
      return {
        resolvedFormat: "csv",
        presetUsed,
        parsed: parseStatementRows(input.bytes, "csv", {
          bankAccountId: input.bankAccount.id,
          expectedCurrency: input.bankAccount.currency as CurrencyCode,
          mapper,
          ...(input.todayIso ? { todayIso: input.todayIso } : {}),
        }),
      };
    } catch (err) {
      if (err instanceof StatementParseError) {
        throw new StatementValidationError(err.code, err.message, 422);
      }
      throw new StatementValidationError("STATEMENT_PARSE_ERROR", (err as Error).message, 422);
    }
  }

  // Shared fetch-or-404 guard for bank-account lookups (dedupe of the five
  // byte-identical throw sites below): returns the row or throws the same 404
  // ("Bank account <id> not found") the statement-import flows already used.
  private async requireBankAccountInTx(
    tx: DbTx,
    entityId: string,
    bankAccountId: string,
  ): Promise<BankAccountRow> {
    const bankAccount = await this.bankAccounts.getBankAccount(tx, entityId, bankAccountId);
    if (!bankAccount) {
      throw new StatementValidationError(
        "STATEMENT_IMPORT_NOT_FOUND",
        `Bank account ${bankAccountId} not found`,
        404,
      );
    }
    return bankAccount;
  }

  // Pre-tx variant for settleAndLinkStatementLine/bookBankTransactionAndLink,
  // which resolve the account in their own short transaction before the posting tx.
  private requireBankAccountPreTx(
    orgId: UUIDv7,
    entityId: string,
    bankAccountId: string,
  ): Promise<BankAccountRow> {
    return runInOrgTx(this.db, orgId, (tx) =>
      this.requireBankAccountInTx(tx, entityId, bankAccountId),
    );
  }

  // Shared pre-TX posting preamble for settleAndLinkStatementLine and
  // bookBankTransactionAndLink (dedupe): bank-account fetch-or-404 + entity/FX
  // resolution via the orchestrator. Callers keep only the divergent input
  // field names (paymentDate vs txnDate, settlementFxRate vs fxRate) and the
  // downstream posting call.
  private async resolveBankPostingPreamble(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    bankAccountId: UUIDv7;
    txnDate: FiscalDate;
    side: "ar" | "ap";
    explicitFxRate?: DecimalString;
  }): Promise<{
    bankAccount: BankAccountRow;
    resolved: ResolvedPostingContext;
  }> {
    const bankAccount = await this.requireBankAccountPreTx(
      input.orgId,
      input.entityId,
      input.bankAccountId,
    );
    const resolved = await this.orchestrator.resolveEntityAndFxPreTx({
      orgId: input.orgId,
      entityId: input.entityId,
      currency: bankAccount.currency as CurrencyCode,
      txnDate: input.txnDate,
      side: input.side,
      ...(input.explicitFxRate ? { explicitFxRate: input.explicitFxRate } : {}),
    });
    return { bankAccount, resolved };
  }

  // Shared locked-statement-line guard for settleAndLinkStatementLine and
  // bookBankTransactionAndLink (dedupe): locks the single target statement
  // line and throws the identical RECONCILIATION_ACCOUNT_MISMATCH domain error
  // when the line is missing or belongs to another bank account.
  private async lockAndVerifyStatementLine(
    tx: DbTx,
    entityId: UUIDv7,
    bankAccountId: UUIDv7,
    statementLineId: UUIDv7,
  ): Promise<BankStatementLineRow> {
    const locked = await this.bankAccounts.lockStatementLinesForUpdate(tx, entityId, [
      statementLineId,
    ]);
    const stmtLine = locked[0];
    if (!stmtLine || stmtLine.bank_account_id !== bankAccountId) {
      throw new LedgerDomainError({
        code: "RECONCILIATION_ACCOUNT_MISMATCH",
        userMessage: "Statement line not found on this bank account.",
        technicalDetail: `statementLineId=${statementLineId}`,
        recoveryHint: "Reload the reconciliation view and pick a valid statement line.",
        fixTarget: "none",
      });
    }
    return stmtLine;
  }

  // Shared statement-import preamble (dedupe of the near-identical blocks in
  // previewStatementImport/commitStatementImport): bank-account 404 guard,
  // entity active-pack select, parseBytes, and the sha256 duplicate-file
  // lookup. Callers keep only their divergent behavior (preview warning vs
  // commit 422/409 throws).
  private async prepareStatementImportContext(
    tx: DbTx,
    input: StatementImportContextInput,
  ): Promise<{
    bankAccount: BankAccountRow;
    resolvedFormat: StatementFileFormat;
    presetUsed: string;
    parsed: ParsedStatementResult;
    existingFile: BankStatementImportRow | undefined;
  }> {
    const bankAccount = await this.requireBankAccountInTx(tx, input.entityId, input.bankAccountId);
    const entity = await tx
      .selectFrom("sys.entities")
      .select(["active_pack_id"])
      .where("id", "=", input.entityId)
      .executeTakeFirstOrThrow();
    const { resolvedFormat, presetUsed, parsed } = this.parseBytes({
      bytes: input.bytes,
      format: input.format,
      bankAccount,
      activePackId: entity.active_pack_id,
      ...(input.presetId ? { presetId: input.presetId } : {}),
      ...(input.customMapper ? { customMapper: input.customMapper } : {}),
      ...(input.todayIso ? { todayIso: input.todayIso } : {}),
    });
    const existingFile = await this.bankAccounts.findActiveImportBySha256(
      tx,
      input.entityId,
      bankAccount.id,
      parsed.fileSha256,
    );
    return { bankAccount, resolvedFormat, presetUsed, parsed, existingFile };
  }

  async previewStatementImport(input: StatementImportContextInput & { orgId: UUIDv7 }): Promise<{
    fileSha256: string;
    encodingUsed: string;
    presetUsed: string;
    detectedHeaders: string[];
    rows: Array<ParsedStatementRow & { isDuplicate: boolean }>;
    skippedDuplicates: number;
    errors: StatementRowError[];
    warnings: string[];
    detectedPeriodStart: FiscalDate | null;
    detectedPeriodEnd: FiscalDate | null;
    detectedClosingBalanceTx: DecimalString | null;
  }> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const { bankAccount, presetUsed, parsed, existingFile } =
        await this.prepareStatementImportContext(tx, input);

      const existingFps = await this.bankAccounts.findExistingFingerprints(
        tx,
        input.entityId,
        bankAccount.id,
        parsed.rows.map((r) => r.lineFingerprint),
      );

      let skippedDuplicates = 0;
      const previewRows = parsed.rows.map((r) => {
        const isDuplicate = existingFps.has(r.lineFingerprint);
        if (isDuplicate) skippedDuplicates = skippedDuplicates + 1; // financial-math-ok
        return { ...r, isDuplicate };
      });

      const warnings = [...parsed.warnings];
      if (existingFile) {
        warnings.push("This exact file (SHA-256) was already imported for this bank account.");
      }

      return {
        fileSha256: parsed.fileSha256,
        encodingUsed: parsed.encodingUsed,
        presetUsed,
        detectedHeaders: parsed.detectedHeaders,
        rows: previewRows,
        skippedDuplicates,
        errors: parsed.errors,
        warnings,
        detectedPeriodStart: parsed.detectedPeriodStart,
        detectedPeriodEnd: parsed.detectedPeriodEnd,
        detectedClosingBalanceTx: parsed.detectedClosingBalanceTx,
      };
    });
  }

  /**
   * Atomically imports a bank statement CSV:
   * - Rejects `422` if any row fails parsing.
   * - Rejects `409` if an active import with identical `file_sha256` already exists.
   * - Acquires `FOR SHARE` on covered `ledger.fiscal_periods` and rejects `422` if any
   *   non-duplicate row's `txn_date` falls in a `locked` period.
   * - Skips duplicate `line_fingerprint` rows idempotently (`ON CONFLICT DO NOTHING`).
   */
  async commitStatementImport(
    input: StatementImportContextInput & {
      orgId: UUIDv7;
      originalFilename: string;
      statementOpeningTx?: DecimalString;
      statementClosingTx?: DecimalString;
      importedByUserId: UUIDv7;
    },
  ): Promise<{
    importId: UUIDv7;
    importedCount: number;
    skippedDuplicates: number;
    presetUsed: string;
    periodStart: FiscalDate | null;
    periodEnd: FiscalDate | null;
  }> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const { bankAccount, resolvedFormat, presetUsed, parsed, existingFile } =
        await this.prepareStatementImportContext(tx, input);

      if (parsed.errors.length > 0) {
        throw new StatementValidationError(
          "STATEMENT_PARSE_ERROR",
          `Statement CSV has ${parsed.errors.length} row validation error(s)`,
          422,
          { errors: parsed.errors },
        );
      }

      if (existingFile) {
        throw new StatementValidationError(
          "STATEMENT_IMPORT_DUPLICATE_FILE",
          "This statement file has already been imported for this bank account.",
          409,
          { existingImportId: existingFile.id },
        );
      }

      // Check non-duplicate rows against locked fiscal periods under FOR SHARE.
      const existingFps = await this.bankAccounts.findExistingFingerprints(
        tx,
        input.entityId,
        bankAccount.id,
        parsed.rows.map((r) => r.lineFingerprint),
      );
      const nonDuplicateRows = parsed.rows.filter((r) => !existingFps.has(r.lineFingerprint));

      if (nonDuplicateRows.length > 0) {
        const minDate = nonDuplicateRows[0]!.txnDate;
        const maxDate = nonDuplicateRows[nonDuplicateRows.length - 1]!.txnDate; // financial-math-ok

        const coveredPeriods = await sql<{
          id: string;
          start_date: string;
          end_date: string;
          status: string;
        }>`
          SELECT id, start_date::text, end_date::text, status
          FROM ledger.fiscal_periods
          WHERE entity_id = ${input.entityId}::uuid
            AND start_date <= ${maxDate}::date
            AND end_date >= ${minDate}::date
          FOR SHARE
        `.execute(tx);

        for (const row of nonDuplicateRows) {
          const lockedPeriod = coveredPeriods.rows.find(
            (p) =>
              p.status === "locked" && row.txnDate >= p.start_date && row.txnDate <= p.end_date,
          );
          if (lockedPeriod) {
            throw new LedgerDomainError({
              code: "LEDGER_PERIOD_LOCKED",
              userMessage: `Cannot import statement line dated ${row.txnDate} because that fiscal period is locked.`,
              technicalDetail: `rowNo=${row.rowNo}, txnDate=${row.txnDate}, periodId=${lockedPeriod.id}`,
              recoveryHint: "Filter the statement export to open periods before uploading.",
              fixTarget: "open_period_picker",
            });
          }
        }
      }

      const createdImport = await this.bankAccounts.createImport(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        bankAccountId: bankAccount.id,
        sourceFormat: resolvedFormat,
        presetUsed,
        originalFilename: input.originalFilename,
        fileSha256: parsed.fileSha256,
        periodStart: parsed.detectedPeriodStart,
        periodEnd: parsed.detectedPeriodEnd,
        statementOpeningTx: input.statementOpeningTx ?? null,
        statementClosingTx: input.statementClosingTx ?? parsed.detectedClosingBalanceTx,
        rowCount: parsed.rows.length,
        importedByUserId: input.importedByUserId,
      });

      const inserted = await this.bankAccounts.insertStatementLines(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        bankAccountId: bankAccount.id,
        importId: createdImport.id,
        rows: parsed.rows,
      });

      return {
        importId: createdImport.id,
        importedCount: inserted.importedCount,
        skippedDuplicates: inserted.skippedDuplicates,
        presetUsed,
        periodStart: parsed.detectedPeriodStart,
        periodEnd: parsed.detectedPeriodEnd,
      };
    });
  }

  async rollbackStatementImport(
    orgId: UUIDv7,
    entityId: UUIDv7,
    importId: UUIDv7,
  ): Promise<{ rolledBack: true; linesCount: number }> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const imp = await this.bankAccounts.getImport(tx, entityId, importId);
      if (!imp) {
        throw new StatementValidationError(
          "STATEMENT_IMPORT_NOT_FOUND",
          `Statement import ${importId} not found`,
          404,
        );
      }
      if (imp.status === "rolled_back") {
        return { rolledBack: true, linesCount: 0 };
      }

      const activeLinks = await this.bankAccounts.countActiveLinksForImport(tx, entityId, importId);
      if (activeLinks > 0) {
        throw new StatementValidationError(
          "STATEMENT_IMPORT_HAS_ACTIVE_LINKS",
          `Cannot roll back statement import ${importId}: ${activeLinks} line(s) have active reconciliation links.`,
          409,
          { activeLinksCount: activeLinks },
        );
      }

      const res = await this.bankAccounts.rollbackImport(tx, entityId, importId);
      return { rolledBack: true, linesCount: res.linesCount };
    });
  }

  async listImports(orgId: UUIDv7, entityId: UUIDv7, bankAccountId: UUIDv7) {
    return runInOrgTx(this.db, orgId, (tx) =>
      this.bankAccounts.listImports(tx, entityId, bankAccountId),
    );
  }

  /**
   * Computes the period-bounded Bank-to-Book Reconciliation Summary inside an existing TX.
   * Reused by both `GET /api/v1/bank-accounts/:id/reconciliation` and Close Cockpit (`2.3`).
   */
  async computeBankSummaryInTx(
    tx: DbTx,
    entityId: UUIDv7,
    bankAccount: BankAccountRow,
    asOfDate: FiscalDate,
  ): Promise<BankReconciliationSummary> {
    const openingTx =
      bankAccount.opening_balance_date <= asOfDate
        ? new Decimal(bankAccount.opening_balance_tx)
        : new Decimal(0);

    // 1. Statement lines up to asOfDate (non-rolled-back).
    const stmtLines = await sql<{
      id: string;
      txn_date: string;
      signed_amount_tx: string;
      status: string;
      active_allocated_tx: string;
    }>`
      SELECT
        bsl.id,
        bsl.txn_date::text,
        bsl.signed_amount_tx::text,
        bsl.status,
        COALESCE((
          SELECT SUM(brl.allocated_amount_tx)
          FROM ops.bank_reconciliation_links brl
          WHERE brl.entity_id = bsl.entity_id
            AND brl.statement_line_id = bsl.id
            AND brl.link_status = 'active'
        ), 0)::text AS active_allocated_tx
      FROM ops.bank_statement_lines bsl
      WHERE bsl.entity_id = ${entityId}::uuid
        AND bsl.bank_account_id = ${bankAccount.id}::uuid
        AND bsl.status <> 'rolled_back'
        AND bsl.txn_date <= ${asOfDate}::date
    `.execute(tx);

    let stmtDeltaSum = new Decimal(0);
    let unreconciledStmtSum = new Decimal(0);
    let unmatchedCount = 0;
    let partiallyMatchedCount = 0;
    let matchedCount = 0;
    let ignoredCount = 0;

    for (const row of stmtLines.rows) {
      if (row.status === "ignored") {
        ignoredCount = ignoredCount + 1; // financial-math-ok
        continue;
      }
      const signed = new Decimal(row.signed_amount_tx);
      const alloc = new Decimal(row.active_allocated_tx);
      stmtDeltaSum = stmtDeltaSum.plus(signed);
      unreconciledStmtSum = unreconciledStmtSum.plus(signed.minus(alloc));

      if (row.status === "unmatched")
        unmatchedCount = unmatchedCount + 1; // financial-math-ok
      else if (row.status === "partially_matched")
        partiallyMatchedCount = partiallyMatchedCount + 1; // financial-math-ok
      else if (row.status === "matched") matchedCount = matchedCount + 1; // financial-math-ok
    }

    const statementClosingTx = openingTx.plus(stmtDeltaSum);

    // 2. Ledger cash closing balance as of asOfDate (native currency on bank's GL account).
    const glLines = await sql<{
      journal_line_id: string;
      entry_id: string;
      entry_date: string;
      entry_type: string;
      source_type: string;
      signed_amount_tx: string;
      active_allocated_tx: string;
    }>`
      SELECT
        jl.id AS journal_line_id,
        je.id AS entry_id,
        je.entry_date::text,
        je.entry_type,
        je.source_type,
        (jl.tx_debit - jl.tx_credit)::text AS signed_amount_tx,
        COALESCE((
          SELECT SUM(brl.allocated_amount_tx)
          FROM ops.bank_reconciliation_links brl
          WHERE brl.entity_id = jl.entity_id
            AND brl.journal_line_id = jl.id
            AND brl.link_status = 'active'
        ), 0)::text AS active_allocated_tx
      FROM ledger.journal_lines jl
      JOIN ledger.journal_entries je
        ON je.entity_id = jl.entity_id AND je.id = jl.entry_id
      WHERE jl.entity_id = ${entityId}::uuid
        AND jl.account_id = ${bankAccount.gl_account_id}::uuid
        AND jl.tx_currency = ${bankAccount.currency}
        AND jl.is_functional_adjustment = false
        AND je.entry_date <= ${asOfDate}::date
      ORDER BY je.entry_date ASC, jl.id ASC
    `.execute(tx);

    let ledgerCashClosingTx = new Decimal(0);
    let unlinkedInTransitBookTx = new Decimal(0);
    const outstandingInTransitItems: BankReconciliationSummary["outstandingInTransitItems"] = [];

    for (const gl of glLines.rows) {
      const signed = new Decimal(gl.signed_amount_tx);
      const alloc = new Decimal(gl.active_allocated_tx);
      ledgerCashClosingTx = ledgerCashClosingTx.plus(signed);

      // Opening balance JEs are accounted for in `bank_accounts.opening_balance_tx` and never have statement lines.
      if (gl.entry_type === "opening_balance") continue;

      const remaining = signed.minus(alloc);
      if (!remaining.isZero()) {
        unlinkedInTransitBookTx = unlinkedInTransitBookTx.plus(remaining);
        outstandingInTransitItems.push({
          journalLineId: gl.journal_line_id,
          journalEntryId: gl.entry_id,
          entryDate: gl.entry_date as FiscalDate,
          memo: gl.source_type,
          signedAmountTx: signed.toFixed(2),
          unlinkedAmountTx: remaining.toFixed(2),
        });
      }
    }

    // 3. Cross-cutoff timing differences on active links:
    //    - bookClearedLaterTx: entry_date <= asOfDate < txn_date (plus unlinkedInTransitBookTx)
    //    - bankBookedLaterTx:  txn_date <= asOfDate < entry_date
    const timingRes = await sql<{
      book_cleared_later_tx: string;
      bank_booked_later_tx: string;
    }>`
      SELECT
        COALESCE(SUM(CASE WHEN je.entry_date <= ${asOfDate}::date AND bsl.txn_date > ${asOfDate}::date THEN brl.allocated_amount_tx ELSE 0 END), 0)::text AS book_cleared_later_tx,
        COALESCE(SUM(CASE WHEN bsl.txn_date <= ${asOfDate}::date AND je.entry_date > ${asOfDate}::date THEN brl.allocated_amount_tx ELSE 0 END), 0)::text AS bank_booked_later_tx
      FROM ops.bank_reconciliation_links brl
      JOIN ops.bank_statement_lines bsl
        ON bsl.entity_id = brl.entity_id AND bsl.id = brl.statement_line_id
      JOIN ledger.journal_lines jl
        ON jl.entity_id = brl.entity_id AND jl.id = brl.journal_line_id
      JOIN ledger.journal_entries je
        ON je.entity_id = jl.entity_id AND je.id = jl.entry_id
      WHERE brl.entity_id = ${entityId}::uuid
        AND bsl.bank_account_id = ${bankAccount.id}::uuid
        AND brl.link_status = 'active'
    `.execute(tx);

    const linkedClearedLater = new Decimal(timingRes.rows[0]?.book_cleared_later_tx ?? "0");
    const bankBookedLaterTx = new Decimal(timingRes.rows[0]?.bank_booked_later_tx ?? "0");
    const bookClearedLaterTx = linkedClearedLater.plus(unlinkedInTransitBookTx);

    // Reconciliation identity:
    // (statementClosingTx - unreconciledStmtSum + bookClearedLaterTx - bankBookedLaterTx) - ledgerCashClosingTx === 0.00
    const reconciledDerived = statementClosingTx
      .minus(unreconciledStmtSum)
      .plus(bookClearedLaterTx)
      .minus(bankBookedLaterTx);
    const varianceTx = reconciledDerived.minus(ledgerCashClosingTx);

    return {
      bankAccountId: bankAccount.id,
      bankAccountName: bankAccount.name,
      glAccountId: bankAccount.gl_account_id,
      currency: bankAccount.currency as CurrencyCode,
      asOfDate,
      openingBalanceTx: openingTx.toFixed(2),
      statementClosingTx: statementClosingTx.toFixed(2),
      unreconciledStatementLinesTx: unreconciledStmtSum.toFixed(2),
      bookClearedLaterTx: bookClearedLaterTx.toFixed(2),
      unlinkedInTransitBookTx: unlinkedInTransitBookTx.toFixed(2),
      bankBookedLaterTx: bankBookedLaterTx.toFixed(2),
      ledgerCashClosingTx: ledgerCashClosingTx.toFixed(2),
      varianceTx: varianceTx.toFixed(2),
      unmatchedCount,
      partiallyMatchedCount,
      matchedCount,
      ignoredCount,
      outstandingInTransitItems,
    };
  }

  /**
   * Returns `{ summary, unmatchedLines, proposals }` for a bank account as of `asOfDate`.
   * Generates deterministic Tier 1–4 match proposals using 0 LLM tokens.
   */
  async getReconciliationView(
    orgId: UUIDv7,
    entityId: UUIDv7,
    bankAccountId: UUIDv7,
    asOfDate?: FiscalDate,
  ): Promise<{
    summary: BankReconciliationSummary;
    unmatchedLines: UnmatchedStatementLineView[];
    proposals: ReconciliationProposal[];
  }> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const bankAccount = await this.requireBankAccountInTx(tx, entityId, bankAccountId);

      const effectiveAsOf: FiscalDate = asOfDate ?? todayFiscalDate();
      const summary = await this.computeBankSummaryInTx(tx, entityId, bankAccount, effectiveAsOf);

      const entity = await tx
        .selectFrom("sys.entities")
        .select(["active_pack_id"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow();
      const pack = this.packs.has(entity.active_pack_id)
        ? this.packs.get(entity.active_pack_id)
        : undefined;
      const whtRates = pack?.whtMatchRates ?? DEFAULT_WHT_MATCH_RATES;

      const rawLines = await this.bankAccounts.listStatementLines(tx, entityId, bankAccountId, {
        statuses: ["unmatched", "partially_matched"],
        asOfDate: effectiveAsOf,
      });

      const lineIds = rawLines.map((l) => l.id);
      const activeLinks = await this.bankAccounts.listActiveLinksForStatementLines(
        tx,
        entityId,
        lineIds,
      );
      const linksByStmt = new Map<string, typeof activeLinks>();
      for (const link of activeLinks) {
        const list = linksByStmt.get(link.statement_line_id);
        if (list) list.push(link);
        else linksByStmt.set(link.statement_line_id, [link]);
      }

      const unmatchedLines: UnmatchedStatementLineView[] = rawLines.map((l) => {
        const links = linksByStmt.get(l.id) ?? [];
        const allocatedDec = links.reduce(
          (acc, k) => acc.plus(new Decimal(k.allocated_amount_tx)),
          new Decimal(0),
        );
        const signedDec = new Decimal(l.signed_amount_tx);
        const remainingDec = signedDec.minus(allocatedDec);
        return {
          id: l.id,
          importId: l.import_id,
          rowNo: l.row_no,
          txnDate: l.txn_date as FiscalDate,
          valueDate: (l.value_date as FiscalDate | null) ?? null,
          description: l.description,
          reference: l.reference,
          signedAmountTx: signedDec.toFixed(2),
          allocatedAmountTx: allocatedDec.toFixed(2),
          remainingAmountTx: remainingDec.toFixed(2),
          runningBalanceTx: l.running_balance_tx
            ? new Decimal(l.running_balance_tx).toFixed(2)
            : null,
          currency: l.currency as CurrencyCode,
          status: l.status,
          activeLinks: links.map((k) => ({
            linkId: k.id,
            journalLineId: k.journal_line_id,
            allocatedAmountTx: new Decimal(k.allocated_amount_tx).toFixed(2),
          })),
        };
      });

      if (unmatchedLines.length === 0) {
        return { summary, unmatchedLines, proposals: [] };
      }

      // Fetch candidate pools once (0 LLM tokens).
      // Pool 1: Unlinked GL cash lines on this bank's GL account.
      const unlinkedGlPool = await sql<{
        journal_line_id: string;
        entry_id: string;
        entry_date: string;
        source_type: string;
        remaining_tx: string;
      }>`
        SELECT
          journal_line_id,
          entry_id,
          entry_date,
          source_type,
          remaining_tx::text
        FROM (
          SELECT
            jl.id AS journal_line_id,
            je.id AS entry_id,
            je.entry_date::text AS entry_date,
            je.source_type,
            ((jl.tx_debit - jl.tx_credit) - COALESCE((
              SELECT SUM(brl.allocated_amount_tx)
              FROM ops.bank_reconciliation_links brl
              WHERE brl.entity_id = jl.entity_id
                AND brl.journal_line_id = jl.id
                AND brl.link_status = 'active'
            ), 0)) AS remaining_tx
          FROM ledger.journal_lines jl
          JOIN ledger.journal_entries je
            ON je.entity_id = jl.entity_id AND je.id = jl.entry_id
          WHERE jl.entity_id = ${entityId}::uuid
            AND jl.account_id = ${bankAccount.gl_account_id}::uuid
            AND jl.tx_currency = ${bankAccount.currency}
            AND jl.is_functional_adjustment = false
            AND je.entry_type <> 'opening_balance'
        ) sub
        WHERE remaining_tx <> 0
      `.execute(tx);

      // Pool 2: Open commercial documents in matching currency.
      const openDocsPool = await tx
        .selectFrom("ops.commercial_documents as cd")
        .innerJoin("ops.contacts as c", (join) =>
          join.onRef("c.entity_id", "=", "cd.entity_id").onRef("c.id", "=", "cd.contact_id"),
        )
        .select([
          "cd.id",
          "cd.doc_number",
          "cd.doc_type",
          "cd.contact_id",
          "c.name as contact_name",
          "cd.issue_date",
          "cd.open_balance_tx",
          "cd.subtotal_tx",
        ])
        .where("cd.entity_id", "=", entityId)
        .where("cd.currency", "=", bankAccount.currency)
        .where("cd.status", "in", ["posted", "partially_paid"])
        .execute();

      // Pool 3: Uncleared PAYOUT_CLEARING (1119) lots.
      const querySvc = new LedgerQueryService(tx);
      const sysAccounts = await querySvc.getSystemAccounts(entityId);
      const clearingAcctId = sysAccounts.PAYOUT_CLEARING;
      const openClearingLots = clearingAcctId
        ? await sql<{
            journal_line_id: string;
            entry_date: string;
            tx_currency: string;
            tx_net: string;
            base_net: string;
          }>`
            SELECT
              jl.id AS journal_line_id,
              je.entry_date::text,
              jl.tx_currency,
              (jl.tx_debit - jl.tx_credit)::text AS tx_net,
              (jl.base_debit - jl.base_credit)::text AS base_net
            FROM ledger.journal_lines jl
            JOIN ledger.journal_entries je
              ON je.entity_id = jl.entity_id AND je.id = jl.entry_id
            WHERE jl.entity_id = ${entityId}::uuid
              AND jl.account_id = ${clearingAcctId}::uuid
              AND jl.is_functional_adjustment = false
              AND je.entry_type <> 'reversal'
              AND NOT EXISTS (
                SELECT 1 FROM ledger.journal_entries rev
                WHERE rev.entity_id = je.entity_id
                  AND rev.reverses_entry_id = je.id
              )
              AND NOT EXISTS (
                SELECT 1 FROM ops.clearing_lot_links cll
                WHERE cll.entity_id = jl.entity_id
                  AND cll.originating_journal_line_id = jl.id
                  AND cll.status = 'active'
              )
            ORDER BY je.entry_date DESC
          `.execute(tx)
        : { rows: [] };

      const proposals: ReconciliationProposal[] = [];

      for (const line of unmatchedLines) {
        const remDec = new Decimal(line.remainingAmountTx);
        const isInbound = remDec.gt(0);

        // Tier 1: Link Existing GL Entry (0 new entries, ±3 days, exact remaining amount).
        for (const gl of unlinkedGlPool.rows) {
          const glRem = new Decimal(gl.remaining_tx);
          if ((isInbound && glRem.lte(0)) || (!isInbound && glRem.gte(0))) continue;
          const dayDiff = daysBetween(line.txnDate, gl.entry_date);
          if (dayDiff > 3) continue;
          if (glRem.minus(remDec).abs().lte(EXACT_MATCH_TOLERANCE)) {
            proposals.push({
              statementLineId: line.id,
              tier: 1,
              kind: "link_existing_gl",
              confidence: dayDiff === 0 ? 0.98 : 0.92,
              targetId: gl.journal_line_id,
              label: `Link GL ${gl.source_type} (${gl.entry_date})`,
              suggestedAmountTx: remDec.toFixed(2),
            });
          }
        }

        // Tier 2: Settle Open Invoice/Bill via shared pre-VAT WHT matcher.
        const expectedDocType = isInbound ? "invoice" : "bill";
        for (const doc of openDocsPool) {
          if (doc.doc_type !== expectedDocType) continue;
          const match = matchPreVatWhtAmount({
            amountTx: remDec.abs().toFixed(2),
            openBalanceTx: doc.open_balance_tx,
            subtotalTx: doc.subtotal_tx,
            whtMatchRates: whtRates,
          });
          if (match.matched) {
            const hasWht = new Decimal(match.impliedWhtTx).gt(0);
            proposals.push({
              statementLineId: line.id,
              tier: 2,
              kind: "settle_open_document",
              confidence: hasWht ? 0.88 : 0.95,
              targetId: doc.id,
              label: `Settle ${doc.doc_number} (${doc.contact_name})${hasWht ? ` [WHT ${match.impliedWhtTx}]` : ""}`,
              suggestedAmountTx: new Decimal(doc.open_balance_tx).toFixed(2),
              impliedWhtTx: match.impliedWhtTx,
              contactId: doc.contact_id,
              docType: doc.doc_type,
            });
          }
        }

        // Tier 3: Clear Payout Transit (1119 PAYOUT_CLEARING) within ±14 days.
        for (const lot of openClearingLots.rows) {
          const lotTxNet = new Decimal(lot.tx_net);
          // Inbound deposit clears a debit transit lot (+); outbound clears a credit lot (-).
          if ((isInbound && lotTxNet.lte(0)) || (!isInbound && lotTxNet.gte(0))) continue;
          const dayDiff = daysBetween(line.txnDate, lot.entry_date);
          if (dayDiff > 14) continue;
          proposals.push({
            statementLineId: line.id,
            tier: 3,
            kind: "clear_payout_transit",
            confidence: 0.85,
            targetId: lot.journal_line_id,
            label: `Clear 1119 Transit (${lot.entry_date}: ${lot.tx_currency} ${lotTxNet.abs().toFixed(2)})`,
            suggestedAmountTx: remDec.abs().toFixed(2),
            counterAccountId: clearingAcctId,
            clearedOriginalCurrency: lot.tx_currency as CurrencyCode,
            clearedOriginalTxAmount: lotTxNet.abs().toFixed(2),
            clearedOriginalBaseAmount: new Decimal(lot.base_net).abs().toFixed(2),
          });
        }

        // Tier 4: Direct Bank Entry suggestion (fee / transfer / other).
        const descLower = `${line.description} ${line.reference ?? ""}`.toLowerCase();
        if (
          !isInbound &&
          /(fee|charge|commission|service fee|bank fee|ค่าธรรมเนียม)/i.test(descLower)
        ) {
          proposals.push({
            statementLineId: line.id,
            tier: 4,
            kind: "book_bank_transaction",
            confidence: 0.7,
            targetId: sysAccounts.BANK_FEES_EXPENSE,
            label: "Book Bank Fee Expense",
            suggestedAmountTx: remDec.abs().toFixed(2),
            counterAccountId: sysAccounts.BANK_FEES_EXPENSE,
          });
        } else if (
          /(wise|stripe|payout|transfer|transit|โอนเงิน)/i.test(descLower) &&
          clearingAcctId
        ) {
          proposals.push({
            statementLineId: line.id,
            tier: 4,
            kind: "book_bank_transaction",
            confidence: 0.65,
            targetId: clearingAcctId,
            label: "Book Transfer via 1119 Cash in Transit",
            suggestedAmountTx: remDec.abs().toFixed(2),
            counterAccountId: clearingAcctId,
          });
        }
      }

      return { summary, unmatchedLines, proposals };
    });
  }

  /**
   * Links one or more statement lines to existing GL cash lines (N:M), pre-locking
   * target statement lines in ascending UUID order to prevent deadlocks.
   */
  async linkStatementLines(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    bankAccountId: UUIDv7;
    links: ReadonlyArray<{
      statementLineId: UUIDv7;
      journalLineId: UUIDv7;
      allocatedAmountTx: DecimalString;
    }>;
    actorUserId: UUIDv7;
  }): Promise<{ linkIds: UUIDv7[] }> {
    if (input.links.length === 0) {
      throw new StatementValidationError(
        "STATEMENT_PARSE_ERROR",
        "At least one reconciliation link is required",
        422,
      );
    }

    try {
      return await runInOrgTx(this.db, input.orgId, async (tx) => {
        const lockedLines = await this.bankAccounts.lockStatementLinesForUpdate(
          tx,
          input.entityId,
          input.links.map((l) => l.statementLineId),
        );
        const lineById = new Map(lockedLines.map((l) => [l.id, l]));
        for (const l of input.links) {
          const stmt = lineById.get(l.statementLineId);
          if (!stmt || stmt.bank_account_id !== input.bankAccountId) {
            throw new LedgerDomainError({
              code: "RECONCILIATION_ACCOUNT_MISMATCH",
              userMessage: "Statement line does not belong to the specified bank account.",
              technicalDetail: `statementLineId=${l.statementLineId}, bankAccountId=${input.bankAccountId}`,
              recoveryHint: "Select statement lines belonging to this bank account.",
              fixTarget: "none",
            });
          }
        }

        const linkIds: UUIDv7[] = [];
        for (const l of input.links) {
          const created = await this.bankAccounts.createReconciliationLink(tx, {
            orgId: input.orgId,
            entityId: input.entityId,
            statementLineId: l.statementLineId,
            journalLineId: l.journalLineId,
            allocatedAmountTx: l.allocatedAmountTx,
            reconciledByUserId: input.actorUserId,
          });
          linkIds.push(created.id);
        }
        return { linkIds };
      });
    } catch (err) {
      mapReconPgError(err);
    }
  }

  /**
   * Atomically settles one or more open invoices/bills into `bankAccountId` via
   * `PostingOrchestrator.postSettlementInTx()` and reconciles `statementLineId` to the created
   * cash journal line in the same transaction.
   */
  async settleAndLinkStatementLine(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    bankAccountId: UUIDv7;
    statementLineId: UUIDv7;
    direction: "inbound" | "outbound";
    contactId: UUIDv7;
    paymentDate: FiscalDate;
    grossAmountTx: DecimalString;
    bankFeeTx?: DecimalString;
    whtDeductedTx?: DecimalString;
    netCashTx: DecimalString;
    taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring";
    whtIncomeType?: string;
    settlementFxRate?: DecimalString;
    allocations: readonly PostSettlementAllocationInput[];
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<{ linkId: UUIDv7; paymentId: UUIDv7; journalEntryId: UUIDv7 }> {
    const { bankAccount, resolved } = await this.resolveBankPostingPreamble({
      orgId: input.orgId,
      entityId: input.entityId,
      bankAccountId: input.bankAccountId,
      txnDate: input.paymentDate,
      side: input.direction === "inbound" ? "ar" : "ap",
      ...(input.settlementFxRate ? { explicitFxRate: input.settlementFxRate } : {}),
    });

    try {
      return await runInOrgTx(this.db, input.orgId, async (tx) => {
        await this.lockAndVerifyStatementLine(
          tx,
          input.entityId,
          input.bankAccountId,
          input.statementLineId,
        );

        const settled = await this.orchestrator.postSettlementInTx(
          tx,
          {
            orgId: input.orgId,
            entityId: input.entityId,
            direction: input.direction,
            contactId: input.contactId,
            paymentDate: input.paymentDate,
            currency: bankAccount.currency as CurrencyCode,
            grossAmountTx: input.grossAmountTx,
            ...(input.bankFeeTx ? { bankFeeTx: input.bankFeeTx } : {}),
            ...(input.whtDeductedTx ? { whtDeductedTx: input.whtDeductedTx } : {}),
            netCashTx: input.netCashTx,
            ...(input.taxBorneBy ? { taxBorneBy: input.taxBorneBy } : {}),
            ...(input.whtIncomeType ? { whtIncomeType: input.whtIncomeType } : {}),
            cashAccountId: bankAccount.gl_account_id,
            allocations: input.allocations,
            actor: input.actor,
            correlationId: input.correlationId,
          },
          resolved,
        );

        if (!settled.cashJournalLineId) {
          throw new Error("SETTLEMENT_MISSING_CASH_LINE: settlement produced no cash journal line");
        }

        const signedAlloc = signedAllocTx(input.direction, input.netCashTx);

        const link = await this.bankAccounts.createReconciliationLink(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          statementLineId: input.statementLineId,
          journalLineId: settled.cashJournalLineId,
          allocatedAmountTx: signedAlloc,
          reconciledByUserId: input.actor.userId,
        });

        return {
          linkId: link.id,
          paymentId: settled.paymentId,
          journalEntryId: settled.journalEntryId,
        };
      });
    } catch (err) {
      mapReconPgError(err);
    }
  }

  /**
   * Atomically posts a standalone `BankTransactionPosted` entry (fee, interest, transfer,
   * or `1119 PAYOUT_CLEARING` transit clearance) and links it to `statementLineId`.
   */
  async bookBankTransactionAndLink(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    bankAccountId: UUIDv7;
    statementLineId: UUIDv7;
    txnDate: FiscalDate;
    direction: "inbound" | "outbound";
    amountTx: DecimalString;
    bankFeeTx?: DecimalString;
    counterAccountId: UUIDv7;
    fxRate?: DecimalString;
    clearsJournalLineId?: UUIDv7;
    memo: string;
    actor: HumanPostingActor;
    correlationId: string;
  }): Promise<{ linkId: UUIDv7; journalEntryId: UUIDv7; clearingLotLinkId?: UUIDv7 }> {
    const { resolved } = await this.resolveBankPostingPreamble({
      orgId: input.orgId,
      entityId: input.entityId,
      bankAccountId: input.bankAccountId,
      txnDate: input.txnDate,
      side: input.direction === "inbound" ? "ar" : "ap",
      ...(input.fxRate ? { explicitFxRate: input.fxRate } : {}),
    });

    try {
      return await runInOrgTx(this.db, input.orgId, async (tx) => {
        await this.lockAndVerifyStatementLine(
          tx,
          input.entityId,
          input.bankAccountId,
          input.statementLineId,
        );

        const posted = await this.orchestrator.postBankTransactionInTx(
          tx,
          {
            orgId: input.orgId,
            entityId: input.entityId,
            bankAccountId: input.bankAccountId,
            txnDate: input.txnDate,
            direction: input.direction,
            amountTx: input.amountTx,
            ...(input.bankFeeTx ? { bankFeeTx: input.bankFeeTx } : {}),
            counterAccountId: input.counterAccountId,
            ...(input.clearsJournalLineId
              ? { clearsJournalLineId: input.clearsJournalLineId }
              : {}),
            memo: input.memo,
            actor: input.actor,
            correlationId: input.correlationId,
          },
          resolved,
        );

        const signedAlloc = signedAllocTx(input.direction, input.amountTx);

        const link = await this.bankAccounts.createReconciliationLink(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          statementLineId: input.statementLineId,
          journalLineId: posted.cashJournalLineId,
          allocatedAmountTx: signedAlloc,
          reconciledByUserId: input.actor.userId,
        });

        return {
          linkId: link.id,
          journalEntryId: posted.journalEntryId,
          ...(posted.clearingLotLinkId ? { clearingLotLinkId: posted.clearingLotLinkId } : {}),
        };
      });
    } catch (err) {
      mapReconPgError(err);
    }
  }

  async ignoreStatementLine(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    bankAccountId: UUIDv7;
    statementLineId: UUIDv7;
    reason: string;
  }): Promise<{ ok: true }> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const locked = await this.bankAccounts.lockStatementLinesForUpdate(tx, input.entityId, [
        input.statementLineId,
      ]);
      const line = locked[0];
      if (!line || line.bank_account_id !== input.bankAccountId) {
        throw new StatementValidationError(
          "STATEMENT_IMPORT_NOT_FOUND",
          `Statement line ${input.statementLineId} not found on bank account ${input.bankAccountId}`,
          404,
        );
      }

      const activeLinks = await this.bankAccounts.countActiveLinksForStatementLine(
        tx,
        input.entityId,
        input.statementLineId,
      );
      if (activeLinks > 0) {
        throw new LedgerDomainError({
          code: "RECONCILIATION_IMMUTABLE",
          userMessage: "Cannot ignore a statement line that has active reconciliation links.",
          technicalDetail: `statementLineId=${input.statementLineId}, activeLinks=${activeLinks}`,
          recoveryHint: "Unreconcile the existing link before ignoring this line.",
          fixTarget: "none",
        });
      }

      await this.bankAccounts.ignoreStatementLine(
        tx,
        input.entityId,
        input.statementLineId,
        input.reason,
      );
      return { ok: true };
    });
  }

  async unreconcileLink(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    linkId: UUIDv7;
    actorUserId: UUIDv7;
    reason: string;
  }): Promise<{ ok: true }> {
    try {
      return await runInOrgTx(this.db, input.orgId, async (tx) => {
        const updated = await this.bankAccounts.unreconcileLink(
          tx,
          input.entityId,
          input.linkId,
          input.actorUserId,
          input.reason,
        );
        if (!updated) {
          throw new StatementValidationError(
            "STATEMENT_IMPORT_NOT_FOUND",
            `Active reconciliation link ${input.linkId} not found`,
            404,
          );
        }
        return { ok: true };
      });
    } catch (err) {
      mapReconPgError(err);
    }
  }
}
