import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runInOrgTx, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import { ContactService } from "../src/contacts.service.ts";
import { ItemService } from "../src/items.service.ts";
import { ProcurementService } from "../src/procurement.service.ts";
import { ProcurementSourcingService } from "../src/procurement-sourcing.service.ts";
import { SequenceService } from "../src/sequences.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

/**
 * Produced-row guard for task zf-hdz-1300fdd0: the 14 byte-identical PO-line
 * field mappings in createPurchaseOrder / updateOrRevisePurchaseOrder were
 * collapsed onto the file-local helper poLineCommonFields (Ponytail Rung 2).
 * These assertions pin the field-level values written to
 * ops.purchase_order_lines on BOTH write paths — explicit overrides flow
 * through, defaults ("accrual"/"deductible"/false/null) apply, computed
 * decimals land at the column scale, and the update path keeps its
 * old-line carry-overs (qtyReceivedNet/qtyBilled) and requisitionLineId/
 * matchMode old-line fallbacks while new lines start at zero.
 */
describe("@zeroerp/core PO-line common fields — produced-row assertions (zf-hdz-1300fdd0)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;

  const seqSvc = new SequenceService();
  const procSvc = new ProcurementService(seqSvc);
  const sourcingSvc = new ProcurementSourcingService(seqSvc, procSvc);
  const contactSvc = new ContactService();
  const itemSvc = new ItemService();

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const actorUserId = newUuidV7();
  const acctId = newUuidV7();

  let vendorId = "";
  let goodsItemId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`
      INSERT INTO sys.orgs (id, slug, name)
      VALUES (${orgId}, ${`po-fields-org-${orgId.slice(-12)}`}, 'PO Line Fields Test Org')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'PO Fields Test Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
      VALUES (${acctId}, ${orgId}, ${entityId}, '5100', 'Purchases & Supplies', 'expense', 'debit')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const v = await contactSvc.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "PO Fields Vendor Co., Ltd.",
        paymentTermsDays: 30,
        paymentTermsLabel: "Net 30",
      });
      vendorId = v.id;

      const g = await itemSvc.createItem(tx, {
        orgId,
        entityId,
        sku: "PAPER-A4-FIELDS",
        name: "A4 Copy Paper Box",
        itemType: "goods",
        defaultTaxPoint: "accrual",
        defaultAccountId: acctId,
        unitPrice: "500.00",
        currency: "THB",
      });
      goodsItemId = g.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  const poLineRows = (poId: string) =>
    runInOrgTx(zdb.db, orgId, (tx) =>
      tx
        .selectFrom("ops.purchase_order_lines")
        .selectAll()
        .where("purchase_order_id", "=", poId)
        .orderBy("line_no", "asc")
        .execute(),
    );

  test("create PO: every shared PO-line field lands in ops.purchase_order_lines (explicit + defaults)", async () => {
    let poId = "";
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const created = await procSvc.createPurchaseOrder(tx, {
        orgId,
        entityId,
        vendorId,
        orderDate: "2026-12-20",
        currency: "THB",
        fxRate: "1",
        fxRateDate: "2026-12-20",
        fxRateSource: "system",
        taxRegime: "vat_registered",
        packId: "pack.th",
        packVersion: "0.1.0",
        estimatedTaxTx: "0.00",
        functionalScale: 2,
        createdByUserId: actorUserId,
        createdByActor: `user:${actorUserId}`,
        lines: [
          {
            itemId: goodsItemId,
            vendorSku: "SOS-A4-BOX",
            description: "A4 Copy Paper Box",
            accountId: acctId,
            matchMode: "two_way",
            qtyOrdered: "10",
            unitPriceTx: "500.00",
            taxPoint: "cash",
            taxDeductibility: "non_deductible",
            isReverseCharge: true,
            explicitTaxRate: "0.07",
            whtIncomeType: "service_professional",
            budgetCategory: "OFFICE-SUPPLIES",
          },
          {
            // No optional fields at all: every shared default must apply.
            description: "Assorted fixings",
            qtyOrdered: "3",
            unitPriceTx: "2.5",
          },
        ],
      });
      poId = created.id;
    });

    const rows = await poLineRows(poId);
    expect(rows.length).toBe(2);

    // Line 1: explicit values flow through untouched.
    const a = rows[0]!;
    expect(a.item_id).toBe(goodsItemId);
    expect(a.vendor_sku).toBe("SOS-A4-BOX");
    expect(a.description).toBe("A4 Copy Paper Box");
    expect(a.account_id).toBe(acctId);
    expect(a.match_mode).toBe("two_way");
    expect(a.qty_ordered).toBe("10.000000");
    expect(a.unit_price_tx).toBe("500.000000");
    expect(a.line_amount_tx).toBe("5000.000000");
    expect(a.tax_point).toBe("cash");
    expect(a.tax_deductibility).toBe("non_deductible");
    expect(a.is_reverse_charge).toBe(true);
    expect(a.explicit_tax_rate).toBe("0.070000");
    expect(a.wht_income_type).toBe("service_professional");
    expect(a.budget_category).toBe("OFFICE-SUPPLIES");
    expect(a.requisition_line_id).toBeNull();
    expect(a.rfq_quote_line_id).toBeNull();

    // Line 2: shared defaults + computed decimals.
    const b = rows[1]!;
    expect(b.item_id).toBeNull();
    expect(b.vendor_sku).toBeNull();
    expect(b.description).toBe("Assorted fixings");
    expect(b.account_id).toBeNull();
    expect(b.match_mode).toBe("three_way"); // no itemId -> default
    expect(b.qty_ordered).toBe("3.000000");
    expect(b.unit_price_tx).toBe("2.500000");
    expect(b.line_amount_tx).toBe("7.500000");
    expect(b.tax_point).toBe("accrual");
    expect(b.tax_deductibility).toBe("deductible");
    expect(b.is_reverse_charge).toBe(false);
    expect(b.explicit_tax_rate).toBeNull();
    expect(b.wht_income_type).toBeNull();
    expect(b.budget_category).toBeNull();
  });

  test("update PO: old-line carry-overs/fallbacks preserved, new lines start at zero", async () => {
    // A real PR line so requisition_line_id has a valid FK target.
    let prLineId = "";
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const pr = await sourcingSvc.createRequisition(tx, {
        orgId,
        entityId,
        requestDate: "2026-12-18",
        currency: "THB",
        fxRate: "1",
        functionalScale: 2,
        createdByActor: `user:${actorUserId}`,
        lines: [{ description: "Toner cartridge", qtyRequested: "5", estimatedUnitPriceTx: "0" }],
      });
      const prLines = await tx
        .selectFrom("ops.purchase_requisition_lines")
        .select("id")
        .where("requisition_id", "=", pr.id)
        .execute();
      prLineId = prLines[0]!.id;
    });

    let poId = "";
    let existingLineId = "";
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const created = await procSvc.createPurchaseOrder(tx, {
        orgId,
        entityId,
        vendorId,
        orderDate: "2026-12-20",
        currency: "THB",
        fxRate: "1",
        fxRateDate: "2026-12-20",
        fxRateSource: "system",
        taxRegime: "vat_registered",
        packId: "pack.th",
        packVersion: "0.1.0",
        estimatedTaxTx: "0.00",
        functionalScale: 2,
        createdByUserId: actorUserId,
        createdByActor: `user:${actorUserId}`,
        lines: [
          {
            itemId: goodsItemId,
            description: "A4 Copy Paper Box",
            qtyOrdered: "10",
            unitPriceTx: "500.00",
            taxPoint: "cash",
            requisitionLineId: prLineId,
          },
        ],
      });
      poId = created.id;
      const detail = await procSvc.getPurchaseOrder(tx, entityId, poId);
      existingLineId = detail!.lines[0]!.id;
    });

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await procSvc.updateOrRevisePurchaseOrder(tx, {
        orgId,
        entityId,
        poId,
        estimatedTaxTx: "0.00",
        functionalScale: 2,
        changedByUserId: actorUserId,
        lines: [
          {
            // Existing line: no matchMode/taxPoint/requisitionLineId supplied.
            id: existingLineId,
            itemId: goodsItemId,
            description: "A4 Copy Paper Box (revised)",
            qtyOrdered: "12",
            unitPriceTx: "500.00",
            taxDeductibility: "exempt",
            budgetCategory: "OFFICE-2",
          },
          {
            // Brand-new line: no id -> inserted fresh.
            description: "Spare line",
            qtyOrdered: "1",
            unitPriceTx: "10.00",
          },
        ],
      });
    });

    const rows = await poLineRows(poId);
    expect(rows.length).toBe(2);

    // Existing row: updated in place; old-line fallbacks/carry-overs intact.
    const updated = rows.find((r) => r.id === existingLineId)!;
    expect(updated.description).toBe("A4 Copy Paper Box (revised)");
    expect(updated.qty_ordered).toBe("12.000000");
    expect(updated.line_amount_tx).toBe("6000.000000");
    expect(updated.requisition_line_id).toBe(prLineId); // old-line fallback
    expect(updated.match_mode).toBe("three_way"); // old-line fallback
    expect(updated.tax_point).toBe("accrual"); // no old-line fallback for tax fields
    expect(updated.tax_deductibility).toBe("exempt"); // explicit override flows through
    expect(updated.budget_category).toBe("OFFICE-2");
    expect(updated.qty_received_net).toBe("0.000000"); // carried over from the row
    expect(updated.qty_billed).toBe("0.000000"); // carried over from the row

    // New row: fresh id, zero progress counters, shared defaults.
    const fresh = rows.find((r) => r.id !== existingLineId)!;
    expect(fresh.description).toBe("Spare line");
    expect(fresh.qty_ordered).toBe("1.000000");
    expect(fresh.line_amount_tx).toBe("10.000000");
    expect(fresh.tax_point).toBe("accrual");
    expect(fresh.tax_deductibility).toBe("deductible");
    expect(fresh.is_reverse_charge).toBe(false);
    expect(fresh.qty_received_net).toBe("0.000000");
    expect(fresh.qty_billed).toBe("0.000000");
    expect(fresh.requisition_line_id).toBeNull();
    expect(fresh.rfq_quote_line_id).toBeNull();
  });
});
