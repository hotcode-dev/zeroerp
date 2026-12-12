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
  fx_rate_date              DATE NOT NULL,
  fx_rate_source            TEXT NOT NULL DEFAULT 'system',
  subtotal_tx               NUMERIC(20, 6) NOT NULL,
  tax_total_tx              NUMERIC(20, 6) NOT NULL DEFAULT 0,
  grand_total_tx            NUMERIC(20, 6) NOT NULL,
  open_balance_tx           NUMERIC(20, 6) NOT NULL,
  grand_total_base          NUMERIC(20, 6) NOT NULL,
  open_balance_base         NUMERIC(20, 6) NOT NULL,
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

CREATE INDEX idx_ops_docs_entity_status_due
  ON ops.commercial_documents (entity_id, doc_type, status, due_date);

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
  id                        UUID PRIMARY KEY,
  org_id                    UUID NOT NULL,
  entity_id                 UUID NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  direction                 TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  contact_id                UUID NOT NULL,
  payment_date              DATE NOT NULL,
  currency                  CHAR(3) NOT NULL,
  gross_amount_tx           NUMERIC(20, 6) NOT NULL,
  bank_fee_tx               NUMERIC(20, 6) NOT NULL DEFAULT 0,
  wht_deducted_tx           NUMERIC(20, 6) NOT NULL DEFAULT 0,
  net_cash_tx               NUMERIC(20, 6) NOT NULL,
  settlement_fx_rate        NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (settlement_fx_rate > 0),
  settlement_fx_type        TEXT NOT NULL DEFAULT 'identity' CHECK (settlement_fx_type IN ('identity', 'central_bank_buy', 'central_bank_sell', 'mid', 'execution')),
  settlement_fx_date        DATE NOT NULL,
  settlement_fx_source      TEXT NOT NULL DEFAULT 'system',
  cash_account_id           UUID NOT NULL,
  journal_entry_id          UUID NOT NULL,
  reversal_journal_entry_id UUID,
  attachment_sha256         CHAR(64),
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, contact_id) REFERENCES ops.contacts (entity_id, id),
  FOREIGN KEY (entity_id, cash_account_id) REFERENCES ledger.accounts (entity_id, id),
  FOREIGN KEY (entity_id, journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (entity_id, reversal_journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id) DEFERRABLE INITIALLY DEFERRED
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
  booked_functional_ccy  NUMERIC(20, 6) NOT NULL,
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

CREATE TABLE ops.bank_accounts (
  id                   UUID PRIMARY KEY,
  org_id               UUID NOT NULL,
  entity_id            UUID NOT NULL,
  name                 TEXT NOT NULL,
  institution_code     TEXT NOT NULL,
  account_number_last4 TEXT,
  currency             CHAR(3) NOT NULL,
  gl_account_id        UUID NOT NULL,
  preset_id            TEXT,
  custom_mapper_jsonb  JSONB,
  opening_balance_tx   NUMERIC(20, 6) NOT NULL DEFAULT 0,
  opening_balance_date DATE NOT NULL,
  is_active            BOOLEAN NOT NULL DEFAULT true,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, gl_account_id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, gl_account_id) REFERENCES ledger.accounts (entity_id, id)
);

CREATE TABLE ops.bank_statement_imports (
  id                   UUID PRIMARY KEY,
  org_id               UUID NOT NULL,
  entity_id            UUID NOT NULL,
  bank_account_id      UUID NOT NULL,
  source_format        TEXT NOT NULL CHECK (source_format IN ('csv')),
  preset_used          TEXT NOT NULL,
  original_filename    TEXT NOT NULL,
  file_sha256          CHAR(64) NOT NULL,
  period_start         DATE,
  period_end           DATE,
  statement_opening_tx NUMERIC(20, 6),
  statement_closing_tx NUMERIC(20, 6),
  row_count            INTEGER NOT NULL CHECK (row_count >= 0),
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rolled_back')),
  imported_by_user_id  UUID NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  rolled_back_at       TIMESTAMPTZ,
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, bank_account_id) REFERENCES ops.bank_accounts (entity_id, id)
);

CREATE UNIQUE INDEX uq_ops_bank_stmt_imports_sha256
  ON ops.bank_statement_imports (entity_id, bank_account_id, file_sha256)
  WHERE status = 'active';

CREATE TABLE ops.bank_statement_lines (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL,
  entity_id          UUID NOT NULL,
  bank_account_id    UUID NOT NULL,
  import_id          UUID NOT NULL,
  row_no             INTEGER NOT NULL CHECK (row_no >= 1),
  txn_date           DATE NOT NULL,
  value_date         DATE,
  description        TEXT NOT NULL,
  reference          TEXT,
  signed_amount_tx   NUMERIC(20, 6) NOT NULL CHECK (signed_amount_tx <> 0),
  running_balance_tx NUMERIC(20, 6),
  currency           CHAR(3) NOT NULL,
  line_fingerprint   CHAR(64) NOT NULL,
  status             TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'partially_matched', 'matched', 'ignored', 'rolled_back')),
  ignore_reason      TEXT,
  raw_row_jsonb      JSONB NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, bank_account_id) REFERENCES ops.bank_accounts (entity_id, id),
  FOREIGN KEY (entity_id, import_id) REFERENCES ops.bank_statement_imports (entity_id, id)
);

CREATE UNIQUE INDEX uq_ops_bank_stmt_lines_fingerprint
  ON ops.bank_statement_lines (entity_id, bank_account_id, line_fingerprint)
  WHERE status <> 'rolled_back';

CREATE INDEX idx_ops_stmt_lines_acct_status
  ON ops.bank_statement_lines (entity_id, bank_account_id, status, txn_date);

CREATE TABLE ops.bank_reconciliation_links (
  id                      UUID PRIMARY KEY,
  org_id                  UUID NOT NULL,
  entity_id               UUID NOT NULL,
  statement_line_id       UUID NOT NULL,
  journal_line_id         UUID NOT NULL,
  allocated_amount_tx     NUMERIC(20, 6) NOT NULL CHECK (allocated_amount_tx <> 0),
  link_status             TEXT NOT NULL DEFAULT 'active' CHECK (link_status IN ('active', 'unreconciled')),
  reconciled_by_user_id   UUID NOT NULL,
  reconciled_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  unreconciled_by_user_id UUID,
  unreconciled_at         TIMESTAMPTZ,
  unreconcile_reason      TEXT,
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, statement_line_id) REFERENCES ops.bank_statement_lines (entity_id, id),
  FOREIGN KEY (entity_id, journal_line_id) REFERENCES ledger.journal_lines (entity_id, id)
);

CREATE INDEX idx_ops_recon_links_stmt_active
  ON ops.bank_reconciliation_links (entity_id, statement_line_id)
  WHERE link_status = 'active';

CREATE INDEX idx_ops_recon_links_jline_active
  ON ops.bank_reconciliation_links (entity_id, journal_line_id)
  WHERE link_status = 'active';

CREATE TABLE ops.clearing_lot_links (
  id                          UUID PRIMARY KEY,
  org_id                      UUID NOT NULL,
  entity_id                   UUID NOT NULL,
  originating_journal_line_id UUID NOT NULL,
  clearing_journal_entry_id   UUID NOT NULL,
  status                      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reversed_at                 TIMESTAMPTZ,
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, originating_journal_line_id) REFERENCES ledger.journal_lines (entity_id, id),
  FOREIGN KEY (entity_id, clearing_journal_entry_id) REFERENCES ledger.journal_entries (entity_id, id)
);

CREATE UNIQUE INDEX uq_ops_clearing_lot_active
  ON ops.clearing_lot_links (entity_id, originating_journal_line_id)
  WHERE status = 'active';

-- Concurrency-safe reconciliation invariant trigger (BEFORE + AFTER INSERT OR UPDATE).
CREATE OR REPLACE FUNCTION ops.guard_bank_reconciliation_link()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_stmt_txn_date       DATE;
  v_stmt_signed_amount  NUMERIC(20, 6);
  v_stmt_status         TEXT;
  v_bank_gl_account_id  UUID;
  v_bank_currency       CHAR(3);
  v_jl_account_id       UUID;
  v_jl_currency         CHAR(3);
  v_jl_signed_amount    NUMERIC(20, 6);
  v_je_entry_date       DATE;
  v_stmt_period_status  TEXT;
  v_je_period_status    TEXT;
  v_existing_stmt_alloc NUMERIC(20, 6);
  v_existing_jl_alloc   NUMERIC(20, 6);
  v_new_stmt_status     TEXT;
BEGIN
  IF TG_WHEN = 'BEFORE' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NEW.org_id <> OLD.org_id
         OR NEW.entity_id <> OLD.entity_id
         OR NEW.statement_line_id <> OLD.statement_line_id
         OR NEW.journal_line_id <> OLD.journal_line_id
         OR NEW.allocated_amount_tx <> OLD.allocated_amount_tx THEN
        RAISE EXCEPTION 'RECONCILIATION_IMMUTABLE: reconciliation link % core fields cannot be modified', OLD.id
          USING ERRCODE = 'P0001';
      END IF;
      IF OLD.link_status = 'unreconciled' AND NEW.link_status <> 'unreconciled' THEN
        RAISE EXCEPTION 'RECONCILIATION_IMMUTABLE: unreconciled link % cannot be reactivated', OLD.id
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    SELECT bsl.txn_date, bsl.signed_amount_tx, bsl.status, ba.gl_account_id, ba.currency
      INTO v_stmt_txn_date, v_stmt_signed_amount, v_stmt_status, v_bank_gl_account_id, v_bank_currency
    FROM ops.bank_statement_lines bsl
    JOIN ops.bank_accounts ba
      ON ba.entity_id = bsl.entity_id AND ba.id = bsl.bank_account_id
    WHERE bsl.entity_id = NEW.entity_id
      AND bsl.id = NEW.statement_line_id
    FOR UPDATE OF bsl;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'RECONCILIATION_ACCOUNT_MISMATCH: statement line % not found', NEW.statement_line_id
        USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_advisory_xact_lock(
      hashtextextended(NEW.entity_id::text || ':' || NEW.journal_line_id::text, 0)
    );

    SELECT jl.account_id, jl.tx_currency, (jl.tx_debit - jl.tx_credit), je.entry_date
      INTO v_jl_account_id, v_jl_currency, v_jl_signed_amount, v_je_entry_date
    FROM ledger.journal_lines jl
    JOIN ledger.journal_entries je
      ON je.entity_id = jl.entity_id AND je.id = jl.entry_id
    WHERE jl.entity_id = NEW.entity_id
      AND jl.id = NEW.journal_line_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'RECONCILIATION_ACCOUNT_MISMATCH: journal line % not found', NEW.journal_line_id
        USING ERRCODE = 'P0001';
    END IF;

    SELECT fp.status INTO v_stmt_period_status
    FROM ledger.fiscal_periods fp
    WHERE fp.entity_id = NEW.entity_id
      AND v_stmt_txn_date BETWEEN fp.start_date AND fp.end_date;

    SELECT fp.status INTO v_je_period_status
    FROM ledger.fiscal_periods fp
    WHERE fp.entity_id = NEW.entity_id
      AND v_je_entry_date BETWEEN fp.start_date AND fp.end_date;

    IF TG_OP = 'INSERT' THEN
      IF v_stmt_status IN ('ignored', 'rolled_back') THEN
        RAISE EXCEPTION 'RECONCILIATION_IMMUTABLE: statement line % has status %', NEW.statement_line_id, v_stmt_status
          USING ERRCODE = 'P0001';
      END IF;

      IF v_stmt_period_status IN ('soft_closed', 'locked') THEN
        RAISE EXCEPTION 'RECONCILIATION_LOCKED: statement line date % falls in % period', v_stmt_txn_date, v_stmt_period_status
          USING ERRCODE = 'P0001';
      END IF;

      IF NEW.link_status = 'active' THEN
        IF v_jl_account_id <> v_bank_gl_account_id OR v_jl_currency <> v_bank_currency THEN
          RAISE EXCEPTION 'RECONCILIATION_ACCOUNT_MISMATCH: journal line % account/currency does not match bank account', NEW.journal_line_id
            USING ERRCODE = 'P0001';
        END IF;

        IF (NEW.allocated_amount_tx > 0 AND (v_stmt_signed_amount <= 0 OR v_jl_signed_amount <= 0))
           OR (NEW.allocated_amount_tx < 0 AND (v_stmt_signed_amount >= 0 OR v_jl_signed_amount >= 0)) THEN
          RAISE EXCEPTION 'RECONCILIATION_ACCOUNT_MISMATCH: allocation sign does not match statement line and journal line'
            USING ERRCODE = 'P0001';
        END IF;

        SELECT COALESCE(SUM(allocated_amount_tx), 0) INTO v_existing_stmt_alloc
        FROM ops.bank_reconciliation_links
        WHERE entity_id = NEW.entity_id
          AND statement_line_id = NEW.statement_line_id
          AND link_status = 'active';

        IF ABS(v_existing_stmt_alloc + NEW.allocated_amount_tx) > ABS(v_stmt_signed_amount) THEN
          RAISE EXCEPTION 'RECONCILIATION_OVERALLOCATED: statement line % allocation exceeds signed amount', NEW.statement_line_id
            USING ERRCODE = 'P0001';
        END IF;

        SELECT COALESCE(SUM(allocated_amount_tx), 0) INTO v_existing_jl_alloc
        FROM ops.bank_reconciliation_links
        WHERE entity_id = NEW.entity_id
          AND journal_line_id = NEW.journal_line_id
          AND link_status = 'active';

        IF ABS(v_existing_jl_alloc + NEW.allocated_amount_tx) > ABS(v_jl_signed_amount) THEN
          RAISE EXCEPTION 'RECONCILIATION_OVERALLOCATED: journal line % allocation exceeds cash amount', NEW.journal_line_id
            USING ERRCODE = 'P0001';
        END IF;
      END IF;
    ELSIF TG_OP = 'UPDATE' AND OLD.link_status = 'active' AND NEW.link_status = 'unreconciled' THEN
      IF v_stmt_period_status IN ('soft_closed', 'locked') OR v_je_period_status IN ('soft_closed', 'locked') THEN
        RAISE EXCEPTION 'RECONCILIATION_LOCKED: cannot unreconcile link % in soft_closed or locked period', OLD.id
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  -- AFTER INSERT OR UPDATE: recompute statement line status.
  SELECT bsl.signed_amount_tx, bsl.status
    INTO v_stmt_signed_amount, v_stmt_status
  FROM ops.bank_statement_lines bsl
  WHERE bsl.entity_id = NEW.entity_id
    AND bsl.id = NEW.statement_line_id;

  IF v_stmt_status NOT IN ('ignored', 'rolled_back') THEN
    SELECT COALESCE(SUM(allocated_amount_tx), 0) INTO v_existing_stmt_alloc
    FROM ops.bank_reconciliation_links
    WHERE entity_id = NEW.entity_id
      AND statement_line_id = NEW.statement_line_id
      AND link_status = 'active';

    IF v_existing_stmt_alloc = 0 THEN
      v_new_stmt_status := 'unmatched';
    ELSIF ABS(v_existing_stmt_alloc) = ABS(v_stmt_signed_amount) THEN
      v_new_stmt_status := 'matched';
    ELSE
      v_new_stmt_status := 'partially_matched';
    END IF;

    UPDATE ops.bank_statement_lines
    SET status = v_new_stmt_status
    WHERE entity_id = NEW.entity_id
      AND id = NEW.statement_line_id
      AND status <> v_new_stmt_status;
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_bank_reconciliation_links_before
  BEFORE INSERT OR UPDATE ON ops.bank_reconciliation_links
  FOR EACH ROW EXECUTE FUNCTION ops.guard_bank_reconciliation_link();

CREATE TRIGGER trg_bank_reconciliation_links_after
  AFTER INSERT OR UPDATE ON ops.bank_reconciliation_links
  FOR EACH ROW EXECUTE FUNCTION ops.guard_bank_reconciliation_link();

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
    'external_events', 'bank_accounts', 'bank_statement_imports',
    'bank_statement_lines', 'bank_reconciliation_links', 'clearing_lot_links'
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

-- Restrictive entity_id RLS for zeroerp_mcp_ro_draft across all entity-scoped ops.* tables.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'contacts', 'items', 'entity_tax_registrations', 'attachments',
    'commercial_documents', 'commercial_document_lines', 'payments',
    'tax_documents', 'payment_allocations', 'document_tax_lines',
    'document_sequences', 'payment_proof_fingerprints', 'domain_events',
    'external_events', 'bank_accounts', 'bank_statement_imports',
    'bank_statement_lines', 'bank_reconciliation_links', 'clearing_lot_links'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY p_mcp_entity ON ops.%I AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft '
      'USING (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid) '
      'WITH CHECK (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- Scoped table grants on ops.*.
REVOKE ALL ON ALL TABLES IN SCHEMA ops FROM PUBLIC, zeroerp_app, zeroerp_ledger_writer, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ops TO zeroerp_app;

GRANT SELECT ON ALL TABLES IN SCHEMA ops TO zeroerp_mcp_ro_draft;
GRANT INSERT, UPDATE ON ops.contacts, ops.items TO zeroerp_mcp_ro_draft;

GRANT SELECT ON ALL TABLES IN SCHEMA ops TO zeroerp_worker_ro_draft;
GRANT INSERT ON ops.attachments, ops.payment_proof_fingerprints TO zeroerp_worker_ro_draft;
GRANT UPDATE (pdf_attachment_sha256) ON ops.tax_documents TO zeroerp_worker_ro_draft;
