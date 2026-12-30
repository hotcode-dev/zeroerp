import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, runInOrgTx, runMigrations, sql, type ZeroErpDb } from "@zeroerp/db";
import { ProcurementService } from "../src/procurement.service.ts";
import { SequenceService } from "../src/sequences.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

/**
 * Behavioral guard for task zf-hdz-358443da: the three deduped blocks in
 * procurement.service.ts must keep their exact persisted/returned behavior.
 *
 *  - upsertSettings: the extracted `settingsFields` map (shared by the INSERT
 *    .values() and the ON CONFLICT .doUpdateSet()) must still land each input
 *    in its exact column with the same Decimal formatting, and the conflict
 *    path must update the same row in place (entity_id PK).
 *  - checkBudgetImpact: the `notMatched` builder used by the two early-return
 *    paths must produce one shared shape where ONLY `enabled` differs
 *    (module-disabled => false, enabled-but-no-matching-budget-line => true).
 */
describe("procurement.service.ts dedupe (upsertSettings field map + checkBudgetImpact early-returns)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;

  const seqSvc = new SequenceService();
  const procSvc = new ProcurementService(seqSvc);

  const orgId = newUuidV7();
  const entityId = newUuidV7();

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    await sql`
      INSERT INTO sys.orgs (id, slug, name)
      VALUES (${orgId}, ${`dd-org-${orgId.slice(-12)}`}, 'Dedupe Settings Org')
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Dedupe Co., Ltd.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
  });

  test("upsertSettings persists the shared settingsFields mapping and ON CONFLICT updates in place", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      await procSvc.upsertSettings(tx, {
        orgId,
        entityId,
        priceVariancePct: "2.5",
        priceVarianceAbsBase: "100.5",
        qtyVariancePct: "1.25",
        maxOverReceiptPct: "3",
        requireSod: true,
        budgetOverrunPolicy: "escalate",
      });

      const row = await tx
        .selectFrom("ops.procurement_settings")
        .selectAll()
        .where("entity_id", "=", entityId)
        .executeTakeFirstOrThrow();

      // The extracted settingsFields map lands each value in its exact column.
      expect(row.org_id).toBe(orgId);
      expect(row.entity_id).toBe(entityId);
      expect(row.price_variance_pct).toBe("2.5000");
      expect(row.price_variance_abs_base).toBe("100.500000");
      expect(row.qty_variance_pct).toBe("1.2500");
      expect(row.max_over_receipt_pct).toBe("3.0000");
      expect(row.require_sod).toBe(true);
      expect(row.budget_overrun_policy).toBe("escalate");

      // ON CONFLICT (entity_id) doUpdateSet: re-upsert updates the same row.
      await procSvc.upsertSettings(tx, {
        orgId,
        entityId,
        priceVariancePct: "5",
        priceVarianceAbsBase: "0",
        qtyVariancePct: "0",
        maxOverReceiptPct: "0",
        requireSod: false,
        budgetOverrunPolicy: "warn",
      });

      const rows = await tx
        .selectFrom("ops.procurement_settings")
        .selectAll()
        .where("entity_id", "=", entityId)
        .execute();
      expect(rows.length).toBe(1);
      expect(rows[0]!.price_variance_pct).toBe("5.0000");
      expect(rows[0]!.price_variance_abs_base).toBe("0.000000");
      expect(rows[0]!.require_sod).toBe(false);
      expect(rows[0]!.budget_overrun_policy).toBe("warn");
    });
  });

  test("checkBudgetImpact early-returns share one shape; only `enabled` differs (notMatched builder)", async () => {
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      // Known overrun policy so the builder's overrunPolicy propagation is pinned.
      await procSvc.upsertSettings(tx, {
        orgId,
        entityId,
        priceVariancePct: "0",
        priceVarianceAbsBase: "0",
        qtyVariancePct: "0",
        maxOverReceiptPct: "0",
        requireSod: true,
        budgetOverrunPolicy: "escalate",
      });

      // Path A: ext.budgets NOT enabled -> enabled:false, rest is the not-matched shape.
      const disabled = await procSvc.checkBudgetImpact(tx, {
        orgId,
        entityId,
        periodMonth: "2026-12",
        category: "Cloud",
        proposedAmountBase: "40000.00",
      });
      expect(disabled).toEqual({
        enabled: false,
        matched: false,
        periodMonth: "2026-12",
        category: "Cloud",
        proposedBase: "40000.00",
        exceeded: false,
        overrunPolicy: "escalate",
      });

      // Path B: ext.budgets enabled but no matching budget_line -> enabled:true.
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

      const enabledNoMatch = await procSvc.checkBudgetImpact(tx, {
        orgId,
        entityId,
        periodMonth: "2026-12",
        category: "Cloud",
        proposedAmountBase: "40000.00",
      });
      expect(enabledNoMatch).toEqual({
        enabled: true,
        matched: false,
        periodMonth: "2026-12",
        category: "Cloud",
        proposedBase: "40000.00",
        exceeded: false,
        overrunPolicy: "escalate",
      });
    });
  });
});
