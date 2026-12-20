---
okf_version: "0.2"
---

# Files

- [Monorepo architecture](architecture.md) - ZeroERP Bun monorepo topology, the machine-enforced dependency DAG, the composed runtime, the api/worker/app/cli process split, tool-enforced guardrails, and the module/agent-safety boundary.
- [Ledger core and database security](ledger-and-database.md) - ZeroERP's trust core: integer-minor-unit money, five least-privilege PostgreSQL roles, fail-closed tenant RLS, forward-only migrations, the double-entry posting engine, DB-enforced immutability, fiscal periods, and integrity auditing.
- [Operations and testing](operations-and-testing.md) - ZeroERP verification gates, CI workflows, layered test strategy, production self-hosting with fail-fast secret validation, and signed mobile OTA updates.
- [Quickstart](quickstart.md) - ZeroERP local setup in two minutes via the one-command `zeroerp dev` path (with the manual two-terminal fallback), the `zeroerp doctor` health check, env handling, verification commands, local-environment gotchas, and the routing table to the deep-dive pages.
