-- Migration 0004: Operational ERP Tables (ops.*) + Composite Entity FKs + RLS + Grants.

CREATE TABLE ops.contacts (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL,
  entity_id         UUID NOT NULL,
  contact_type      TEXT NOT NULL CHECK (contact_type IN ('customer', 'vendor', 'both')),
  legal_type        TEXT NOT NULL CHECK (legal_type IN ('individual', 'corporate', 'foreign_corporate')),
  name              TEXT NOT NULL,
  name_local        TEXT,
  tax_id            TEXT,
  sub_unit_code     TEXT,
  bank_code         TEXT,
  bank_account_last4 TEXT,
  bank_account_hash CHAR(64),
  ext               JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active         BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.items (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL,
  entity_id          UUID NOT NULL,
  sku                TEXT,
  name               TEXT NOT NULL,
  name_local         TEXT,
  default_tax_point  TEXT NOT NULL DEFAULT 'cash' CHECK (default_tax_point IN ('accrual', 'cash')),
  default_account_id UUID,
  unit_price         NUMERIC(20, 6),
  currency           CHAR(3),
  ext                JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active          BOOLEAN NOT NULL DEFAULT true,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, default_account_id) REFERENCES ledger.accounts (entity_id, id)
);

CREATE TABLE ops.entity_tax_registrations (
  id                  UUID PRIMARY KEY,
  org_id              UUID NOT NULL,
  entity_id           UUID NOT NULL,
  tax_regime          TEXT NOT NULL CHECK (tax_regime IN ('non_vat', 'vat_registered')),
  effective_from      DATE NOT NULL,
  effective_to        DATE,
  registration_number TEXT,
  branch_code         TEXT NOT NULL DEFAULT '00000',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_from <= effective_to),
  EXCLUDE USING gist (
    entity_id WITH =,
    daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
  ),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.attachments (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL,
  entity_id         UUID NOT NULL,
  sha256            CHAR(64) NOT NULL,
  blob_key          TEXT NOT NULL,
  mime_type         TEXT NOT NULL,
  byte_size         INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 15728640),
  original_filename TEXT,
  uploaded_by_actor TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, sha256),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.commercial_documents (
  id                        UUID PRIMARY KEY,
  org_id                    UUID NOT NULL,
  entity_id                 UUID NOT NULL,
  doc_type                  TEXT NOT NULL CHECK (doc_type IN ('invoice', 'bill', 'receipt', 'credit_note', 'debit_note', 'advance_deposit')),
  doc_number                TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'partially_paid', 'paid', 'voided', 'superseded')),
  contact_id                UUID NOT NULL,
  issue_date                DATE NOT NULL,
  due_date                  DATE,
  tax_date                  DATE NOT NULL,
  currency                  CHAR(3) NOT NULL,
  fx_rate                   NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_rate_type              TEXT NOT NULL DEFAULT 'identity' CHECK (fx_rate_type IN ('identity', 'central_bank_buy', 'central_bank_sell', 'mid', 'execution')),
  subtotal_tx               NUMERIC(20, 6) NOT NULL,
  tax_total_tx              NUMERIC(20, 6) NOT NULL DEFAULT 0,
  grand_total_tx            NUMERIC(20, 6) NOT NULL,
  open_balance_tx           NUMERIC(20, 6) NOT NULL,
  grand_total_base          NUMERIC(20, 6) NOT NULL,
  pack_id                   TEXT NOT NULL,
  pack_version              TEXT NOT NULL,
  tax_regime                TEXT NOT NULL CHECK (tax_regime IN ('non_vat', 'vat_registered')),
  tax_reporting_action      TEXT NOT NULL DEFAULT 'normal' CHECK (tax_reporting_action IN ('normal', 'prior_period_amendment')),
  parent_document_id        UUID,
  supersedes_document_id    UUID,
  journal_entry_id          UUID NOT NULL,
  reversal_journal_entry_id UUID,
  issuer_snapshot_jsonb     JSONB NOT NULL,
  attachment_sha256         CHAR(64),
  ext                       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, doc_type, doc_number),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, contact_id) REFERENCES ops.contacts (entity_id, id),
  FOREIGN KEY (entity_id, parent_document_id) REFERENCES ops.commercial_documents (entity_id, id),
  FOREIGN KEY (entity_id, supersedes_document_id) REFERENCES ops.commercial_documents (entity_id, id),
  FOREIGN KEY (entity_id, journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (entity_id, reversal_journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE ops.commercial_document_lines (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  document_id            UUID NOT NULL,
  line_no                SMALLINT NOT NULL CHECK (line_no >= 1),
  item_id                UUID,
  description            TEXT NOT NULL,
  account_id             UUID NOT NULL,
  quantity               NUMERIC(20, 6) NOT NULL,
  unit_price_tx          NUMERIC(20, 6) NOT NULL,
  line_amount_tx         NUMERIC(20, 6) NOT NULL,
  tax_point              TEXT NOT NULL CHECK (tax_point IN ('accrual', 'cash')),
  tax_deductibility      TEXT NOT NULL CHECK (tax_deductibility IN ('deductible', 'non_deductible', 'exempt')),
  is_reverse_charge      BOOLEAN NOT NULL DEFAULT false,
  tax_borne_by           TEXT NOT NULL DEFAULT 'payee' CHECK (tax_borne_by IN ('payee', 'payer_one_time', 'payer_recurring')),
  is_continuous_contract BOOLEAN NOT NULL DEFAULT false,
  wht_income_type        TEXT,
  UNIQUE (document_id, line_no),
  FOREIGN KEY (entity_id, document_id) REFERENCES ops.commercial_documents (entity_id, id),
  FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id)
);

CREATE TABLE ops.payments (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL,
  entity_id          UUID NOT NULL,
  direction          TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  contact_id         UUID NOT NULL,
  payment_date       DATE NOT NULL,
  currency           CHAR(3) NOT NULL,
  gross_amount_tx    NUMERIC(20, 6) NOT NULL,
  bank_fee_tx        NUMERIC(20, 6) NOT NULL DEFAULT 0,
  wht_deducted_tx    NUMERIC(20, 6) NOT NULL DEFAULT 0,
  net_cash_tx        NUMERIC(20, 6) NOT NULL,
  settlement_fx_rate NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (settlement_fx_rate > 0),
  settlement_fx_type TEXT NOT NULL DEFAULT 'identity' CHECK (settlement_fx_type IN ('identity', 'central_bank_buy', 'central_bank_sell', 'mid', 'execution')),
  cash_account_id    UUID NOT NULL,
  journal_entry_id   UUID NOT NULL,
  attachment_sha256  CHAR(64),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, contact_id) REFERENCES ops.contacts (entity_id, id),
  FOREIGN KEY (entity_id, cash_account_id) REFERENCES ledger.accounts (entity_id, id),
  FOREIGN KEY (entity_id, journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE ops.tax_documents (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  doc_type               TEXT NOT NULL CHECK (doc_type IN ('tax_invoice', 'tax_credit_note', 'wht_certificate')),
  doc_number             TEXT NOT NULL,
  wht_book_no            TEXT,
  wht_seq_no             INTEGER,
  status                 TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  issue_date             DATE NOT NULL,
  commercial_document_id UUID NOT NULL,
  payment_id             UUID,
  payment_allocation_id  UUID,
  cancelled_at           TIMESTAMPTZ,
  cancelled_reason       TEXT,
  pdf_attachment_sha256  CHAR(64),
  issuer_snapshot_jsonb  JSONB NOT NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, doc_type, doc_number),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, commercial_document_id) REFERENCES ops.commercial_documents (entity_id, id),
  FOREIGN KEY (entity_id, payment_id) REFERENCES ops.payments (entity_id, id)
);

CREATE TABLE ops.payment_allocations (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  payment_id             UUID NOT NULL,
  document_id            UUID NOT NULL,
  allocated_doc_ccy      NUMERIC(20, 6) NOT NULL CHECK (allocated_doc_ccy > 0),
  settled_functional_ccy NUMERIC(20, 6) NOT NULL,
  realized_fx_gain_loss  NUMERIC(20, 6) NOT NULL DEFAULT 0,
  tax_document_id        UUID,
  FOREIGN KEY (entity_id, payment_id) REFERENCES ops.payments (entity_id, id),
  FOREIGN KEY (entity_id, document_id) REFERENCES ops.commercial_documents (entity_id, id),
  FOREIGN KEY (entity_id, tax_document_id) REFERENCES ops.tax_documents (entity_id, id)
);

CREATE TABLE ops.document_tax_lines (
  id                           UUID PRIMARY KEY,
  org_id                       UUID NOT NULL,
  entity_id                    UUID NOT NULL,
  document_id                  UUID NOT NULL,
  tax_document_id              UUID,
  payment_id                   UUID,
  tax_type                     TEXT NOT NULL CHECK (tax_type IN ('vat_output', 'vat_output_deferred', 'vat_input', 'vat_input_deferred', 'vat_non_deductible', 'vat_reverse_charge', 'wht_payable', 'wht_receivable')),
  tax_rate                     NUMERIC(10, 6) NOT NULL,
  taxable_base_tx              NUMERIC(20, 6) NOT NULL,
  tax_amount_tx                NUMERIC(20, 6) NOT NULL,
  taxable_base_base_ccy        NUMERIC(20, 6) NOT NULL,
  tax_amount_base_ccy          NUMERIC(20, 6) NOT NULL,
  tax_point_date               DATE NOT NULL,
  tax_month                    CHAR(7) NOT NULL,
  tax_reporting_action         TEXT NOT NULL DEFAULT 'normal' CHECK (tax_reporting_action IN ('normal', 'prior_period_amendment')),
  wht_income_type              TEXT,
  pnd_form                     TEXT CHECK (pnd_form IN ('pnd3', 'pnd53', 'pnd54')),
  counterparty_tax_id_snapshot TEXT,
  counterparty_branch_snapshot TEXT,
  counterparty_name_snapshot   TEXT NOT NULL,
  pack_id                      TEXT NOT NULL,
  pack_version                 TEXT NOT NULL,
  FOREIGN KEY (entity_id, document_id) REFERENCES ops.commercial_documents (entity_id, id),
  FOREIGN KEY (entity_id, tax_document_id) REFERENCES ops.tax_documents (entity_id, id),
  FOREIGN KEY (entity_id, payment_id) REFERENCES ops.payments (entity_id, id)
);
CREATE INDEX idx_ops_doc_tax_lines_month ON ops.document_tax_lines (entity_id, tax_type, tax_month);

CREATE TABLE ops.document_sequences (
  org_id               UUID NOT NULL,
  entity_id            UUID NOT NULL,
  branch_code          TEXT NOT NULL DEFAULT '00000',
  doc_type             TEXT NOT NULL,
  period_key           TEXT NOT NULL,
  last_seq             INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  last_issued_doc_date DATE,
  PRIMARY KEY (entity_id, branch_code, doc_type, period_key),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.payment_proof_fingerprints (
  id                  UUID PRIMARY KEY,
  org_id              UUID NOT NULL,
  entity_id           UUID NOT NULL,
  proof_kind          TEXT NOT NULL,
  external_ref        TEXT NOT NULL,
  verification_status TEXT NOT NULL CHECK (verification_status IN ('verified', 'unverified_qr_fallback', 'failed')),
  attachment_sha256   CHAR(64) NOT NULL,
  raw_payload_jsonb   JSONB NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, proof_kind, external_ref),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.domain_events (
  id              UUID PRIMARY KEY,
  org_id          UUID NOT NULL,
  entity_id       UUID NOT NULL,
  event_type      TEXT NOT NULL,
  schema_version  INTEGER NOT NULL DEFAULT 1,
  accounting_date DATE NOT NULL,
  actor_jsonb     JSONB NOT NULL,
  correlation_id  TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_jsonb   JSONB NOT NULL,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, idempotency_key),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.external_events (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL,
  entity_id         UUID NOT NULL,
  provider          TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  event_date        DATE,
  amount_tx         NUMERIC(20, 6),
  currency          CHAR(3),
  raw_payload_jsonb JSONB NOT NULL,
  draft_id          UUID,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, provider, external_event_id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ops.module_records (
  id             UUID PRIMARY KEY,
  org_id         UUID NOT NULL,
  entity_id      UUID NOT NULL,
  module_id      TEXT NOT NULL,
  record_type    TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  unique_key     TEXT,
  sort_key       TEXT,
  data_jsonb     JSONB NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE UNIQUE INDEX uq_ops_module_records_unique_key
  ON ops.module_records (entity_id, module_id, record_type, unique_key)
  WHERE unique_key IS NOT NULL;

CREATE INDEX idx_ops_module_records_sort
  ON ops.module_records (entity_id, module_id, record_type, sort_key);

CREATE INDEX idx_ops_module_records_gin
  ON ops.module_records USING gin (data_jsonb);

-- Enable fail-closed FORCE ROW LEVEL SECURITY on all ops.* tables.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'contacts', 'items', 'entity_tax_registrations', 'attachments',
    'commercial_documents', 'commercial_document_lines', 'payments',
    'tax_documents', 'payment_allocations', 'document_tax_lines',
    'document_sequences', 'payment_proof_fingerprints', 'domain_events',
    'external_events', 'module_records'
  ] LOOP
    EXECUTE format('ALTER TABLE ops.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE ops.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY p_org_isolation ON ops.%I FOR ALL TO PUBLIC '
      'USING (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- Restrictive entity_id RLS for zeroerp_mcp_ro_draft on ops.*.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'contacts', 'items', 'commercial_documents', 'commercial_document_lines',
    'payments', 'tax_documents', 'document_tax_lines'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY p_mcp_entity ON ops.%I AS RESTRICTIVE FOR SELECT TO zeroerp_mcp_ro_draft '
      'USING (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- Scoped table grants on ops.*.
REVOKE ALL ON ALL TABLES IN SCHEMA ops FROM PUBLIC, zeroerp_app, zeroerp_ledger_writer, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ops TO zeroerp_app;
GRANT DELETE ON ops.module_records TO zeroerp_app;

GRANT SELECT ON ALL TABLES IN SCHEMA ops TO zeroerp_mcp_ro_draft;

GRANT SELECT ON ALL TABLES IN SCHEMA ops TO zeroerp_worker_ro_draft;
GRANT INSERT ON ops.attachments, ops.payment_proof_fingerprints TO zeroerp_worker_ro_draft;
GRANT UPDATE (pdf_attachment_sha256) ON ops.tax_documents TO zeroerp_worker_ro_draft;
