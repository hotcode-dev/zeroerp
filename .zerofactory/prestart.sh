#!/usr/bin/env bash
# Zero Factory worktree pre-start — hotcode-dev-zeroerp.
#
# Fast, idempotent, deterministic bootstrap (0 LLM tokens) run by the ZF
# dispatcher inside each isolated Git worktree right before zf-builder starts.
# Resolves bun (exit 78 if absent), hydrates gitignored deps from the frozen
# lockfile, seeds SvelteKit artifacts, seeds the gitignored .env, runs a fast
# Biome baseline (no --write; skipped when the worktree is dirty), and prints
# a compact context block. Git-clean:
# node_modules/, .svelte-kit/ and .env are gitignored and nothing is written,
# so `git status --porcelain` is unchanged.
#
# Exit codes: 0 ready | 1 soft warning | 78 hard block (bun missing).
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

WARN=0
warn() { WARN=1; printf 'WARNING: %s\n' "$*" >&2; }

# ------------------------------------------------------- required runtime ---
# bun is the project runtime (bun.lock, workspace scripts). Resolve it from
# PATH, then the per-user install dir; exit 78 (EX_CONFIG) only when it is
# genuinely unavailable so the dispatcher skips the builder without spending
# tokens. We deliberately do NOT auto-install here: pre-start must stay fast
# and offline-deterministic (installing is the precommit gate's job).
if ! command -v bun >/dev/null 2>&1 && [ -x "$HOME/.bun/bin/bun" ]; then
  export PATH="$HOME/.bun/bin:$PATH"
fi
if ! command -v bun >/dev/null 2>&1; then
  echo "HARD BLOCK: bun runtime not found on PATH — required by hotcode-dev-zeroerp." >&2
  echo "hint:  curl -fsSL https://bun.sh/install | bash   (or: npm install -g bun)" >&2
  exit 78
fi

BUN_VERSION="$(bun --version 2>/dev/null || echo '?')"

# ---------------------------------------------------------- git context ---
# Read-only probes; computed before any hydration so the dirty count reflects
# the worktree as the builder first sees it.
BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
HEAD_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo '?')"
DIRTY_COUNT="$(git status --porcelain 2>/dev/null | wc -l | tr -d '[:space:]')"

# ------------------------------------------------- dependency hydration ---
# Fresh worktrees lack gitignored node_modules/. Hydrate as a REAL directory
# (never a symlink) from the frozen lockfile. Idempotent: skip when present.
if [ -d node_modules ] && [ ! -L node_modules ]; then
  DEPS_STATUS="already hydrated"
elif bun install --frozen-lockfile >/dev/null 2>&1; then
  DEPS_STATUS="installed (bun install --frozen-lockfile)"
else
  DEPS_STATUS="FAILED"
  warn "dependency hydration failed — run 'bun install --frozen-lockfile' manually"
fi

# ------------------------------------------------ SvelteKit artifact seed ---
# apps/app/tsconfig.json extends "$app/tsconfig"; the $app tsconfig's
# rootDirs/types reference the gitignored .svelte-kit/ tree (.gitignore line
# 4) that only `svelte-kit sync` generates. Fresh worktrees lacking it hit
# vite:oxc TSCONFIG_ERROR ("Failed to load tsconfig '$app/tsconfig'") on the
# first vitest run, before any typecheck/build has synced. Seed the artifact
# when deps are hydrated as a real directory. `bun x` may fall back to the
# npm registry when the local bin is missing; that is contained by the
# warn-only contract below (soft exit 1, never 78). Idempotent: skip when
# .svelte-kit/ already exists.
if [ ! -d node_modules ] || [ -L node_modules ]; then
  SVELTEKIT_STATUS="skipped (node_modules not hydrated)"
elif [ ! -d apps/app ]; then
  SVELTEKIT_STATUS="skipped (no apps/app)"
elif [ -d apps/app/.svelte-kit ]; then
  SVELTEKIT_STATUS="already present"
elif (cd apps/app && bun x svelte-kit sync) >/dev/null 2>&1; then
  SVELTEKIT_STATUS="synced (bun x svelte-kit sync)"
else
  SVELTEKIT_STATUS="FAILED"
  warn "svelte-kit sync failed — run 'bun x svelte-kit sync' in apps/app before running its tests"
fi

# ----------------------------------------------------- local dev .env ---
# DB-backed suites need DATABASE_URL etc. .env is gitignored; seed it from the
# checked-in example only when absent (same behavior as the precommit gate).
if [ -f .env ]; then
  ENV_STATUS="present"
elif [ -f .env.example ]; then
  cp .env.example .env && ENV_STATUS="seeded from .env.example" || ENV_STATUS="seed FAILED"
  [ -f .env ] || warn "could not seed .env from .env.example"
else
  ENV_STATUS="absent (no .env.example)"
fi

# ---------------------------------------------------- fast baseline check ---
# Static lint over the tree (~1s) as a cheap "is the baseline sane" signal.
# Never --write (keeps the worktree git-clean). Skipped if deps are absent,
# or when the worktree is dirty: on a dispatcher retry the tree holds the
# previous attempt's uncommitted WIP, so a failing baseline reflects builder
# WIP rather than the committed baseline — only meaningful on a clean tree.
# Dirty wins over missing deps in the status string; hydration failure still
# warns via its own path above. The precommit gate polices WIP at commit.
if [ "$DIRTY_COUNT" -gt 0 ]; then
  BASELINE_STATUS="skipped (dirty worktree - retry WIP)"
elif [ -d node_modules ] && [ ! -L node_modules ]; then
  if bun x biome check . >/dev/null 2>&1; then
    BASELINE_STATUS="biome check OK"
  else
    BASELINE_STATUS="biome check reported issues"
    warn "baseline 'bun x biome check .' found problems — review before coding"
  fi
else
  BASELINE_STATUS="skipped (node_modules not hydrated)"
fi

# ------------------------------------------------------------ context out ---
printf '== ZF prestart: hotcode-dev-zeroerp ==\n'
printf 'worktree : %s\n' "$ROOT_DIR"
printf 'task     : %s\n' "${ZEROFACTORY_TASK_ID:-(none)}"
printf 'board    : %s\n' "${ZEROFACTORY_BOARD_SLUG:-(none)}"
printf 'branch   : %s\n' "$BRANCH"
printf 'head     : %s\n' "$HEAD_COMMIT"
printf 'dirty    : %s tracked file(s)\n' "$DIRTY_COUNT"
printf 'runtime  : bun %s\n' "$BUN_VERSION"
printf 'deps     : %s\n' "$DEPS_STATUS"
printf 'sveltekit: %s\n' "$SVELTEKIT_STATUS"
printf 'env      : %s\n' "$ENV_STATUS"
printf 'baseline : %s\n' "$BASELINE_STATUS"
printf 'verify:\n'
printf '  ./.zerofactory/precommit.sh   # full gate: format + build + test\n'
printf '  bun run test                  # unit + conformance suites (bun:test)\n'
printf '  bun run build                 # static SPA build\n'

if [ "$WARN" -eq 0 ]; then
  exit 0
fi
exit 1