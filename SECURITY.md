# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` (Public Preview) | Yes |

Security fixes are applied to `main` and released on the latest `0.1.x` tag.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or discussions.**

Instead, report vulnerabilities privately via **GitHub Private Vulnerability Reporting (Security Advisories)**:

- https://github.com/hotcode-dev/zeroerp/security/advisories/new

Include as much detail as possible:

1. Affected component, endpoint, or package (e.g. `apps/api`, `packages/db`, `packages/ledger`, `packages/mcp`).
2. Steps to reproduce or a minimal proof of concept.
3. Expected vs. actual security impact (e.g. cross-org RLS bypass, ledger invariant bypass, privilege escalation, auth bypass).
4. Any suggested remediation if known.

## Response Targets

- **Initial acknowledgment**: within 3 business days.
- **Triage and severity assessment**: within 7 business days.
- **Coordinated disclosure**: we will work with you on a fix and credit you in the security advisory unless you prefer to remain anonymous.

## Security Model & High-Priority Areas

ZeroERP enforces financial and multi-tenant invariants at multiple layers:

- **PostgreSQL Row-Level Security (RLS)** and role separation (`zeroerp_migrator`, `zeroerp_app`, `zeroerp_mcp_ro_draft`, `zeroerp_worker_ro_draft`).
- **Double-entry ledger immutability** enforced by PostgreSQL triggers and constraints (no unposted/unbalanced journal entries, no float financial math).
- **MCP / AI agent isolation**: agents operate read+draft-only and cannot post ledger journals directly.
- **Session & refresh-token family rotation** with reuse detection and revocation.

## Out of Scope

- Running with default development credentials (`docker-compose.yml` / `.env.example`) on a public network.
- Self-hosted misconfigurations (e.g. disabling TLS, exposing PostgreSQL port `5432` to the internet, enabling `ZEROERP_TRUST_PROXY=true` without a trusted reverse proxy).
- Volumetric DoS / brute-force attacks against third-party infrastructure.
