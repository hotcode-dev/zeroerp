-- Bootstrap 5 least-privilege PostgreSQL 17 roles outside SQL migrations.
-- Executed by postgres:17-alpine entrypoint or DBA setup on managed Postgres.
\set migrator_pw `echo "${ZEROERP_MIGRATOR_PASSWORD:-zeroerp_migrator_dev}"`
\set app_pw `echo "${ZEROERP_APP_PASSWORD:-zeroerp_app_dev}"`
\set mcp_pw `echo "${ZEROERP_MCP_PASSWORD:-zeroerp_mcp_dev}"`
\set worker_pw `echo "${ZEROERP_WORKER_PASSWORD:-zeroerp_worker_dev}"`
\set db_name `echo "${POSTGRES_DB:-zeroerp}"`

SELECT format('CREATE ROLE zeroerp_migrator LOGIN BYPASSRLS PASSWORD %L', :'migrator_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zeroerp_migrator') \gexec

SELECT format('CREATE ROLE zeroerp_app LOGIN NOINHERIT NOBYPASSRLS PASSWORD %L', :'app_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zeroerp_app') \gexec

SELECT 'CREATE ROLE zeroerp_ledger_writer NOLOGIN NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zeroerp_ledger_writer') \gexec

SELECT format('CREATE ROLE zeroerp_mcp_ro_draft LOGIN NOBYPASSRLS PASSWORD %L', :'mcp_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zeroerp_mcp_ro_draft') \gexec

SELECT format('CREATE ROLE zeroerp_worker_ro_draft LOGIN NOBYPASSRLS PASSWORD %L', :'worker_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zeroerp_worker_ro_draft') \gexec

-- Allow zeroerp_app to assume zeroerp_ledger_writer ONLY via explicit SET LOCAL ROLE (never inherited).
GRANT zeroerp_ledger_writer TO zeroerp_app WITH INHERIT FALSE, SET TRUE;

-- Allow zeroerp_migrator to create schemas/extensions and own migrations in this database.
SELECT format('GRANT ALL PRIVILEGES ON DATABASE %I TO zeroerp_migrator', :'db_name') \gexec
GRANT ALL ON SCHEMA public TO zeroerp_migrator;
ALTER ROLE zeroerp_migrator SET search_path = public, sys, ops, ledger, jobs;
-- Allow migrator to create btree_gist extension cleanly (superuser creates it if restricted).
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Grant CONNECT to runtime roles.
SELECT format('GRANT CONNECT ON DATABASE %I TO zeroerp_app, zeroerp_mcp_ro_draft, zeroerp_worker_ro_draft', :'db_name') \gexec
