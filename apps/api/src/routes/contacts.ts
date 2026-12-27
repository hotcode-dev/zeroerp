import { OpenAPIHono, z } from "@hono/zod-openapi";
import { CounterpartyLegalTypeSchema } from "@zeroerp/contracts";
import { runInOrgTx } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";

export function createContactRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.use("*", requireEntity(db), async (c, next) => {
    const perm = c.req.method === "GET" ? "contacts:read" : "contacts:write";
    return requirePermission(perm)(c, next);
  });

  app.get("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const q = c.req.query("q");
    const includeArchived = c.req.query("includeArchived") === "true";
    const limit = Math.min(Number(c.req.query("limit") ?? "100") || 100, 100);
    const items = await runInOrgTx(db, p.orgId, (tx) => {
      let query = tx.selectFrom("ops.contacts").selectAll().where("entity_id", "=", entityId);
      if (!includeArchived) {
        query = query.where("is_active", "=", true);
      }
      if (q) {
        query = query.where("name", "ilike", `%${q}%`);
      }
      return query.orderBy("name", "asc").limit(limit).execute();
    });
    return c.json({ items });
  });

  app.post("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        contactType: z.enum(["customer", "vendor", "both"]),
        legalType: CounterpartyLegalTypeSchema,
        name: z.string().min(1),
        nameLocal: z.string().optional(),
        taxId: z.string().optional(),
        subUnitCode: z.string().optional(),
        bankCode: z.string().optional(),
        bankAccountNo: z.string().optional(),
        paymentTermsDays: z.number().int().min(0).max(365).optional(),
        paymentTermsLabel: z.string().max(120).optional(),
        ext: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(await c.req.json());

    const created = await runInOrgTx(db, p.orgId, async (tx) => {
      const ent = await tx
        .selectFrom("sys.entities")
        .select(["active_pack_id"])
        .where("id", "=", entityId)
        .executeTakeFirstOrThrow();
      const pack = runtime.moduleRegistry.getLocalizationPack(ent.active_pack_id);
      return runtime.contacts.createContact(tx, {
        orgId: p.orgId,
        entityId,
        contactType: body.contactType,
        legalType: body.legalType,
        name: body.name,
        ...(body.nameLocal ? { nameLocal: body.nameLocal } : {}),
        ...(body.taxId ? { taxId: body.taxId } : {}),
        ...(body.subUnitCode ? { subUnitCode: body.subUnitCode } : {}),
        ...(body.bankCode ? { bankCode: body.bankCode } : {}),
        ...(body.bankAccountNo ? { bankAccountNo: body.bankAccountNo } : {}),
        ...(body.paymentTermsDays !== undefined ? { paymentTermsDays: body.paymentTermsDays } : {}),
        ...(body.paymentTermsLabel ? { paymentTermsLabel: body.paymentTermsLabel } : {}),
        ...(body.ext ? { ext: body.ext } : {}),
        ...(pack.partyExtensionSchema
          ? { extSchemas: { [pack.id]: pack.partyExtensionSchema } }
          : {}),
      });
    });
    return c.json(created, 201);
  });

  app.patch("/:id", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const contactId = c.req.param("id");
    const body = z
      .object({
        name: z.string().min(1).optional(),
        nameLocal: z.string().optional(),
        taxId: z.string().optional(),
        subUnitCode: z.string().optional(),
        bankCode: z.string().optional(),
        bankAccountNo: z.string().optional(),
        paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
        paymentTermsLabel: z.string().max(120).nullable().optional(),
        ext: z.record(z.string(), z.unknown()).optional(),
        isActive: z.boolean().optional(),
      })
      .parse(await c.req.json());

    const res = await runInOrgTx(db, p.orgId, async (tx) => {
      let bankAccountChanged = false;
      if (body.bankCode && body.bankAccountNo) {
        const bankRes = await runtime.contacts.updateContactBankAccount(tx, {
          entityId,
          contactId,
          bankCode: body.bankCode,
          bankAccountNo: body.bankAccountNo,
        });
        bankAccountChanged = bankRes.bankAccountChanged;
      }

      const patch: Record<string, unknown> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.nameLocal !== undefined) patch.name_local = body.nameLocal;
      if (body.taxId !== undefined) patch.tax_id = body.taxId;
      if (body.subUnitCode !== undefined) patch.sub_unit_code = body.subUnitCode;
      if (body.paymentTermsDays !== undefined) patch.payment_terms_days = body.paymentTermsDays;
      if (body.paymentTermsLabel !== undefined) patch.payment_terms_label = body.paymentTermsLabel;
      if (body.ext !== undefined) patch.ext = JSON.stringify(body.ext);
      if (body.isActive !== undefined) patch.is_active = body.isActive;

      if (Object.keys(patch).length > 0) {
        await tx
          .updateTable("ops.contacts")
          .set(patch)
          .where("entity_id", "=", entityId)
          .where("id", "=", contactId)
          .execute();
      }
      return { id: contactId, bankAccountChanged };
    });

    return c.json(res);
  });

  return app;
}
