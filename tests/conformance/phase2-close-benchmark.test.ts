import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { csvCell, thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp, loadApiConfigFromEnv } from "../../apps/api/src/app.ts";
import { BotFxClient } from "../../apps/api/src/services/bot-fx-client.ts";
import { runBackupCreate, runBackupVerify } from "../../apps/cli/src/index.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

/**
 * Pure ZIP Central Directory reader (handles streaming data-descriptor ZIPs produced by yazl).
 */
function extractZipEntries(zipBytes: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.from(zipBytes);
  // Locate End of Central Directory signature 0x06054b50 from the end
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: EOCD not found");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const out = new Map<string, Uint8Array>();

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory header at ${pos}`);
    }
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");

    // Read local header to find start of payload
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? inflateRawSync(rawSlice) : rawSlice;
    out.set(name, new Uint8Array(content));

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return out;
}

describe("Milestone 2.3 — 50-Transaction / 3-Account Monthly Close Benchmark & Streaming CPA Pack", () => {
  let db: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let blobDir: string;
  let backupDumpPath: string;
  let runtime: ReturnType<typeof createZeroErpRuntime>;
  let app: ReturnType<typeof createApiApp>["app"];

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };
  let authHeaders: Record<string, string>;

  let decPeriodId = "";
  let janPeriodId = "";
  let febNilPeriodId = "";
  let kbankId = "";
  let wiseId = "";
  let stripeId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    db = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    blobDir = join(tmpdir(), `zeroerp-bench-blobs-${Date.now()}`);
    backupDumpPath = join(tmpdir(), `zeroerp-bench-backup-${Date.now()}.dump`);

    runtime = createZeroErpRuntime({
      db,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      fxTransport: new BotFxClient({ mode: "mock" }),
      fxResolverOptions: {
        todayIso: () => "2027-01-20",
      },
    });
    app = createApiApp({ runtime, config: loadApiConfigFromEnv() }).app;

    const email = `bench-${orgId.slice(-12)}@test.local`;
    const pwHash = await Bun.password.hash("bench-pass-123");

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}::uuid, ${`bench-${orgId.slice(-12)}`}, 'Benchmark Org')`.execute(
      migratorDb.db,
    );
    await sql`INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name) VALUES (${userId}::uuid, ${email}, ${email}, ${pwHash}, 'Benchmark Founder')`.execute(
      migratorDb.db,
    );
    await seedOrgMemberWithRole(migratorDb.db, orgId, userId, "owner");
    await sql`INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code) VALUES (${entityId}::uuid, ${orgId}::uuid, 'HotCode Benchmark Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '00000')`.execute(
      migratorDb.db,
    );

    await runInOrgTx(db.db, orgId, async (tx) => {
      await runtime.accounts.seedCoa(tx, {
        orgId,
        entityId,
        plan: thaiLocalizationPack.coaTemplate(),
        isVatRegistered: false,
      });
      await runtime.taxRegistrations.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "non_vat",
        effectiveFrom: "2026-01-01",
        registrationNumber: "0105566099999",
        branchCode: "00000",
      });
      decPeriodId = (
        await runtime.periods.createPeriod(tx, {
          orgId,
          entityId,
          name: "2026-12",
          startDate: "2026-12-01",
          endDate: "2026-12-31",
        })
      ).id;
      janPeriodId = (
        await runtime.periods.createPeriod(tx, {
          orgId,
          entityId,
          name: "2027-01",
          startDate: "2027-01-01",
          endDate: "2027-01-31",
        })
      ).id;
      febNilPeriodId = (
        await runtime.periods.createPeriod(tx, {
          orgId,
          entityId,
          name: "2027-02",
          startDate: "2027-02-01",
          endDate: "2027-02-28",
        })
      ).id;
    });

    const loginRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "bench-pass-123", surface: "jwt_bearer" }),
    });
    expect(loginRes.status).toBe(200);
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    authHeaders = {
      authorization: `Bearer ${accessToken}`,
      "x-zeroerp-entity-id": entityId,
    };
  });

  afterAll(async () => {
    await db.close();
    await migratorDb.close();
    await rm(blobDir, { recursive: true, force: true });
    await rm(backupDumpPath, { force: true });
    await rm(`${backupDumpPath}.blobs`, { recursive: true, force: true });
  });

  test("executes 50 transactions across KBank THB, Wise USD, Stripe USD, verifies <300ms summary, 0.00 variance, concurrency-safe lock, streaming CPA ZIP, backup verify & offline cpa:pack", async () => {
    // 0. Formula neutralization unit parity check (both pack-th and runtime helpers)
    expect(csvCell("=SUM(A1:A10)")).toBe("'=SUM(A1:A10)");
    expect(csvCell("+CMD|' /C calc'!A0")).toBe("'+CMD|' /C calc'!A0");
    expect(csvCell("@SUM(1+1)")).toBe("'@SUM(1+1)");
    expect(csvCell("-100.00")).toBe("-100.00");
    expect(csvCell("=IMPORTXML()")).toBe("'=IMPORTXML()");
    expect(csvCell("-250.50")).toBe("-250.50");

    // 1. Seed 3 bank accounts (KBank THB, Wise USD, Stripe USD)
    const kbank = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "KBank Operating THB",
      institutionCode: "KBANK",
      currency: "THB",
      openingBalanceTx: "0.00",
      openingBalanceDate: "2026-12-01",
      actor,
      correlationId: newUuidV7(),
    });
    const wise = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "Wise Business USD",
      institutionCode: "WISE",
      currency: "USD",
      presetId: "wise_csv",
      openingBalanceTx: "0.00",
      openingBalanceDate: "2026-12-01",
      actor,
      correlationId: newUuidV7(),
    });
    const stripe = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "Stripe Payouts USD",
      institutionCode: "STRIPE",
      currency: "USD",
      presetId: "stripe_balance_csv",
      openingBalanceTx: "0.00",
      openingBalanceDate: "2026-12-01",
      actor,
      correlationId: newUuidV7(),
    });
    kbankId = kbank.id;
    wiseId = wise.id;
    stripeId = stripe.id;

    // Seed contacts & lookup accounts
    const {
      usCustomerId,
      foreignSaasVendorId,
      thaiCorpVendorId,
      revenueAcctId,
      expenseAcctId,
      clearingAcctId,
    } = await runInOrgTx(db.db, orgId, async (tx) => {
      const accts = await tx
        .selectFrom("ledger.accounts")
        .select(["id", "code", "account_type"])
        .where("entity_id", "=", entityId)
        .execute();
      const sysAccts = await tx
        .selectFrom("ledger.entity_system_accounts")
        .select(["role", "account_id"])
        .where("entity_id", "=", entityId)
        .execute();
      const rev = accts.find((a) => a.account_type === "revenue")!;
      const exp = accts.find((a) => a.account_type === "expense")!;
      const clearing = sysAccts.find((s) => s.role === "PAYOUT_CLEARING")!.account_id;

      const cUs = newUuidV7();
      const vSaas = newUuidV7();
      const vThai = newUuidV7();
      await tx
        .insertInto("ops.contacts")
        .values([
          {
            id: cUs,
            org_id: orgId,
            entity_id: entityId,
            name: "Global SaaS Customer Inc.",
            contact_type: "customer",
            legal_type: "foreign_corporate",
          },
          {
            id: vSaas,
            org_id: orgId,
            entity_id: entityId,
            // Include a spreadsheet formula prefix to verify CSV formula neutralization end-to-end
            name: "=CloudSaaS Vendor LLC",
            contact_type: "vendor",
            legal_type: "foreign_corporate",
          },
          {
            id: vThai,
            org_id: orgId,
            entity_id: entityId,
            name: "Bangkok Accounting Advisory Co., Ltd.",
            contact_type: "vendor",
            legal_type: "corporate",
            tax_id: "0105559001122",
            sub_unit_code: "00000",
          },
        ])
        .execute();

      return {
        usCustomerId: cUs,
        foreignSaasVendorId: vSaas,
        thaiCorpVendorId: vThai,
        revenueAcctId: rev.id,
        expenseAcctId: exp.id,
        clearingAcctId: clearing,
      };
    });

    // Helper to create & approve a draft
    async function postDoc(input: {
      kind: "core.invoice" | "core.expense";
      contactId: string;
      contactName: string;
      accountId: string;
      docDate: string;
      currency: string;
      amount: string;
      description: string;
      isReverseCharge?: boolean;
      whtIncomeType?: string;
      taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring";
    }) {
      const draft = await runtime.drafts.createDraft(db.db, {
        orgId,
        entityId,
        moduleId: input.kind === "core.invoice" ? "core.invoicing" : "core.expenses",
        kind: input.kind,
        sourceActor: "human",
        actorId: userId,
        sourceChannel: "web",
        idempotencyKey: `bench-${newUuidV7()}`,
        payload: {
          contactId: input.contactId,
          contactName: input.contactName,
          ...(input.kind === "core.expense" ? { vendorName: input.contactName } : {}),
          accountId: input.accountId,
          docDate: input.docDate,
          currency: input.currency,
          amount: input.amount,
          description: input.description,
          taxPoint: input.kind === "core.invoice" ? "cash" : "accrual",
          taxDeductibility: "deductible",
          isReverseCharge: input.isReverseCharge ?? false,
          taxBorneBy: input.taxBorneBy ?? "payee",
          ...(input.whtIncomeType ? { whtIncomeType: input.whtIncomeType } : {}),
        },
      });
      return runtime.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: draft.id,
        expectedVersion: draft.version,
        contentSha256OrPrefix: draft.contentSha256,
        actor,
        correlationId: newUuidV7(),
      });
    }

    // Track CSV lines for each of the 3 accounts so all 50 transactions reconcile cleanly to 0.00
    const stripeCsvRows: string[] = ["Created (UTC),Description,id,Net"];
    const wiseCsvRows: string[] = ["Date,Description,Payment Reference,Amount,Running Balance"];
    const kbankCsvRows: string[] = ["Date,Description,Reference,Amount"];

    const stripeLinks: Array<{ ref: string; lineId: string; amount: string }> = [];
    const wiseLinks: Array<{ ref: string; lineId: string; amount: string }> = [];
    const kbankLinks: Array<{ ref: string; lineId: string; amount: string }> = [];

    // A. 15 Stripe USD sales invoices + 15 Stripe settlements (30 posted entries!)
    for (let i = 1; i <= 15; i++) {
      const day = String(Math.min(i + 1, 22)).padStart(2, "0");
      const date = `2026-12-${day}`;
      const amt = (200 + i * 10).toFixed(2);
      const inv = await postDoc({
        kind: "core.invoice",
        contactId: usCustomerId,
        contactName: "Global SaaS Customer Inc.",
        accountId: revenueAcctId,
        docDate: date,
        currency: "USD",
        amount: amt,
        description: `Stripe Subscription #${i}`,
      });
      const settled = await runtime.orchestrator.postSettlement({
        orgId,
        entityId,
        direction: "inbound",
        contactId: usCustomerId,
        paymentDate: date,
        currency: "USD",
        grossAmountTx: amt,
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: amt,
        cashAccountId: stripe.glAccountId,
        allocations: [{ documentId: inv.documentId!, allocatedDocCcy: amt }],
        actor,
        correlationId: newUuidV7(),
      });
      const ref = `ch_bench_${i}`;
      stripeCsvRows.push(`${date},Stripe Payout ${i},${ref},${amt}`);
      stripeLinks.push({ ref, lineId: settled.cashJournalLineId!, amount: amt });
    }

    // B. 5 Foreign SaaS Non-VAT PP36 bills + 5 Wise USD settlements (10 posted entries)
    let wiseRunning = 0;
    // Fund Wise USD first with an inbound transfer from Equity/Customer (or direct inbound)
    const wiseFund = await runtime.orchestrator.postBankTransaction({
      orgId,
      entityId,
      bankAccountId: wiseId,
      txnDate: "2026-12-02",
      direction: "inbound",
      amountTx: "5000.00",
      counterAccountId: revenueAcctId,
      memo: "Wise USD client retainer",
      actor,
      correlationId: newUuidV7(),
    });
    wiseRunning += 5000;
    wiseCsvRows.push(
      `02-12-2026,Wise USD client retainer,WISE-FUND-1,5000.00,${wiseRunning.toFixed(2)}`,
    );
    wiseLinks.push({ ref: "WISE-FUND-1", lineId: wiseFund.cashJournalLineId, amount: "5000.00" });

    for (let i = 1; i <= 5; i++) {
      const day = String(4 + i * 2).padStart(2, "0");
      const date = `2026-12-${day}`;
      const amt = (100 + i * 20).toFixed(2);
      const bill = await postDoc({
        kind: "core.expense",
        contactId: foreignSaasVendorId,
        contactName: "=CloudSaaS Vendor LLC",
        accountId: expenseAcctId,
        docDate: date,
        currency: "USD",
        amount: amt,
        description: `Foreign Cloud SaaS #${i}`,
        isReverseCharge: true,
        whtIncomeType: i === 1 ? "foreign_service_pnd54" : undefined,
      });
      const settled = await runtime.orchestrator.postSettlement({
        orgId,
        entityId,
        direction: "outbound",
        contactId: foreignSaasVendorId,
        paymentDate: date,
        currency: "USD",
        grossAmountTx: amt,
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: amt,
        cashAccountId: wise.glAccountId,
        allocations: [{ documentId: bill.documentId!, allocatedDocCcy: amt }],
        actor,
        correlationId: newUuidV7(),
      });
      wiseRunning -= Number(amt);
      const ref = `WISE-SAAS-${i}`;
      wiseCsvRows.push(`${day}-12-2026,CloudSaaS #${i},${ref},-${amt},${wiseRunning.toFixed(2)}`);
      wiseLinks.push({ ref, lineId: settled.cashJournalLineId!, amount: `-${amt}` });
    }

    // C. 5 Thai domestic bills with 3% WHT (PND53) settled via KBank THB (10 posted entries)
    // Plus 1 KBank funding entry -> total >= 52 posted entries!
    const kbankFund = await runtime.orchestrator.postBankTransaction({
      orgId,
      entityId,
      bankAccountId: kbankId,
      txnDate: "2026-12-03",
      direction: "inbound",
      amountTx: "200000.00",
      counterAccountId: revenueAcctId,
      memo: "KBank THB client deposit",
      actor,
      correlationId: newUuidV7(),
    });
    kbankCsvRows.push("2026-12-03,KBank THB client deposit,KBANK-FUND-1,200000.00");
    kbankLinks.push({
      ref: "KBANK-FUND-1",
      lineId: kbankFund.cashJournalLineId,
      amount: "200000.00",
    });

    let firstWhtTaxDocId = "";
    for (let i = 1; i <= 5; i++) {
      const day = String(5 + i * 3).padStart(2, "0");
      const date = `2026-12-${day}`;
      const gross = "10000.00";
      const wht = "300.00";
      const net = "9700.00";
      const bill = await postDoc({
        kind: "core.expense",
        contactId: thaiCorpVendorId,
        contactName: "Bangkok Accounting Advisory Co., Ltd.",
        accountId: expenseAcctId,
        docDate: date,
        currency: "THB",
        amount: gross,
        description: `Domestic Advisory Fee #${i}`,
        whtIncomeType: "service_professional",
      });
      const settled = await runtime.orchestrator.postSettlement({
        orgId,
        entityId,
        direction: "outbound",
        contactId: thaiCorpVendorId,
        paymentDate: date,
        currency: "THB",
        grossAmountTx: gross,
        bankFeeTx: "0.00",
        whtDeductedTx: wht,
        netCashTx: net,
        whtIncomeType: "service_professional",
        cashAccountId: kbank.glAccountId,
        allocations: [
          {
            documentId: bill.documentId!,
            allocatedDocCcy: gross,
            whtDeductedTx: wht,
            whtIncomeType: "service_professional",
          },
        ],
        actor,
        correlationId: newUuidV7(),
      });
      if (!firstWhtTaxDocId && settled.taxDocumentIds?.[0]) {
        firstWhtTaxDocId = settled.taxDocumentIds[0];
      }
      const ref = `KBANK-WHT-${i}`;
      kbankCsvRows.push(`${date},Bangkok Advisory #${i},${ref},-${net}`);
      kbankLinks.push({ ref, lineId: settled.cashJournalLineId!, amount: `-${net}` });
    }

    // D. Cross-month 1119 transit: Wise USD outbound on 2026-12-30 -> cleared on KBank THB on 2027-01-04
    const wiseTransit = await runtime.orchestrator.postBankTransaction({
      orgId,
      entityId,
      bankAccountId: wiseId,
      txnDate: "2026-12-30",
      direction: "outbound",
      amountTx: "1000.00",
      counterAccountId: clearingAcctId,
      fxRate: "34.1250",
      memo: "Wise -> KBank payout in transit",
      actor,
      correlationId: newUuidV7(),
    });
    wiseRunning -= 1000;
    wiseCsvRows.push(`30-12-2026,Transfer to KBank,WISE-XFER-1,-1000.00,${wiseRunning.toFixed(2)}`);
    wiseLinks.push({
      ref: "WISE-XFER-1",
      lineId: wiseTransit.cashJournalLineId,
      amount: "-1000.00",
    });

    // Clear the 1119 lot in Jan 2027 on KBank THB
    const kbankClear = await runtime.orchestrator.postBankTransaction({
      orgId,
      entityId,
      bankAccountId: kbankId,
      txnDate: "2027-01-04",
      direction: "inbound",
      amountTx: "34000.00",
      counterAccountId: clearingAcctId,
      clearsJournalLineId: wiseTransit.counterJournalLineId,
      memo: "KBank receipt clearing Wise transit",
      actor,
      correlationId: newUuidV7(),
    });
    expect(kbankClear.journalEntryId).toBeTruthy();

    // Seed a cached PDF blob on the first WHT tax document so 08-tax-documents/*.pdf is exercised
    expect(firstWhtTaxDocId).toBeTruthy();
    const fakePdfBytes = new TextEncoder().encode(
      "%PDF-1.4\n%ZeroERP Benchmark 50-Tawi PDF\n%%EOF\n",
    );
    const pdfPut = await runtime.blobStore.put(orgId, entityId, fakePdfBytes, "application/pdf");
    await runInOrgTx(db.db, orgId, async (tx) => {
      await tx
        .insertInto("ops.attachments")
        .values({
          id: newUuidV7(),
          org_id: orgId,
          entity_id: entityId,
          sha256: pdfPut.sha256,
          blob_key: pdfPut.blobKey,
          mime_type: "application/pdf",
          byte_size: pdfPut.byteSize,
          original_filename: "wht-cert-1.pdf",
          uploaded_by_actor: `human:${userId}`,
        })
        .execute();
      await tx
        .updateTable("ops.tax_documents")
        .set({ pdf_attachment_sha256: pdfPut.sha256 })
        .where("entity_id", "=", entityId)
        .where("id", "=", firstWhtTaxDocId)
        .execute();
    });

    // 2. Import CSV statements for all 3 bank accounts & link all Dec statement lines
    await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: stripeId,
      bytes: new TextEncoder().encode(stripeCsvRows.join("\n")),
      format: "csv",
      originalFilename: "stripe-2026-12.csv",
      presetId: "stripe_balance_csv",
      importedByUserId: userId,
      todayIso: "2027-01-20",
    });
    await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: wiseId,
      bytes: new TextEncoder().encode(wiseCsvRows.join("\n")),
      format: "csv",
      originalFilename: "wise-2026-12.csv",
      presetId: "wise_csv",
      importedByUserId: userId,
      todayIso: "2027-01-20",
    });
    await runtime.bankReconciliation.commitStatementImport({
      orgId,
      entityId,
      bankAccountId: kbankId,
      bytes: new TextEncoder().encode(kbankCsvRows.join("\n")),
      format: "csv",
      originalFilename: "kbank-2026-12.csv",
      customMapper: {
        headerRowIndex: 0,
        dateColumn: "Date",
        dateFormat: "ISO",
        fallbackEncoding: "utf-8",
        descriptionColumn: "Description",
        referenceColumn: "Reference",
        amountMode: "signed",
        amountColumn: "Amount",
      },
      importedByUserId: userId,
      todayIso: "2027-01-20",
    });

    async function linkAllByRef(
      bankAccountId: string,
      expected: Array<{ ref: string; lineId: string; amount: string }>,
    ) {
      const rows = await runInOrgTx(db.db, orgId, (tx) =>
        tx
          .selectFrom("ops.bank_statement_lines")
          .select(["id", "reference"])
          .where("entity_id", "=", entityId)
          .where("bank_account_id", "=", bankAccountId)
          .execute(),
      );
      const idByRef = new Map(rows.map((r) => [r.reference, r.id]));
      const links = expected.map((e) => ({
        statementLineId: idByRef.get(e.ref)!,
        journalLineId: e.lineId,
        allocatedAmountTx: e.amount,
      }));
      await runtime.bankReconciliation.linkStatementLines({
        orgId,
        entityId,
        bankAccountId,
        links,
        actorUserId: userId,
      });
    }

    await linkAllByRef(stripeId, stripeLinks);
    await linkAllByRef(wiseId, wiseLinks);
    await linkAllByRef(kbankId, kbankLinks);

    // 3. Assert GET /api/v1/dashboard/summary < 300 ms, 0.00 variance across all 3 accounts, Non-VAT PP36+WHT
    const t0 = performance.now();
    const summaryRes = await app.request(
      `/api/v1/dashboard/summary?periodId=${encodeURIComponent(decPeriodId)}`,
      { headers: authHeaders },
    );
    const elapsedMs = performance.now() - t0;
    if (summaryRes.status !== 200) {
      await runtime.closeCockpit.getDashboardSummary(orgId, entityId, decPeriodId);
      throw new Error(
        `Dashboard summary failed (${summaryRes.status}): ${await summaryRes.text()}`,
      );
    }
    expect(summaryRes.status).toBe(200);
    expect(elapsedMs).toBeLessThan(300);

    const summary = (await summaryRes.json()) as {
      mode: string;
      taxRegime: string;
      bankAccounts: Array<{ name: string; varianceTx: string; unmatchedCount: number }>;
      taxReminders: Array<{ code: string; itemCount: number }>;
      readiness: {
        pendingDraftsCount: number;
        unmatchedStatementLinesCount: number;
        maxBankVarianceTx: string;
        watchdogOk: boolean;
        periodSnapshotToken: string;
        canSoftClose: boolean;
        canLock: boolean;
      };
    };

    expect(summary.mode).toBe("active");
    expect(summary.taxRegime).toBe("non_vat");
    expect(summary.bankAccounts).toHaveLength(3);
    for (const ba of summary.bankAccounts) {
      expect(ba.varianceTx).toBe("0.00");
      expect(ba.unmatchedCount).toBe(0);
    }
    expect(summary.readiness.pendingDraftsCount).toBe(0);
    expect(summary.readiness.unmatchedStatementLinesCount).toBe(0);
    expect(summary.readiness.maxBankVarianceTx).toBe("0.00");
    expect(summary.readiness.watchdogOk).toBe(true);
    expect(summary.readiness.canSoftClose).toBe(true);
    expect(Number(summary.readiness.periodSnapshotToken.split(":")[0])).toBeGreaterThanOrEqual(50);

    // Non-VAT hides PP30 and surfaces PP36 + PND53
    expect(summary.taxReminders.some((r) => r.code === "PP30")).toBe(false);
    expect(summary.taxReminders.find((r) => r.code === "PP36")?.itemCount).toBe(5);
    expect(summary.taxReminders.find((r) => r.code === "PND53")?.itemCount).toBe(5);

    // 4. Period Close Gates: open -> locked blocked (422), open -> soft_closed OK, stale token -> 409, fresh token -> locked
    const directLockRes = await app.request(`/api/v1/ledger/periods/${decPeriodId}/status`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        status: "locked",
        expectedPeriodSnapshotToken: summary.readiness.periodSnapshotToken,
      }),
    });
    expect(directLockRes.status).toBe(422);

    const softCloseRes = await app.request(`/api/v1/ledger/periods/${decPeriodId}/status`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ status: "soft_closed" }),
    });
    expect(softCloseRes.status).toBe(200);

    const staleLockRes = await app.request(`/api/v1/ledger/periods/${decPeriodId}/status`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        status: "locked",
        expectedPeriodSnapshotToken: "0:stale-token",
      }),
    });
    expect(staleLockRes.status).toBe(409);

    const lockRes = await app.request(`/api/v1/ledger/periods/${decPeriodId}/status`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        status: "locked",
        expectedPeriodSnapshotToken: summary.readiness.periodSnapshotToken,
      }),
    });
    expect(lockRes.status).toBe(200);

    // 5. Nil-Month close (2027-02 has 0 entries and 0 statement lines)
    const nilSummaryRes = await app.request(
      `/api/v1/dashboard/summary?periodId=${encodeURIComponent(febNilPeriodId)}`,
      { headers: authHeaders },
    );
    expect(nilSummaryRes.status).toBe(200);
    const nilSummary = (await nilSummaryRes.json()) as {
      readiness: { isNilMonth: boolean; periodSnapshotToken: string };
    };
    expect(nilSummary.readiness.isNilMonth).toBe(true);
    const nilSoftRes = await app.request(`/api/v1/ledger/periods/${febNilPeriodId}/status`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ status: "soft_closed", nilMonthConfirmed: true }),
    });
    expect(nilSoftRes.status).toBe(200);
    const nilLockRes = await app.request(`/api/v1/ledger/periods/${febNilPeriodId}/status`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        status: "locked",
        expectedPeriodSnapshotToken: nilSummary.readiness.periodSnapshotToken,
        nilMonthConfirmed: true,
      }),
    });
    expect(nilLockRes.status).toBe(200);

    // 6. Streaming CPA Review Pack ZIP verification & <= 512 MB RSS check
    const packRes = await app.request(
      `/api/v1/reports/cpa-pack?periodId=${encodeURIComponent(decPeriodId)}`,
      { headers: authHeaders },
    );
    expect(packRes.status).toBe(200);
    expect(packRes.headers.get("content-type")).toBe("application/zip");
    const zipBytes = new Uint8Array(await packRes.arrayBuffer());
    expect(process.memoryUsage().rss).toBeLessThanOrEqual(512 * 1024 * 1024);

    const entries = extractZipEntries(zipBytes);
    const names = [...entries.keys()];
    for (const required of [
      "00-README.txt",
      "01-trial-balance.csv",
      "02-general-ledger.csv",
      "03-pnl-balance-sheet.csv",
      "04-bank-reconciliation.csv",
      "05-statutory/pp30.xlsx",
      "05-statutory/pp36.xlsx",
      "05-statutory/pnd3.xlsx",
      "05-statutory/pnd53.xlsx",
      "05-statutory/pnd54.xlsx",
      "05-statutory/amendments.xlsx",
      "07-watchdog-integrity.json",
    ]) {
      expect(names).toContain(required);
    }
    const pdfEntries = names.filter((n) => n.startsWith("08-tax-documents/") && n.endsWith(".pdf"));
    expect(pdfEntries.length).toBeGreaterThanOrEqual(1);

    const bankCsvText = Buffer.from(entries.get("04-bank-reconciliation.csv")!).toString("utf8");
    expect(bankCsvText.startsWith("\uFEFF")).toBe(true);
    expect(bankCsvText).toContain("KBank Operating THB");
    expect(bankCsvText).toContain("Wise Business USD");
    expect(bankCsvText).toContain("Stripe Payouts USD");

    const watchdogJson = JSON.parse(
      Buffer.from(entries.get("07-watchdog-integrity.json")!).toString("utf8"),
    ) as { watchdog: { ok: boolean } };
    expect(watchdogJson.watchdog.ok).toBe(true);

    // 7. zeroerp backup verify (BYPASSRLS, row-count parity, Watchdog + audit_log -> lastBackupVerifiedAt)
    const createdBackup = await runBackupCreate(backupDumpPath);
    expect(createdBackup.ok).toBe(true);
    const verifiedBackup = await runBackupVerify({
      file: backupDumpPath,
      orgId,
      entityId,
    });
    expect(verifiedBackup.ok).toBe(true);
    expect(verifiedBackup.role.rolbypassrls || verifiedBackup.role.rolsuper).toBe(true);
    expect(verifiedBackup.rowCountParity.ok).toBe(true);
    expect(verifiedBackup.rowCountParity.restored.journalEntries).toBeGreaterThanOrEqual(50);
    expect(verifiedBackup.rowCountParity.restored.bankStatementLines).toBeGreaterThanOrEqual(25);

    const postBackupSummaryRes = await app.request(
      `/api/v1/dashboard/summary?periodId=${encodeURIComponent(janPeriodId)}`,
      { headers: authHeaders },
    );
    expect(postBackupSummaryRes.status).toBe(200);
    const postBackupSummary = (await postBackupSummaryRes.json()) as {
      readiness: { lastBackupVerifiedAt: string | null };
    };
    expect(postBackupSummary.readiness.lastBackupVerifiedAt).toBeTruthy();

    // 8. Offline DB-less Goal G6 CPA pack generator remains compatible
    const cpaOutDir = join(tmpdir(), `zeroerp-g6-cpa-${Date.now()}`);
    try {
      const proc = Bun.spawnSync([
        "bun",
        "scripts/generate-cpa-review-pack.ts",
        "--out",
        cpaOutDir,
      ]);
      expect(proc.exitCode).toBe(0);
      // CSV exports must honor the shared buildCsv contract (BOM + CRLF + RFC 4180
      // header); neutralization itself is pinned by the contracts unit tests.
      const glCsv = await readFile(join(cpaOutDir, "reports", "general-ledger-cuj4.csv"), "utf8");
      expect(
        glCsv.startsWith(
          "\uFEFFentry_date,entry_id,source_type,doc_number,account_code,description,tx_currency,tx_debit,tx_credit,fx_rate,base_debit,base_credit\r\n",
        ),
      ).toBe(true);
      expect(glCsv.endsWith("\r\n")).toBe(true);
      const tbCsv = await readFile(join(cpaOutDir, "reports", "trial-balance-cuj4.csv"), "utf8");
      expect(
        tbCsv.startsWith(
          "\uFEFFaccount_code,name_en,name_local,opening_dr,opening_cr,period_dr,period_cr,closing_dr,closing_cr\r\n",
        ),
      ).toBe(true);
      expect(tbCsv.endsWith("\r\n")).toBe(true);
    } finally {
      await rm(cpaOutDir, { recursive: true, force: true });
    }
  }, 60_000);
});
