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
  # The checks are independent and each under-uses the 4 cores on its own
  # (biome ~10s, dependency-cruiser ~10s, tsc fan-out ~80s memory-bandwidth-
  # bound, vite ~22s): run them concurrently so the phase wall is ~max instead
  # of the ~125s sum. Phases stay strictly serial — measured full-overlap runs
  # (niced or not) stretch `bun run test` from ~170s to ~270s and burn the
  # timing-sensitive DB suites' 5s/60s/120s timeouts, so the test phase must
  # own the machine.
  # apps/app's typecheck rides INSIDE the build job, after `vite build`:
  # both run `svelte-kit sync`, and two concurrent syncs racing on
  # apps/app/.svelte-kit/ is a corruption hazard. Serializing them in one job
  # keeps the fan-out free of apps/app (no other workspace references it).
  local pids=() rc=0 p
  bun run lint & pids+=($!)
  bun run lint:deps & pids+=($!)
  run_typecheck_all apps/app & pids+=($!)
  { bun run build && test -f apps/app/build/index.html && (cd apps/app && bun run typecheck); } & pids+=($!)
  for p in "${pids[@]}"; do
    wait "$p" || rc=1
  done
  return "$rc"
}

# `bun --workspaces --if-present run typecheck` runs ~18 workspace tsc's
# sequentially (~115s on this 4-core host); the dispatcher kills the gate at
# ZEROFACTORY_PRECOMMIT_TIMEOUT_SECONDS (default 300s) for ALL phases, and the
# full gate otherwise lands ~345s. Run the exact same per-workspace checks
# concurrently (bounded by TYPECHECK_JOBS, default 4 = core count) with each
# child's output prefixed by workspace, so failures stay attributable. xargs
# exits 123 when any child fails -> `set -e` fails the gate, same as before.
run_typecheck_all() {
  local jobs="${TYPECHECK_JOBS:-4}"
  local skip="${1:-}"
  local list
  list=$(for d in apps/*/ packages/*/; do
    d="${d%/}"
    [ "$d" = "$skip" ] && continue
    if [ -f "$d/package.json" ] && grep -q '"typecheck"' "$d/package.json"; then
      echo "$d"
    fi
  done)
  [ -n "$list" ] || return 0
  printf '%s\n' "$list" | xargs -P "$jobs" -I{} \
    bash -c 'cd "$1" && bun run typecheck 2>&1 | sed "s|^|[$1] |"; exit "${PIPESTATUS[0]}"' _ {}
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
  # Component tests (vitest/happy-dom) never touch PostgreSQL, while the bun
  # suite below is I/O-bound waiting on PG (~0.5x CPU on this host) - overlap
  # them on the idle cores instead of paying test:app serially. The DB suites
  # stay strictly exclusive: the backup/benchmark parity checks compare a
  # pg_dump snapshot against LIVE row counts and flake under concurrent
  # writers (verified: `bun test --parallel=2` fails phase2-close-benchmark).
  # Trap kills the background job if `bun run test` fails first (set -e), so
  # no orphan can hold the gate's stdout pipe open after the script exits.
  bun run test:app &
  APP_TESTS_PID=$!
  trap 'kill "$APP_TESTS_PID" 2>/dev/null || true' EXIT
  bun run test       # unit + conformance suites (bun:test)
  if ! wait "$APP_TESTS_PID"; then
    echo "ERROR: app component tests (bun run test:app) failed." >&2
    exit 1
  fi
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
    # Phases strictly serial: measured full-overlap runs (niced or not) stretch
    # `bun run test` ~60% and burn the timing-sensitive DB suites' timeouts
    # (5s/60s/120s), so the test phase must own the machine. The build phase's
    # internal concurrency (run_build) + this ordering keep the idle-machine
    # wall ~270s, inside the dispatcher's ZEROFACTORY_PRECOMMIT_TIMEOUT_SECONDS
    # budget (default 300s).
    run_format
    run_build
    run_test
    ;;
esac

echo "✓ Zero Factory precommit checks passed!"
