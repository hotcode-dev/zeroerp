import { metrics } from "@opentelemetry/api";

const meter = metrics.getMeter("zeroerp", "0.1.0");

export const zeroerpMetrics = {
  ledgerConstraintViolations: meter.createCounter("zeroerp_ledger_constraint_violations_total", {
    description: "Total PostgreSQL or domain ledger constraint violations",
  }),
  docSequenceLockWaitMs: meter.createHistogram("zeroerp_doc_sequence_lock_wait_ms", {
    description: "Duration of ops.document_sequences allocation lock in milliseconds",
    unit: "ms",
  }),
  ocrQrDecodeTotal: meter.createCounter("zeroerp_ocr_qr_decode_total", {
    description: "Total tiered OCR and payment proof QR extractions by tier",
  }),
  draftVersionConflicts: meter.createCounter("zeroerp_draft_version_conflicts_total", {
    description: "Total optimistic CAS conflicts on sys.drafts updates or approvals",
  }),
};
