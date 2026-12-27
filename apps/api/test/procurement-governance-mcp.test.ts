import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { newUuidV7 } from "@zeroerp/contracts";
import { budgetsModule, coreProcurementModule } from "@zeroerp/core";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx, runMigrations, sql } from "@zeroerp/db";
import { buildZeroErpMcpTools } from "@zeroerp/mcp";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

describe("Procurement Milestone 3 (Approval Rules, ext.budgets Spend Checks, Overview, MCP Tools & Skills)", () => {
  let runtime: ZeroErpRuntime;
  let migratorDb: ReturnType<typeof createZeroErpDb>;

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const creatorId = newUuidV7();
  const approverId = newUuidV7();
  const expAcctId = newUuidV7();
  let vendorId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
      modules: [budgetsModule],
    });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`m3-org-${orgId.slice(-12)}`}, 'M3 Governance Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Governance Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
      VALUES (${expAcctId}, ${orgId}, ${entityId}, '5100', 'Cloud & Software', 'expense', 'debit')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const v = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Cloud Vendor Pte Ltd",
      });
      vendorId = v.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  test("tiered RBAC approval brackets + ext.budgets overrun escalation + overview KPIs", async () => {
    // 1. Configure tiered approval brackets and budget escalation policy
    await runInOrgTx(runtime.db.db, orgId, async (tx) => {
      await runtime.procurement.upsertSettings(tx, {
        orgId,
        entityId,
        priceVariancePct: "0",
        priceVarianceAbsBase: "0",
        qtyVariancePct: "0",
        maxOverReceiptPct: "0",
        requireSod: true,
        budgetOverrunPolicy: "escalate",
      });

      const rules = await runtime.procurement.replaceApprovalRules(tx, {
        orgId,
        entityId,
        rules: [
          {
            docType: "purchase_order",
            minAmountBase: "0",
            maxAmountBase: "10000",
            requiredRole: "accountant",
          },
          {
            docType: "purchase_order",
            minAmountBase: "10000.01",
            maxAmountBase: "50000",
            requiredRole: "admin",
          },
          {
            docType: "purchase_order",
            minAmountBase: "50000.01",
            maxAmountBase: null,
            requiredRole: "owner",
          },
        ],
      });
      expect(rules.length).toBe(3);

      // Before ext.budgets is enabled, checkBudgetImpact gracefully returns enabled: false
      const disabledCheck = await runtime.procurement.checkBudgetImpact(tx, {
        orgId,
        entityId,
        periodMonth: "2026-12",
        category: "Cloud",
        proposedAmountBase: "40000.00",
      });
      expect(disabledCheck.enabled).toBe(false);
      expect(disabledCheck.exceeded).toBe(false);
    });

    // 2. Enable ext.budgets and insert a 30,000 THB budget line for 2026-12 Cloud
    await runInOrgTx(runtime.db.db, orgId, async (tx) => {
      await tx
        .insertInto("sys.org_modules")
        .values({
          org_id: orgId,
          module_id: "ext.budgets",
          enabled: true,
          builtin: false,
          config_jsonb: "{}",
          enabled_at: new Date(),
        })
        .execute();

      await tx
        .insertInto("ops.module_records")
        .values({
          id: newUuidV7(),
          org_id: orgId,
          entity_id: entityId,
          module_id: "ext.budgets",
          record_type: "budget_line",
          schema_version: 1,
          unique_key: "2026-12:cloud",
          sort_key: "2026-12:cloud",
          data_jsonb: JSON.stringify({
            periodMonth: "2026-12",
            category: "Cloud",
            currency: "THB",
            limitAmount: "30000.00",
          }),
        })
        .execute();
    });

    // 3. Create 40,000 THB PO in Cloud category:
    //    Base bracket (10k..50k) -> 'admin', escalated by budget overrun (> 30k) -> 'owner'!
    const po = await runtime.procurementOrchestrator.createPurchaseOrder({
      orgId,
      entityId,
      vendorId,
      orderDate: "2026-12-20",
      currency: "THB",
      createdByUserId: creatorId,
      createdByActor: `user:${creatorId}`,
      lines: [
        {
          description: "Annual Cloud Cluster",
          qtyOrdered: "1",
          unitPriceTx: "40000.00",
          budgetCategory: "Cloud",
        },
      ],
    });

    await runInOrgTx(runtime.db.db, orgId, async (tx) => {
      const detail = await runtime.procurement.getPurchaseOrder(tx, entityId, po.id);
      expect(detail?.header.required_approval_role).toBe("owner");
      expect(detail?.header.budget_warning_jsonb).toBeTruthy();

      await runtime.procurement.submitPurchaseOrder(tx, { entityId, poId: po.id });

      // Overview shows 1 pending PO approval
      const overview = await runtime.procurement.getOverview(tx, entityId);
      expect(overview.kpis.pendingPoApprovalsCount).toBe(1);

      // Admin is rejected because overrun escalated required role to owner
      await expect(
        runtime.procurement.approvePurchaseOrder(tx, {
          orgId,
          entityId,
          poId: po.id,
          approverUserId: approverId,
          approverRole: "admin",
        }),
      ).rejects.toThrow("APPROVAL_ROLE_INSUFFICIENT");

      // Owner succeeds
      await runtime.procurement.approvePurchaseOrder(tx, {
        orgId,
        entityId,
        poId: po.id,
        approverUserId: approverId,
        approverRole: "owner",
      });
    });
  });

  test("coreProcurementModule skill + 11 MCP procurement tools execute safely under zeroerp_mcp_ro_draft", async () => {
    expect(coreProcurementModule.skills?.some((s) => s.id === "procurement-p2p")).toBe(true);

    const gateway = runtime.createMcpGateway(orgId, entityId, "test-key");
    const tools = buildZeroErpMcpTools(gateway, { publicOrigin: "http://localhost:3000" });
    const toolMap = new Map(tools.map((t) => [t.name, t]));

    for (const expected of [
      "list_purchase_orders",
      "get_purchase_order",
      "draft_purchase_order",
      "list_goods_receipts",
      "list_vendor_catalog",
      "list_purchase_requisitions",
      "draft_purchase_requisition",
      "list_rfqs",
      "get_rfq_comparison",
      "draft_rfq_quote",
      "stage_matched_bill_draft",
    ]) {
      expect(toolMap.has(expected)).toBe(true);
    }

    const mcpCtx = { gateway };

    // Draft a PR via MCP
    const prRes = await toolMap.get("draft_purchase_requisition")!.execute(
      {
        requestDate: "2026-12-25",
        currency: "THB",
        department: "Engineering",
        lines: [{ description: "USB-C Docks", qtyRequested: "5", estimatedUnitPriceTx: "2500.00" }],
      },
      mcpCtx,
    );
    expect(prRes.markdown).toContain("PR-AI-");

    // Draft a PO via MCP
    const poRes = await toolMap.get("draft_purchase_order")!.execute(
      {
        vendorId,
        orderDate: "2026-12-25",
        currency: "THB",
        lines: [
          {
            description: "GPU Workstation",
            accountId: expAcctId,
            matchMode: "three_way",
            qtyOrdered: "1",
            unitPriceTx: "120000.00",
          },
        ],
      },
      mcpCtx,
    );
    expect(poRes.markdown).toContain("PO-AI-");

    // List POs via MCP
    const listRes = await toolMap.get("list_purchase_orders")!.execute({}, mcpCtx);
    expect(listRes.markdown).toContain("PO-AI-");
  });
});
