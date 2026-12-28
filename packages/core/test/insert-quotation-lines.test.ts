import { describe, expect, test } from "bun:test";
import type { DbTx } from "@zeroerp/db";
import { insertQuotationLines, type PreparedQuotationLine } from "../src/quotations.service.ts";

interface RecordedInsert {
  table: string;
  values: Record<string, unknown>;
}

function makeFakeTx(): { tx: DbTx; inserts: RecordedInsert[] } {
  const inserts: RecordedInsert[] = [];
  const tx = {
    insertInto(table: string) {
      return {
        values(values: Record<string, unknown>) {
          return {
            async execute() {
              inserts.push({ table, values });
              return [];
            },
          };
        },
      };
    },
  };
  return { tx: tx as unknown as DbTx, inserts };
}

function makeLine(over: Partial<PreparedQuotationLine> = {}): PreparedQuotationLine {
  return {
    id: "01947a3b-0000-7000-8000-000000000001",
    lineNo: 1,
    itemId: "item-1",
    accountId: "acct-1",
    description: "Widget",
    quantity: "2.000000",
    unitPriceTx: "10.000000",
    discountTx: "1.00",
    lineAmountTx: "19.00",
    taxPoint: "cash",
    ...over,
  };
}

describe("insertQuotationLines", () => {
  test("inserts every line into ops.sales_quotation_lines, in order, with all 13 columns", async () => {
    const { tx, inserts } = makeFakeTx();
    await insertQuotationLines(tx, "org-1", "ent-1", "quo-1", [
      makeLine(),
      makeLine({
        id: "01947a3b-0000-7000-8000-000000000002",
        lineNo: 2,
        itemId: null,
        accountId: null,
        taxPoint: "accrual",
      }),
    ]);

    expect(inserts.map((i) => i.table)).toEqual([
      "ops.sales_quotation_lines",
      "ops.sales_quotation_lines",
    ]);
    expect(inserts.map((i) => i.values)).toEqual([
      {
        id: "01947a3b-0000-7000-8000-000000000001",
        org_id: "org-1",
        entity_id: "ent-1",
        quotation_id: "quo-1",
        line_no: 1,
        item_id: "item-1",
        account_id: "acct-1",
        description: "Widget",
        quantity: "2.000000",
        unit_price_tx: "10.000000",
        discount_tx: "1.00",
        line_amount_tx: "19.00",
        tax_point: "cash",
      },
      {
        id: "01947a3b-0000-7000-8000-000000000002",
        org_id: "org-1",
        entity_id: "ent-1",
        quotation_id: "quo-1",
        line_no: 2,
        item_id: null,
        account_id: null,
        description: "Widget",
        quantity: "2.000000",
        unit_price_tx: "10.000000",
        discount_tx: "1.00",
        line_amount_tx: "19.00",
        tax_point: "accrual",
      },
    ]);
  });

  test("takes org/entity/quotation ids from the caller context, never from the lines", async () => {
    const { tx, inserts } = makeFakeTx();
    await insertQuotationLines(tx, "org-X", "ent-X", "quo-X", [
      makeLine({ id: "line-id-must-not-leak-into-context" }),
    ]);

    const values = inserts.map((i) => i.values);
    expect(values.map((v) => v.org_id)).toEqual(["org-X"]);
    expect(values.map((v) => v.entity_id)).toEqual(["ent-X"]);
    expect(values.map((v) => v.quotation_id)).toEqual(["quo-X"]);
    expect(values.map((v) => v.id)).toEqual(["line-id-must-not-leak-into-context"]);
  });

  test("inserts nothing for an empty line list and resolves", async () => {
    const { tx, inserts } = makeFakeTx();
    await expect(insertQuotationLines(tx, "org-1", "ent-1", "quo-1", [])).resolves.toBeUndefined();
    expect(inserts).toEqual([]);
  });
});
