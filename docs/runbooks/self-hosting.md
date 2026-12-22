# Self-Hosting ZeroERP (Production Runbook)

This guide covers deploying ZeroERP in production with Docker Compose (`docker-compose.prod.yml`), PostgreSQL 19, automatic HTTPS via Caddy, initial owner bootstrapping, backups, and upgrades.

## Prerequisites

- Linux host with Docker Engine `24+` and Docker Compose v2 (`docker compose`)
- A domain name (e.g. `erp.example.com`) pointing to your host if using TLS
- Ports `80` and `443` reachable if using the bundled Caddy profile (PostgreSQL port `5432` is **never** exposed to the host)

## 1. Create `.env.prod`

Generate strong, unique secrets and database passwords (never reuse `.env.example` dev values — `apps/api` will refuse to boot in production if default secrets or dev DB passwords are detected):

```bash
# Helper to generate 32-byte hex secrets
openssl rand -hex 32
```

Create `.env.prod` (`chmod 600 .env.prod`):

```dotenv
ZEROERP_IMAGE=ghcr.io/hotcode-dev/zeroerp:0.1.0
ZEROERP_DOMAIN=erp.example.com
ZEROERP_PUBLIC_ORIGIN=https://erp.example.com

# Security (required; >= 32 chars each)
ZEROERP_COOKIE_SECURE=true
ZEROERP_TRUST_PROXY=true
ZEROERP_JWT_SECRET=<replace-with-openssl-rand-hex-32>
ZEROERP_PAIRING_SECRET=<replace-with-openssl-rand-hex-32>

# MCP Streamable HTTP allowlists (match your public host/origin)
ZEROERP_MCP_ALLOWED_HOSTS=erp.example.com
ZEROERP_MCP_ALLOWED_ORIGINS=https://erp.example.com

# PostgreSQL 19 least-privilege role passwords (rotate every password)
POSTGRES_DB=zeroerp
POSTGRES_USER=postgres
POSTGRES_PASSWORD=<strong-unique-password-1>
ZEROERP_MIGRATOR_PASSWORD=<strong-unique-password-2>
ZEROERP_APP_PASSWORD=<strong-unique-password-3>
ZEROERP_MCP_PASSWORD=<strong-unique-password-4>
ZEROERP_WORKER_PASSWORD=<strong-unique-password-5>

# Optional: S3-compatible blob storage (default: local Docker volume /data/blobs)
ZEROERP_BLOB_BACKEND=local
# ZEROERP_S3_ENDPOINT=
# ZEROERP_S3_BUCKET=
# ZEROERP_S3_REGION=auto
# ZEROERP_S3_ACCESS_KEY_ID=
# ZEROERP_S3_SECRET_ACCESS_KEY=

# Optional: AI OCR (mock requires zero API keys)
ZEROERP_AI_MODE=mock
# GEMINI_API_KEY=

# Optional: Bank of Thailand FX (live | mock | disabled)
ZEROERP_BOT_FX_MODE=mock
# ZEROERP_BOT_API_KEY=
```

## 2. Start the Stack

With bundled automatic HTTPS via Caddy:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml --profile caddy up -d
```

Or behind your own existing reverse proxy (Nginx / Traefik / Cloudflare Tunnel), which binds `api` to `127.0.0.1:3000` only:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

Startup order:
1. `postgres` initializes PostgreSQL 19 and creates the least-privilege roles via `docker/postgres/init-roles.sql`.
2. `migrate` runs forward-only schema + `pg-boss` migrations and exits `0`.
3. `api` and `worker` start once `migrate` completes.

Verify health:

```bash
curl -fsS http://127.0.0.1:3000/api/v1/health
curl -fsS http://127.0.0.1:3000/api/v1/health/ready
```

## 3. Bootstrap Your First Organization & Owner

Do **not** run `db:seed` in production (it creates hardcoded demo credentials). Instead, run the idempotent production bootstrap command once:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml run --rm --no-deps \
  -e ZEROERP_BOOTSTRAP_ORG_SLUG="acme-corp" \
  -e ZEROERP_BOOTSTRAP_ORG_NAME="Acme Corp" \
  -e ZEROERP_BOOTSTRAP_OWNER_EMAIL="owner@example.com" \
  -e ZEROERP_BOOTSTRAP_OWNER_PASSWORD="<strong-password-min-12-chars>" \
  -e ZEROERP_BOOTSTRAP_PACK="global" \
  migrate bun run db:bootstrap
```

- Use `ZEROERP_BOOTSTRAP_PACK="th"` for Thailand (`THB`, `Asia/Bangkok`, `pack.th`) or `"global"` (`USD`, `UTC`, `pack.global`).
- Optional overrides: `ZEROERP_BOOTSTRAP_OWNER_NAME`, `ZEROERP_BOOTSTRAP_ENTITY_NAME`, `ZEROERP_BOOTSTRAP_CURRENCY`, `ZEROERP_BOOTSTRAP_TIMEZONE`.
- If an organization already exists, `db:bootstrap` exits cleanly without modifying any data.

## 4. Backups & Restore

Back up both PostgreSQL (`zeroerp_pgdata`) and uploaded attachments (`zeroerp_blobs`, or your S3 bucket). The shipped, tested `zeroerp backup` CLI captures the database **and** the attachment blobs in one command, and `zeroerp backup verify` mechanically proves a restore works.

### 4.1 One-command backup (database + attachments)

The `api` service already has `DATABASE_MIGRATOR_URL`, `ZEROERP_BLOB_LOCAL_DIR=/data/blobs`, and the `zeroerp_blobs` volume mounted, so run the backup from inside it. Choose a timestamp once and reuse the same `${TS}` string for every artifact name below:

```bash
TS=$(date -u +%Y%m%dT%H%M%SZ)
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T api \
  bun apps/cli/src/index.ts backup --out "/tmp/zeroerp-${TS}.dump"
```

`zeroerp backup` runs `pg_dump -Fc` and, because `ZEROERP_BLOB_LOCAL_DIR` exists in the `api` container, also copies `/data/blobs` to a sibling `<dump>.blobs` directory. Retrieve **both** artifacts to the host (`${TS}` is the same value used for `--out`):

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml cp \
  "api:/tmp/zeroerp-${TS}.dump" "./zeroerp-${TS}.dump"
docker compose --env-file .env.prod -f docker-compose.prod.yml cp \
  "api:/tmp/zeroerp-${TS}.dump.blobs" "./zeroerp-${TS}.dump.blobs"
```

The container runs as the non-root `zeroerp` user (uid `10001`) on an ephemeral filesystem, so anything written under `/tmp` — or to the `backup` default `--out ./zeroerp-backup-<ts>.dump`, which is relative to the container's `/app` working directory — is lost when the container is removed. `docker compose cp` the artifacts off the host immediately (above), or point `--out` at a bind-mounted backup directory for durability.

### 4.2 Verified restore drill

`zeroerp backup verify` restores the dump into an isolated scratch database (`zeroerp_verify_*`, dropped afterwards) and asserts: the connecting role has `BYPASSRLS`/`SUPERUSER` (a `NOBYPASSRLS` role would silently export 0 rows under `FORCE ROW LEVEL SECURITY`), row-count parity for `ledger.journal_entries`, `ops.commercial_documents`, and `ops.bank_statement_lines`, per-entity Trial-Balance SHA-256 digests, the `IntegrityWatchdogService`, and — when a `.dump.blobs` sibling is present — the attachment blobs. On success it writes a `backup.verified` row to `sys.audit_log` per verified entity and exits `0`; any failure exits `1`.

`backup verify` needs a superuser connection to create the scratch database. In production the `api` container has no `POSTGRES_USER`/`POSTGRES_PASSWORD`, and the command's derived fallback would default to the dev password `zeroerp_postgres_dev` and fail. Supply the superuser explicitly — either `DATABASE_SUPERUSER_URL` (a full PostgreSQL superuser URL) or `POSTGRES_USER` + `POSTGRES_PASSWORD` (which the fallback assembles the URL from):

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T api \
  -e DATABASE_SUPERUSER_URL="postgres://postgres:<postgres-superuser-password>@postgres:5432/postgres" \
  bun apps/cli/src/index.ts backup verify --file "/tmp/zeroerp-${TS}.dump"
```

or, equivalently:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T api \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=***<changeme> \
  bun apps/cli/src/index.ts backup verify --file "/tmp/zeroerp-${TS}.dump"
```

Run the drill against the dump you just created, or copy an archived dump back into the container first: `docker compose ... cp "./zeroerp-${TS}.dump" api:/tmp/zeroerp-${TS}.dump`.

### 4.3 Attachment (blob) restore

Blob keys are content-addressed (`<org_id>/<entity_id>/<sha256>`), so copying a `.dump.blobs` archive back into the `zeroerp_blobs` volume is additive and collision-safe. Use `docker compose cp` (no extra image pull, same volume the `api`/`worker` services mount):

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml cp \
  "./zeroerp-${TS}.dump.blobs/." api:/data/blobs/
```

For a full replacement (e.g. rolling back to a pre-incident blob set), clear the volume inside the container first, then copy:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T api \
  sh -c 'find /data/blobs -mindepth 1 -delete'
docker compose --env-file .env.prod -f docker-compose.prod.yml cp \
  "./zeroerp-${TS}.dump.blobs/." api:/data/blobs/
```

With `ZEROERP_BLOB_BACKEND=s3`, restore the `.dump.blobs` tree into the bucket with your S3 tooling instead — the archive mirrors the `<org_id>/<entity_id>/<sha256>` key layout.

### 4.4 Manual fallback (`pg_dump` / `pg_restore`)

If the CLI is unavailable, the raw commands still work but capture **only** the database — back up and restore the blobs separately (§4.3):

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U postgres -Fc zeroerp > "zeroerp-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

Restore into a clean database:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml stop api worker
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U postgres --clean --if-exists -d zeroerp < zeroerp-YYYYMMDDTHHMMSSZ.dump
docker compose --env-file .env.prod -f docker-compose.prod.yml start api worker
```

## 5. Upgrades

1. Take a fresh `pg_dump` backup first.
2. Update `ZEROERP_IMAGE` in `.env.prod` to the new release tag (e.g. `ghcr.io/hotcode-dev/zeroerp:0.1.1`).
3. Pull and recreate (the `migrate` service will automatically apply forward-only migrations before `api` and `worker` restart):

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

## 6. Secret Rotation

- **`ZEROERP_JWT_SECRET`**: Update in `.env.prod` and restart `api`. Existing JWT access tokens will expire/invalidate and clients will refresh or re-authenticate.
- **`ZEROERP_PAIRING_SECRET`**: Update in `.env.prod` and restart `api`. Only affects in-flight channel pairing codes.
- **Database role passwords**: Alter the role password in PostgreSQL (`ALTER ROLE zeroerp_app WITH PASSWORD '...';`), update `.env.prod`, and restart `api` and `worker`.

## Security Checklist Before Exposing to the Internet

- [ ] `ZEROERP_PUBLIC_ORIGIN` uses `https://` and `ZEROERP_COOKIE_SECURE=true`
- [ ] `ZEROERP_TRUST_PROXY=true` **only** when traffic passes exclusively through your trusted reverse proxy (never bind `api` directly to `0.0.0.0` with `ZEROERP_TRUST_PROXY=true`)
- [ ] PostgreSQL port `5432` is not published on the host
- [ ] Regular `pg_dump` + blob backups are verified with a test restore (`zeroerp backup verify` — see §4.2)
- [ ] Firewall restricts inbound ports to `80`/`443` (and SSH)
