import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  runInOrgTx,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { ContactService } from "../src/contacts.service.ts";
import { ProcurementDomainError, ProcurementService } from "../src/procurement.service.ts";
import { ProcurementSourcingService } from "../src/procurement-sourcing.service.ts";
import { SequenceService } from "../src/sequences.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

/**
 * Behavioral guard for task zf-hdz-23fff967: the four approval/budget workflow
 * blocks deduped onto shared helpers in procurement.service.ts must keep the
 * exact workflow semantics on BOTH the PO and PR paths:
 *
 *  - SoD solo-owner fallback (countActiveApproverUsers): owner self-approval is
 *    allowed only when the org has <= 1 active user with owner/admin/accountant
 *    roles; otherwise 403 SOD_SELF_APPROVAL_FORBIDDEN.
 *  - Budget overrun escalation (applyBudgetImpact): policy "escalate" bumps
 *    required_approval_role and stamps budget_warning_jsonb (PR path via the
 *    sourcing service delegation).
 *  - Status writes (setApprovalStatus): submit stamps pending_approval +
 *    required_approval_role; approve stamps approved + approved_by_user_id +
 *    approved_at — on both ops.purchase_orders and ops.purchase_requisitions.
 */
describe("@zeroerp/core approval workflow dedupe (SoD solo-owner + budget escalation + status stamps)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;

  const seqSvc = new SequenceService();
  const procSvc = new ProcurementService(seqSvc);
  const sourcingSvc = new ProcurementSourcingService(seqSvc, procSvc);
  const contactSvc = new ContactService();

  const runSuffix = newUuidV7().slice(-12);

  // Org A: creator(owner) + second(admin), both active memberships -> the
  // approver-count query returns 2 -> owner self-approval must be blocked.
  const orgBlocked = newUuidV7();
  const entityBlocked = newUuidV7();
  const creatorId = newUuidV7();
  const secondId = newUuidV7();

  // Org B: exactly one active owner-role member -> count 1 -> solo-owner
  // self-approval must be allowed.
  const orgSolo = newUuidV7();
  const entitySolo = newUuidV7();
  const soloOwnerId = newUuidV7();
  const outsiderId = newUuidV7();

  let vendorBlocked = "";
  let vendorSolo = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`
      INSERT INTO sys.orgs (id, slug, name)
      VALUES
        (${orgBlocked}, ${`wf-blocked-${runSuffix}`}, 'WF Blocked Org'),
        (${orgSolo}, ${`wf-solo-${runSuffix}`}, 'WF Solo Org')
    `.execute(migratorDb.db);

    const passwordHash = "workflow-dedupe-test-hash";
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES
        (${creatorId}, ${`wf-creator-${runSuffix}@zeroerp.test`}, ${`wf-creator-${runSuffix}@zeroerp.test`}, ${passwordHash}, 'WF Creator'),
        (${secondId}, ${`wf-second-${runSuffix}@zeroerp.test`}, ${`wf-second-${runSuffix}@zeroerp.test`}, ${passwordHash}, 'WF Second'),
        (${soloOwnerId}, ${`wf-solo-${runSuffix}@zeroerp.test`}, ${`wf-solo-${runSuffix}@zeroerp.test`}, ${passwordHash}, 'WF Solo Owner'),
        (${outsiderId}, ${`wf-outsider-${runSuffix}@zeroerp.test`}, ${`wf-outsider-${runSuffix}@zeroerp.test`}, ${passwordHash}, 'WF Outsider')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES
        (${entityBlocked}, ${orgBlocked}, 'WF Blocked Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
        (${entitySolo}, ${orgSolo}, 'WF Solo Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    // Memberships drive countActiveApproverUsers: org A = 2 approver-role users
    // (owner + admin slugs), org B = 1 (the solo owner).
    await seedOrgMemberWithRole(migratorDb.db, orgBlocked, creatorId, "owner");
    await seedOrgMemberWithRole(migratorDb.db, orgBlocked, secondId, "admin");
    await seedOrgMemberWithRole(migratorDb.db, orgSolo, soloOwnerId, "owner");

    await runInOrgTx(zdb.db, orgBlocked, async (tx) => {
      const v = await contactSvc.createContact(tx, {
        orgId: orgBlocked,
        entityId: entityBlocked,
        contactType: "vendor",
        legalType: "corporate",
        name: "WF Blocked Vendor Co., Ltd.",
        paymentTermsDays: 30,
        paymentTermsLabel: "Net 30",
      });
      vendorBlocked = v.id;
      await procSvc.upsertSettings(tx, {
        orgId: orgBlocked,
        entityId: entityBlocked,
        priceVariancePct: "0",
        priceVarianceAbsBase: "0",
        qtyVariancePct: "0",
        maxOverReceiptPct: "0",
        requireSod: true,
        budgetOverrunPolicy: "escalate",
      });
    });
    await runInOrgTx(zdb.db, orgSolo, async (tx) => {
      const v = await contactSvc.createContact(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        contactType: "vendor",
        legalType: "corporate",
        name: "WF Solo Vendor Co., Ltd.",
        paymentTermsDays: 30,
        paymentTermsLabel: "Net 30",
      });
      vendorSolo = v.id;
      await procSvc.upsertSettings(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        priceVariancePct: "0",
        priceVarianceAbsBase: "0",
        qtyVariancePct: "0",
        maxOverReceiptPct: "0",
        requireSod: true,
        budgetOverrunPolicy: "warn",
      });
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("SoD blocks owner self-approval when the org has >1 active approver-role user (PO + PR)", async () => {
    await runInOrgTx(zdb.db, orgBlocked, async (tx) => {
      // PR path: approveRequisition -> this.procurement.countActiveApproverUsers.
      const pr = await sourcingSvc.createRequisition(tx, {
        orgId: orgBlocked,
        entityId: entityBlocked,
        requestDate: "2026-12-20",
        currency: "THB",
        fxRate: "1",
        functionalScale: 2,
        requesterUserId: creatorId,
        createdByActor: `user:${creatorId}`,
        lines: [
          { description: "A4 Copy Paper Box", qtyRequested: "10", estimatedUnitPriceTx: "50.00" },
        ],
      });
      await sourcingSvc.submitRequisition(tx, { entityId: entityBlocked, prId: pr.id });

      let err: unknown;
      try {
        await sourcingSvc.approveRequisition(tx, {
          orgId: orgBlocked,
          entityId: entityBlocked,
          prId: pr.id,
          approverUserId: creatorId,
          approverRole: "owner",
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("SOD_SELF_APPROVAL_FORBIDDEN");
      expect((err as ProcurementDomainError).statusCode).toBe(403);

      // PO path: approvePurchaseOrder -> enforceSodOrSoloOwner -> shared count.
      const po = await procSvc.createPurchaseOrder(tx, {
        orgId: orgBlocked,
        entityId: entityBlocked,
        vendorId: vendorBlocked,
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
        createdByUserId: creatorId,
        createdByActor: `user:${creatorId}`,
        lines: [{ description: "A4 Copy Paper Box", qtyOrdered: "10", unitPriceTx: "50.00" }],
      });
      await procSvc.submitPurchaseOrder(tx, { entityId: entityBlocked, poId: po.id });

      err = undefined;
      try {
        await procSvc.approvePurchaseOrder(tx, {
          orgId: orgBlocked,
          entityId: entityBlocked,
          poId: po.id,
          approverUserId: creatorId,
          approverRole: "owner",
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("SOD_SELF_APPROVAL_FORBIDDEN");
      expect((err as ProcurementDomainError).statusCode).toBe(403);
    });
  });

  test("solo-owner org (<=1 active approver-role user) allows owner self-approval (PO + PR) with approved stamps", async () => {
    await runInOrgTx(zdb.db, orgSolo, async (tx) => {
      // PR path: requester === approver, role owner, count(orgSolo) === 1 -> allowed.
      const pr = await sourcingSvc.createRequisition(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        requestDate: "2026-12-21",
        currency: "THB",
        fxRate: "1",
        functionalScale: 2,
        requesterUserId: soloOwnerId,
        createdByActor: `user:${soloOwnerId}`,
        lines: [
          { description: "Standing Desk", qtyRequested: "2", estimatedUnitPriceTx: "6000.00" },
        ],
      });
      await sourcingSvc.submitRequisition(tx, { entityId: entitySolo, prId: pr.id });
      const approved = await sourcingSvc.approveRequisition(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        prId: pr.id,
        approverUserId: soloOwnerId,
        approverRole: "owner",
      });
      expect(approved.status).toBe("approved");

      const prRow = await tx
        .selectFrom("ops.purchase_requisitions")
        .select(["status", "required_approval_role", "approved_by_user_id", "approved_at"])
        .where("entity_id", "=", entitySolo)
        .where("id", "=", pr.id)
        .executeTakeFirstOrThrow();
      expect(prRow.status).toBe("approved");
      expect(prRow.approved_by_user_id).toBe(soloOwnerId);
      expect(prRow.approved_at).toBeTruthy();

      // PO path: same solo-owner fallback through enforceSodOrSoloOwner.
      const po = await procSvc.createPurchaseOrder(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        vendorId: vendorSolo,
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
        createdByUserId: soloOwnerId,
        createdByActor: `user:${soloOwnerId}`,
        lines: [{ description: "Standing Desk", qtyOrdered: "2", unitPriceTx: "6000.00" }],
      });
      await procSvc.submitPurchaseOrder(tx, { entityId: entitySolo, poId: po.id });
      const poApproved = await procSvc.approvePurchaseOrder(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        poId: po.id,
        approverUserId: soloOwnerId,
        approverRole: "owner",
      });
      expect(poApproved.status).toBe("approved");

      const poRow = await tx
        .selectFrom("ops.purchase_orders")
        .select(["status", "required_approval_role", "approved_by_user_id", "approved_at"])
        .where("entity_id", "=", entitySolo)
        .where("id", "=", po.id)
        .executeTakeFirstOrThrow();
      expect(poRow.status).toBe("approved");
      expect(poRow.approved_by_user_id).toBe(soloOwnerId);
      expect(poRow.approved_at).toBeTruthy();
    });
  });

  test("PR budget overrun with policy escalate bumps required role, stamps warning, and gates approval (applyBudgetImpact via sourcing)", async () => {
    await runInOrgTx(zdb.db, orgBlocked, async (tx) => {
      // Base bracket: PRs up to 50k require admin; the 40k Cloud overrun will
      // escalate to owner via the shared applyBudgetImpact loop.
      await procSvc.replaceApprovalRules(tx, {
        orgId: orgBlocked,
        entityId: entityBlocked,
        rules: [
          {
            docType: "purchase_requisition",
            minAmountBase: "0",
            maxAmountBase: "50000",
            requiredRole: "admin",
          },
        ],
      });

      // Enable ext.budgets with a 30,000 THB Cloud line for 2026-12.
      await tx
        .insertInto("sys.org_modules")
        .values({
          org_id: orgBlocked,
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
          org_id: orgBlocked,
          entity_id: entityBlocked,
          module_id: "ext.budgets",
          record_type: "budget_line",
          schema_version: 1,
          unique_key: `2026-12:cloud-wf-${runSuffix}`,
          sort_key: `2026-12:cloud-wf-${runSuffix}`,
          data_jsonb: JSON.stringify({
            periodMonth: "2026-12",
            category: "Cloud",
            currency: "THB",
            limitAmount: "30000.00",
          }),
        })
        .execute();

      // 40,000 THB PR in the Cloud category for 2026-12 -> overrun.
      const pr = await sourcingSvc.createRequisition(tx, {
        orgId: orgBlocked,
        entityId: entityBlocked,
        requestDate: "2026-12-22",
        currency: "THB",
        fxRate: "1",
        functionalScale: 2,
        requesterUserId: creatorId,
        createdByActor: `user:${creatorId}`,
        lines: [
          {
            description: "Annual Cloud Cluster",
            qtyRequested: "1",
            estimatedUnitPriceTx: "40000.00",
            budgetCategory: "Cloud",
          },
        ],
      });

      const prRow = await tx
        .selectFrom("ops.purchase_requisitions")
        .select(["required_approval_role", "budget_warning_jsonb"])
        .where("entity_id", "=", entityBlocked)
        .where("id", "=", pr.id)
        .executeTakeFirstOrThrow();
      // Base bracket admin, escalated to owner by the budget overrun.
      expect(prRow.required_approval_role).toBe("owner");
      expect(prRow.budget_warning_jsonb).toBeTruthy();

      await sourcingSvc.submitRequisition(tx, { entityId: entityBlocked, prId: pr.id });

      // Admin is rejected: overrun escalated the required role to owner.
      let err: unknown;
      try {
        await sourcingSvc.approveRequisition(tx, {
          orgId: orgBlocked,
          entityId: entityBlocked,
          prId: pr.id,
          approverUserId: secondId,
          approverRole: "admin",
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("APPROVAL_ROLE_INSUFFICIENT");
      expect((err as ProcurementDomainError).statusCode).toBe(403);

      // Owner (a separate user, so SoD does not apply) approves.
      const approved = await sourcingSvc.approveRequisition(tx, {
        orgId: orgBlocked,
        entityId: entityBlocked,
        prId: pr.id,
        approverUserId: secondId,
        approverRole: "owner",
      });
      expect(approved.status).toBe("approved");
    });
  });

  test("setApprovalStatus stamps pending_approval on submit and approved on approve (PO + PR)", async () => {
    await runInOrgTx(zdb.db, orgSolo, async (tx) => {
      // PR: submit stamps pending_approval + bracket role; approve stamps the
      // approver + timestamp (default bracket role: accountant, no rules seeded).
      const pr = await sourcingSvc.createRequisition(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        requestDate: "2026-12-23",
        currency: "THB",
        fxRate: "1",
        functionalScale: 2,
        requesterUserId: soloOwnerId,
        createdByActor: `user:${soloOwnerId}`,
        lines: [{ description: "Monitor Arm", qtyRequested: "4", estimatedUnitPriceTx: "1500.00" }],
      });
      const submitted = await sourcingSvc.submitRequisition(tx, {
        entityId: entitySolo,
        prId: pr.id,
      });
      expect(submitted.status).toBe("pending_approval");
      expect(submitted.requiredApprovalRole).toBe("accountant");

      const prPending = await tx
        .selectFrom("ops.purchase_requisitions")
        .select(["status", "required_approval_role", "approved_by_user_id", "approved_at"])
        .where("entity_id", "=", entitySolo)
        .where("id", "=", pr.id)
        .executeTakeFirstOrThrow();
      expect(prPending.status).toBe("pending_approval");
      expect(prPending.required_approval_role).toBe("accountant");
      expect(prPending.approved_by_user_id).toBeNull();
      expect(prPending.approved_at).toBeNull();

      await sourcingSvc.approveRequisition(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        prId: pr.id,
        approverUserId: outsiderId,
        approverRole: "accountant",
      });
      const prApproved = await tx
        .selectFrom("ops.purchase_requisitions")
        .select(["status", "approved_by_user_id", "approved_at"])
        .where("entity_id", "=", entitySolo)
        .where("id", "=", pr.id)
        .executeTakeFirstOrThrow();
      expect(prApproved.status).toBe("approved");
      expect(prApproved.approved_by_user_id).toBe(outsiderId);
      expect(prApproved.approved_at).toBeTruthy();

      // PO: same stamps on ops.purchase_orders.
      const po = await procSvc.createPurchaseOrder(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        vendorId: vendorSolo,
        orderDate: "2026-12-23",
        currency: "THB",
        fxRate: "1",
        fxRateDate: "2026-12-23",
        fxRateSource: "system",
        taxRegime: "vat_registered",
        packId: "pack.th",
        packVersion: "0.1.0",
        estimatedTaxTx: "0.00",
        functionalScale: 2,
        createdByUserId: soloOwnerId,
        createdByActor: `user:${soloOwnerId}`,
        lines: [{ description: "Monitor Arm", qtyOrdered: "4", unitPriceTx: "1500.00" }],
      });
      const poSubmitted = await procSvc.submitPurchaseOrder(tx, {
        entityId: entitySolo,
        poId: po.id,
      });
      expect(poSubmitted.status).toBe("pending_approval");
      expect(poSubmitted.requiredApprovalRole).toBe("accountant");

      const poPending = await tx
        .selectFrom("ops.purchase_orders")
        .select(["status", "required_approval_role", "approved_by_user_id", "approved_at"])
        .where("entity_id", "=", entitySolo)
        .where("id", "=", po.id)
        .executeTakeFirstOrThrow();
      expect(poPending.status).toBe("pending_approval");
      expect(poPending.required_approval_role).toBe("accountant");
      expect(poPending.approved_by_user_id).toBeNull();
      expect(poPending.approved_at).toBeNull();

      await procSvc.approvePurchaseOrder(tx, {
        orgId: orgSolo,
        entityId: entitySolo,
        poId: po.id,
        approverUserId: outsiderId,
        approverRole: "accountant",
      });
      const poApproved = await tx
        .selectFrom("ops.purchase_orders")
        .select(["status", "approved_by_user_id", "approved_at"])
        .where("entity_id", "=", entitySolo)
        .where("id", "=", po.id)
        .executeTakeFirstOrThrow();
      expect(poApproved.status).toBe("approved");
      expect(poApproved.approved_by_user_id).toBe(outsiderId);
      expect(poApproved.approved_at).toBeTruthy();
    });
  });
});
