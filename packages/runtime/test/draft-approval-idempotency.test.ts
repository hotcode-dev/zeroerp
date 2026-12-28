import { describe, expect, test } from "bun:test";
import type { DbTx } from "@zeroerp/db";
import {
  type ApproveDraftResult,
  recordDraftApprovalIdempotency,
} from "../src/posting.orchestrator.ts";

interface RecordedInsert {
  table: string;
  values: Record<string, unknown>;
  conflictColumns: readonly string[] | null;
}

/** Minimal fake DbTx recording insertInto().values().onConflict().execute() chains. */
function makeFakeTx(): { tx: DbTx; inserts: RecordedInsert[] } {
  const inserts: RecordedInsert[] = [];
  const tx = {
    insertInto(table: string) {
      return {
        values(values: Record<string, unknown>) {
          return {
            onConflict(
              build: (oc: {
                columns: (cols: readonly string[]) => { doNothing: () => unknown };
              }) => unknown,
            ) {
              let conflictColumns: readonly string[] | null = null;
              const oc = {
                columns(cols: readonly string[]) {
                  conflictColumns = cols;
                  return { doNothing: () => oc };
                },
              };
              build(oc);
              return {
                async execute() {
                  inserts.push({ table, values, conflictColumns });
                  return [];
                },
              };
            },
          };
        },
      };
    },
  };
  return { tx: tx as unknown as DbTx, inserts };
}

const ORG_ID = "01947a3b-0000-7000-8000-0000000000a1" as const;
const DRAFT_ID = "01947a3b-0000-7000-8000-0000000000b2" as const;
const CONTENT_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

describe("recordDraftApprovalIdempotency", () => {
  test("inserts the full idempotency row: scope draft.approve:<draftId>, key, request_hash, 200, JSON result body", async () => {
    const { tx, inserts } = makeFakeTx();
    const result: ApproveDraftResult = {
      journalEntryId: "01947a3b-0000-7000-8000-0000000000c3",
      documentId: "01947a3b-0000-7000-8000-0000000000d4",
      docNumber: "IV-2026-0001",
      paymentId: "01947a3b-0000-7000-8000-0000000000e5",
    };

    await recordDraftApprovalIdempotency(
      tx,
      { orgId: ORG_ID, draftId: DRAFT_ID, idempotencyKey: "idem-approve-1" },
      CONTENT_SHA,
      result,
    );

    expect(inserts).toHaveLength(1);
    const row = inserts.at(0);
    expect(row?.table).toBe("sys.idempotency_keys");
    expect(row?.values).toEqual({
      org_id: ORG_ID,
      scope: `draft.approve:${DRAFT_ID}`,
      key: "idem-approve-1",
      request_hash: CONTENT_SHA,
      response_status: 200,
      response_body_jsonb: JSON.stringify(result),
    });
    expect(row?.conflictColumns).toEqual(["org_id", "scope", "key"]);
  });

  test("no-ops when no idempotency key is supplied", async () => {
    const { tx, inserts } = makeFakeTx();

    await recordDraftApprovalIdempotency(tx, { orgId: ORG_ID, draftId: DRAFT_ID }, CONTENT_SHA, {
      journalEntryId: "01947a3b-0000-7000-8000-0000000000c3",
    });

    expect(inserts).toHaveLength(0);
  });
});
