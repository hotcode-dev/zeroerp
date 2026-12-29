import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx, runMigrations, sql } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { renderRfqPdf } from "../src/services/procurement-pdf.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

describe("Procurement Milestone 2 (PR -> RFQ -> Quote Comparison -> Split Award POs + Typst RFQ PDF)", () => {
  let runtime: ZeroErpRuntime;
  let migratorDb: ReturnType<typeof createZeroErpDb>;

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const requesterUserId = newUuidV7();
  const approverUserId = newUuidV7();

  let vendorAId = "";
  let vendorBId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
    });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`m2-org-${orgId.slice(-12)}`}, 'M2 Sourcing Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, tax_id, branch_code, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Sourcing Co., Ltd.', 'บริษัท จัดหา จำกัด', '0105560009999', '00000', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const va = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Alpha Office Co., Ltd.",
        paymentTermsDays: 30,
      });
      const vb = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Beta Industrial Supply",
        paymentTermsDays: 45,
      });
      vendorAId = va.id;
      vendorBId = vb.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  test("PR approval with SoD, partial PR->PO conversion, PR->RFQ, Typst RFQ PDF, comparison & multi-vendor split award", async () => {
    // 1. Create a 2-line Purchase Requisition
    const pr = await runtime.procurementOrchestrator.createRequisition({
      orgId,
      entityId,
      requestDate: "2026-12-20",
      neededByDate: "2026-12-31",
      currency: "THB",
      department: "Operations",
      requesterUserId,
      createdByActor: `user:${requesterUserId}`,
      lines: [
        {
          description: "Ergonomic Office Chairs",
          qtyRequested: "10",
          estimatedUnitPriceTx: "5000.00",
          budgetCategory: "Office Equipment",
        },
        {
          description: "Standing Desks",
          qtyRequested: "4",
          estimatedUnitPriceTx: "12000.00",
          budgetCategory: "Office Equipment",
        },
      ],
    });
    expect(pr.prNumber).toMatch(/^PR-202612-\d{4}$/);
    expect(pr.estimatedTotalTx).toBe("98000.00");

    let prLine1Id = "";
    let prLine2Id = "";

    await runInOrgTx(runtime.db.db, orgId, async (tx) => {
      const detail = await runtime.procurementSourcing.getRequisition(tx, entityId, pr.id);
      prLine1Id = detail!.lines[0]!.id;
      prLine2Id = detail!.lines[1]!.id;

      await runtime.procurementSourcing.submitRequisition(tx, { entityId, prId: pr.id });

      // SoD blocks requester self-approval
      await expect(
        runtime.procurementSourcing.approveRequisition(tx, {
          orgId,
          entityId,
          prId: pr.id,
          approverUserId: requesterUserId,
          approverRole: "admin",
        }),
      ).rejects.toThrow("SOD_SELF_APPROVAL_FORBIDDEN");

      // Separate approver succeeds
      await runtime.procurementSourcing.approveRequisition(tx, {
        orgId,
        entityId,
        prId: pr.id,
        approverUserId,
        approverRole: "accountant",
      });
    });

    // 2. Direct partial conversion: order 4 of 10 chairs directly to Vendor A -> PR becomes partially_ordered
    const directPo = await runtime.procurementOrchestrator.convertRequisitionsToPo({
      orgId,
      entityId,
      createdByUserId: approverUserId,
      createdByActor: `user:${approverUserId}`,
      payload: {
        vendorId: vendorAId,
        orderDate: "2026-12-21",
        currency: "THB",
        lines: [{ requisitionLineId: prLine1Id, qtyOrdered: "4", unitPriceTx: "4800.00" }],
      },
    });
    expect(directPo.poNumber).toMatch(/^PO-202612-\d{4}$/);

    // Over-ordering remaining chairs (7 > 6 remaining) is rejected
    await expect(
      runtime.procurementOrchestrator.convertRequisitionsToPo({
        orgId,
        entityId,
        createdByUserId: approverUserId,
        createdByActor: `user:${approverUserId}`,
        payload: {
          vendorId: vendorAId,
          orderDate: "2026-12-21",
          currency: "THB",
          lines: [{ requisitionLineId: prLine1Id, qtyOrdered: "7", unitPriceTx: "4800.00" }],
        },
      }),
    ).rejects.toThrow("PR_OVER_ORDERED");

    // 3. Convert remaining PR quantities (6 chairs + 4 desks) into an RFQ to both vendors
    const rfq = await runtime.procurementOrchestrator.convertRequisitionsToRfq({
      orgId,
      entityId,
      createdByUserId: approverUserId,
      createdByActor: `user:${approverUserId}`,
      payload: {
        title: "Q4 Furniture Tender",
        issueDate: "2026-12-22",
        dueDate: "2026-12-26",
        currency: "THB",
        vendorIds: [vendorAId, vendorBId],
        lines: [{ requisitionLineId: prLine1Id }, { requisitionLineId: prLine2Id }],
      },
    });
    expect(rfq.rfqNumber).toMatch(/^RFQ-202612-\d{4}$/);

    // Render bilingual EN/TH Typst RFQ PDF
    const rfqPdf = await renderRfqPdf(runtime, {
      orgId,
      entityId,
      rfqId: rfq.id,
      vendorId: vendorAId,
    });
    expect(rfqPdf.pdfBytes.byteLength).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(rfqPdf.pdfBytes.slice(0, 5))).toBe("%PDF-");

    // 4. Mark RFQ sent & record competing quotes:
    //    Vendor A is cheaper on Chairs (4500 vs 4900) and slower on Desks
    //    Vendor B is cheaper on Desks (10500 vs 11800) and faster lead time
    let rfqLine1Id = "";
    let rfqLine2Id = "";
    let winnerChairQuoteLineId = "";
    let winnerDeskQuoteLineId = "";

    await runInOrgTx(runtime.db.db, orgId, async (tx) => {
      await runtime.procurementSourcing.markRfqSent(tx, { entityId, rfqId: rfq.id });
      const rfqDetail = await runtime.procurementSourcing.getRfq(tx, entityId, rfq.id);
      rfqLine1Id = rfqDetail!.lines[0]!.id;
      rfqLine2Id = rfqDetail!.lines[1]!.id;

      await runtime.procurementSourcing.recordVendorQuote(tx, {
        orgId,
        entityId,
        rfqId: rfq.id,
        vendorId: vendorAId,
        quoteReference: "ALPHA-Q1",
        quoteDate: "2026-12-23",
        currency: "THB",
        paymentTermsDays: 30,
        createdByActor: `user:${approverUserId}`,
        lines: [
          { rfqLineId: rfqLine1Id, qtyOffered: "6", unitPriceTx: "4500.00", leadTimeDays: 5 },
          { rfqLineId: rfqLine2Id, qtyOffered: "4", unitPriceTx: "11800.00", leadTimeDays: 10 },
        ],
      });

      await runtime.procurementSourcing.recordVendorQuote(tx, {
        orgId,
        entityId,
        rfqId: rfq.id,
        vendorId: vendorBId,
        quoteReference: "BETA-Q1",
        quoteDate: "2026-12-23",
        currency: "THB",
        paymentTermsDays: 45,
        createdByActor: `user:${approverUserId}`,
        lines: [
          { rfqLineId: rfqLine1Id, qtyOffered: "6", unitPriceTx: "4900.00", leadTimeDays: 3 },
          { rfqLineId: rfqLine2Id, qtyOffered: "4", unitPriceTx: "10500.00", leadTimeDays: 4 },
        ],
      });

      const comp = await runtime.procurementSourcing.getRfqComparison(tx, entityId, rfq.id);
      expect(comp?.lines.length).toBe(2);
      const chairQuotes = comp!.lines[0]!.quotes;
      const deskQuotes = comp!.lines[1]!.quotes;

      const alphaChair = chairQuotes.find((q) => q.vendorId === vendorAId)!;
      const betaChair = chairQuotes.find((q) => q.vendorId === vendorBId)!;
      expect(alphaChair.isLowestPrice).toBe(true);
      expect(betaChair.isFastestLead).toBe(true);

      const betaDesk = deskQuotes.find((q) => q.vendorId === vendorBId)!;
      expect(betaDesk.isLowestPrice).toBe(true);
      expect(betaDesk.isFastestLead).toBe(true);

      winnerChairQuoteLineId = alphaChair.quoteLineId;
      winnerDeskQuoteLineId = betaDesk.quoteLineId;
    });

    // 5. Split multi-vendor award: Alpha wins Chairs, Beta wins Desks -> generates 2 draft POs + marks PR 'ordered'!
    const award = await runtime.procurementOrchestrator.awardRfqToPurchaseOrders({
      orgId,
      entityId,
      rfqId: rfq.id,
      createdByUserId: approverUserId,
      createdByActor: `user:${approverUserId}`,
      payload: {
        orderDate: "2026-12-24",
        awards: [{ quoteLineId: winnerChairQuoteLineId }, { quoteLineId: winnerDeskQuoteLineId }],
      },
    });
    expect(award.rfqStatus).toBe("awarded");
    expect(award.purchaseOrders.length).toBe(2);

    // Originating PR should now be fully 'ordered'
    await runInOrgTx(runtime.db.db, orgId, async (tx) => {
      const prAfter = await runtime.procurementSourcing.getRequisition(tx, entityId, pr.id);
      expect(prAfter?.header.status).toBe("ordered");
    });
  });

  test("updateRequisition enforces the same line validation as createRequisition", async () => {
    // Regression: the update path used to skip the negative-price check, so a
    // negative estimated unit price bypassed the domain error and crashed on
    // the DB CHECK (estimated_unit_price_tx >= 0) as a raw constraint violation.
    const pr = await runtime.procurementOrchestrator.createRequisition({
      orgId,
      entityId,
      requestDate: "2026-12-20",
      currency: "THB",
      createdByActor: `user:${requesterUserId}`,
      lines: [{ description: "Laser Printer", qtyRequested: "2", estimatedUnitPriceTx: "8000.00" }],
    });

    await runInOrgTx(runtime.db.db, orgId, async (tx) => {
      await expect(
        runtime.procurementSourcing.updateRequisition(tx, {
          orgId,
          entityId,
          prId: pr.id,
          functionalScale: 2,
          lines: [
            { description: "Laser Printer", qtyRequested: "2", estimatedUnitPriceTx: "-1.00" },
          ],
        }),
      ).rejects.toThrow("INVALID_PR_PRICE");

      // Qty validation applies on the update path too.
      await expect(
        runtime.procurementSourcing.updateRequisition(tx, {
          orgId,
          entityId,
          prId: pr.id,
          functionalScale: 2,
          lines: [
            { description: "Laser Printer", qtyRequested: "0", estimatedUnitPriceTx: "8000.00" },
          ],
        }),
      ).rejects.toThrow("INVALID_PR_QTY");

      // Happy path: a valid edit still succeeds and recomputes the total.
      const res = await runtime.procurementSourcing.updateRequisition(tx, {
        orgId,
        entityId,
        prId: pr.id,
        functionalScale: 2,
        lines: [
          { description: "Laser Printer", qtyRequested: "3", estimatedUnitPriceTx: "8000.00" },
        ],
      });
      expect(res.ok).toBe(true);
      expect(res.estimatedTotalTx).toBe("24000.00");
    });
  });
});
