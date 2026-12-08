-- Migration 0001: Extensions and schemas (roles are provisioned out-of-band by init-roles.sql).
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE SCHEMA IF NOT EXISTS sys;
CREATE SCHEMA IF NOT EXISTS ops;
CREATE SCHEMA IF NOT EXISTS ledger;
CREATE SCHEMA IF NOT EXISTS jobs;

GRANT USAGE ON SCHEMA sys, ops, ledger, jobs TO zeroerp_app;
GRANT USAGE ON SCHEMA sys, ledger TO zeroerp_ledger_writer;
GRANT USAGE ON SCHEMA sys, ops, ledger TO zeroerp_mcp_ro_draft;
GRANT USAGE ON SCHEMA sys, ops, ledger, jobs TO zeroerp_worker_ro_draft;

ALTER DEFAULT PRIVILEGES FOR ROLE zeroerp_migrator IN SCHEMA jobs
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO zeroerp_app, zeroerp_worker_ro_draft;
ALTER DEFAULT PRIVILEGES FOR ROLE zeroerp_migrator IN SCHEMA jobs
  GRANT USAGE, SELECT ON SEQUENCES TO zeroerp_app, zeroerp_worker_ro_draft;
