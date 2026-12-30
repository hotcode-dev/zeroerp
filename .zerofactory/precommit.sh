#!/usr/bin/env bash
set -e
# Zero Factory precommit gate — hotcode-dev-zeroerp. Phases:
#   fast    Biome check + typecheck only — no DB, no test suites (~85-120s)
#   format  Biome lint/format auto-fix (in place)
#   build   Guardrail lint, dependency DAG, TypeScript typecheck, static SPA build
#   test    DB migrations + unit/component/DB test suites (bun)
#
# Usage: ./.zerofactory/precommit.sh [fast|format|build|test|install-hook]
# Default `all` = format+build+test; the full gate must pass before any
# commit/PR — coverage is unchanged by `fast`. On this host `all` takes
# several minutes: run it with a timeout >= 600s or background it, never
# the 60-180s defaults. `fast` fits >=180s terminal timeouts; a session
# with a 60s timeout still exceeds it (dispatcher timeout config is out
# of scope here).
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# ---------------------------------------------------------------- bootstrap ---

# Bun is the project runtime (bun.lock, workspace scripts). Never run the gate
# without it: install on demand, then fail loudly if that is not possible.
ensure_bun() {
  command -v bun >/dev/null 2>&1 && return 0
  [ -x "$HOME/.bun/bin/bun" ] && { export PATH="$HOME/.bun/bin:$PATH"; return 0; }
  echo "bun not found - installing via https://bun.sh/install ..." >&2
  curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1 || true
  export PATH="$HOME/.bun/bin:$PATH"
  command -v bun >/dev/null 2>&1 || {
    echo "ERROR: bun is required but could not be installed automatically." >&2
    echo "hint:  curl -fsSL https://bun.sh/install | bash   (or: npm install -g bun)" >&2
    exit 1
  }
}

# Workspace dependencies from the frozen lockfile (cold worktrees / CI runners).
ensure_deps() {
  [ -d node_modules ] && return 0
  echo "node_modules missing - installing pinned dependencies ..." >&2
  bun install --frozen-lockfile || {
    echo "ERROR: 'bun install --frozen-lockfile' failed." >&2
    echo "hint:  bun.lock is out of sync with package.json - run 'bun install' and commit the lockfile." >&2
    exit 1
  }
}

# ------------------------------------------------------------------ phases ---

run_fast() {
  ensure_bun
  ensure_deps
  bun x biome check .
  bun run typecheck
}

run_format() {
  ensure_bun
  ensure_deps
  bun x biome check --write .
}

run_build() {
  ensure_bun
  ensure_deps
  bun run lint        # biome check + SPA purity + financial math guardrails
  bun run lint:deps   # module dependency DAG (dependency-cruiser)
  bun run typecheck   # tsc --noEmit across all workspaces
  bun run build       # static SPA build
  test -f apps/app/build/index.html
}

# PostgreSQL must be reachable: the runtime, DB security and conformance suites
# are part of the gate and must never be skipped silently.
ensure_database() {
  local port="${ZEROERP_PG_PORT:-5432}"
  pg_isready -h localhost -p "$port" -q 2>/dev/null && return 0

  # Best effort 1: start a local Debian/Ubuntu PostgreSQL cluster.
  local ver
  for ver in 17 16 15 14; do
    command -v pg_ctlcluster >/dev/null 2>&1 || break
    pg_ctlcluster "$ver" main start >/dev/null 2>&1 ||
      sudo -n pg_ctlcluster "$ver" main start >/dev/null 2>&1 || true
    pg_isready -h localhost -p "$port" -q 2>/dev/null && return 0
  done

  # Best effort 2: the project's docker-compose postgres service (it runs
  # docker/postgres/init-roles.sql automatically on first boot).
  if command -v docker >/dev/null 2>&1; then
    docker compose up -d postgres >/dev/null 2>&1 ||
      docker-compose up -d postgres >/dev/null 2>&1 || true
    local i
    for i in $(seq 1 15); do
      pg_isready -h localhost -p "$port" -q 2>/dev/null && return 0
      sleep 2
    done
  fi

  echo "ERROR: PostgreSQL is not reachable on localhost:${port} and could not be started." >&2
  echo "hint:  docker compose up -d postgres   (uses docker-compose.yml, bootstraps DB + roles)" >&2
  echo "hint:  or start a local cluster and run docker/postgres/init-roles.sql as superuser" >&2
  exit 1
}

run_test() {
  ensure_bun
  ensure_deps
  ensure_database
  # Local dev env (DB URLs); .env is gitignored. Real env vars always win.
  if [ ! -f .env ] && [ -f .env.example ]; then
    cp .env.example .env
    echo "created .env from .env.example (gitignored dev defaults)" >&2
  fi
  if ! bun run db:migrate; then
    echo "ERROR: database migrations failed - roles/database may not be bootstrapped." >&2
    echo "hint:  docker compose up -d postgres   (or re-run docker/postgres/init-roles.sql as superuser)" >&2
    exit 1
  fi
  bun run test       # unit + conformance suites (bun:test)
  bun run test:app   # Svelte component tests (vitest)
  bun run test:db    # DB security / RLS tests
}

install_hook() {
  HOOK_DIR="$(git rev-parse --git-path hooks 2>/dev/null || echo ".git/hooks")"
  mkdir -p "$HOOK_DIR"
  ln -sf "../../.zerofactory/precommit.sh" "$HOOK_DIR/pre-commit"
  # chmod follows the symlink; in linked worktrees the hook dir is shared with
  # the canonical checkout, where the link dangles until this PR merges — so
  # fall back to making the script itself executable.
  chmod +x "$HOOK_DIR/pre-commit" 2>/dev/null || chmod +x "$ROOT_DIR/.zerofactory/precommit.sh"
  echo "✓ Linked .zerofactory/precommit.sh -> $HOOK_DIR/pre-commit"
}

case "${1:-all}" in
  fast)         run_fast ;;
  format)       run_format ;;
  build)        run_build ;;
  test)         run_test ;;
  install-hook) install_hook ;;
  all|*)
    run_format
    run_build
    run_test
    ;;
esac

echo "✓ Zero Factory precommit checks passed!"
