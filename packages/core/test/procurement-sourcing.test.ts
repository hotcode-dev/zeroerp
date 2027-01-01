import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runInOrgTx, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import { ContactService } from "../src/contacts.service.ts";
import { ProcurementDomainError, ProcurementService } from "../src/procurement.service.ts";
import { ProcurementSourcingService } from "../src/procurement-sourcing.service.ts";
import { SequenceService } from "../src/sequences.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

/**
 * Guard for task zf-hdz-76059d7d: the 3x byte-identical RFQ fetch-or-404
 * guard in markRfqSent / recordVendorQuote / closeOrCancelRfq was deduped
 * onto the file-local private helper fetchRfqForUpdate (Ponytail Rung 2),
 * mirroring fetchPoForUpdate in procurement.service.ts. No behavior change:
 * RFQ_NOT_FOUND (404) must keep surfacing from every guarded transition,
 * and each method's post-guard status-transition logic must stay intact.
 */
describe("@zeroerp/core Procurement Sourcing (RFQ transitions + shared fetch-or-404 guard)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;

  const seqSvc = new SequenceService();
  const procSvc = new ProcurementService(seqSvc);
  const sourcingSvc = new ProcurementSourcingService(seqSvc, procSvc);
  const contactSvc = new ContactService();

  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const creatorUserId = newUuidV7();

  let vendorId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`
      INSERT INTO sys.orgs (id, slug, name)
      VALUES (${orgId}, ${`sourcing-org-${orgId.slice(-12)}`}, 'Sourcing Test Org')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Sourcing Test Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const v = await contactSvc.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Sourcing Vendor Co., Ltd.",
        paymentTermsDays: 30,
        paymentTermsLabel: "Net 30",
      });
      vendorId = v.id;
    });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("RFQ status transitions route through the shared guard with post-guard logic intact", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const rfqInput = {
        orgId,
        entityId,
        title: "Office supplies RFQ",
        issueDate: "2026-12-29",
        currency: "THB" as const,
        createdByActor: `user:${creatorUserId}`,
        vendorIds: [vendorId],
        lines: [{ description: "A4 Copy Paper Box", qtyRequested: "10" }],
      };

      // Draft RFQ can be marked sent (guard passes, draft check passes).
      const rfq1 = await sourcingSvc.createRfq(tx, rfqInput);
      const sent = await sourcingSvc.markRfqSent(tx, { entityId, rfqId: rfq1.id });
      expect(sent.status).toBe("sent");

      // Post-guard logic intact: re-sending a sent RFQ is rejected 422.
      let err: unknown;
      try {
        await sourcingSvc.markRfqSent(tx, { entityId, rfqId: rfq1.id });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("RFQ_INVALID_TRANSITION");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Vendor quote on a sent RFQ records with the correct total.
      const rfqLines = await tx
        .selectFrom("ops.rfq_lines")
        .select(["id"])
        .where("entity_id", "=", entityId)
        .where("rfq_id", "=", rfq1.id)
        .execute();
      const quote = await sourcingSvc.recordVendorQuote(tx, {
        orgId,
        entityId,
        rfqId: rfq1.id,
        vendorId,
        quoteDate: "2026-12-29",
        currency: "THB",
        createdByActor: `user:${creatorUserId}`,
        lines: [{ rfqLineId: rfqLines[0]!.id, unitPriceTx: "150.00", qtyOffered: "2" }],
      });
      expect(quote.totalTx).toBe("300.00");

      // Post-guard logic intact: a quote line from another RFQ is rejected 422.
      err = undefined;
      try {
        await sourcingSvc.recordVendorQuote(tx, {
          orgId,
          entityId,
          rfqId: rfq1.id,
          vendorId,
          quoteDate: "2026-12-29",
          currency: "THB",
          createdByActor: `user:${creatorUserId}`,
          lines: [{ rfqLineId: newUuidV7(), unitPriceTx: "150.00", qtyOffered: "2" }],
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("RFQ_LINE_NOT_FOUND");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Closed RFQ stops accepting quotes (post-guard check intact).
      const rfq2 = await sourcingSvc.createRfq(tx, rfqInput);
      const closed = await sourcingSvc.closeOrCancelRfq(tx, {
        entityId,
        rfqId: rfq2.id,
        status: "closed",
      });
      expect(closed.status).toBe("closed");
      err = undefined;
      try {
        await sourcingSvc.recordVendorQuote(tx, {
          orgId,
          entityId,
          rfqId: rfq2.id,
          vendorId,
          quoteDate: "2026-12-29",
          currency: "THB",
          createdByActor: `user:${creatorUserId}`,
          lines: [{ rfqLineId: rfqLines[0]!.id, unitPriceTx: "150.00", qtyOffered: "2" }],
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("RFQ_NOT_ACCEPTING_QUOTES");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Cancel path works too.
      const rfq3 = await sourcingSvc.createRfq(tx, rfqInput);
      const cancelled = await sourcingSvc.closeOrCancelRfq(tx, {
        entityId,
        rfqId: rfq3.id,
        status: "cancelled",
      });
      expect(cancelled.status).toBe("cancelled");
    });
  });

  test("shared RFQ fetch-or-404 guard (fetchRfqForUpdate): missing and foreign-entity RFQs throw RFQ_NOT_FOUND on all three transitions", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const rfq = await sourcingSvc.createRfq(tx, {
        orgId,
        entityId,
        title: "Guard probe RFQ",
        issueDate: "2026-12-29",
        currency: "THB",
        createdByActor: `user:${creatorUserId}`,
        vendorIds: [vendorId],
        lines: [{ description: "A4 Copy Paper Box", qtyRequested: "10" }],
      });

      const missingRfqId = newUuidV7();
      const quoteLines = [{ rfqLineId: newUuidV7(), unitPriceTx: "150.00", qtyOffered: "2" }];
      const probes = [
        () => sourcingSvc.markRfqSent(tx, { entityId, rfqId: missingRfqId }),
        () =>
          sourcingSvc.recordVendorQuote(tx, {
            orgId,
            entityId,
            rfqId: missingRfqId,
            vendorId,
            quoteDate: "2026-12-29",
            currency: "THB",
            createdByActor: `user:${creatorUserId}`,
            lines: quoteLines,
          }),
        () =>
          sourcingSvc.closeOrCancelRfq(tx, {
            entityId,
            rfqId: missingRfqId,
            status: "closed" as const,
          }),
        // Real RFQ id under a foreign entity must 404 identically.
        () => sourcingSvc.markRfqSent(tx, { entityId: newUuidV7(), rfqId: rfq.id }),
        () =>
          sourcingSvc.recordVendorQuote(tx, {
            orgId,
            entityId: newUuidV7(),
            rfqId: rfq.id,
            vendorId,
            quoteDate: "2026-12-29",
            currency: "THB",
            createdByActor: `user:${creatorUserId}`,
            lines: quoteLines,
          }),
        () =>
          sourcingSvc.closeOrCancelRfq(tx, {
            entityId: newUuidV7(),
            rfqId: rfq.id,
            status: "cancelled" as const,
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
        expect(domainErr.code).toBe("RFQ_NOT_FOUND");
        expect(domainErr.statusCode).toBe(404);
      }
    });
  });

  test("shared PR fetch-or-404 guard (fetchPrForUpdate): missing and foreign-entity PRs throw PR_NOT_FOUND on all five transitions", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const pr = await sourcingSvc.createRequisition(tx, {
        orgId,
        entityId,
        requestDate: "2026-12-29",
        currency: "THB",
        fxRate: "1",
        functionalScale: 2,
        createdByActor: `user:${creatorUserId}`,
        lines: [
          { description: "A4 Copy Paper Box", qtyRequested: "10", estimatedUnitPriceTx: "50.00" },
        ],
      });

      const missingPrId = newUuidV7();
      const updateLines = [
        { description: "A4 Copy Paper Box", qtyRequested: "10", estimatedUnitPriceTx: "50.00" },
      ];
      const probes = [
        () => sourcingSvc.submitRequisition(tx, { entityId, prId: missingPrId }),
        () =>
          sourcingSvc.approveRequisition(tx, {
            orgId,
            entityId,
            prId: missingPrId,
            approverUserId: creatorUserId,
            approverRole: "owner",
          }),
        () =>
          sourcingSvc.rejectRequisition(tx, { entityId, prId: missingPrId, reason: "Budget cut" }),
        () =>
          sourcingSvc.cancelRequisition(tx, {
            entityId,
            prId: missingPrId,
            reason: "Budget cut",
          }),
        () =>
          sourcingSvc.updateRequisition(tx, {
            orgId,
            entityId,
            prId: missingPrId,
            functionalScale: 2,
            lines: updateLines,
          }),
        // Real PR id under a foreign entity must 404 identically.
        () => sourcingSvc.submitRequisition(tx, { entityId: newUuidV7(), prId: pr.id }),
        () =>
          sourcingSvc.updateRequisition(tx, {
            orgId,
            entityId: newUuidV7(),
            prId: pr.id,
            functionalScale: 2,
            lines: updateLines,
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
        expect(domainErr.code).toBe("PR_NOT_FOUND");
        expect(domainErr.statusCode).toBe(404);
      }
    });
  });

  test("PR transition guards remain inline: draft-only edit + submit/approve/reject/cancel status rules unchanged", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const prInput = {
        orgId,
        entityId,
        requestDate: "2026-12-29",
        currency: "THB" as const,
        fxRate: "1",
        functionalScale: 2,
        createdByActor: `user:${creatorUserId}`,
        lines: [
          { description: "A4 Copy Paper Box", qtyRequested: "10", estimatedUnitPriceTx: "50.00" },
        ],
      };

      // Draft submits to pending_approval; resubmitting is rejected (draft-only guard inline).
      const pr1 = await sourcingSvc.createRequisition(tx, prInput);
      const submitted = await sourcingSvc.submitRequisition(tx, { entityId, prId: pr1.id });
      expect(submitted.status).toBe("pending_approval");
      let err: unknown;
      try {
        await sourcingSvc.submitRequisition(tx, { entityId, prId: pr1.id });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PR_INVALID_TRANSITION");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Pending PRs are no longer editable (PR_NOT_EDITABLE guard code unchanged).
      err = undefined;
      try {
        await sourcingSvc.updateRequisition(tx, {
          orgId,
          entityId,
          prId: pr1.id,
          functionalScale: 2,
          lines: prInput.lines,
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PR_NOT_EDITABLE");
      expect((err as ProcurementDomainError).statusCode).toBe(422);

      // Draft PRs can be approved straight away; an approved PR cannot be re-approved.
      const pr2 = await sourcingSvc.createRequisition(tx, prInput);
      const approved = await sourcingSvc.approveRequisition(tx, {
        orgId,
        entityId,
        prId: pr2.id,
        approverUserId: creatorUserId,
        approverRole: "owner",
      });
      expect(approved.status).toBe("approved");
      err = undefined;
      try {
        await sourcingSvc.approveRequisition(tx, {
          orgId,
          entityId,
          prId: pr2.id,
          approverUserId: creatorUserId,
          approverRole: "owner",
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PR_INVALID_TRANSITION");

      // Pending PR rejects; a second reject is invalid (pending_approval-only guard inline).
      const pr3 = await sourcingSvc.createRequisition(tx, prInput);
      await sourcingSvc.submitRequisition(tx, { entityId, prId: pr3.id });
      const rejected = await sourcingSvc.rejectRequisition(tx, {
        entityId,
        prId: pr3.id,
        reason: "Duplicate request",
      });
      expect(rejected.status).toBe("rejected");
      err = undefined;
      try {
        await sourcingSvc.rejectRequisition(tx, { entityId, prId: pr3.id, reason: "Again" });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PR_INVALID_TRANSITION");

      // Draft PR cancels; cancelling again is invalid (cancelled/ordered guard inline).
      const pr4 = await sourcingSvc.createRequisition(tx, prInput);
      const cancelled = await sourcingSvc.cancelRequisition(tx, {
        entityId,
        prId: pr4.id,
        reason: "No longer needed",
      });
      expect(cancelled.status).toBe("cancelled");
      err = undefined;
      try {
        await sourcingSvc.cancelRequisition(tx, { entityId, prId: pr4.id });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProcurementDomainError);
      expect((err as ProcurementDomainError).code).toBe("PR_INVALID_TRANSITION");

      // Draft PR updates fine: the selectAll helper feeds fx_rate/needed_by_date/department/notes.
      const pr5 = await sourcingSvc.createRequisition(tx, prInput);
      const updated = await sourcingSvc.updateRequisition(tx, {
        orgId,
        entityId,
        prId: pr5.id,
        department: "Office",
        notes: "Updated note",
        functionalScale: 2,
        lines: prInput.lines,
      });
      expect(updated.ok).toBe(true);
      const row = await tx
        .selectFrom("ops.purchase_requisitions")
        .select(["department", "notes", "estimated_total_base"])
        .where("entity_id", "=", entityId)
        .where("id", "=", pr5.id)
        .executeTakeFirst();
      expect(row?.department).toBe("Office");
      expect(row?.notes).toBe("Updated note");
      expect(Number(row?.estimated_total_base)).toBe(500);
    });
  });
});
