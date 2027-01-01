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
import { ContactService } from "../src/contacts.service.ts";
import { ItemService } from "../src/items.service.ts";
import {
  ProcurementDomainError,
  ProcurementService,
  resolveTieredUnitPrice,
} from "../src/procurement.service.ts";
import { SequenceService } from "../src/sequences.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

describe("@zeroerp/core Procurement Milestone 1 (Catalog, PO, Revisions, GRN/RTV, 2/3-Way Match, MCP Triggers)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;

  const seqSvc = new SequenceService();
  const procSvc = new ProcurementService(seqSvc);
  const contactSvc = new ContactService();
  const itemSvc = new ItemService();

  const orgId = newUuidV7();
  const otherOrgId = newUuidV7();
  const entityId = newUuidV7();
  const creatorUserId = newUuidV7();
  const approverUserId = newUuidV7();
  const expAcctId = newUuidV7();

  let vendorId = "";
  let goodsItemId = "";
  let serviceItemId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`
      INSERT INTO sys.orgs (id, slug, name)
      VALUES
        (${orgId}, ${`proc-org-${orgId.slice(-12)}`}, 'Procurement Test Org'),
        (${otherOrgId}, ${`proc-other-${otherOrgId.slice(-12)}`}, 'Other Org')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Proc Test Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
      VALUES (${expAcctId}, ${orgId}, ${entityId}, '5100', 'Purchases & Supplies', 'expense', 'debit')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const v = await contactSvc.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Siam Office Supply Co., Ltd.",
        paymentTermsDays: 30,
        paymentTermsLabel: "Net 30",
      });
      vendorId = v.id;

      const g = await itemSvc.createItem(tx, {
        orgId,
        entityId,
        sku: "PAPER-A4",
        name: "A4 Copy Paper Box",
        itemType: "goods",
        defaultTaxPoint: "accrual",
        defaultAccountId: expAcctId,
        unitPrice: "500.00",
        currency: "THB",
      });
      goodsItemId = g.id;

      const s = await itemSvc.createItem(tx, {
        orgId,
        entityId,
        sku: "CLOUD-SUPPORT",
        name: "Managed Cloud Support",
        itemType: "service",
        defaultTaxPoint: "cash",
        defaultAccountId: expAcctId,
        unitPrice: "10000.00",
        currency: "THB",
      });
      serviceItemId = s.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("resolveTieredUnitPrice picks highest qualifying quantity break with Decimal precision", () => {
    const tiers = [
      { minQty: "10", unitPrice: "475.50" },
      { minQty: "50", unitPrice: "440.00" },
    ];
    expect(resolveTieredUnitPrice("500.00", tiers, "5")).toBe("500.000000");
    expect(resolveTieredUnitPrice("500.00", tiers, "10")).toBe("475.500000");
    expect(resolveTieredUnitPrice("500.00", tiers, "75")).toBe("440.000000");
  });

  test("Vendor Catalog CRUD and tiered price lookup", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const created = await procSvc.createCatalogItem(tx, {
        orgId,
        entityId,
        vendorId,
        itemId: goodsItemId,
        vendorSku: "SOS-A4-BOX",
        currency: "THB",
        unitPrice: "490.00",
        moq: "5",
        leadTimeDays: 3,
        isPreferred: true,
        priceTiers: [
          { minQty: "20", unitPrice: "450.00" },
          { minQty: "100", unitPrice: "420.00" },
        ],
      });
      expect(created.id).toBeTruthy();

      const matchSmall = await procSvc.lookupVendorPrice(tx, {
        entityId,
        itemId: goodsItemId,
        vendorId,
        qty: "10",
      });
      expect(matchSmall?.unitPrice).toBe("490.000000");
      expect(matchSmall?.vendorSku).toBe("SOS-A4-BOX");

      const matchBulk = await procSvc.lookupVendorPrice(tx, {
        entityId,
        itemId: goodsItemId,
        vendorId,
        qty: "25",
      });
      expect(matchBulk?.unitPrice).toBe("450.000000");
    });
  });

  test("PO lifecycle: default match modes, SoD approval, revisions, GRN/RTV & 2/3-way match", async () => {
    let poId = "";
    let goodsLineId = "";
    let serviceLineId = "";

    // 1. Create mixed goods (3-way) + service (2-way) PO
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await procSvc.upsertSettings(tx, {
        orgId,
        entityId,
        priceVariancePct: "2.0",
        priceVarianceAbsBase: "100.00",
        qtyVariancePct: "0",
        maxOverReceiptPct: "0",
        requireSod: true,
        budgetOverrunPolicy: "warn",
      });

      const created = await procSvc.createPurchaseOrder(tx, {
        orgId,
        entityId,
        vendorId,
        orderDate: "2026-12-15",
        currency: "THB",
        fxRate: "1",
        fxRateDate: "2026-12-15",
        fxRateSource: "system",
        taxRegime: "vat_registered",
        packId: "pack.th",
        packVersion: "0.1.0",
        estimatedTaxTx: "1050.00",
        functionalScale: 2,
        createdByUserId: creatorUserId,
        createdByActor: `user:${creatorUserId}`,
        lines: [
          {
            itemId: goodsItemId,
            description: "A4 Copy Paper Box",
            accountId: expAcctId,
            qtyOrdered: "10",
            unitPriceTx: "500.00",
          },
          {
            itemId: serviceItemId,
            description: "Managed Cloud Support",
            accountId: expAcctId,
            qtyOrdered: "1",
            unitPriceTx: "10000.00",
          },
        ],
      });
      poId = created.id;
      expect(created.poNumber).toMatch(/^PO-202612-\d{4}$/);
      expect(created.grandTotalTx).toBe("16050.00");

      const detail = await procSvc.getPurchaseOrder(tx, entityId, poId);
      expect(detail?.lines.length).toBe(2);
      expect(detail?.lines[0]?.match_mode).toBe("three_way");
      expect(detail?.lines[1]?.match_mode).toBe("two_way");
      goodsLineId = detail!.lines[0]!.id;
      serviceLineId = detail!.lines[1]!.id;

      await procSvc.submitPurchaseOrder(tx, { entityId, poId });

      // SoD rejects creator self-approval
      await expect(
        procSvc.approvePurchaseOrder(tx, {
          orgId,
          entityId,
          poId,
          approverUserId: creatorUserId,
          approverRole: "admin",
        }),
      ).rejects.toThrow(ProcurementDomainError);

      // Separate approver succeeds
      await procSvc.approvePurchaseOrder(tx, {
        orgId,
        entityId,
        poId,
        approverUserId,
        approverRole: "accountant",
      });

      await procSvc.markPurchaseOrderSent(tx, { entityId, poId });
    });

    // 2. Partial GRN (6 accepted, 1 rejected) -> partially_received, then over-receipt rejected, then RTV
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const grn1 = await procSvc.createGoodsReceipt(tx, {
        orgId,
        entityId,
        purchaseOrderId: poId,
        receiptType: "receipt",
        receiptDate: "2026-12-16",
        deliveryNoteNo: "DN-100",
        receivedByUserId: creatorUserId,
        lines: [
          {
            poLineId: goodsLineId,
            qtyReceived: "6",
            qtyRejected: "1",
            rejectionReason: "Damaged carton",
          },
        ],
      });
      expect(grn1.receiptNumber).toMatch(/^GRN-202612-\d{4}$/);
      expect(grn1.poStatus).toBe("partially_received");

      // Over-receipt (6 + 5 = 11 > 10) rejected
      await expect(
        procSvc.createGoodsReceipt(tx, {
          orgId,
          entityId,
          purchaseOrderId: poId,
          receiptType: "receipt",
          receiptDate: "2026-12-17",
          receivedByUserId: creatorUserId,
          lines: [{ poLineId: goodsLineId, qtyReceived: "5" }],
        }),
      ).rejects.toThrow("OVER_RECEIPT_EXCEEDED");

      // Return 2 units -> net received becomes 4
      const rtv = await procSvc.createGoodsReceipt(tx, {
        orgId,
        entityId,
        purchaseOrderId: poId,
        receiptType: "return",
        originalReceiptId: grn1.id,
        receiptDate: "2026-12-18",
        receivedByUserId: creatorUserId,
        lines: [{ poLineId: goodsLineId, qtyReceived: "2" }],
      });
      expect(rtv.receiptNumber).toMatch(/^RTV-202612-\d{4}$/);
      expect(rtv.poStatus).toBe("partially_received");

      // Header reads (list + detail) share goodsReceiptHeaderQuery; pin the
      // joined shapes, the PO/receiptType filters, the desc ordering, and the
      // additive attachment_sha256 column now present on list rows too.
      const listed = await procSvc.listGoodsReceipts(tx, entityId, { purchaseOrderId: poId });
      expect(listed.map((r) => r.receipt_type)).toEqual(["return", "receipt"]); // newest first
      expect(listed.map((r) => r.receipt_number)).toEqual([rtv.receiptNumber, grn1.receiptNumber]);
      expect(listed[0]?.po_number).toBeTruthy();
      expect(listed[0]?.vendor_name).toBeTruthy();
      expect(listed[0]).toHaveProperty("attachment_sha256");
      const receiptsOnly = await procSvc.listGoodsReceipts(tx, entityId, {
        purchaseOrderId: poId,
        receiptType: "receipt",
      });
      expect(receiptsOnly.map((r) => r.id)).toEqual([grn1.id]);
      const detail = await procSvc.getGoodsReceipt(tx, entityId, grn1.id);
      expect(detail?.header.id).toBe(grn1.id);
      expect(detail?.header.delivery_note_no).toBe("DN-100");
      expect(detail?.header.attachment_sha256).toBeNull();
      expect(detail?.lines).toHaveLength(1);

      // Revision cannot shrink goods line below net received (4)
      await expect(
        procSvc.updateOrRevisePurchaseOrder(tx, {
          orgId,
          entityId,
          poId,
          estimatedTaxTx: "700.00",
          functionalScale: 2,
          changedByUserId: approverUserId,
          revisionReason: "Try invalid shrink",
          lines: [
            {
              id: goodsLineId,
              itemId: goodsItemId,
              description: "A4 Copy Paper Box",
              qtyOrdered: "3",
              unitPriceTx: "500.00",
            },
            {
              id: serviceLineId,
              itemId: serviceItemId,
              description: "Managed Cloud Support",
              qtyOrdered: "1",
              unitPriceTx: "10000.00",
            },
          ],
        }),
      ).rejects.toThrow("PO_QTY_BELOW_EXECUTED");

      // Revision increasing qty triggers re-approval and increments revision_no to 2
      const rev = await procSvc.updateOrRevisePurchaseOrder(tx, {
        orgId,
        entityId,
        poId,
        estimatedTaxTx: "1120.00",
        functionalScale: 2,
        changedByUserId: approverUserId,
        revisionReason: "Add 2 more boxes",
        lines: [
          {
            id: goodsLineId,
            itemId: goodsItemId,
            description: "A4 Copy Paper Box",
            qtyOrdered: "12",
            unitPriceTx: "500.00",
          },
          {
            id: serviceLineId,
            itemId: serviceItemId,
            description: "Managed Cloud Support",
            qtyOrdered: "1",
            unitPriceTx: "10000.00",
          },
        ],
      });
      expect(rev.revisionNo).toBe(2);
      expect(rev.reapprovalTriggered).toBe(true);
      expect(rev.status).toBe("pending_approval");

      // Re-approve
      await procSvc.approvePurchaseOrder(tx, {
        orgId,
        entityId,
        poId,
        approverUserId,
        approverRole: "admin",
      });
    });

    // 3. 2-way & 3-way matching evaluation + variance hold + admin override
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const draftId = newUuidV7();
      await tx
        .insertInto("sys.drafts")
        .values({
          id: draftId,
          org_id: orgId,
          entity_id: entityId,
          module_id: "core.invoicing",
          kind: "core.expense",
          schema_version: 1,
          version: 1,
          status: "pending",
          risk_tier: "routine",
          warnings_jsonb: "[]",
          payload_jsonb: JSON.stringify({}),
          content_sha256: "a".repeat(64),
          source_actor: "human",
          source_channel: "web",
          expires_at: new Date(Date.now() + 86_400_000),
        })
        .execute();

      // Match 4 received goods at 600 (exceeds 2% AND 100 THB tolerance -> variance_hold)
      // + 1 service (2-way, no GRN needed) at 10000 (-> matched)
      const evalRes = await procSvc.evaluateAndLinkBillDraft(tx, {
        orgId,
        entityId,
        draftId,
        fxRate: "1",
        links: [
          {
            documentLineNo: 1,
            purchaseOrderId: poId,
            poLineId: goodsLineId,
            matchedQty: "4",
            billedUnitPriceTx: "600.00",
          },
          {
            documentLineNo: 2,
            purchaseOrderId: poId,
            poLineId: serviceLineId,
            matchedQty: "1",
            billedUnitPriceTx: "10000.00",
          },
        ],
      });
      expect(evalRes.hasVarianceHold).toBe(true);
      expect(evalRes.links[0]?.matchStatus).toBe("variance_hold");
      expect(evalRes.links[1]?.matchStatus).toBe("matched");
      expect(evalRes.warnings[0]?.code).toBe("PROCUREMENT_VARIANCE");

      // Accountant cannot override variance hold
      await expect(
        procSvc.commitBillLinksOnPost(tx, {
          entityId,
          draftId,
          documentId: newUuidV7(),
          approverUserId,
          approverRole: "accountant",
          varianceOverrideReason: "Trying as accountant",
        }),
      ).rejects.toThrow("PROCUREMENT_VARIANCE_HOLD");

      // Admin without reason also blocked
      await expect(
        procSvc.commitBillLinksOnPost(tx, {
          entityId,
          draftId,
          documentId: newUuidV7(),
          approverUserId,
          approverRole: "admin",
        }),
      ).rejects.toThrow("PROCUREMENT_VARIANCE_HOLD");
    });
  });

  test("bill-link qty_billed writeback (commit/void dedupe): unclamped increment, max(0)-clamped decrement, and no-op guards on field-level DB rows", async () => {
    // Fiscal period covering the bill date — the ledger JE trigger requires one.
    await sql`
      INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, '2026-Q4', '2026-12-01', '2026-12-31', 'open')
    `.execute(migratorDb.db);
    const acctAp = newUuidV7();
    await sql`
      INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
      VALUES (${acctAp}, ${orgId}, ${entityId}, '2100', 'Accounts Payable', 'liability', 'credit')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      // Single service (2-way) line: match ceiling is qty_ordered, so no GRN needed.
      const po = await procSvc.createPurchaseOrder(tx, {
        orgId,
        entityId,
        vendorId,
        orderDate: "2026-12-22",
        currency: "THB",
        fxRate: "1",
        fxRateDate: "2026-12-22",
        fxRateSource: "system",
        taxRegime: "vat_registered",
        packId: "pack.th",
        packVersion: "0.1.0",
        estimatedTaxTx: "0.00",
        functionalScale: 2,
        createdByUserId: creatorUserId,
        createdByActor: `user:${creatorUserId}`,
        lines: [
          {
            itemId: serviceItemId,
            description: "Managed Cloud Support",
            accountId: expAcctId,
            qtyOrdered: "5",
            unitPriceTx: "10000.00",
          },
        ],
      });
      await procSvc.submitPurchaseOrder(tx, { entityId, poId: po.id });
      await procSvc.approvePurchaseOrder(tx, {
        orgId,
        entityId,
        poId: po.id,
        approverUserId,
        approverRole: "admin",
      });
      await procSvc.markPurchaseOrderSent(tx, { entityId, poId: po.id });

      const detail = await procSvc.getPurchaseOrder(tx, entityId, po.id);
      const lineId = detail!.lines[0]!.id;
      const readBilled = async () =>
        (
          await tx
            .selectFrom("ops.purchase_order_lines")
            .select("qty_billed")
            .where("id", "=", lineId)
            .executeTakeFirst()
        )?.qty_billed;

      expect(await readBilled()).toBe("0.000000");

      const draftId = newUuidV7();
      await tx
        .insertInto("sys.drafts")
        .values({
          id: draftId,
          org_id: orgId,
          entity_id: entityId,
          module_id: "core.invoicing",
          kind: "core.expense",
          schema_version: 1,
          version: 1,
          status: "pending",
          risk_tier: "routine",
          warnings_jsonb: "[]",
          payload_jsonb: JSON.stringify({}),
          content_sha256: "a".repeat(64),
          source_actor: "human",
          source_channel: "web",
          expires_at: new Date(Date.now() + 86_400_000),
        })
        .execute();

      // Anchor rows the commit path stamps onto links (FK on
      // commercial_document_id): one journal entry via the ledger-writer role
      // + one posted bill document per document id.
      const jeId = newUuidV7();
      await withLedgerWriterRole(tx, async (ltx) => {
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES (${jeId}, ${orgId}, ${entityId}, '2026-12-22', 'standard', 'core.procurement', 'VendorBillPosted', ${newUuidV7()}, 'human', ${approverUserId}, 't')
        `.execute(ltx);
        // Balanced lines — the deferred constraint trigger fires at COMMIT.
        await sql`
          INSERT INTO ledger.journal_lines
            (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
          VALUES
            (${newUuidV7()}, ${orgId}, ${entityId}, ${jeId}, ${expAcctId}, 'THB', '20000.00', '0', '1', 'identity', 'system', '2026-12-22', '20000.00', '0'),
            (${newUuidV7()}, ${orgId}, ${entityId}, ${jeId}, ${acctAp}, 'THB', '0', '20000.00', '1', 'identity', 'system', '2026-12-22', '0', '20000.00')
        `.execute(ltx);
      });
      const insertBillDoc = async (docId: string, docNumber: string) => {
        await tx
          .insertInto("ops.commercial_documents")
          .values({
            id: docId,
            org_id: orgId,
            entity_id: entityId,
            doc_type: "bill",
            doc_number: docNumber,
            contact_id: vendorId,
            issue_date: "2026-12-22",
            tax_date: "2026-12-22",
            currency: "THB",
            fx_rate_date: "2026-12-22",
            subtotal_tx: "20000.00",
            grand_total_tx: "20000.00",
            open_balance_tx: "20000.00",
            grand_total_base: "20000.00",
            open_balance_base: "20000.00",
            pack_id: "pack.th",
            pack_version: "0.1.0",
            tax_regime: "vat_registered",
            journal_entry_id: jeId,
            issuer_snapshot_jsonb: JSON.stringify({ legalName: "Proc Test Co., Ltd." }),
          })
          .execute();
      };
      const docId1 = newUuidV7();
      const docId2 = newUuidV7();
      await insertBillDoc(docId1, "BILL-QTY-0001");
      await insertBillDoc(docId2, "BILL-QTY-0002");

      const linkInput = {
        orgId,
        entityId,
        draftId,
        fxRate: "1",
        links: [
          {
            documentLineNo: 1,
            purchaseOrderId: po.id,
            poLineId: lineId,
            matchedQty: "2",
            billedUnitPriceTx: "10000.00",
          },
        ],
      };
      const evalRes = await procSvc.evaluateAndLinkBillDraft(tx, linkInput);
      expect(evalRes.links[0]?.matchStatus).toBe("matched");

      // Commit path: unclamped increment written back at 6dp.
      const committed = await procSvc.commitBillLinksOnPost(tx, {
        entityId,
        draftId,
        documentId: docId1,
        approverUserId,
        approverRole: "admin",
      });
      expect(committed).toEqual({ linkedCount: 1, overriddenCount: 0 });
      expect(await readBilled()).toBe("2.000000");

      // Void path: clamped decrement back to zero.
      const released1 = await procSvc.releaseBillLinksOnVoid(tx, {
        entityId,
        documentId: docId1,
      });
      expect(released1).toBe(1);
      expect(await readBilled()).toBe("0.000000");

      // Clamp: an external downward adjustment below matched_qty must floor at
      // 0 on the void path — never negative (the DB CHECK qty_billed >= 0 is
      // the backstop; the helper's Decimal.max(0, ...) keeps the write valid).
      await procSvc.evaluateAndLinkBillDraft(tx, linkInput);
      await procSvc.commitBillLinksOnPost(tx, {
        entityId,
        draftId,
        documentId: docId2,
        approverUserId,
        approverRole: "admin",
      });
      expect(await readBilled()).toBe("2.000000");
      await tx
        .updateTable("ops.purchase_order_lines")
        .set({ qty_billed: "0.500000" })
        .where("id", "=", lineId)
        .execute();
      const released2 = await procSvc.releaseBillLinksOnVoid(tx, {
        entityId,
        documentId: docId2,
      });
      expect(released2).toBe(1);
      expect(await readBilled()).toBe("0.000000");

      // No-op guards: unknown document id, and a draft with no active links.
      const releasedNone = await procSvc.releaseBillLinksOnVoid(tx, {
        entityId,
        documentId: newUuidV7(),
      });
      expect(releasedNone).toBe(0);
      const emptyCommit = await procSvc.commitBillLinksOnPost(tx, {
        entityId,
        draftId: newUuidV7(),
        documentId: newUuidV7(),
        approverUserId,
        approverRole: "admin",
      });
      expect(emptyCommit).toEqual({ linkedCount: 0, overriddenCount: 0 });
    });
  });

  test("PostgreSQL MCP trigger enforces draft-only writes and blocks approvals/overrides", async () => {
    if (!zdb.mcpDb) return;

    const draftPoId = newUuidV7();
    await runInOrgTx(
      zdb.mcpDb,
      orgId,
      async (tx) => {
        // Allowed: MCP inserts a draft PO for its bound entity
        await tx
          .insertInto("ops.purchase_orders")
          .values({
            id: draftPoId,
            org_id: orgId,
            entity_id: entityId,
            po_number: `PO-MCP-${draftPoId.slice(-6)}`,
            status: "draft",
            vendor_id: vendorId,
            order_date: "2026-12-20",
            currency: "THB",
            fx_rate: "1",
            fx_rate_date: "2026-12-20",
            tax_regime: "vat_registered",
            pack_id: "pack.th",
            pack_version: "0.1.0",
            created_by_actor: "agent_mcp",
          })
          .execute();
      },
      { entityId },
    );

    // Blocked: MCP attempts to approve its own draft PO (runs in its own TX so Postgres rollback is clean)
    await expect(
      runInOrgTx(
        zdb.mcpDb,
        orgId,
        async (tx) => {
          await tx
            .updateTable("ops.purchase_orders")
            .set({ status: "approved", approved_by_user_id: approverUserId })
            .where("id", "=", draftPoId)
            .execute();
        },
        { entityId },
      ),
    ).rejects.toThrow("MCP_PROCUREMENT_DRAFT_ONLY");

    // RLS isolation: other org sees zero POs
    const otherOrgPos = await runInOrgTx(zdb.db, otherOrgId, (tx) =>
      procSvc.listPurchaseOrders(tx, entityId),
    );
    expect(otherOrgPos.length).toBe(0);
  });

  test("shared PO fetch-or-404 guard (fetchPoForUpdate): missing and foreign-entity POs throw PO_NOT_FOUND on all three transitions; close/cancel happy paths intact", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const poInput: Parameters<typeof procSvc.createPurchaseOrder>[1] = {
        orgId,
        entityId,
        vendorId,
        orderDate: "2026-12-21",
        currency: "THB",
        fxRate: "1",
        fxRateDate: "2026-12-21",
        fxRateSource: "system",
        taxRegime: "vat_registered",
        packId: "pack.th",
        packVersion: "0.1.0",
        estimatedTaxTx: "0.00",
        functionalScale: 2,
        createdByUserId: creatorUserId,
        createdByActor: `user:${creatorUserId}`,
        lines: [
          {
            itemId: goodsItemId,
            description: "A4 Copy Paper Box",
            accountId: expAcctId,
            qtyOrdered: "2",
            unitPriceTx: "500.00",
          },
        ],
      };

      // Approved PO closes (approved is in the closable set).
      const po1 = await procSvc.createPurchaseOrder(tx, poInput);
      await procSvc.submitPurchaseOrder(tx, { entityId, poId: po1.id });
      await procSvc.approvePurchaseOrder(tx, {
        orgId,
        entityId,
        poId: po1.id,
        approverUserId,
        approverRole: "admin",
      });
      const closed = await procSvc.closePurchaseOrder(tx, {
        entityId,
        poId: po1.id,
        reason: "Duplicate order",
      });
      expect(closed.status).toBe("closed");

      // Approved PO with no receipts/bills yet cancels.
      const po2 = await procSvc.createPurchaseOrder(tx, poInput);
      await procSvc.submitPurchaseOrder(tx, { entityId, poId: po2.id });
      await procSvc.approvePurchaseOrder(tx, {
        orgId,
        entityId,
        poId: po2.id,
        approverUserId,
        approverRole: "admin",
      });
      const cancelled = await procSvc.cancelPurchaseOrder(tx, {
        entityId,
        poId: po2.id,
        reason: "Ordered in error",
      });
      expect(cancelled.status).toBe("cancelled");

      // The deduped guard: a missing PO, or a real PO id under a foreign entity,
      // must throw PO_NOT_FOUND (404) on every transition method.
      const missingPoId = newUuidV7();
      const probes = [
        () => procSvc.markPurchaseOrderSent(tx, { entityId, poId: missingPoId }),
        () => procSvc.closePurchaseOrder(tx, { entityId, poId: missingPoId }),
        () => procSvc.cancelPurchaseOrder(tx, { entityId, poId: missingPoId }),
        () => procSvc.markPurchaseOrderSent(tx, { entityId: newUuidV7(), poId: po2.id }),
      ];
      for (const probe of probes) {
        let err: unknown;
        try {
          await probe();
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ProcurementDomainError);
        const domainErr = err as ProcurementDomainError;
        expect(domainErr.code).toBe("PO_NOT_FOUND");
        expect(domainErr.statusCode).toBe(404);
      }
    });
  });

  test("fetchPoForUpdate selectAll widening: the four converted PO transitions keep 404 + inline guard semantics; goods receipt happy path intact", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const poInput: Parameters<typeof procSvc.createPurchaseOrder>[1] = {
        orgId,
        entityId,
        vendorId,
        orderDate: "2026-12-29",
        currency: "THB",
        fxRate: "1",
        fxRateDate: "2026-12-29",
        fxRateSource: "system",
        taxRegime: "vat_registered",
        packId: "pack.th",
        packVersion: "0.1.0",
        estimatedTaxTx: "0.00",
        functionalScale: 2,
        createdByUserId: creatorUserId,
        createdByActor: `user:${creatorUserId}`,
        lines: [
          {
            itemId: goodsItemId,
            description: "A4 Copy Paper Box",
            accountId: expAcctId,
            qtyOrdered: "2",
            unitPriceTx: "500.00",
          },
        ],
      };
      const po = await procSvc.createPurchaseOrder(tx, poInput);
      const poLines = await tx
        .selectFrom("ops.purchase_order_lines")
        .select(["id"])
        .where("entity_id", "=", entityId)
        .where("purchase_order_id", "=", po.id)
        .execute();

      // The deduped guard: a missing PO, or a real PO id under a foreign entity,
      // must throw PO_NOT_FOUND (404) on every converted transition method.
      const missingPoId = newUuidV7();
      const receiptLines = [{ poLineId: newUuidV7(), qtyReceived: "1" }];
      const probes = [
        () => procSvc.submitPurchaseOrder(tx, { entityId, poId: missingPoId }),
        () =>
          procSvc.approvePurchaseOrder(tx, {
            orgId,
            entityId,
            poId: missingPoId,
            approverUserId,
            approverRole: "admin",
          }),
        () =>
          procSvc.updateOrRevisePurchaseOrder(tx, {
            orgId,
            entityId,
            poId: missingPoId,
            estimatedTaxTx: "0.00",
            functionalScale: 2,
            changedByUserId: creatorUserId,
            lines: poInput.lines,
          }),
        () =>
          procSvc.createGoodsReceipt(tx, {
            orgId,
            entityId,
            purchaseOrderId: missingPoId,
            receiptType: "receipt" as const,
            receiptDate: "2026-12-29",
            receivedByUserId: creatorUserId,
            lines: receiptLines,
          }),
        () => procSvc.submitPurchaseOrder(tx, { entityId: newUuidV7(), poId: po.id }),
        () =>
          procSvc.createGoodsReceipt(tx, {
            orgId,
            entityId: newUuidV7(),
            purchaseOrderId: po.id,
            receiptType: "receipt" as const,
            receiptDate: "2026-12-29",
            receivedByUserId: creatorUserId,
            lines: receiptLines,
          }),
      ];
      for (const probe of probes) {
        let err: unknown;
        try {
          await probe();
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ProcurementDomainError);
        const domainErr = err as ProcurementDomainError;
        expect(domainErr.code).toBe("PO_NOT_FOUND");
        expect(domainErr.statusCode).toBe(404);
      }

      // Inline guards unchanged: a draft PO cannot be received against.
      let err: unknown;
      try {
        await procSvc.createGoodsReceipt(tx, {
          orgId,
          entityId,
          purchaseOrderId: po.id,
          receiptType: "receipt",
          receiptDate: "2026-12-29",
          receivedByUserId: creatorUserId,
          lines: [{ poLineId: poLines[0]!.id, qtyReceived: "1" }],
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PO_NOT_RECEIVABLE");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Draft-only submit guard inline: pending PO cannot be resubmitted.
      const submitted = await procSvc.submitPurchaseOrder(tx, { entityId, poId: po.id });
      expect(submitted.status).toBe("pending_approval");
      err = undefined;
      try {
        await procSvc.submitPurchaseOrder(tx, { entityId, poId: po.id });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PO_INVALID_TRANSITION");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Editable-statuses guard inline: pending_approval POs cannot be edited/revised.
      err = undefined;
      try {
        await procSvc.updateOrRevisePurchaseOrder(tx, {
          orgId,
          entityId,
          poId: po.id,
          estimatedTaxTx: "0.00",
          functionalScale: 2,
          changedByUserId: creatorUserId,
          lines: [{ ...poInput.lines[0]!, id: poLines[0]!.id }],
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PO_NOT_EDITABLE");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Approved PO receives in full: receipt posts and the PO rolls up to received.
      await procSvc.approvePurchaseOrder(tx, {
        orgId,
        entityId,
        poId: po.id,
        approverUserId,
        approverRole: "admin",
      });
      const receipt = await procSvc.createGoodsReceipt(tx, {
        orgId,
        entityId,
        purchaseOrderId: po.id,
        receiptType: "receipt",
        receiptDate: "2026-12-29",
        receivedByUserId: creatorUserId,
        lines: [{ poLineId: poLines[0]!.id, qtyReceived: "2" }],
      });
      expect(receipt.poStatus).toBe("received");

      // Field-level DB assertions: the receipt row posted and the PO line net rolled up.
      const receiptRow = await tx
        .selectFrom("ops.goods_receipts")
        .select(["status", "purchase_order_id", "receipt_type"])
        .where("entity_id", "=", entityId)
        .where("id", "=", receipt.id)
        .executeTakeFirst();
      expect(receiptRow?.status).toBe("posted");
      expect(receiptRow?.purchase_order_id).toBe(po.id);
      expect(receiptRow?.receipt_type).toBe("receipt");
      const lineRow = await tx
        .selectFrom("ops.purchase_order_lines")
        .select(["qty_received_net"])
        .where("entity_id", "=", entityId)
        .where("id", "=", poLines[0]!.id)
        .executeTakeFirst();
      expect(Number(lineRow?.qty_received_net)).toBe(2);
    });
  });
});
