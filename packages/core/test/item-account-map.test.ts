import { describe, expect, test } from "bun:test";
import type { DbTx } from "@zeroerp/db";
import { buildItemAccountMap } from "../src/items.service.ts";

interface RecordedQuery {
  table: string;
  wheres: Array<[string, string, unknown]>;
}

interface FakeItemRow {
  id: string;
  default_account_id: string | null;
}

function makeFakeTx(rows: FakeItemRow[]): { tx: DbTx; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const tx = {
    selectFrom(table: string) {
      const query: RecordedQuery = { table, wheres: [] };
      queries.push(query);
      const chain = {
        select(_columns: string[]) {
          return chain;
        },
        where(column: string, operator: string, value: unknown) {
          query.wheres.push([column, operator, value]);
          return chain;
        },
        async execute() {
          return rows;
        },
      };
      return chain;
    },
  };
  return { tx: tx as unknown as DbTx, queries };
}

describe("buildItemAccountMap", () => {
  test("returns an empty map and issues no query when itemIds is empty", async () => {
    const { tx, queries } = makeFakeTx([]);
    const map = await buildItemAccountMap(tx, "ent-1", []);

    expect(map.size).toBe(0);
    expect(queries).toEqual([]);
  });

  test("queries ops.items scoped to the entity with an id-in filter", async () => {
    const { tx, queries } = makeFakeTx([]);
    await buildItemAccountMap(tx, "ent-1", ["item-1", "item-2"]);

    expect(queries).toHaveLength(1);
    expect(queries[0]!.table).toBe("ops.items");
    expect(queries[0]!.wheres).toEqual([
      ["entity_id", "=", "ent-1"],
      ["id", "in", ["item-1", "item-2"]],
    ]);
  });

  test("maps rows that carry a default account and skips rows without one", async () => {
    const { tx } = makeFakeTx([
      { id: "item-1", default_account_id: "acct-1" },
      { id: "item-2", default_account_id: null },
      { id: "item-3", default_account_id: "acct-3" },
    ]);
    const map = await buildItemAccountMap(tx, "ent-1", ["item-1", "item-2", "item-3"]);

    expect(map.get("item-1")).toBe("acct-1");
    expect(map.has("item-2")).toBe(false);
    expect(map.get("item-3")).toBe("acct-3");
    expect(map.size).toBe(2);
  });

  test("returns an empty map when no row carries a default account", async () => {
    const { tx } = makeFakeTx([
      { id: "item-1", default_account_id: null },
      { id: "item-2", default_account_id: null },
    ]);
    const map = await buildItemAccountMap(tx, "ent-1", ["item-1", "item-2"]);

    expect(map.size).toBe(0);
  });
});
