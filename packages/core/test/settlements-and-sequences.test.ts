import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  runInOrgTx,
  runMigrations,
  sql,
  withLedgerWriterRole,
  type ZeroErpDb,
} from "@zeroerp/db";
import Decimal from "decimal.js";
import { z } from "zod";
import { ContactService } from "../src/contacts.service.ts";
import { DocumentService } from "../src/documents.service.ts";
import { ModuleRecordsService } from "../src/module-records.service.ts";
import { SequenceDateRegressionError, SequenceService } from "../src/sequences.service.ts";
import { computeAllocationFx, SettlementService } from "../src/settlements.service.ts";
import { TaxRegistrationService } from "../src/tax-registrations.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

describe("@zeroerp/core sequences, multi-currency settlements & regime inheritance", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;

  const seqSvc = new SequenceService();
  const taxRegSvc = new TaxRegistrationService();
  const docSvc = new DocumentService(taxRegSvc);
  const contactSvc = new ContactService();
  const settleSvc = new SettlementService();

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const acctCash = newUuidV7();
  const acctAr = newUuidV7();
  const acctRev = newUuidV7();
  let contactId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`core-org-${orgId.slice(-12)}`}, 'Core Test Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Core Test Entity', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
      VALUES
        (${acctCash}, ${orgId}, ${entityId}, '1110', 'Cash', 'asset', 'debit'),
        (${acctAr}, ${orgId}, ${entityId}, '1120', 'AR', 'asset', 'debit'),
        (${acctRev}, ${orgId}, ${entityId}, '4100', 'Revenue', 'revenue', 'credit')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, '2026-Q1', '2026-01-01', '2026-12-31', 'open')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const c = await contactSvc.createContact(tx, {
        orgId,
        entityId,
        contactType: "customer",
        legalType: "corporate",
        name: "Acme Client Co., Ltd.",
      });
      contactId = c.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("20-way concurrent sequence allocation with 5 forced rollbacks yields gapless 0001..0015", async () => {
    const tasks = Array.from({ length: 20 }, (_, i) =>
      runInOrgTx(zdb.db, orgId, async (tx) => {
        const allocated = await seqSvc.nextNumber(tx, {
          orgId,
          entityId,
          docType: "tax_invoice",
          docDate: "2026-12-10",
        });
        if (i % 4 === 0) {
          throw new Error("forced rollback");
        }
        return allocated.seq;
      }).catch(() => null),
    );

    const results = (await Promise.all(tasks))
      .filter((n): n is number => n !== null)
      .sort((a, b) => a - b);
    expect(results).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  test("monotonic date check rejects regressed tax_invoice but permits backdated vendor bills", async () => {
    // tax_invoice already issued on 2026-12-10 -> 2026-12-09 MUST fail
    await expect(
      runInOrgTx(zdb.db, orgId, (tx) =>
        seqSvc.nextNumber(tx, {
          orgId,
          entityId,
          docType: "tax_invoice",
          docDate: "2026-12-09",
        }),
      ),
    ).rejects.toBeInstanceOf(SequenceDateRegressionError);

    // vendor bill issued on 2026-12-10 followed by backdated 2026-12-05 MUST succeed
    const b1 = await runInOrgTx(zdb.db, orgId, (tx) =>
      seqSvc.nextNumber(tx, { orgId, entityId, docType: "bill", docDate: "2026-12-10" }),
    );
    const b2 = await runInOrgTx(zdb.db, orgId, (tx) =>
      seqSvc.nextNumber(tx, { orgId, entityId, docType: "bill", docDate: "2026-12-05" }),
    );
    expect(b1.formatted).toBe("BILL-202612-0001");
    expect(b2.formatted).toBe("BILL-202612-0002");
  });

  test("multi-currency partial settlements ($1,000 @ 35.00 -> $400 @ 34.50 + $600 @ 35.80) settle AR to exact 0.00", async () => {
    const fx1 = computeAllocationFx({
      direction: "inbound",
      allocatedDocCcy: "400.00",
      bookingFxRate: "35.00",
      settlementFxRate: "34.50",
    });
    expect(fx1.bookedFunctionalCcy).toBe("14000.00");
    expect(fx1.settledFunctionalCcy).toBe("13800.00");
    expect(fx1.realizedFxGainLoss).toBe("-200.00");

    const fx2 = computeAllocationFx({
      direction: "inbound",
      allocatedDocCcy: "600.00",
      bookingFxRate: "35.00",
      settlementFxRate: "35.80",
    });
    expect(fx2.bookedFunctionalCcy).toBe("21000.00");
    expect(fx2.settledFunctionalCcy).toBe("21480.00");
    expect(fx2.realizedFxGainLoss).toBe("480.00");

    const netFx = new Decimal(fx1.realizedFxGainLoss).plus(fx2.realizedFxGainLoss);
    expect(netFx.toFixed(2)).toBe("280.00");

    // Full DB settlement flow with dummy balanced journal entries
    const postDummyEntry = async (
      tx: Parameters<typeof withLedgerWriterRole>[0],
      entryId: string,
      amt: string,
    ) => {
      await withLedgerWriterRole(tx, async (ltx) => {
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES (${entryId}, ${orgId}, ${entityId}, '2026-12-08', 'standard', 'core.invoicing', 'SalesInvoicePosted', ${newUuidV7()}, 'human', ${userId}, 't')
        `.execute(ltx);
        await sql`
          INSERT INTO ledger.journal_lines
            (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
          VALUES
            (${newUuidV7()}, ${orgId}, ${entityId}, ${entryId}, ${acctAr}, 'THB', ${amt}, '0', '1', 'identity', 'system', '2026-12-08', ${amt}, '0'),
            (${newUuidV7()}, ${orgId}, ${entityId}, ${entryId}, ${acctRev}, 'THB', '0', ${amt}, '1', 'identity', 'system', '2026-12-08', '0', ${amt})
        `.execute(ltx);
      });
    };

    const invId = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const jeId = newUuidV7();
      const doc = await docSvc.createPostedDocument(tx, {
        orgId,
        entityId,
        docType: "invoice",
        docNumber: "INV-202612-0001",
        contactId,
        issueDate: "2026-12-01",
        taxDate: "2026-12-01",
        currency: "USD",
        fxRate: "35.00",
        fxRateType: "central_bank_buy",
        fxRateDate: "2026-12-01",
        fxRateSource: "bot_v2_api",
        subtotalTx: "1000.00",
        taxTotalTx: "0.00",
        grandTotalTx: "1000.00",
        grandTotalBase: "35000.00",
        packId: "pack.th",
        packVersion: "0.1.0",
        journalEntryId: jeId,
        issuerSnapshot: { legalName: "Core Test Entity" },
        counterpartySnapshot: { name: "Acme Client Co., Ltd." },
        lines: [
          {
            lineNo: 1,
            description: "Consulting",
            accountId: acctRev,
            quantity: "1",
            unitPriceTx: "1000.00",
            lineAmountTx: "1000.00",
            taxPoint: "cash",
            taxDeductibility: "exempt",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      });
      await postDummyEntry(tx, jeId, "35000.00");
      return doc.id;
    });

    const p1 = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const jeId = newUuidV7();
      const res = await settleSvc.recordSettlement(tx, {
        orgId,
        entityId,
        direction: "inbound",
        contactId,
        paymentDate: "2026-12-05",
        currency: "USD",
        grossAmountTx: "400.00",
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: "400.00",
        settlementFxRate: "34.50",
        settlementFxType: "execution",
        settlementFxDate: "2026-12-05",
        settlementFxSource: "manual_override",
        cashAccountId: acctCash,
        journalEntryId: jeId,
        allocations: [{ documentId: invId, allocatedDocCcy: "400.00" }],
      });
      await postDummyEntry(tx, jeId, "14000.00");
      return res;
    });
    expect(p1.allocations[0]?.remainingOpenBalanceTx).toBe("600.00");
    expect(p1.allocations[0]?.nextDocStatus).toBe("partially_paid");

    const p2 = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const jeId = newUuidV7();
      const res = await settleSvc.recordSettlement(tx, {
        orgId,
        entityId,
        direction: "inbound",
        contactId,
        paymentDate: "2026-12-10",
        currency: "USD",
        grossAmountTx: "600.00",
        bankFeeTx: "20.00",
        whtDeductedTx: "0.00",
        netCashTx: "580.00",
        settlementFxRate: "35.80",
        settlementFxType: "execution",
        settlementFxDate: "2026-12-10",
        settlementFxSource: "manual_override",
        cashAccountId: acctCash,
        journalEntryId: jeId,
        allocations: [{ documentId: invId, allocatedDocCcy: "600.00" }],
      });
      await postDummyEntry(tx, jeId, "21000.00");
      return res;
    });
    expect(p2.allocations[0]?.remainingOpenBalanceTx).toBe("0.00");
    expect(p2.allocations[0]?.remainingOpenBalanceBase).toBe("0.00");
    expect(p2.allocations[0]?.nextDocStatus).toBe("paid");
  });

  test("Month 3 Credit Note inherits Month 2 parent invoice 0% Non-VAT regime after VAT registration cutover", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await taxRegSvc.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "non_vat",
        effectiveFrom: "2026-01-01",
        effectiveTo: "2026-02-28",
      });
      await taxRegSvc.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "vat_registered",
        effectiveFrom: "2026-03-01",
      });

      const invJeId = newUuidV7();
      const month2Inv = await docSvc.createPostedDocument(tx, {
        orgId,
        entityId,
        docType: "invoice",
        docNumber: "INV-202602-0001",
        contactId,
        issueDate: "2026-02-20",
        taxDate: "2026-02-20",
        currency: "THB",
        fxRate: "1",
        fxRateType: "identity",
        subtotalTx: "10000.00",
        taxTotalTx: "0.00",
        grandTotalTx: "10000.00",
        grandTotalBase: "10000.00",
        packId: "pack.th",
        packVersion: "0.1.0",
        journalEntryId: invJeId,
        issuerSnapshot: { legalName: "Core Test Entity" },
        counterpartySnapshot: { name: "Acme Client Co., Ltd." },
        lines: [
          {
            lineNo: 1,
            description: "Feb Service",
            accountId: acctRev,
            quantity: "1",
            unitPriceTx: "10000.00",
            lineAmountTx: "10000.00",
            taxPoint: "cash",
            taxDeductibility: "exempt",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      });
      expect(month2Inv.taxRegime).toBe("non_vat");

      // Month 3 standalone invoice resolves to vat_registered
      const month3Standalone = await docSvc.resolveDocumentTaxRegime(tx, {
        entityId,
        taxDate: "2026-03-10",
        fallbackPackId: "pack.th",
        fallbackPackVersion: "0.1.0",
      });
      expect(month3Standalone.taxRegime).toBe("vat_registered");

      // Month 3 Credit Note referencing Month 2 invoice inherits non_vat!
      const month3Cn = await docSvc.resolveDocumentTaxRegime(tx, {
        entityId,
        taxDate: "2026-03-10",
        parentDocumentId: month2Inv.id,
        fallbackPackId: "pack.th",
        fallbackPackVersion: "0.1.0",
      });
      expect(month3Cn.taxRegime).toBe("non_vat");

      // Insert dummy balanced journal entry for deferred FK satisfaction
      await withLedgerWriterRole(tx, async (ltx) => {
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES (${invJeId}, ${orgId}, ${entityId}, '2026-02-20', 'standard', 'core.invoicing', 'SalesInvoicePosted', ${newUuidV7()}, 'human', ${userId}, 'm2')
        `.execute(ltx);
        await sql`
          INSERT INTO ledger.journal_lines
            (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
          VALUES
            (${newUuidV7()}, ${orgId}, ${entityId}, ${invJeId}, ${acctAr}, 'THB', '10000.00', '0', '1', 'identity', 'system', '2026-02-20', '10000.00', '0'),
            (${newUuidV7()}, ${orgId}, ${entityId}, ${invJeId}, ${acctRev}, 'THB', '0', '10000.00', '1', 'identity', 'system', '2026-02-20', '0', '10000.00')
        `.execute(ltx);
      });
    });
  });

  test("final-tranche settlement clamps open_balance_base to 0.00 and markSupersededOrVoided rejects settled docs", async () => {
    const postDummy = async (
      tx: Parameters<typeof withLedgerWriterRole>[0],
      entryId: string,
      amt: string,
    ) => {
      await withLedgerWriterRole(tx, async (ltx) => {
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES (${entryId}, ${orgId}, ${entityId}, '2026-12-08', 'standard', 'core.invoicing', 'SalesInvoicePosted', ${newUuidV7()}, 'human', ${userId}, 'clamp')
        `.execute(ltx);
        await sql`
          INSERT INTO ledger.journal_lines
            (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
          VALUES
            (${newUuidV7()}, ${orgId}, ${entityId}, ${entryId}, ${acctAr}, 'THB', ${amt}, '0', '1', 'identity', 'system', '2026-12-08', ${amt}, '0'),
            (${newUuidV7()}, ${orgId}, ${entityId}, ${entryId}, ${acctRev}, 'THB', '0', ${amt}, '1', 'identity', 'system', '2026-12-08', '0', ${amt})
        `.execute(ltx);
      });
    };

    // Invoice of 100.00 USD @ 33.3333 -> grand_total_base = 3333.33.
    // Three tranches of 33.33, 33.33, 33.34:
    // 33.33 * 33.3333 = 1111.00, 33.33 * 33.3333 = 1111.00, 33.34 * 33.3333 = 1111.33 -> exact 3333.33.
    // Test a ±0.01 rounding residual: 1.00 USD @ 33.335 -> grand_total_base = 33.34;
    // tranche 1 (0.50 USD): 0.50 * 33.335 = 16.6675 -> rounds to 16.67;
    // tranche 2 (0.50 USD): un-clamped 16.67 -> 16.67 + 16.67 = 33.34;
    // Now try 1.00 USD @ 33.334 -> grand_total_base = 33.33;
    // tranche 1 (0.50 USD): 0.50 * 33.334 = 16.667 -> rounds to 16.67; remaining open_balance_base = 16.66;
    // tranche 2 (0.50 USD): un-clamped = 16.67, clamped = 16.66 -> open_balance_base = 0.00!
    const docId = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const jeId = newUuidV7();
      const doc = await docSvc.createPostedDocument(tx, {
        orgId,
        entityId,
        docType: "invoice",
        docNumber: "INV-202612-CLAMP",
        contactId,
        issueDate: "2026-12-02",
        taxDate: "2026-12-02",
        currency: "USD",
        fxRate: "33.334",
        fxRateType: "central_bank_buy",
        fxRateDate: "2026-12-02",
        fxRateSource: "bot_v2_api",
        subtotalTx: "1.00",
        taxTotalTx: "0.00",
        grandTotalTx: "1.00",
        grandTotalBase: "33.33",
        packId: "pack.th",
        packVersion: "0.1.0",
        journalEntryId: jeId,
        issuerSnapshot: { legalName: "Core Test Entity" },
        counterpartySnapshot: { name: "Acme Client Co., Ltd." },
        lines: [
          {
            lineNo: 1,
            description: "Rounding clamp test",
            accountId: acctRev,
            quantity: "1",
            unitPriceTx: "1.00",
            lineAmountTx: "1.00",
            taxPoint: "cash",
            taxDeductibility: "exempt",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      });
      await postDummy(tx, jeId, "33.33");
      return doc.id;
    });

    const t1 = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const jeId = newUuidV7();
      const res = await settleSvc.recordSettlement(tx, {
        orgId,
        entityId,
        direction: "inbound",
        contactId,
        paymentDate: "2026-12-03",
        currency: "USD",
        grossAmountTx: "0.50",
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: "0.50",
        settlementFxRate: "33.334",
        settlementFxType: "execution",
        settlementFxDate: "2026-12-03",
        settlementFxSource: "manual_override",
        cashAccountId: acctCash,
        journalEntryId: jeId,
        allocations: [{ documentId: docId, allocatedDocCcy: "0.50" }],
      });
      await postDummy(tx, jeId, "16.67");
      return res;
    });
    expect(t1.allocations[0]?.bookedFunctionalCcy).toBe("16.67");
    expect(t1.allocations[0]?.remainingOpenBalanceBase).toBe("16.66");

    // Voiding a partially-paid document MUST be rejected
    await expect(
      runInOrgTx(zdb.db, orgId, (tx) =>
        docSvc.markSupersededOrVoided(tx, {
          entityId,
          documentId: docId,
          status: "voided",
          reversalJournalEntryId: newUuidV7(),
        }),
      ),
    ).rejects.toThrow(/active unreversed payments/i);

    const t2 = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const jeId = newUuidV7();
      const res = await settleSvc.recordSettlement(tx, {
        orgId,
        entityId,
        direction: "inbound",
        contactId,
        paymentDate: "2026-12-04",
        currency: "USD",
        grossAmountTx: "0.50",
        bankFeeTx: "0.00",
        whtDeductedTx: "0.00",
        netCashTx: "0.50",
        settlementFxRate: "33.334",
        settlementFxType: "execution",
        settlementFxDate: "2026-12-04",
        settlementFxSource: "manual_override",
        cashAccountId: acctCash,
        journalEntryId: jeId,
        allocations: [{ documentId: docId, allocatedDocCcy: "0.50" }],
      });
      await postDummy(tx, jeId, "16.66");
      return res;
    });
    // Final tranche clamped from 16.67 to exact remaining open_balance_base 16.66 (absorbing +0.01 into FX gain)
    expect(t2.allocations[0]?.bookedFunctionalCcy).toBe("16.66");
    expect(t2.allocations[0]?.realizedFxGainLoss).toBe("0.01");
    expect(t2.allocations[0]?.remainingOpenBalanceBase).toBe("0.00");
  });
  test("ModuleStoragePort enforces module scoping and runs schema_version upcasters", async () => {
    const dealSchemas = {
      deal: {
        currentVersion: 2,
        schema: z.object({ title: z.string(), stage: z.string() }),
        upcasters: {
          1: (raw: unknown) => ({ ...(raw as Record<string, unknown>), stage: "new" }),
        },
      },
    };
    const modA = new ModuleRecordsService(
      zdb.db,
      { orgId, entityId, moduleId: "ext.crm" },
      dealSchemas,
    );
    const modB = new ModuleRecordsService(zdb.db, { orgId, entityId, moduleId: "ext.other" });

    const saved = await modA.put({
      recordType: "deal",
      schemaVersion: 1,
      uniqueKey: "deal-001",
      sortKey: "2026-12-08",
      data: { title: "Enterprise ERP" },
    });
    expect(saved.schemaVersion).toBe(2);
    expect(saved.data).toEqual({ title: "Enterprise ERP", stage: "new" });

    // Other module cannot read ext.crm's record
    expect(await modB.get("deal", saved.id)).toBeNull();
    await expect(modB.put({ ...saved, recordId: saved.id })).rejects.toThrow();
    expect(await modA.get("deal", saved.id)).not.toBeNull();
  });
});
