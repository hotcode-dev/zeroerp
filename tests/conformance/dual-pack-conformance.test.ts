import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7, type OpsDomainEvent } from "@zeroerp/contracts";
import type { LocalizationPack } from "@zeroerp/contracts/server";
import { computeAllocationFx, TaxRegistrationOverlapError } from "@zeroerp/core";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { LedgerQueryService } from "@zeroerp/ledger";
import { globalLocalizationPack } from "@zeroerp/pack-global";
import {
  buildThaiMcpTools,
  buildThaiPostingPlan,
  computeThaiDocumentTaxes,
  computeThaiSettlementDeductions,
  formatThaiAmountInWords,
  formatThaiLegalDate,
  resolveThaiDocumentTemplate,
  THAI_STATUTORY_REPORTS,
  thaiLocalizationPack,
} from "@zeroerp/pack-th";
import { createZeroErpRuntime, isTypstBinAvailable, TypstPdfRenderer } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import cuj4Fixture from "./fixtures/cpa-golden/cuj4-usd-service-wht-fx.json";
import delayedFixture from "./fixtures/cpa-golden/delayed-tax-invoice-and-prior-amendment.json";
import entityAFixture from "./fixtures/cpa-golden/entity-a-preinc-nonvat.json";
import entityBFixture from "./fixtures/cpa-golden/entity-b-midyear-vat-cutover.json";
import upgradeFixture from "./fixtures/cpa-golden/pack-upgrade-reproducibility.json";
import whtGrossupFixture from "./fixtures/cpa-golden/wht-grossup-and-non-deductible-vat.json";
import { minimalStubPack } from "./pack-minimal.stub.ts";

const migratorUrl =
  process.env.DATABASE_MIGRATOR_URL ??
  "postgres://zeroerp_migrator:zeroerp_migrator_dev@localhost:5439/zeroerp";
const appUrl =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5439/zeroerp";
const mcpUrl =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5439/zeroerp";

// Milestone 1B.2 compiles a real Typst PDF and extracts text with poppler; skip it
// (with a printed reason) when either binary is absent. Note: the test also carries
// the PP30 CSV/XLSX parity assertions, which are skipped along with it.
function hasCommandOnPath(name: string): boolean {
  return (process.env.PATH ?? "")
    .split(":")
    .some((dir) => dir !== "" && existsSync(join(dir, name)));
}

const typstAvailable = isTypstBinAvailable();
const popplerAvailable = hasCommandOnPath("pdftotext") && hasCommandOnPath("pdffonts");
if (!typstAvailable || !popplerAvailable) {
  const missing = [
    ...(typstAvailable ? [] : ["Typst binary (install Typst 0.15.1+ or set TYPST_BIN)"]),
    ...(popplerAvailable ? [] : ["poppler-utils (pdftotext/pdffonts)"]),
  ];
  console.log(
    `[conformance] Skipping Milestone 1B.2 (Typst 50 Tawi PDF + PP30 CSV/XLSX parity): missing ${missing.join(", ")}.`,
  );
}
const milestone1b2Test = typstAvailable && popplerAvailable ? test : test.skip;

describe("Goal G7 Dual-Pack Conformance & 6 Thai CPA Golden Fixtures", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const blobDir = join(tmpdir(), `zeroerp-conformance-${Date.now()}`);

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  // Parameterized Dual-Pack Conformance: identical Core + Ledger + Runtime flow across ALL packs
  for (const [label, pack, revCode, expCode, expectedVatRate, explicitRate] of [
    ["pack.th", thaiLocalizationPack, "4100", "5210", "0.07", undefined],
    ["pack.global", globalLocalizationPack, "4000", "5100", "0.08", "0.08"],
    ["pack.minimal", minimalStubPack, "4000", "5000", "0.05", undefined],
  ] as ReadonlyArray<[string, LocalizationPack, string, string, string, string | undefined]>) {
    test(`Dual-pack conformance (${label}): CoA seed, Non-VAT -> VAT cutover, draft approve & 0.00 Watchdog variance`, async () => {
      const orgId = newUuidV7();
      const entityId = newUuidV7();
      const userId = newUuidV7();
      const suffix = orgId.slice(-12);

      await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`conf-${suffix}`}, ${`Conf ${label}`})`.execute(
        migratorDb.db,
      );
      await sql`
        INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
        VALUES (${entityId}, ${orgId}, ${`Entity ${label}`}, 'thai_co_ltd', 'UTC', 'THB', 2, ${pack.id})
      `.execute(migratorDb.db);

      const rt = createZeroErpRuntime({
        db: zdb,
        blobStore: new LocalFsBlobStore(blobDir),
        packs: [pack],
      });

      let revAcctId = "";
      let expAcctId = "";
      let customerId = "";
      let vendorId = "";

      await runInOrgTx(zdb.db, orgId, async (tx) => {
        const seeded = await rt.accounts.seedCoa(tx, {
          orgId,
          entityId,
          plan: pack.coaTemplate(),
          isVatRegistered: false,
        });
        revAcctId = seeded[revCode]!;
        expAcctId = seeded[expCode]!;

        await rt.periods.createPeriod(tx, {
          orgId,
          entityId,
          name: "2027-06",
          startDate: "2027-06-01",
          endDate: "2027-06-30",
        });
        await rt.periods.createPeriod(tx, {
          orgId,
          entityId,
          name: "2027-07",
          startDate: "2027-07-01",
          endDate: "2027-07-31",
        });
        await rt.taxRegistrations.addRegistration(tx, {
          orgId,
          entityId,
          taxRegime: "non_vat",
          effectiveFrom: "2027-01-01",
        });

        customerId = (
          await rt.contacts.createContact(tx, {
            orgId,
            entityId,
            contactType: "customer",
            legalType: "corporate",
            name: "Conformance Customer",
          })
        ).id;
        vendorId = (
          await rt.contacts.createContact(tx, {
            orgId,
            entityId,
            contactType: "vendor",
            legalType: "corporate",
            name: "Conformance Vendor",
          })
        ).id;
      });

      // 1. Pre-cutover Non-VAT invoice (0% tax)
      const preDraft = await rt.drafts.createDraft(zdb.db, {
        orgId,
        entityId,
        moduleId: "core.invoicing",
        kind: "core.invoice",
        payload: {
          contactId: customerId,
          accountId: revAcctId,
          docDate: "2027-06-15",
          currency: "THB",
          amount: "1000.00",
          description: "Pre-VAT Service",
        },
        sourceActor: "human",
        actorId: userId,
        sourceChannel: "web",
      });
      const prePosted = await rt.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: preDraft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: preDraft.contentSha256,
        actor: { type: "human", userId, authSurface: "web_cookie" },
        correlationId: "conf-pre",
        idempotencyKey: `conf-pre-${suffix}`,
      });

      const preDoc = await runInOrgTx(zdb.db, orgId, (tx) =>
        tx
          .selectFrom("ops.commercial_documents")
          .select(["tax_regime", "tax_total_tx", "grand_total_tx"])
          .where("id", "=", prePosted.documentId)
          .executeTakeFirstOrThrow(),
      );
      expect(preDoc.tax_regime).toBe("non_vat");
      expect(new Decimal(preDoc.tax_total_tx).toFixed(2)).toBe("0.00");

      // 2. Effective-dated VAT transition on 2027-07-01 + overlap rejection check
      await runInOrgTx(zdb.db, orgId, async (tx) => {
        await rt.cutover.registerTaxRegimeTransition(tx, {
          orgId,
          entityId,
          taxRegime: "vat_registered",
          effectiveFrom: "2027-07-01",
          closePriorOpenEnded: true,
        });
        await rt.accounts.activateSystemAccounts(tx, entityId, [
          "VAT_INPUT",
          "VAT_INPUT_DEFERRED",
          "VAT_OUTPUT",
          "VAT_OUTPUT_DEFERRED",
        ]);
      });

      // Overlapping registration MUST raise TaxRegistrationOverlapError
      await expect(
        runInOrgTx(zdb.db, orgId, (tx) =>
          rt.cutover.registerTaxRegimeTransition(tx, {
            orgId,
            entityId,
            taxRegime: "vat_registered",
            effectiveFrom: "2027-07-15",
            closePriorOpenEnded: false,
          }),
        ),
      ).rejects.toBeInstanceOf(TaxRegistrationOverlapError);

      // 3. Post-cutover VAT bill uses pack's exact rate (7% for pack.th, 5% for pack.minimal)
      const postDraft = await rt.drafts.createDraft(zdb.db, {
        orgId,
        entityId,
        moduleId: "core.expenses",
        kind: "core.expense",
        payload: {
          contactId: vendorId,
          accountId: expAcctId,
          docDate: "2027-07-10",
          currency: "THB",
          amount: "1000.00",
          description: "Post-VAT Software",
          ...(explicitRate
            ? {
                lines: [
                  {
                    description: "Post-VAT Software",
                    accountId: expAcctId,
                    lineAmountTx: "1000.00",
                    taxPoint: "accrual",
                    taxDeductibility: "deductible",
                    explicitTaxRate: explicitRate,
                  },
                ],
              }
            : {}),
        },
        sourceActor: "human",
        actorId: userId,
        sourceChannel: "web",
      });
      const postPosted = await rt.orchestrator.approveAndPostDraft({
        orgId,
        entityId,
        draftId: postDraft.id,
        expectedVersion: 1,
        contentSha256OrPrefix: postDraft.contentSha256,
        actor: { type: "human", userId, authSurface: "web_cookie" },
        correlationId: "conf-post",
        idempotencyKey: `conf-post-${suffix}`,
      });

      const postDoc = await runInOrgTx(zdb.db, orgId, (tx) =>
        tx
          .selectFrom("ops.commercial_documents")
          .select(["tax_regime", "tax_total_tx", "grand_total_tx"])
          .where("id", "=", postPosted.documentId)
          .executeTakeFirstOrThrow(),
      );
      expect(postDoc.tax_regime).toBe("vat_registered");
      const expectedTax = new Decimal("1000.00").mul(expectedVatRate).toFixed(2);
      expect(new Decimal(postDoc.tax_total_tx).toFixed(2)).toBe(expectedTax);

      // 4. Integrity Watchdog confirms 0.00 AR/AP variance & balanced ledger
      const audit = await rt.watchdog.verifyEntity(orgId, entityId);
      expect(audit.ok).toBe(true);
      expect(audit.arVariance).toBe("0.00");
      expect(audit.apVariance).toBe("0.00");
    });
  }

  test("CPA Golden Fixtures 1 & 3 & 4: Pre-Inc Non-VAT FX, CUJ 4 USD Service WHT/FX, WHT Gross-Ups & Non-Deductible VAT", () => {
    // Fixture 1: entity-a-preinc-nonvat.json
    const f1Tax = computeThaiDocumentTaxes(
      {
        docType: "invoice",
        taxRegime: "non_vat",
        currency: "USD",
        functionalCurrency: "THB",
        fxRate: entityAFixture.invoice.fxRate,
        counterpartyLegalType: "foreign_corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: entityAFixture.invoice.amountTx,
            taxPoint: "cash",
            taxDeductibility: "deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      },
      "2026-12-10",
    );
    expect(f1Tax.subtotalTx).toBe(entityAFixture.invoice.expectedSubtotalTx);
    expect(f1Tax.taxTotalTx).toBe(entityAFixture.invoice.expectedTaxTotalTx);
    expect(f1Tax.grandTotalTx).toBe(entityAFixture.invoice.expectedGrandTotalTx);

    const f1Fx = computeAllocationFx({
      direction: "inbound",
      allocatedDocCcy: entityAFixture.invoice.amountTx,
      bookingFxRate: entityAFixture.invoice.fxRate,
      settlementFxRate: entityAFixture.settlement.settlementFxRate,
      scale: 2,
    });
    expect(f1Fx.bookedFunctionalCcy).toBe(entityAFixture.invoice.expectedBaseThb);
    expect(f1Fx.settledFunctionalCcy).toBe(entityAFixture.settlement.expectedSettledThb);
    expect(f1Fx.realizedFxGainLoss).toBe(entityAFixture.settlement.expectedRealizedFxGainThb);

    // Fixture 3: cuj4-usd-service-wht-fx.json
    const fakeAccounts = {
      CASH_DEFAULT: newUuidV7(),
      PAYOUT_CLEARING: newUuidV7(),
      AR_CONTROL: newUuidV7(),
      AP_CONTROL: newUuidV7(),
      VAT_OUTPUT: newUuidV7(),
      VAT_OUTPUT_DEFERRED: newUuidV7(),
      VAT_INPUT: newUuidV7(),
      VAT_INPUT_DEFERRED: newUuidV7(),
      WHT_PAYABLE: newUuidV7(),
      WHT_RECEIVABLE: newUuidV7(),
      WHT_ABSORBED_EXPENSE: newUuidV7(),
      FX_GAIN_REALIZED: newUuidV7(),
      FX_LOSS_REALIZED: newUuidV7(),
      FX_GAIN_UNREALIZED: newUuidV7(),
      FX_LOSS_UNREALIZED: newUuidV7(),
      BANK_FEES_EXPENSE: newUuidV7(),
      ROUNDING_VARIANCE: newUuidV7(),
      ADVANCE_DEPOSIT_LIABILITY: newUuidV7(),
      VENDOR_ADVANCES: newUuidV7(),
      RETAINED_EARNINGS: newUuidV7(),
      OWNER_EQUITY: newUuidV7(),
      OPENING_BALANCE_EQUITY: newUuidV7(),
    };
    const s2 = cuj4Fixture.settlement2;
    const fx2 = computeAllocationFx({
      direction: "inbound",
      allocatedDocCcy: s2.allocatedDocCcy,
      bookingFxRate: cuj4Fixture.invoice.bookingFxRate,
      settlementFxRate: s2.settlementFxRate,
      scale: 2,
    });
    const plan = buildThaiPostingPlan(
      {
        eventId: newUuidV7(),
        eventType: "SettlementPosted",
        schemaVersion: 1,
        orgId: newUuidV7(),
        entityId: newUuidV7(),
        occurredAt: new Date().toISOString(),
        accountingDate: "2027-08-20",
        actor: { type: "human", userId: newUuidV7(), authSurface: "web_cookie" },
        correlationId: "cuj4-golden",
        idempotencyKey: "cuj4-golden",
        payload: {
          paymentId: newUuidV7(),
          direction: "inbound",
          contactId: newUuidV7(),
          paymentDate: "2027-08-20",
          currency: "USD",
          grossAmountTx: s2.allocatedDocCcy,
          bankFeeTx: s2.bankFeeTx,
          whtDeductedTx: s2.whtDeductedTx,
          netCashTx: s2.netCashTx,
          settlementFxRate: s2.settlementFxRate,
          settlementFxType: "execution",
          settlementFxDate: "2027-08-20",
          settlementFxSource: "manual_override",
          cashAccountId: fakeAccounts.CASH_DEFAULT,
          allocations: [
            {
              documentId: newUuidV7(),
              allocatedDocCcy: s2.allocatedDocCcy,
              bookingFxRate: cuj4Fixture.invoice.bookingFxRate,
              settlementFxRate: s2.settlementFxRate,
              settledFunctionalCcy: fx2.settledFunctionalCcy,
              realizedFxGainLoss: fx2.realizedFxGainLoss,
              deferredVatClearedBase: s2.deferredVatClearedBase,
              outputVatDueBase: s2.outputVatDueBase,
            },
          ],
        },
      },
      fakeAccounts,
      { functionalCurrency: "THB", functionalScale: 2, rates: {} },
    );
    const totalDr = plan.lines.reduce((s, l) => s.plus(l.baseDebit), new Decimal(0));
    const totalCr = plan.lines.reduce((s, l) => s.plus(l.baseCredit), new Decimal(0));
    expect(totalDr.toFixed(2)).toBe(s2.expectedTotalDrBase);
    expect(totalCr.toFixed(2)).toBe(s2.expectedTotalCrBase);
    const fxLossLine = plan.lines.find((l) => l.accountId === fakeAccounts.FX_LOSS_REALIZED);
    expect(fxLossLine?.baseDebit).toBe(s2.expectedRealizedFxLossBase);

    // Fixture 4: wht-grossup-and-non-deductible-vat.json
    for (const c of whtGrossupFixture.whtCases) {
      const res = computeThaiSettlementDeductions(
        {
          direction: "outbound",
          taxRegime: "vat_registered",
          counterpartyLegalType: c.counterpartyLegalType as "individual" | "corporate",
          currency: "THB",
          functionalCurrency: "THB",
          settlementFxRate: "1",
          preVatSettledBaseTx: c.baseTx,
          taxBorneBy: c.taxBorneBy as "payee" | "payer_one_time" | "payer_recurring",
          isContinuousContract: c.isContinuousContract,
          whtIncomeType: c.whtIncomeType,
        },
        "2027-08-15",
      );
      expect(res.whtAmountBase).toBe(c.expectedWhtBase);
      expect(res.whtAbsorbedBase).toBe(c.expectedAbsorbedBase);
      if (c.expectedPndForm) {
        expect(res.pndForm).toBe(c.expectedPndForm);
      }
    }

    // Non-deductible VAT capitalization
    const expId = newUuidV7();
    const nonDedTax = computeThaiDocumentTaxes(
      {
        docType: "bill",
        taxRegime: "vat_registered",
        currency: "THB",
        functionalCurrency: "THB",
        fxRate: "1",
        counterpartyLegalType: "corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: whtGrossupFixture.nonDeductibleBill.lineAmountTx,
            taxPoint: "accrual",
            taxDeductibility: "non_deductible",
            isReverseCharge: false,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      },
      "2027-08-15",
    );
    expect(nonDedTax.taxTotalTx).toBe(whtGrossupFixture.nonDeductibleBill.expectedVatTx);
    const nonDedPlan = buildThaiPostingPlan(
      {
        eventId: newUuidV7(),
        eventType: "PurchaseBillPosted",
        schemaVersion: 1,
        orgId: newUuidV7(),
        entityId: newUuidV7(),
        occurredAt: new Date().toISOString(),
        accountingDate: "2027-08-15",
        actor: { type: "human", userId: newUuidV7(), authSurface: "web_cookie" },
        correlationId: "nonded",
        idempotencyKey: "nonded",
        payload: {
          documentId: newUuidV7(),
          docNumber: "BILL-1",
          contactId: newUuidV7(),
          issueDate: "2027-08-15",
          taxDate: "2027-08-15",
          currency: "THB",
          fxRate: "1",
          fxRateType: "identity",
          fxRateDate: "2027-08-15",
          fxRateSource: "system",
          subtotalTx: nonDedTax.subtotalTx,
          taxTotalTx: nonDedTax.taxTotalTx,
          grandTotalTx: nonDedTax.grandTotalTx,
          taxRegime: "vat_registered",
          taxReportingAction: "normal",
          lines: [
            {
              lineNo: 1,
              description: "Client Lunch",
              accountId: expId,
              quantity: "1",
              unitPriceTx: "1000.00",
              lineAmountTx: "1000.00",
              taxPoint: "accrual",
              taxDeductibility: "non_deductible",
              isReverseCharge: false,
              taxBorneBy: "payee",
              isContinuousContract: false,
            },
          ],
        },
      },
      fakeAccounts,
      { functionalCurrency: "THB", functionalScale: 2, rates: {} },
    );
    expect(nonDedPlan.lines.find((l) => l.accountId === expId)?.baseDebit).toBe(
      whtGrossupFixture.nonDeductibleBill.expectedCapitalizedExpenseBase,
    );
    expect(nonDedPlan.lines.find((l) => l.accountId === fakeAccounts.AP_CONTROL)?.baseCredit).toBe(
      whtGrossupFixture.nonDeductibleBill.expectedApCreditBase,
    );

    // Reverse charge PP36
    const pp36 = computeThaiDocumentTaxes(
      {
        docType: "bill",
        taxRegime: "non_vat",
        currency: "USD",
        functionalCurrency: "THB",
        fxRate: whtGrossupFixture.reverseChargePp36.fxRate,
        counterpartyLegalType: "foreign_corporate",
        lines: [
          {
            lineNo: 1,
            lineAmountTx: whtGrossupFixture.reverseChargePp36.lineAmountTx,
            taxPoint: "cash",
            taxDeductibility: "deductible",
            isReverseCharge: true,
            taxBorneBy: "payee",
            isContinuousContract: false,
          },
        ],
      },
      "2027-08-15",
    );
    expect(pp36.taxLines[0]?.taxType).toBe("vat_reverse_charge");
    expect(pp36.taxLines[0]?.taxAmountBaseCcy).toBe(
      whtGrossupFixture.reverseChargePp36.expectedReverseChargeVatBase,
    );
  });

  test("CPA Golden Fixtures 2, 5 & 6: Incorporation cutover, Mid-year VAT Credit Note inheritance, Delayed Tax Invoice, Locked Amendment & Pack Upgrade Reproducibility + Thai MCP Tools", async () => {
    const orgId = newUuidV7();
    const entityAId = newUuidV7();
    const userId = newUuidV7();
    const suffix = orgId.slice(-12);

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`cpa-${suffix}`}, 'CPA Golden Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityAId}, ${orgId}, 'HotCode Pre-Inc', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    const rt = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
    });

    let contactAId = "";
    let itemAId = "";
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      contactAId = (
        await rt.contacts.createContact(tx, {
          orgId,
          entityId: entityAId,
          contactType: "both",
          legalType: "corporate",
          name: "Thai Enterprise Client Co., Ltd.",
          taxId: "0105560000018",
          subUnitCode: "00000",
        })
      ).id;
      itemAId = (
        await rt.items.createItem(tx, {
          orgId,
          entityId: entityAId,
          name: "Software Engineering Retainer",
          defaultTaxPoint: "cash",
        })
      ).id;
    });

    // Entity A -> Entity B Incorporation Cutover (clones selected contacts & items into clean entity_id)
    const cut = await runInOrgTx(zdb.db, orgId, async (tx) => {
      const c = await rt.cutover.incorporateEntity(tx, {
        orgId,
        sourceEntityId: entityAId,
        legalName: "HotCode Co., Ltd.",
        legalNameLocal: "บริษัท ฮอตโค้ด จำกัด",
        taxId: "0105560000026",
        incorporationDate: "2027-01-01",
        initialTaxRegime: "non_vat",
        cloneContactIds: [contactAId],
        cloneItemIds: [itemAId],
      });
      await rt.accounts.seedCoa(tx, {
        orgId,
        entityId: c.newEntityId,
        plan: thaiLocalizationPack.coaTemplate(),
        isVatRegistered: false,
      });
      return c;
    });
    expect(cut.clonedContacts).toBe(1);
    expect(cut.clonedItems).toBe(1);
    const entityBId = cut.newEntityId;

    // Seed periods for Jan, Feb, Jun, Jul, Aug 2027 on Entity B
    let pJanId = "";
    let revAcctId = "";
    let expAcctId = "";
    let contactBId = "";
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const pJan = await rt.periods.createPeriod(tx, {
        orgId,
        entityId: entityBId,
        name: "2027-01",
        startDate: "2027-01-01",
        endDate: "2027-01-31",
      });
      pJanId = pJan.id;
      for (const [m, end] of [
        ["02", "28"],
        ["06", "30"],
        ["07", "31"],
        ["08", "31"],
      ] as const) {
        await rt.periods.createPeriod(tx, {
          orgId,
          entityId: entityBId,
          name: `2027-${m}`,
          startDate: `2027-${m}-01`,
          endDate: `2027-${m}-${end}`,
        });
      }
      const accts = await tx
        .selectFrom("ledger.accounts")
        .select(["id", "code"])
        .where("entity_id", "=", entityBId)
        .execute();
      revAcctId = accts.find((a) => a.code === "4100")!.id;
      expAcctId = accts.find((a) => a.code === "5210")!.id;
      const clonedContacts = await tx
        .selectFrom("ops.contacts")
        .select("id")
        .where("entity_id", "=", entityBId)
        .execute();
      contactBId = clonedContacts[0]!.id;
    });

    // Fixture 2: Mid-Year VAT cutover (Non-VAT Jun invoice -> Jul 1 VAT cutover -> Jul Credit Note inherits Non-VAT!)
    const preVatDraft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId: entityBId,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      payload: {
        contactId: contactBId,
        accountId: revAcctId,
        docDate: entityBFixture.preVatInvoice.taxDate,
        currency: "THB",
        amount: entityBFixture.preVatInvoice.amountTx,
        description: "June Consulting",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const preVatDoc = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId: entityBId,
      draftId: preVatDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: preVatDraft.contentSha256,
      actor: { type: "human", userId, authSurface: "web_cookie" },
      correlationId: "f2-pre",
      idempotencyKey: `f2-pre-${suffix}`,
    });

    // Register VAT effective 2027-07-01
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await rt.cutover.registerTaxRegimeTransition(tx, {
        orgId,
        entityId: entityBId,
        taxRegime: "vat_registered",
        effectiveFrom: entityBFixture.cutoverDate,
        registrationNumber: "0105560000026",
        closePriorOpenEnded: true,
      });
      await rt.accounts.activateSystemAccounts(tx, entityBId, [
        "VAT_INPUT",
        "VAT_INPUT_DEFERRED",
        "VAT_OUTPUT",
        "VAT_OUTPUT_DEFERRED",
      ]);

      // Verify Credit Note on June invoice inherits `non_vat` even though issueDate is in July!
      const resolvedCn = await rt.documents.resolveDocumentTaxRegime(tx, {
        entityId: entityBId,
        taxDate: entityBFixture.postCutoverCreditNoteOnPreVatInvoice.issueDate,
        parentDocumentId: preVatDoc.documentId,
        fallbackPackId: "pack.th",
        fallbackPackVersion: "0.1.0",
      });
      expect(resolvedCn.taxRegime).toBe(
        entityBFixture.postCutoverCreditNoteOnPreVatInvoice.expectedInheritedTaxRegime,
      );
    });

    // Post-VAT July invoice charges 7% VAT -> 700.00
    const postVatDraft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId: entityBId,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      payload: {
        contactId: contactBId,
        accountId: revAcctId,
        docDate: entityBFixture.postVatInvoice.taxDate,
        currency: "THB",
        amount: entityBFixture.postVatInvoice.amountTx,
        description: "July VAT Service",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const postVatDoc = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId: entityBId,
      draftId: postVatDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: postVatDraft.contentSha256,
      actor: { type: "human", userId, authSurface: "web_cookie" },
      correlationId: "f2-post",
      idempotencyKey: `f2-post-${suffix}`,
    });
    const postVatRow = await runInOrgTx(zdb.db, orgId, (tx) =>
      tx
        .selectFrom("ops.commercial_documents")
        .select(["tax_regime", "tax_total_tx", "grand_total_tx"])
        .where("id", "=", postVatDoc.documentId)
        .executeTakeFirstOrThrow(),
    );
    expect(postVatRow.tax_regime).toBe(entityBFixture.postVatInvoice.expectedTaxRegime);
    expect(new Decimal(postVatRow.tax_total_tx).toFixed(2)).toBe(
      entityBFixture.postVatInvoice.expectedVatTx,
    );
    expect(new Decimal(postVatRow.grand_total_tx).toFixed(2)).toBe(
      entityBFixture.postVatInvoice.expectedGrandTotalTx,
    );

    // Fixture 5: Delayed Vendor Tax Invoice (TaxInvoiceAttached) + Locked Month 1 Edit & Correct
    const janBillDraft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId: entityBId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: {
        contactId: contactBId,
        accountId: expAcctId,
        docDate: delayedFixture.month1Bill.taxDate,
        currency: "THB",
        amount: delayedFixture.month1Bill.amountTx,
        description: "January Vendor Bill",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const janBill = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId: entityBId,
      draftId: janBillDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: janBillDraft.contentSha256,
      actor: { type: "human", userId, authSurface: "web_cookie" },
      correlationId: "f5-jan",
      idempotencyKey: `f5-jan-${suffix}`,
    });

    // Attach delayed vendor Tax Invoice in Feb -> reclassifies 350.00 VAT_INPUT_DEFERRED -> VAT_INPUT
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const attached = await rt.documents.attachVendorTaxInvoice(tx, {
        orgId,
        entityId: entityBId,
        documentId: janBill.documentId,
        vendorTaxInvoiceNo: delayedFixture.month2TaxInvoiceAttach.vendorTaxInvoiceNo,
        claimDate: delayedFixture.month2TaxInvoiceAttach.claimDate,
        inputVatBase: delayedFixture.month2TaxInvoiceAttach.expectedReclassifiedInputVatBase,
        taxableBaseBaseCcy: delayedFixture.month1Bill.amountTx,
        packId: "pack.th",
        packVersion: "0.1.0",
      });
      expect(attached.claimMonth).toBe(delayedFixture.month2TaxInvoiceAttach.expectedClaimMonth);

      const sysAccts = await new LedgerQueryService(tx).getSystemAccounts(entityBId);
      const evt: OpsDomainEvent = {
        eventId: newUuidV7(),
        eventType: "TaxInvoiceAttached",
        schemaVersion: 1,
        orgId,
        entityId: entityBId,
        occurredAt: new Date().toISOString(),
        accountingDate: delayedFixture.month2TaxInvoiceAttach.claimDate,
        actor: { type: "human", userId, authSurface: "web_cookie" },
        correlationId: "f5-attach",
        idempotencyKey: `f5-attach-${suffix}`,
        payload: {
          documentId: janBill.documentId,
          taxDocumentId: attached.taxDocumentId,
          vendorTaxInvoiceNo: delayedFixture.month2TaxInvoiceAttach.vendorTaxInvoiceNo,
          claimDate: delayedFixture.month2TaxInvoiceAttach.claimDate,
          inputVatBase: delayedFixture.month2TaxInvoiceAttach.expectedReclassifiedInputVatBase,
        },
      };
      const plan = thaiLocalizationPack.buildPostingPlan(evt, sysAccts, {
        functionalCurrency: "THB",
        functionalScale: 2,
        rates: {},
      });
      await rt.ledgerPosting.postEntry(tx, plan);

      // Lock Jan 2027 period
      await rt.periods.transitionStatus(tx, {
        entityId: entityBId,
        periodId: pJanId,
        nextStatus: "locked",
        actorUserId: userId,
      });
    });

    const editRes = await rt.orchestrator.editAndCorrectDocument({
      orgId,
      entityId: entityBId,
      originalDocumentId: janBill.documentId,
      correctedAmountTx: delayedFixture.lockedMonth1EditCorrect.correctedAmountTx,
      reason: "Vendor credit adjustment",
      actor: { type: "human", userId, authSurface: "web_cookie" },
      correlationId: "f5-edit",
    });
    expect(editRes.effectiveDate).toBe(
      delayedFixture.lockedMonth1EditCorrect.expectedEffectiveDate,
    );
    expect(editRes.taxReportingAction).toBe(
      delayedFixture.lockedMonth1EditCorrect.expectedTaxReportingAction,
    );

    // Fixture 6: Pack upgrade reproducibility (persisted ops.document_tax_lines snapshot) + Thai MCP tools
    const augDraft = await rt.drafts.createDraft(zdb.db, {
      orgId,
      entityId: entityBId,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      payload: {
        contactId: contactBId,
        accountId: revAcctId,
        docDate: `${upgradeFixture.taxMonth}-10`,
        currency: "THB",
        amount: upgradeFixture.invoiceAmountTx,
        taxPoint: "accrual",
        description: "August Accrual Goods",
      },
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
    });
    const augDoc = await rt.orchestrator.approveAndPostDraft({
      orgId,
      entityId: entityBId,
      draftId: augDraft.id,
      expectedVersion: 1,
      contentSha256OrPrefix: augDraft.contentSha256,
      actor: { type: "human", userId, authSurface: "web_cookie" },
      correlationId: "f6-aug",
      idempotencyKey: `f6-aug-${suffix}`,
    });

    const augSnapshot = await runInOrgTx(zdb.db, orgId, (tx) =>
      tx
        .selectFrom("ops.document_tax_lines")
        .select(["pack_id", "pack_version", "tax_amount_base_ccy", "tax_type"])
        .where("document_id", "=", augDoc.documentId)
        .executeTakeFirstOrThrow(),
    );
    expect(augSnapshot.pack_id).toBe(upgradeFixture.originalPackId);
    expect(augSnapshot.pack_version).toBe(upgradeFixture.originalPackVersion);
    expect(new Decimal(augSnapshot.tax_amount_base_ccy).toFixed(2)).toBe(
      upgradeFixture.expectedPersistedOutputVatBase,
    );

    // Verify Thai MCP tools (`th_estimate_wht`, `th_preview_pp30`) against persisted snapshot port
    const gateway = rt.createMcpGateway(orgId, entityBId, "test-key");
    const taxSnapshots = rt.createTaxSnapshotPort(orgId);
    const thTools = buildThaiMcpTools({ gateway, taxSnapshots });
    const estTool = thTools.find((t) => t.name === "th_estimate_wht")!;
    const estRes = await estTool.execute(
      {
        preVatBaseTx: "10000.00",
        currency: "THB",
        settlementFxRate: "1",
        whtIncomeType: "service_professional",
        counterpartyLegalType: "corporate",
        taxBorneBy: "payer_one_time",
        isContinuousContract: false,
        paymentDate: "2027-08-15",
      },
      { gateway, taxSnapshots },
    );
    expect(estRes.markdown).toContain("309.00");
    expect(estRes.markdown).toContain("pnd53");

    const pp30Tool = thTools.find((t) => t.name === "th_preview_pp30")!;
    const pp30Res = await pp30Tool.execute(
      { taxMonth: upgradeFixture.taxMonth, includeAmendments: false },
      { gateway, taxSnapshots },
    );
    expect(pp30Res.markdown).toContain("ภ.พ. 30");
    expect(pp30Res.markdown).toContain(upgradeFixture.expectedPostUpgradeOutputVatBase);
  });

  milestone1b2Test(
    "Milestone 1B.2: Typst compiles Thai 50 Tawi PDF with embedded Sarabun, Buddhist Era & บาทถ้วน + PP30 cancelled 0.00 Excel/CSV parity",
    async () => {
      // 1. Real Typst >= 0.13 compilation of wht-50-tawi.typ with bundled Sarabun fonts (--ignore-system-fonts)
      const renderer = new TypstPdfRenderer();
      const spec = resolveThaiDocumentTemplate("wht_50_tawi");
      const pdfBytes = await renderer.render({
        templatePath: spec.templatePath,
        rootDir: spec.rootDir,
        fontDirs: spec.fontDirs,
        data: {
          docNumber: "WHT-2027-0001",
          bookNo: "001",
          issueDate: "2027-08-15",
          issueDateBe: formatThaiLegalDate("2027-08-15", "th"),
          paymentDateBe: formatThaiLegalDate("2027-08-15", "th"),
          pndFormLabel: "ภ.ง.ด. 53",
          issuerName: "บริษัท ฮอตโค้ด จำกัด",
          issuerTaxId: "0105560000026",
          issuerBranchLabel: "สำนักงานใหญ่",
          counterpartyName: "บริษัท ที่ปรึกษาไทย จำกัด",
          counterpartyTaxId: "0105560000018",
          counterpartyBranchLabel: "สำนักงานใหญ่",
          incomeTypeLabel: "ค่าบริการวิชาชีพ (3%)",
          paidBaseThb: "10000.00",
          whtAmountThb: "300.00",
          amountInWordsTh: formatThaiAmountInWords("300.00", "THB", "th"),
          taxBorneByLabel: "หัก ณ ที่จ่าย",
        },
      });

      // Assert valid PDF header + embedded Sarabun font name inside PDF binary
      const pdfLatin1 = Buffer.from(pdfBytes).toString("latin1");
      expect(pdfLatin1.startsWith("%PDF-")).toBe(true);
      expect(pdfLatin1).toContain("Sarabun");

      // Extract PDF text & embedded font table via Poppler (`pdftotext` + `pdffonts`)
      const pdfPath = join(tmpdir(), `zeroerp-50tawi-${Date.now()}.pdf`);
      await Bun.write(pdfPath, pdfBytes);
      try {
        const txtProc = Bun.spawnSync(["pdftotext", pdfPath, "-"]);
        expect(txtProc.exitCode).toBe(0);
        const fullText = txtProc.stdout.toString("utf8");
        expect(fullText).toContain("WHT-2027-0001");
        expect(fullText).toContain("15 สิงหาคม 2570");
        expect(fullText).toContain("สามร้อยบาทถ้วน");
        expect(fullText).toContain("ภ.ง.ด. 53");
        expect(fullText).toContain("บริษัท ฮอตโค้ด จำกัด");

        const fontProc = Bun.spawnSync(["pdffonts", pdfPath]);
        expect(fontProc.exitCode).toBe(0);
        const fontsOut = fontProc.stdout.toString("utf8");
        expect(fontsOut).toContain("Sarabun-Regular");
        expect(fontsOut).toContain("Sarabun-Bold");
      } finally {
        await rm(pdfPath, { force: true });
      }

      // 2. Statutory PP30 .csv (UTF-8 BOM) & .xlsx (exceljs) parity including cancelled 0.00 Tax Invoice row
      const pp30 = THAI_STATUTORY_REPORTS.find((r) => r.id === "pp30")!;
      const snapshots = [
        {
          documentId: newUuidV7(),
          docNumber: "INV-202708-0001",
          taxDocumentNo: "TIV-202708-0001",
          taxDocumentStatus: "issued" as const,
          taxType: "vat_output",
          taxRate: "0.07",
          taxableBaseBaseCcy: "10000.00",
          taxAmountBaseCcy: "700.00",
          taxPointDate: "2027-08-10",
          taxMonth: "2027-08",
          taxReportingAction: "normal" as const,
          counterpartyTaxId: "0105560000018",
          counterpartyBranch: "00000",
          counterpartyName: "Thai Enterprise Client Co., Ltd.",
        },
        {
          documentId: newUuidV7(),
          docNumber: "INV-202708-0002",
          taxDocumentNo: "TIV-202708-0002",
          taxDocumentStatus: "cancelled" as const,
          taxType: "vat_output",
          taxRate: "0.07",
          taxableBaseBaseCcy: "5000.00",
          taxAmountBaseCcy: "350.00",
          taxPointDate: "2027-08-11",
          taxMonth: "2027-08",
          taxReportingAction: "normal" as const,
          counterpartyTaxId: "0105560000018",
          counterpartyBranch: "00000",
          counterpartyName: "Cancelled Client",
        },
      ];
      const csv = pp30.formatCsv(snapshots);
      expect(csv.startsWith("\uFEFF")).toBe(true);
      expect(csv).toContain("TIV-202708-0001,ISSUED");
      expect(csv).toContain(
        "TIV-202708-0002,CANCELLED,Cancelled Client,0105560000018,00000,0.00,0.00",
      );

      const xlsxBytes = await pp30.formatXlsx!(snapshots);
      // Valid OOXML zip archive header PK\x03\x04
      expect(xlsxBytes[0]).toBe(0x50);
      expect(xlsxBytes[1]).toBe(0x4b);
    },
  );
});
