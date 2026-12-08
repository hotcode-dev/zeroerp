import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7 } from "@zeroerp/contracts";
import type { LocalizationPack } from "@zeroerp/contracts/server";
import {
  LocalFsBlobStore,
  type ZeroErpDb,
  createZeroErpDb,
  runInOrgTx,
  runMigrations,
  sql,
} from "@zeroerp/db";
import Decimal from "decimal.js";
import { DraftConflictError } from "../src/drafts.service.ts";
import { createZeroErpRuntime } from "../src/index.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

// Minimal local test LocalizationPack (keeps packages/runtime free of pack-th import per Layer 3 DAG).
const stubPack: LocalizationPack = {
  moduleApiVersion: 1,
  packApiVersion: 1,
  id: "pack.stub",
  version: "1.0.0",
  kind: "localization",
  builtin: false,
  countryCode: "XX",
  coaTemplate: () => ({
    accounts: [
      {
        code: "1110",
        nameEn: "Cash",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "CASH_DEFAULT",
      },
      {
        code: "1120",
        nameEn: "AR",
        accountType: "asset",
        normalBalance: "debit",
        isControlAccount: true,
        systemRole: "AR_CONTROL",
      },
      {
        code: "2110",
        nameEn: "AP",
        accountType: "liability",
        normalBalance: "credit",
        isControlAccount: true,
        systemRole: "AP_CONTROL",
      },
      { code: "4100", nameEn: "Revenue", accountType: "revenue", normalBalance: "credit" },
      { code: "5210", nameEn: "Expense", accountType: "expense", normalBalance: "debit" },
      {
        code: "5990",
        nameEn: "Rounding",
        accountType: "expense",
        normalBalance: "debit",
        systemRole: "ROUNDING_VARIANCE",
      },
    ],
  }),
  computeDocumentTaxes: (ctx) => {
    const sub = ctx.lines.reduce((s, l) => s.plus(l.lineAmountTx), new Decimal(0));
    return {
      subtotalTx: sub.toFixed(2),
      taxTotalTx: "0.00",
      grandTotalTx: sub.toFixed(2),
      taxLines: [],
    };
  },
  computeSettlementDeductions: (ctx) => ({
    whtRate: "0",
    assessableIncomeTx: ctx.preVatSettledBaseTx,
    assessableIncomeBase: ctx.preVatSettledBaseTx,
    whtAmountTx: "0.00",
    whtAmountBase: "0.00",
    whtAbsorbedBase: "0.00",
  }),
  buildPostingPlan: (event, accounts, fx) => {
    if (event.eventType === "PurchaseBillPosted") {
      const p = event.payload;
      const amt = new Decimal(p.grandTotalTx).mul(p.fxRate).toFixed(fx.functionalScale);
      return {
        entryId: newUuidV7(),
        orgId: event.orgId,
        entityId: event.entityId,
        entryDate: event.accountingDate,
        entryType: "standard",
        sourceModule: "pack.stub",
        sourceType: event.eventType,
        sourceEventId: event.eventId,
        postedByActorType: "human",
        postedByUserId: event.actor.userId,
        traceId: event.correlationId,
        orchestratorAuthorized: true,
        lines: [
          {
            accountId: p.lines[0]!.accountId,
            txCurrency: p.currency,
            txDebit: p.grandTotalTx,
            txCredit: "0",
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: "doc",
            fxRateDate: p.taxDate,
            baseDebit: amt,
            baseCredit: "0",
            isFunctionalAdjustment: false,
          },
          {
            accountId: accounts.AP_CONTROL,
            txCurrency: p.currency,
            txDebit: "0",
            txCredit: p.grandTotalTx,
            fxRate: p.fxRate,
            fxRateType: p.fxRateType,
            fxRateSource: "doc",
            fxRateDate: p.taxDate,
            baseDebit: "0",
            baseCredit: amt,
            isFunctionalAdjustment: false,
          },
        ],
      };
    }
    throw new Error(`Unexpected event ${event.eventType}`);
  },
  formatters: {
    formatLegalDate: (d) => d,
    formatAmountInWords: (a, c) => `${c} ${a}`,
  },
  statutoryReports: [],
};

describe("PostingOrchestrator, Bulk Approve, Locked-Period Edit & Correct, DbMcpGateway & Watchdog", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const blobDir = join(tmpdir(), `zeroerp-rt-blob-${Date.now()}`);

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  let expAcctId = "";
  let vendorId = "";
  let pNovId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`rt-${orgId.slice(0, 8)}`}, 'Runtime Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Runtime Entity', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.stub')
    `.execute(migratorDb.db);

    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      modules: [stubPack],
    });
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const seeded = await rt.accounts.seedCoa(tx, {
        orgId,
        entityId,
        plan: stubPack.coaTemplate(),
        isVatRegistered: false,
      });
      expAcctId = seeded["5210"]!;
      const pNov = await rt.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-11",
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      });
      pNovId = pNov.id;
      await rt.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-12",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
      });
      const v = await rt.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Cloud Provider",
        taxId: "0105560000018",
        bankCode: "004",
        bankAccountNo: "1234567890",
      });
      vendorId = v.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("concurrent approve yields 1 success + 1 DraftConflictError, same Idempotency-Key replays cached 200", async () => {
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      modules: [stubPack],
    });

    const draft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expAcctId,
        docDate: "2026-11-15",
        currency: "THB",
        amount: "1000.00",
        description: "November Cloud Bill",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    expect(draft.riskTier).toBe("routine");

    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };
    const [r1, r2] = await Promise.allSettled([
      rt.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: draft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: draft.contentSha256.slice(0, 12), // tests 12-hex compact prefix too
        actor,
        correlationId: "corr-1",
        idempotencyKey: "idem-approve-1",
      }),
      rt.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: draft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: draft.contentSha256,
        actor,
        correlationId: "corr-2",
        idempotencyKey: "idem-approve-2",
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(DraftConflictError);

    const winner = (
      fulfilled[0] as PromiseFulfilledResult<{
        documentId: string;
        journalEntryId: string;
        docNumber: string;
      }>
    ).value;
    const winningKey = r1.status === "fulfilled" ? "idem-approve-1" : "idem-approve-2";

    // Same Idempotency-Key replays cached result cleanly
    const replay = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: draft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: draft.contentSha256,
      actor,
      correlationId: "corr-replay",
      idempotencyKey: winningKey,
    });
    expect(replay).toEqual(winner);

    // Lock November period and run "Edit & Correct" ($1,000 -> $100) -> lands in open Dec period as prior_period_amendment
    await runInOrgTx(zdb.db, orgId, (tx) =>
      rt.periods.transitionStatus(tx, {
        entityId,
        periodId: pNovId,
        nextStatus: "locked",
        actorUserId: userId,
      }),
    );

    const corrected = await rt.orchestrator.editAndCorrectDocument({
      orgId,
      entityId,
      originalDocumentId: winner.documentId,
      correctedAmountTx: "100.00",
      reason: "Miskeyed zero",
      actor,
      correlationId: "corr-edit",
    });
    expect(corrected.effectiveDate).toBe("2026-12-01");
    expect(corrected.taxReportingAction).toBe("prior_period_amendment");

    // Integrity Watchdog passes with 0.00 AP variance
    const audit = await rt.watchdog.verifyEntity(orgId, entityId);
    expect(audit.ok).toBe(true);
    expect(audit.apVariance).toBe("0.00");
  });

  test("bulkApproveDrafts rejects needs_attention drafts server-side and DbMcpGateway masks PII", async () => {
    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      modules: [stubPack],
    });

    const flagged = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: vendorId,
        accountId: expAcctId,
        docDate: "2026-12-05",
        currency: "THB",
        amount: "250.00",
      },
      sourceActor: "system_worker",
      actorId: "ocr",
      sourceChannel: "telegram",
      confidence: 0.62,
    });
    expect(flagged.riskTier).toBe("needs_attention");

    await expect(
      rt.orchestrator.bulkApproveDrafts({
        orgId,
        entityId,
        items: [{ draftId: flagged.id, expectedVersion: 1, contentSha256: flagged.contentSha256 }],
        actor: { type: "human", userId, authSurface: "web_cookie" },
        correlationId: "bulk-1",
      }),
    ).rejects.toThrow(/BULK_NEEDS_ATTENTION_FORBIDDEN/);

    // DbMcpGateway masks Thai Tax ID and bank account number on searchContacts
    const mcpGw = rt.createMcpGateway(orgId, entityId, "key-test");
    const contacts = await mcpGw.searchContacts({ query: "Cloud", limit: 10 });
    expect(contacts).toHaveLength(1);
    expect(contacts[0]?.taxIdMasked).toBe("*********0018");
    expect(contacts[0]?.bankAccountLast4).toBe("****7890");
  });
});
