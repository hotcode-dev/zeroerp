-- Phase 2C forward-only migration:
-- Entity-scoped E-Invoice submissions (ETDA PDF/A-3 + CII XML, OASIS UBL 2.1 / PEPPOL BIS 3.0)
-- with FORCE RLS, `p_mcp_entity`, partial unique active index, and immutability trigger.

CREATE TABLE ops.einvoice_submissions (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL,
  entity_id              UUID NOT NULL,
  commercial_document_id UUID NOT NULL,
  format                 TEXT NOT NULL CHECK (format IN ('etda_cii_pdfa3', 'ubl21_peppol')),
  status                 TEXT NOT NULL CHECK (
    status IN ('generated', 'signed', 'submitting', 'submitted', 'accepted', 'rejected')
  ),
  xml_blob_key           TEXT NOT NULL,
  pdfa3_blob_key         TEXT,
  xml_sha256             CHAR(64) NOT NULL,
  signature_fingerprint  TEXT,
  transport_ref          TEXT,
  idempotency_key        CHAR(64) NOT NULL,
  warnings_jsonb         JSONB NOT NULL DEFAULT '[]'::jsonb,
  validation_report_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id     UUID NOT NULL REFERENCES sys.users(id),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, entity_id) REFERENCES sys.entities (org_id, id),
  FOREIGN KEY (entity_id, commercial_document_id) REFERENCES ops.commercial_documents (entity_id, id)
);

CREATE UNIQUE INDEX uq_ops_einvoice_active
  ON ops.einvoice_submissions (entity_id, commercial_document_id, format)
  WHERE status <> 'rejected';

CREATE INDEX idx_ops_einvoice_doc
  ON ops.einvoice_submissions (org_id, entity_id, commercial_document_id);

CREATE OR REPLACE FUNCTION ops.prevent_submitted_einvoice_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('submitted', 'accepted') THEN
    IF NEW.xml_blob_key IS DISTINCT FROM OLD.xml_blob_key
       OR NEW.pdfa3_blob_key IS DISTINCT FROM OLD.pdfa3_blob_key
       OR NEW.xml_sha256 IS DISTINCT FROM OLD.xml_sha256
       OR NEW.status NOT IN ('submitted', 'accepted') THEN
      RAISE EXCEPTION 'EINVOICE_IMMUTABLE: submitted or accepted e-invoice submissions cannot be altered';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_einvoice_submissions_immutable
  BEFORE UPDATE ON ops.einvoice_submissions
  FOR EACH ROW
  EXECUTE FUNCTION ops.prevent_submitted_einvoice_mutation();

ALTER TABLE ops.einvoice_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.einvoice_submissions FORCE ROW LEVEL SECURITY;

CREATE POLICY p_org_isolation ON ops.einvoice_submissions FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

CREATE POLICY p_mcp_entity ON ops.einvoice_submissions AS RESTRICTIVE FOR ALL TO zeroerp_mcp_ro_draft
  USING (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON ops.einvoice_submissions TO zeroerp_app;
GRANT SELECT ON ops.einvoice_submissions TO zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft;
