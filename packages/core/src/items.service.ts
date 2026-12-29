import {
  type CurrencyCode,
  type DecimalString,
  type ItemType,
  newUuidV7,
  type TaxPoint,
} from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";

/**
 * Builds a map of item id -> default account id for the given item ids.
 *
 * Shared by the quotation invoice-draft resolver and the RFQ award
 * orchestrator: both need the catalog's default revenue accounts for lines
 * that do not carry an explicit account. Items without a default account are
 * omitted from the map (callers fall back to their own resolution order).
 */
export async function buildItemAccountMap(
  tx: DbTx,
  entityId: string,
  itemIds: string[],
): Promise<Map<string, string>> {
  const itemAccountMap = new Map<string, string>();
  if (itemIds.length > 0) {
    const itemRows = await tx
      .selectFrom("ops.items")
      .select(["id", "default_account_id"])
      .where("entity_id", "=", entityId)
      .where("id", "in", itemIds)
      .execute();
    for (const row of itemRows) {
      if (row.default_account_id) itemAccountMap.set(row.id, row.default_account_id);
    }
  }
  return itemAccountMap;
}

export class ItemService {
  async createItem(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      sku?: string;
      name: string;
      nameLocal?: string;
      itemType?: ItemType;
      defaultTaxPoint?: TaxPoint;
      defaultAccountId?: string;
      unitPrice?: DecimalString;
      currency?: CurrencyCode;
      ext?: Record<string, unknown>;
    },
  ): Promise<{ id: string }> {
    const id = newUuidV7();
    await tx
      .insertInto("ops.items")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        sku: input.sku ?? null,
        name: input.name,
        name_local: input.nameLocal ?? null,
        item_type: input.itemType ?? "goods",
        default_tax_point: input.defaultTaxPoint ?? "cash",
        default_account_id: input.defaultAccountId ?? null,
        unit_price: input.unitPrice ?? null,
        currency: input.currency ?? null,
        ext: JSON.stringify(input.ext ?? {}),
      })
      .execute();
    return { id };
  }

  async listItems(tx: DbTx, entityId: string, opts?: { includeArchived?: boolean }) {
    let query = tx.selectFrom("ops.items").selectAll().where("entity_id", "=", entityId);
    if (!opts?.includeArchived) {
      query = query.where("is_active", "=", true);
    }
    return query.orderBy("name", "asc").execute();
  }
}
