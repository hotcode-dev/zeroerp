import type { FiscalDate } from "@zeroerp/contracts";
import { type DbTx, sql } from "@zeroerp/db";

const DOC_PREFIX: Record<string, string> = {
  invoice: "INV",
  bill: "BILL",
  receipt: "RCP",
  credit_note: "CN",
  debit_note: "DN",
  advance_deposit: "ADV",
  tax_invoice: "TIV",
  tax_credit_note: "TCN",
  wht_certificate: "WHT",
  purchase_requisition: "PR",
  rfq: "RFQ",
  purchase_order: "PO",
  goods_receipt: "GRN",
  goods_return: "RTV",
  quotation: "QT",
};

const MONOTONIC_DOC_TYPES = new Set(["tax_invoice", "tax_credit_note", "wht_certificate"]);

export class SequenceDateRegressionError extends Error {
  readonly code = "TAX_INVOICE_DATE_REGRESSION" as const;

  constructor(docType: string, docDate: string, lastIssuedDate: string) {
    super(
      `TAX_INVOICE_DATE_REGRESSION: ${docType} date ${docDate} precedes last issued date ${lastIssuedDate}`,
    );
    this.name = "SequenceDateRegressionError";
  }
}

export function formatPeriodKey(docType: string, docDate: FiscalDate): string {
  // Thai 50 Tawi WHT certificates use annual sequences (YYYY); tax invoices and commercial docs use monthly (YYYYMM).
  return docType === "wht_certificate" ? docDate.slice(0, 4) : docDate.slice(0, 7).replace("-", "");
}

export class SequenceService {
  /**
   * Gapless sequence allocator using atomic `INSERT ... ON CONFLICT DO UPDATE`.
   * Enforces monotonic `doc_date >= last_issued_doc_date` strictly on Thai statutory
   * output series (`tax_invoice`, `tax_credit_note`, `wht_certificate`), never vendor bills.
   */
  async nextNumber(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      branchCode?: string;
      docType: string;
      docDate: FiscalDate;
    },
  ): Promise<{ seq: number; formatted: string; periodKey: string }> {
    const branch = input.branchCode ?? "00000";
    const periodKey = formatPeriodKey(input.docType, input.docDate);
    const enforceMonotonic = MONOTONIC_DOC_TYPES.has(input.docType);

    const res = await sql<{ last_seq: number }>`
      INSERT INTO ops.document_sequences
        (org_id, entity_id, branch_code, doc_type, period_key, last_seq, last_issued_doc_date)
      VALUES
        (${input.orgId}::uuid, ${input.entityId}::uuid, ${branch}, ${input.docType}, ${periodKey}, 1, ${input.docDate}::date)
      ON CONFLICT (entity_id, branch_code, doc_type, period_key)
      DO UPDATE SET
        last_seq = ops.document_sequences.last_seq + 1,
        last_issued_doc_date = GREATEST(
          COALESCE(ops.document_sequences.last_issued_doc_date, EXCLUDED.last_issued_doc_date),
          EXCLUDED.last_issued_doc_date
        )
      WHERE
        NOT ${enforceMonotonic}::boolean
        OR ops.document_sequences.last_issued_doc_date IS NULL
        OR EXCLUDED.last_issued_doc_date >= ops.document_sequences.last_issued_doc_date
      RETURNING last_seq
    `.execute(tx);

    const row = res.rows[0];
    if (!row) {
      const existing = await tx
        .selectFrom("ops.document_sequences")
        .select("last_issued_doc_date")
        .where("entity_id", "=", input.entityId)
        .where("branch_code", "=", branch)
        .where("doc_type", "=", input.docType)
        .where("period_key", "=", periodKey)
        .executeTakeFirst();
      throw new SequenceDateRegressionError(
        input.docType,
        input.docDate,
        existing?.last_issued_doc_date ?? "unknown",
      );
    }

    const prefix = DOC_PREFIX[input.docType] ?? input.docType.toUpperCase().slice(0, 4);
    const formatted = `${prefix}-${periodKey}-${String(row.last_seq).padStart(4, "0")}`;
    return { seq: row.last_seq, formatted, periodKey };
  }
}
