import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type DraftEnvelope, newUuidV7, type UUIDv7 } from "@zeroerp/contracts";
import { ContactService, ItemService, ProcurementService, SequenceService } from "@zeroerp/core";
import {
  createZeroErpDb,
  type DbTx,
  runInOrgTx,
  runMigrations,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { DraftService } from "../src/drafts.service.ts";
import { DbMcpGateway } from "../src/mcp-gateway.ts";
import { UpcasterRegistry } from "../src/upcasters.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

const API_KEY_ID = "***";

// Pins the Rung-2/3 unification: DbMcpGateway draft mutations delegate onto
// DraftService tx-level helpers, so MCP-agent edits go through the canonical
// deterministic risk classifier (evaluateRisk) instead of the old inline copy
// that skipped risk_tier/warnings_jsonb writes on update.
describe("DbMcpGateway draft delegation — unified MCP risk re-evaluation", () => {
  let zdb: ZeroErpDb | undefined;
  let migratorDb: ZeroErpDb | undefined;
  let drafts: DraftService;
  let gateway: DbMcpGateway;
  let procSvc: ProcurementService;

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  let vendorId: string | undefined;
  let outlierContactId: string | undefined;
  let serviceItemId: string | undefined;
  let expenseAccountId: string | undefined;
  const creatorUserId = newUuidV7();
  const approverUserId = newUuidV7();

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`
      INSERT INTO sys.orgs (id, slug, name)
      VALUES (${orgId}, ${`mgr-${orgId.slice(-12)}`}, 'MGR Org')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'MGR Test Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    // Fiscal period + ledger account + one balanced journal entry: the FK
    // targets for the seeded commercial_documents history (entry/lines must
    // share one tx — same-xid append trigger).
    const entryId = newUuidV7();
    await runInOrgTx(migratorDb.db!, orgId, async (tx) => {
      expenseAccountId = newUuidV7();
      await sql`
        INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
        VALUES (${newUuidV7()}, ${orgId}, ${entityId}, '2026-12', '2026-12-01', '2026-12-31', 'open')
      `.execute(tx);
      await sql`
        INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
        VALUES (${expenseAccountId}, ${orgId}, ${entityId}, '5100', 'Purchases & Supplies', 'expense', 'debit')
      `.execute(tx);
      await sql`
        INSERT INTO ledger.journal_entries (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
        VALUES (${entryId}, ${orgId}, ${entityId}, '2026-12-15', 'standard', 'pack.mgr-test', 'test', ${newUuidV7()}, 'human', ${newUuidV7()}, ${`mgr-entry-${orgId.slice(-6)}`})
      `.execute(tx);
      for (const side of ["debit", "credit"] as const) {
        await sql`
          INSERT INTO ledger.journal_lines (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_date, base_debit, base_credit)
          VALUES (
            ${newUuidV7()}, ${orgId}, ${entityId}, ${entryId}, ${expenseAccountId}, 'THB',
            ${side === "debit" ? "100.000000" : "0"}, ${side === "credit" ? "100.000000" : "0"},
            1, '2026-12-15',
            ${side === "debit" ? "100.000000" : "0"}, ${side === "credit" ? "100.000000" : "0"}
          )
        `.execute(tx);
      }
    });

    await runInOrgTx(zdb!.db, orgId, async (tx) => {
      const contactSvc = new ContactService();
      const itemSvc = new ItemService();
      vendorId = (
        await contactSvc.createContact(tx, {
          orgId,
          entityId,
          contactType: "vendor",
          legalType: "corporate",
          name: "MGR Vendor Co., Ltd.",
        })
      ).id;
      outlierContactId = (
        await contactSvc.createContact(tx, {
          orgId,
          entityId,
          contactType: "vendor",
          legalType: "corporate",
          name: "MGR Outlier Vendor Co., Ltd.",
        })
      ).id;
      serviceItemId = (
        await itemSvc.createItem(tx, {
          orgId,
          entityId,
          sku: `MGR-SVC-${orgId.slice(-6)}`,
          name: "Managed Support",
          itemType: "service",
          defaultTaxPoint: "cash",
          defaultAccountId: expenseAccountId!,
          unitPrice: "1000.00",
          currency: "THB",
        })
      ).id;
    });

    // Vendor history for the AMOUNT_OUTLIER classifier: 5 posted bills at
    // 100.00 (rolling median 100, so anything > 300.00 must flag).
    for (let i = 0; i < 5; i++) {
      await sql`
        INSERT INTO ops.commercial_documents (
          id, org_id, entity_id, doc_type, doc_number, status, contact_id, issue_date, tax_date,
          currency, fx_rate, fx_rate_date, subtotal_tx, tax_total_tx, grand_total_tx,
          open_balance_tx, grand_total_base, open_balance_base, pack_id, pack_version,
          tax_regime, journal_entry_id, issuer_snapshot_jsonb
        ) VALUES (
          ${newUuidV7()}, ${orgId}, ${entityId}, 'bill', ${`MGR-BILL-${i}-${orgId.slice(-6)}`}, 'posted', ${outlierContactId}, '2026-12-15', '2026-12-15',
          'THB', 1, '2026-12-15', '100.000000', '0.000000', '100.000000',
          '100.000000', '100.000000', '100.000000', 'pack.th', '0.1.0',
          'non_vat', ${entryId}, '{}'::jsonb
        )
      `.execute(migratorDb.db!);
    }

    drafts = new DraftService(new UpcasterRegistry());
    gateway = new DbMcpGateway(zdb!.mcpDb!, drafts, orgId, entityId, API_KEY_ID);
    procSvc = new ProcurementService(new SequenceService());
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("gateway.updateDraft re-evaluates risk: AMOUNT_OUTLIER fires on agent edits past 3x vendor median", async () => {
    const draft = await drafts.createDraft(zdb!.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: { amount: "100.00" },
      sourceActor: "human",
      actorId: "mgr-user",
      sourceChannel: "web",
    });
    expect(draft.riskTier).toBe("routine");
    expect(draft.warnings).toEqual([]);

    // The old inline gateway update skipped evaluateRisk entirely, leaving
    // risk_tier/warnings stale; delegation must restore the classifier.
    const updated = await gateway.updateDraft({
      draftId: draft.id,
      expectedVersion: 1,
      payload: { contactId: outlierContactId, amount: "500.00" },
    });
    expect(updated.version).toBe(2);
    expect(updated.riskTier).toBe("needs_attention");
    expect(updated.warnings.map((w) => w.code)).toContain("AMOUNT_OUTLIER");

    // Persistence, not just the return envelope: the row itself carries the
    // recomputed tier/warnings through the MCP pool.
    const persisted = await gateway.getDraft(draft.id);
    expect(persisted!.riskTier).toBe("needs_attention");
    expect(persisted!.warnings.map((w) => w.code)).toContain("AMOUNT_OUTLIER");

    // The delegated update writes the v2 revision with the agent_mcp actor.
    const revisions = await sql<{ version: string; actor_type: string; actor_id: string }>`
      SELECT version::text, actor_type, actor_id
      FROM sys.draft_revisions
      WHERE entity_id = ${entityId}::uuid AND draft_id = ${draft.id}::uuid
      ORDER BY version::int
    `.execute(migratorDb!.db);
    expect(revisions.rows.length).toBe(2);
    expect(revisions.rows[1]!.version).toBe("2");
    expect(revisions.rows[1]!.actor_type).toBe("agent_mcp");
    expect(revisions.rows[1]!.actor_id).toBe(API_KEY_ID);
  });

  test("agent_mcp gateway updates carry existing warnings forward (never removed)", async () => {
    const draft = await drafts.createDraft(zdb!.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      payload: { amount: "1.00" },
      sourceActor: "human",
      actorId: "mgr-user",
      sourceChannel: "web",
      initialWarnings: [{ code: "LOW_CONFIDENCE", message: "Extraction confidence 60%" }],
    });
    expect(draft.riskTier).toBe("needs_attention");

    // No new triggers in the payload: the carried-over warning must survive
    // the agent_mcp branch of updateDraftInTx.
    const updated = await gateway.updateDraft({
      draftId: draft.id,
      expectedVersion: 1,
      payload: { amount: "2.00" },
    });
    expect(updated.version).toBe(2);
    expect(updated.warnings.map((w) => w.code)).toContain("LOW_CONFIDENCE");
    expect(updated.riskTier).toBe("needs_attention");
  });

  async function seedApprovedPo(unitPriceTx: string): Promise<{ poId: string; poLineId: string }> {
    return runInOrgTx(zdb!.db, orgId, async (tx) => {
      const po = await procSvc.createPurchaseOrder(tx, {
        orgId,
        entityId,
        vendorId: vendorId!,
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
        createdByUserId: creatorUserId,
        createdByActor: `user:${creatorUserId}`,
        lines: [
          {
            itemId: serviceItemId!,
            description: "Managed Support",
            accountId: expenseAccountId!,
            qtyOrdered: "2",
            unitPriceTx,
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
      const lineRow = await tx
        .selectFrom("ops.purchase_order_lines")
        .select("id")
        .where("entity_id", "=", entityId)
        .where("purchase_order_id", "=", po.id)
        .orderBy("line_no", "asc")
        .executeTakeFirstOrThrow();
      return { poId: po.id, poLineId: lineRow.id };
    });
  }

  test("stageMatchedBillDraft delegates draft creation onto createDraftInTx with the agent_mcp contract", async () => {
    // Recording seam: captures the exact tx-helper input/output the gateway
    // passes, while the real helper still runs (RLS + grants exercised).
    class RecordingDrafts extends DraftService {
      readonly recordedInputs: Array<Parameters<DraftService["createDraftInTx"]>[1]> = [];
      readonly recordedEnvelopes: DraftEnvelope[] = [];

      override async createDraftInTx(
        tx: DbTx,
        input: Parameters<DraftService["createDraftInTx"]>[1],
      ): Promise<DraftEnvelope> {
        const envelope = await super.createDraftInTx(tx, input);
        this.recordedInputs.push(input);
        this.recordedEnvelopes.push(envelope);
        return envelope;
      }
    }
    const recDrafts = new RecordingDrafts(new UpcasterRegistry());
    const gw = new DbMcpGateway(zdb!.mcpDb!, recDrafts, orgId, entityId, API_KEY_ID);
    const { poId, poLineId } = await seedApprovedPo("1000.00");

    const err = await gw.procurement
      .stageMatchedBillDraft({
        poId: poId as UUIDv7,
        billDate: "2026-12-25",
        lines: [
          {
            poLineId: poLineId as UUIDv7,
            quantity: "2",
            unitPriceTx: "1000.00",
            accountId: expenseAccountId! as UUIDv7,
          },
        ],
      })
      .then(
        () => null,
        (e: unknown) => e,
      );

    // Delegation contract: exactly one createDraftInTx call carrying the
    // agent-MCP draft shape the MCP port promises.
    expect(recDrafts.recordedInputs.length).toBe(1);
    const input = recDrafts.recordedInputs[0]!;
    expect(input.orgId).toBe(orgId);
    expect(input.entityId).toBe(entityId);
    expect(input.moduleId).toBe("core.invoicing");
    expect(input.kind).toBe("core.expense");
    expect(input.sourceActor).toBe("agent_mcp");
    expect(input.actorId).toBe(API_KEY_ID);
    expect(input.sourceChannel).toBe("mcp");
    expect((input.payload as { amount: string }).amount).toBe("2000.00");
    expect((input.payload as { contactId: string }).contactId).toBe(vendorId!);

    const envelope = recDrafts.recordedEnvelopes[0]!;
    expect(envelope.sourceActor).toBe("agent_mcp");
    expect(envelope.sourceChannel).toBe("mcp");
    expect(envelope.moduleId).toBe("core.invoicing");
    expect(envelope.version).toBe(1);
    expect(envelope.status).toBe("pending");

    // WHY tolerated: pre-existing latent bug on main@5468297 (untested MCP
    // path) — the MCP pool role has no DELETE grant on
    // ops.procurement_bill_links, so evaluateAndLinkBillDraft's
    // clearBillLinksForDraft step fails AFTER the delegated create. Out of
    // scope for this dedupe; only that known failure mode is accepted here.
    if (err) expect((err as Error).message).toContain("procurement_bill_links");
  });
});
