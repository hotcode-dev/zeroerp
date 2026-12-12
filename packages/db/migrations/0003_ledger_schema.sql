-- Migration 0003: Immutable Double-Entry Ledger (ledger.*) + Triggers + Scoped Table Grants.

CREATE TABLE ledger.accounts (
  id                 UUID PRIMARY KEY,
  org_id             UUID NOT NULL,
  entity_id          UUID NOT NULL,
  code               TEXT NOT NULL,
  name_en            TEXT NOT NULL,
  name_local         TEXT,
  account_type       TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  normal_balance     TEXT NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  is_control_account BOOLEAN NOT NULL DEFAULT false,
  locked_currency    CHAR(3),
  is_active          BOOLEAN NOT NULL DEFAULT true,
  archived_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, code),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ledger.entity_system_accounts (
  org_id     UUID NOT NULL,
  entity_id  UUID NOT NULL,
  role       TEXT NOT NULL,
  account_id UUID NOT NULL,
  PRIMARY KEY (entity_id, role),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id)
);

CREATE TABLE ledger.fiscal_periods (
  id                UUID PRIMARY KEY,
  org_id            UUID NOT NULL,
  entity_id         UUID NOT NULL,
  name              TEXT NOT NULL,
  start_date        DATE NOT NULL,
  end_date          DATE NOT NULL,
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'locked')),
  locked_by_user_id UUID,
  locked_at         TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (start_date <= end_date),
  UNIQUE (entity_id, id),
  EXCLUDE USING gist (entity_id WITH =, daterange(start_date, end_date, '[]') WITH &&),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ledger.fx_rates (
  id             UUID PRIMARY KEY,
  org_id         UUID NOT NULL,
  entity_id      UUID NOT NULL,
  base_currency  CHAR(3) NOT NULL,
  quote_currency CHAR(3) NOT NULL,
  rate_date      DATE NOT NULL,
  rate_type      TEXT NOT NULL CHECK (rate_type IN ('central_bank_buy', 'central_bank_sell', 'mid', 'execution')),
  rate           NUMERIC(20, 10) NOT NULL CHECK (rate > 0),
  source         TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, base_currency, quote_currency, rate_date, rate_type),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id)
);

CREATE TABLE ledger.journal_entries (
  id                   UUID PRIMARY KEY,
  org_id               UUID NOT NULL,
  entity_id            UUID NOT NULL,
  entry_date           DATE NOT NULL,
  entry_type           TEXT NOT NULL CHECK (entry_type IN ('standard', 'reversal', 'opening_balance', 'fx_revaluation', 'closing')),
  reverses_entry_id    UUID,
  source_module        TEXT NOT NULL,
  source_type          TEXT NOT NULL,
  source_event_id      UUID NOT NULL,
  posted_by_actor_type TEXT NOT NULL CHECK (posted_by_actor_type = 'human'),
  posted_by_user_id    UUID NOT NULL,
  trace_id             TEXT NOT NULL,
  attachment_sha256    CHAR(64),
  created_xid          xid8 NOT NULL DEFAULT pg_current_xact_id(),
  posted_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, id),
  UNIQUE (entity_id, source_event_id),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, reverses_entry_id) REFERENCES ledger.journal_entries (entity_id, id)
);

CREATE UNIQUE INDEX uq_ledger_journal_entries_reverses
  ON ledger.journal_entries (entity_id, reverses_entry_id)
  WHERE reverses_entry_id IS NOT NULL;

CREATE INDEX idx_ledger_entries_entity_date ON ledger.journal_entries (entity_id, entry_date);

CREATE TABLE ledger.journal_lines (
  id                       UUID PRIMARY KEY,
  org_id                   UUID NOT NULL,
  entity_id                UUID NOT NULL,
  entry_id                 UUID NOT NULL,
  account_id               UUID NOT NULL,
  tx_currency              CHAR(3) NOT NULL,
  tx_debit                 NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (tx_debit >= 0),
  tx_credit                NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (tx_credit >= 0),
  fx_rate                  NUMERIC(20, 10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_rate_type             TEXT NOT NULL DEFAULT 'identity' CHECK (fx_rate_type IN ('identity', 'central_bank_buy', 'central_bank_sell', 'mid', 'execution')),
  fx_rate_source           TEXT NOT NULL DEFAULT 'system',
  fx_rate_date             DATE NOT NULL,
  base_debit               NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (base_debit >= 0),
  base_credit              NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (base_credit >= 0),
  is_functional_adjustment BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (entity_id, id),
  FOREIGN KEY (entity_id, entry_id) REFERENCES ledger.journal_entries (entity_id, id),
  FOREIGN KEY (entity_id, account_id) REFERENCES ledger.accounts (entity_id, id),
  CHECK (
    (NOT is_functional_adjustment AND (
      (base_debit > 0 AND base_credit = 0 AND tx_debit > 0 AND tx_credit = 0) OR
      (base_credit > 0 AND base_debit = 0 AND tx_credit > 0 AND tx_debit = 0)
    )) OR
    (is_functional_adjustment AND tx_debit = 0 AND tx_credit = 0 AND (
      (base_debit > 0 AND base_credit = 0) OR
      (base_credit > 0 AND base_debit = 0)
    ))
  )
);

CREATE INDEX idx_ledger_lines_entity_account ON ledger.journal_lines (entity_id, account_id);
CREATE INDEX idx_ledger_lines_entity_acct_ccy ON ledger.journal_lines (entity_id, account_id, tx_currency);
CREATE INDEX idx_ledger_lines_entry ON ledger.journal_lines (entity_id, entry_id);

-- 1. Unconditional append-only immutability on journal_entries and journal_lines.
CREATE OR REPLACE FUNCTION ledger.forbid_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'LEDGER_IMMUTABLE_ENTRY: posted ledger rows cannot be updated or deleted'
    USING ERRCODE = 'P0001';
END;
$$;

CREATE TRIGGER trg_journal_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger.journal_entries
  FOR EACH ROW EXECUTE FUNCTION ledger.forbid_ledger_mutation();

CREATE TRIGGER trg_journal_lines_immutable
  BEFORE UPDATE OR DELETE ON ledger.journal_lines
  FOR EACH ROW EXECUTE FUNCTION ledger.forbid_ledger_mutation();

-- 2. Locked fiscal periods cannot revert to open or soft_closed.
CREATE OR REPLACE FUNCTION ledger.guard_fiscal_period_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'locked' AND NEW.status <> 'locked' THEN
    RAISE EXCEPTION 'LEDGER_PERIOD_LOCKED: locked fiscal period % cannot be reopened', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_fiscal_periods_transition
  BEFORE UPDATE ON ledger.fiscal_periods
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_fiscal_period_transition();

-- 2b. Protect manual_override FX rates from automated or CSV overwrites.
CREATE OR REPLACE FUNCTION ledger.guard_fx_manual_override()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.source = 'manual_override' AND NEW.source <> 'manual_override' THEN
    RAISE EXCEPTION 'FX_MANUAL_OVERRIDE_PROTECTED: manual_override FX rate % cannot be overwritten by %', OLD.id, NEW.source
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_fx_rates_manual_override_guard
  BEFORE UPDATE ON ledger.fx_rates
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_fx_manual_override();

-- 3. BEFORE INSERT on journal_entries: force created_xid + FOR SHARE fiscal period check.
CREATE OR REPLACE FUNCTION ledger.before_insert_journal_entry()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status TEXT;
BEGIN
  NEW.created_xid := pg_current_xact_id();

  SELECT fp.status INTO v_status
  FROM ledger.fiscal_periods fp
  WHERE fp.entity_id = NEW.entity_id
    AND NEW.entry_date BETWEEN fp.start_date AND fp.end_date
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEDGER_PERIOD_NOT_FOUND: no fiscal period covers %', NEW.entry_date
      USING ERRCODE = 'P0001';
  END IF;

  IF v_status = 'locked' THEN
    RAISE EXCEPTION 'LEDGER_PERIOD_LOCKED: fiscal period covering % is locked', NEW.entry_date
      USING ERRCODE = 'P0001';
  END IF;

  IF v_status = 'soft_closed'
     AND NEW.source_type NOT IN ('ManualJournalPosted', 'PeriodFXRevaluationPosted')
     AND NEW.entry_type <> 'closing' THEN
    RAISE EXCEPTION 'LEDGER_PERIOD_SOFT_CLOSED: period covering % rejects operational posting', NEW.entry_date
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_journal_entries_before_insert
  BEFORE INSERT ON ledger.journal_entries
  FOR EACH ROW EXECUTE FUNCTION ledger.before_insert_journal_entry();

-- 4. BEFORE INSERT on journal_lines: enforce same-xid append, scale, functional identity, adjustment guard.
CREATE OR REPLACE FUNCTION ledger.before_insert_journal_line()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_entry_xid  xid8;
  v_entry_type TEXT;
  v_func_ccy   CHAR(3);
  v_scale      SMALLINT;
  v_locked_ccy CHAR(3);
  v_is_round   BOOLEAN;
BEGIN
  SELECT je.created_xid, je.entry_type
    INTO v_entry_xid, v_entry_type
  FROM ledger.journal_entries je
  WHERE je.entity_id = NEW.entity_id
    AND je.id = NEW.entry_id;

  IF NOT FOUND OR v_entry_xid <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'LEDGER_POST_COMMIT_APPEND: cannot append lines to committed entry %', NEW.entry_id
      USING ERRCODE = 'P0001';
  END IF;

  SELECT e.functional_currency, e.functional_currency_scale
    INTO v_func_ccy, v_scale
  FROM sys.entities e
  WHERE e.id = NEW.entity_id;

  IF NEW.base_debit <> round(NEW.base_debit, v_scale)
     OR NEW.base_credit <> round(NEW.base_credit, v_scale) THEN
    RAISE EXCEPTION 'LEDGER_FUNCTIONAL_SCALE_MISMATCH: base amount exceeds entity scale %', v_scale
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT NEW.is_functional_adjustment AND NEW.tx_currency = v_func_ccy THEN
    IF NEW.fx_rate <> 1 OR NEW.tx_debit <> NEW.base_debit OR NEW.tx_credit <> NEW.base_credit THEN
      RAISE EXCEPTION 'LEDGER_FUNCTIONAL_IDENTITY_MISMATCH: functional currency line must use fx_rate = 1 and tx = base'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT a.locked_currency INTO v_locked_ccy
  FROM ledger.accounts a
  WHERE a.entity_id = NEW.entity_id
    AND a.id = NEW.account_id;

  IF NOT NEW.is_functional_adjustment AND v_locked_ccy IS NOT NULL AND NEW.tx_currency <> v_locked_ccy THEN
    RAISE EXCEPTION 'BANK_GL_CURRENCY_MISMATCH: account % is locked to currency % (got %)', NEW.account_id, v_locked_ccy, NEW.tx_currency
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.is_functional_adjustment THEN
    SELECT EXISTS (
      SELECT 1 FROM ledger.entity_system_accounts esa
      WHERE esa.entity_id = NEW.entity_id
        AND esa.account_id = NEW.account_id
        AND esa.role = 'ROUNDING_VARIANCE'
    ) INTO v_is_round;

    IF v_entry_type <> 'fx_revaluation' AND NOT v_is_round THEN
      RAISE EXCEPTION 'LEDGER_INVALID_ADJUSTMENT_LINE: is_functional_adjustment allowed only on fx_revaluation or ROUNDING_VARIANCE'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_journal_lines_before_insert
  BEFORE INSERT ON ledger.journal_lines
  FOR EACH ROW EXECUTE FUNCTION ledger.before_insert_journal_line();

-- 5. Single-execution deferred balance constraint trigger on journal_entries.
CREATE OR REPLACE FUNCTION ledger.check_journal_entry_balanced()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_line_count  INTEGER;
  v_base_debit  NUMERIC(20, 6);
  v_base_credit NUMERIC(20, 6);
  v_ccy_count   INTEGER;
  v_tx_debit    NUMERIC(20, 6);
  v_tx_credit   NUMERIC(20, 6);
BEGIN
  SELECT
    COUNT(*),
    COALESCE(SUM(base_debit), 0),
    COALESCE(SUM(base_credit), 0),
    COUNT(DISTINCT CASE WHEN NOT is_functional_adjustment THEN tx_currency END),
    COALESCE(SUM(CASE WHEN NOT is_functional_adjustment THEN tx_debit ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN NOT is_functional_adjustment THEN tx_credit ELSE 0 END), 0)
  INTO v_line_count, v_base_debit, v_base_credit, v_ccy_count, v_tx_debit, v_tx_credit
  FROM ledger.journal_lines
  WHERE entity_id = NEW.entity_id
    AND entry_id = NEW.id;

  IF v_line_count < 2 THEN
    RAISE EXCEPTION 'LEDGER_UNBALANCED_ENTRY: journal entry % must have at least 2 lines (found %)', NEW.id, v_line_count
      USING ERRCODE = 'P0001';
  END IF;

  IF v_base_debit <> v_base_credit THEN
    RAISE EXCEPTION 'LEDGER_UNBALANCED_ENTRY: base_debit (%) <> base_credit (%) for entry %', v_base_debit, v_base_credit, NEW.id
      USING ERRCODE = 'P0001';
  END IF;

  IF v_ccy_count = 1 AND v_tx_debit <> v_tx_credit THEN
    RAISE EXCEPTION 'LEDGER_UNBALANCED_ENTRY: single-currency tx_debit (%) <> tx_credit (%) for entry %', v_tx_debit, v_tx_credit, NEW.id
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_journal_entries_balanced
  AFTER INSERT ON ledger.journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger.check_journal_entry_balanced();

-- Enable fail-closed FORCE ROW LEVEL SECURITY on all ledger.* tables.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'accounts', 'entity_system_accounts', 'fiscal_periods',
    'fx_rates', 'journal_entries', 'journal_lines'
  ] LOOP
    EXECUTE format('ALTER TABLE ledger.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE ledger.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY p_org_isolation ON ledger.%I FOR ALL TO PUBLIC '
      'USING (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- Restrictive entity_id RLS for zeroerp_mcp_ro_draft across all ledger.* tables.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'accounts', 'entity_system_accounts', 'fiscal_periods',
    'fx_rates', 'journal_entries', 'journal_lines'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY p_mcp_entity ON ledger.%I AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft '
      'USING (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid) '
      'WITH CHECK (entity_id = NULLIF(current_setting(''app.current_entity_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END;
$$;

-- Scoped table grants (immutability revokes strictly on journal_entries & journal_lines).
REVOKE ALL ON ALL TABLES IN SCHEMA ledger FROM PUBLIC, zeroerp_app, zeroerp_ledger_writer, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;

GRANT SELECT ON ledger.journal_entries, ledger.journal_lines TO zeroerp_app, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;
GRANT SELECT, INSERT ON ledger.journal_entries, ledger.journal_lines TO zeroerp_ledger_writer;

GRANT SELECT, INSERT, UPDATE ON ledger.accounts, ledger.entity_system_accounts, ledger.fiscal_periods, ledger.fx_rates TO zeroerp_app;
GRANT SELECT ON ledger.accounts, ledger.entity_system_accounts TO zeroerp_ledger_writer;
GRANT SELECT, UPDATE ON ledger.fiscal_periods TO zeroerp_ledger_writer;

GRANT SELECT ON ledger.accounts, ledger.entity_system_accounts, ledger.fiscal_periods, ledger.fx_rates TO zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;
GRANT INSERT, UPDATE ON ledger.accounts TO zeroerp_mcp_ro_draft;
