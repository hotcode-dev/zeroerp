import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CurrencyCodeSchema,
  FiscalDateSchema,
  newUuidV7,
  TaxRegimeSchema,
} from "@zeroerp/contracts";
import { TaxRegistrationOverlapError } from "@zeroerp/core";
import { runInOrgTx } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requireHuman,
  requirePermission,
} from "../middleware/auth.ts";
import { principalCanAccessEntity } from "../services/auth.service.ts";

const EntityAddressSchema = z.object({
  line1: z.string().max(200).optional(),
  line2: z.string().max(200).optional(),
  subdistrict: z.string().max(100).optional(),
  district: z.string().max(100).optional(),
  province: z.string().max(100).optional(),
  postalCode: z.string().max(20).optional(),
  country: z.string().max(100).optional(),
  phone: z.string().max(50).optional(),
  email: z.string().max(120).optional(),
});

export function createEntityRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.get("/", requireHuman(), async (c) => {
    const p = getPrincipal(c);
    const rows = await runInOrgTx(db, p.orgId, (tx) =>
      tx.selectFrom("sys.entities").selectAll().orderBy("created_at", "asc").execute(),
    );
    const items = rows
      .filter((row) => principalCanAccessEntity(p, row.id))
      .map((row) => ({
        ...row,
        activePackVersion: runtime.packRegistry.has(row.active_pack_id)
          ? runtime.packRegistry.get(row.active_pack_id).version
          : null,
      }));
    return c.json({ items });
  });

  app.post("/", requirePermission("entities:manage"), async (c) => {
    const p = getPrincipal(c);
    const body = z
      .object({
        legalName: z.string().min(1),
        legalNameLocal: z.string().optional(),
        legalType: z.enum(["sole_proprietor", "thai_co_ltd", "other_corporate"]),
        timezone: z.string().default("Asia/Bangkok"),
        functionalCurrency: CurrencyCodeSchema.default("THB"),
        functionalCurrencyScale: z.number().int().min(0).max(4).default(2),
        activePackId: z.string().default("pack.th"),
        taxId: z.string().optional(),
        branchCode: z.string().default("00000"),
        addressJsonb: EntityAddressSchema.optional(),
        isVatRegistered: z.boolean().default(false),
        initialTaxRegime: TaxRegimeSchema.optional(),
      })
      .parse(await c.req.json());

    const initialTaxRegime =
      body.initialTaxRegime ?? (body.isVatRegistered ? "vat_registered" : "non_vat");
    const entityId = newUuidV7();
    const pack = runtime.packRegistry.get(body.activePackId);

    await runInOrgTx(db, p.orgId, async (tx) => {
      await runtime.moduleRegistry.enableEntityPack(tx, p.orgId, pack.id);
      await tx
        .insertInto("sys.entities")
        .values({
          id: entityId,
          org_id: p.orgId,
          legal_name: body.legalName,
          legal_name_local: body.legalNameLocal ?? null,
          legal_type: body.legalType,
          timezone: body.timezone,
          functional_currency: body.functionalCurrency,
          functional_currency_scale: body.functionalCurrencyScale,
          active_pack_id: body.activePackId,
          tax_id: body.taxId ?? null,
          branch_code: body.branchCode,
          ...(body.addressJsonb ? { address_jsonb: JSON.stringify(body.addressJsonb) } : {}),
        })
        .execute();

      await runtime.accounts.seedCoa(tx, {
        orgId: p.orgId,
        entityId,
        plan: pack.coaTemplate(),
        isVatRegistered: initialTaxRegime === "vat_registered",
        taxRegime: initialTaxRegime,
      });

      const today = new Date().toISOString().slice(0, 10);
      await runtime.taxRegistrations.addRegistration(tx, {
        orgId: p.orgId,
        entityId,
        taxRegime: initialTaxRegime,
        effectiveFrom: today,
        ...(body.taxId ? { registrationNumber: body.taxId } : {}),
        branchCode: body.branchCode,
      });
    });

    return c.json({ id: entityId, ...body, initialTaxRegime }, 201);
  });

  app.patch("/:id", requirePermission("entities:manage"), async (c) => {
    const p = getPrincipal(c);
    const entityId = c.req.param("id");
    const body = z
      .object({
        legalName: z.string().min(1).optional(),
        legalNameLocal: z.string().nullable().optional(),
        legalType: z.enum(["sole_proprietor", "thai_co_ltd", "other_corporate"]).optional(),
        timezone: z.string().min(1).max(64).optional(),
        taxId: z.string().nullable().optional(),
        branchCode: z.string().min(1).optional(),
        addressJsonb: EntityAddressSchema.optional(),
        isActive: z.boolean().optional(),
      })
      .parse(await c.req.json());

    const patch: Record<string, unknown> = {};
    if (body.legalName !== undefined) patch.legal_name = body.legalName;
    if (body.legalNameLocal !== undefined) patch.legal_name_local = body.legalNameLocal;
    if (body.legalType !== undefined) patch.legal_type = body.legalType;
    if (body.timezone !== undefined) patch.timezone = body.timezone;
    if (body.taxId !== undefined) patch.tax_id = body.taxId;
    if (body.branchCode !== undefined) patch.branch_code = body.branchCode;
    if (body.addressJsonb !== undefined) patch.address_jsonb = JSON.stringify(body.addressJsonb);
    if (body.isActive !== undefined) patch.is_active = body.isActive;

    const updated = await runInOrgTx(db, p.orgId, async (tx) => {
      if (Object.keys(patch).length > 0) {
        const row = await tx
          .updateTable("sys.entities")
          .set(patch)
          .where("id", "=", entityId)
          .returningAll()
          .executeTakeFirst();
        if (row && body.isActive === true) {
          await runtime.moduleRegistry.enableEntityPack(tx, p.orgId, row.active_pack_id);
        }
        return row;
      }
      return tx
        .selectFrom("sys.entities")
        .selectAll()
        .where("id", "=", entityId)
        .executeTakeFirst();
    });

    if (!updated) {
      return c.json({ code: "ENTITY_NOT_FOUND", message: "Legal entity not found" }, 404);
    }

    return c.json({ id: entityId, ok: true, entity: updated });
  });

  // Milestone 1B.1: Pre-Incorporation -> Thai Co., Ltd. cutover
  app.post(
    "/cutover/incorporation",
    requireEntity(db),
    requirePermission("entities:manage"),
    async (c) => {
      const p = getPrincipal(c);
      const sourceEntityId = getEntityId(c);
      const body = z
        .object({
          legalName: z.string().min(1),
          legalNameLocal: z.string().optional(),
          legalType: z.enum(["thai_co_ltd", "other_corporate"]).default("thai_co_ltd"),
          taxId: z.string().min(1),
          branchCode: z.string().default("00000"),
          incorporationDate: FiscalDateSchema,
          initialTaxRegime: TaxRegimeSchema.default("non_vat"),
          activePackId: z.string().default("pack.th"),
          cloneContactIds: z.array(z.string().uuid()).optional(),
          cloneItemIds: z.array(z.string().uuid()).optional(),
        })
        .parse(await c.req.json());

      const pack = runtime.packRegistry.get(body.activePackId);
      const res = await runInOrgTx(db, p.orgId, async (tx) => {
        await runtime.moduleRegistry.enableEntityPack(tx, p.orgId, pack.id);
        const cut = await runtime.cutover.incorporateEntity(tx, {
          orgId: p.orgId,
          sourceEntityId,
          legalName: body.legalName,
          ...(body.legalNameLocal ? { legalNameLocal: body.legalNameLocal } : {}),
          legalType: body.legalType,
          taxId: body.taxId,
          branchCode: body.branchCode,
          incorporationDate: body.incorporationDate,
          initialTaxRegime: body.initialTaxRegime,
          activePackId: body.activePackId,
          ...(body.cloneContactIds ? { cloneContactIds: body.cloneContactIds } : {}),
          ...(body.cloneItemIds ? { cloneItemIds: body.cloneItemIds } : {}),
        });

        await runtime.accounts.seedCoa(tx, {
          orgId: p.orgId,
          entityId: cut.newEntityId,
          plan: pack.coaTemplate(),
          isVatRegistered: body.initialTaxRegime === "vat_registered",
          taxRegime: body.initialTaxRegime,
        });

        return cut;
      });

      return c.json(res, 201);
    },
  );

  // Milestone 1B.1: Effective-dated Tax Registrations (Non-VAT -> VAT 7% mid-year cutover)
  app.get("/tax-registrations", requireEntity(db), requirePermission("ledger:read"), async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runInOrgTx(db, p.orgId, (tx) =>
      tx
        .selectFrom("ops.entity_tax_registrations")
        .selectAll()
        .where("entity_id", "=", entityId)
        .orderBy("effective_from", "asc")
        .execute(),
    );
    return c.json({ items });
  });

  app.post(
    "/tax-registrations",
    requireEntity(db),
    requirePermission("entities:manage"),
    async (c) => {
      const p = getPrincipal(c);
      const entityId = getEntityId(c);
      const body = z
        .object({
          taxRegime: TaxRegimeSchema,
          effectiveFrom: FiscalDateSchema,
          effectiveTo: FiscalDateSchema.optional(),
          registrationNumber: z.string().optional(),
          branchCode: z.string().default("00000"),
          closePriorOpenEnded: z.boolean().default(true),
        })
        .parse(await c.req.json());

      try {
        const created = await runInOrgTx(db, p.orgId, async (tx) => {
          const reg = await runtime.cutover.registerTaxRegimeTransition(tx, {
            orgId: p.orgId,
            entityId,
            taxRegime: body.taxRegime,
            effectiveFrom: body.effectiveFrom,
            ...(body.effectiveTo ? { effectiveTo: body.effectiveTo } : {}),
            ...(body.registrationNumber ? { registrationNumber: body.registrationNumber } : {}),
            branchCode: body.branchCode,
            closePriorOpenEnded: body.closePriorOpenEnded,
          });
          if (body.taxRegime === "vat_registered") {
            await runtime.accounts.activateSystemAccounts(tx, entityId, [
              "VAT_INPUT",
              "VAT_INPUT_DEFERRED",
              "VAT_OUTPUT",
              "VAT_OUTPUT_DEFERRED",
            ]);
          } else if (body.taxRegime === "sales_tax") {
            await runtime.accounts.activateSystemAccounts(tx, entityId, ["VAT_OUTPUT"]);
          }
          return reg;
        });
        return c.json(created, 201);
      } catch (err) {
        if (err instanceof TaxRegistrationOverlapError) {
          return c.json({ code: err.code, message: err.message }, 409);
        }
        throw err;
      }
    },
  );

  return app;
}
