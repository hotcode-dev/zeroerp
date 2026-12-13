---
name: zeroerp-plugin
description: Author, test, and wire a ZeroERP module/plugin using @zeroerp/plugin-sdk with scoped ops.module_records storage, RBAC-enforced routes, Tier-1 declarative UI, MCP tools, CLI commands, and agent skills.
---

# Authoring a ZeroERP Plugin

ZeroERP plugins implement `ZeroErpModule` (`moduleApiVersion: 1`) using `@zeroerp/plugin-sdk` and `@zeroerp/contracts`.

## 1. Core Building Blocks

Use `@zeroerp/plugin-sdk` helpers:
- `defineModule(spec)` — validates slug, semver, nav slots, and Tier-1 UI schemas at load time.
- `defineTier1Screen(screen)` — builds a browser-safe declarative UI (`summary_cards`, `table` with optional `createForm` and `deleteAction`).
- `createModuleRouter(ctx, routes)` — Web Standard `Request -> Response` router with `:param` matching and mandatory server-side `minRole` RBAC enforcement (`member` | `accountant` | `admin` | `owner`).
- `createPluginTestHarness(mod)` — zero-DB unit test harness exercising routes, in-memory `ModuleStoragePort`, MCP tools, and CLI commands.

## 2. Capabilities a Plugin Can Register

1. **Scoped Storage (`recordSchemas` + `ctx.storage`):** Persists entity-scoped JSON records in `ops.module_records` under PostgreSQL `FORCE RLS` (soft-delete/restore supported; never exposes raw `DbTx`).
2. **API Routes (`registerRoutes`):** Mounted at `/api/v1/m/<moduleId>/*` when the module is enabled in `sys.org_modules`. Always set explicit `minRole` on every mutating route.
3. **Tier-1 Declarative UI (`ui.navItems` + `ui.tier1Schemas`):** Automatically rendered in the SPA sidebar and at `/modules/<moduleId>/<screenId>` using `shadcn-svelte` primitives. Never use raw HTML; all paths must be module-relative (`/^\/[a-zA-Z0-9/._:-]*$/`, no `..` or `//`).
4. **MCP Tools (`registerMcpTools`):** Exposed on both `POST /mcp` and `zeroerp mcp` stdio when enabled. Backed strictly by `zeroerp_mcp_ro_draft` (`ctx.gateway` + read-only `ctx.storage`); never post to the ledger directly.
5. **CLI Commands (`registerCliCommands`):** Executed via `zeroerp m <moduleId> <command> --orgId <id> --entityId <id> [--argsJson '{}'] [--json]`.
6. **Agent Skills (`skills`):** Static Markdown instructions (`{ id, name, description, instructionsMarkdown }`) surfaced to connected AI agents so they know how to use the module's MCP tools safely.

## 3. Reference Implementation & Verification

- Reference module: `packages/core/src/modules/budgets-module.ts` (`ext.budgets`).
- Always use `Decimal.js` (never JS floats) for financial math.
- Verify with `bun test`, `bun run lint:deps`, and `bun run typecheck`.
