import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  ItemTypeSchema,
  TaxPointSchema,
} from "@zeroerp/contracts";
import { runInOrgTx } from "@zeroerp/db";
import type { ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";

export function createItemRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.use("*", requireEntity(db), async (c, next) => {
    const perm = c.req.method === "GET" ? "items:read" : "items:write";
    return requirePermission(perm)(c, next);
  });

  app.get("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const includeArchived = c.req.query("includeArchived") === "true";
    const items = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.items.listItems(tx, entityId, { includeArchived }),
    );
    return c.json({ items });
  });

  app.post("/", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = z
      .object({
        sku: z.string().optional(),
        name: z.string().min(1),
        nameLocal: z.string().optional(),
        itemType: ItemTypeSchema.default("goods"),
        defaultTaxPoint: TaxPointSchema.default("cash"),
        defaultAccountId: z.string().uuid().optional(),
        unitPrice: DecimalStringSchema.optional(),
        currency: CurrencyCodeSchema.optional(),
        ext: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(await c.req.json());

    const created = await runInOrgTx(db, p.orgId, (tx) =>
      runtime.items.createItem(tx, {
        orgId: p.orgId,
        entityId,
        name: body.name,
        itemType: body.itemType,
        defaultTaxPoint: body.defaultTaxPoint,
        ...(body.sku ? { sku: body.sku } : {}),
        ...(body.nameLocal ? { nameLocal: body.nameLocal } : {}),
        ...(body.defaultAccountId ? { defaultAccountId: body.defaultAccountId } : {}),
        ...(body.unitPrice ? { unitPrice: body.unitPrice } : {}),
        ...(body.currency ? { currency: body.currency } : {}),
        ...(body.ext ? { ext: body.ext } : {}),
      }),
    );
    return c.json(created, 201);
  });

  app.patch("/:id", async (c) => {
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const itemId = c.req.param("id");
    const body = z
      .object({
        name: z.string().min(1).optional(),
        nameLocal: z.string().optional(),
        itemType: ItemTypeSchema.optional(),
        defaultTaxPoint: TaxPointSchema.optional(),
        defaultAccountId: z.string().uuid().optional(),
        unitPrice: DecimalStringSchema.optional(),
        isActive: z.boolean().optional(),
      })
      .parse(await c.req.json());

    await runInOrgTx(db, p.orgId, async (tx) => {
      const patch: Record<string, unknown> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.nameLocal !== undefined) patch.name_local = body.nameLocal;
      if (body.itemType !== undefined) patch.item_type = body.itemType;
      if (body.defaultTaxPoint !== undefined) patch.default_tax_point = body.defaultTaxPoint;
      if (body.defaultAccountId !== undefined) patch.default_account_id = body.defaultAccountId;
      if (body.unitPrice !== undefined) patch.unit_price = body.unitPrice;
      if (body.isActive !== undefined) patch.is_active = body.isActive;
      if (Object.keys(patch).length > 0) {
        await tx
          .updateTable("ops.items")
          .set(patch)
          .where("entity_id", "=", entityId)
          .where("id", "=", itemId)
          .execute();
      }
    });
    return c.json({ id: itemId, ok: true });
  });

  return app;
}
