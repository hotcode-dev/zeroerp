# ZeroERP

Apache 2.0 open-source ERP and PostgreSQL-enforced double-entry accounting ledger built with Bun, TypeScript, PostgreSQL 17, Hono, and SvelteKit (Svelte 5).

## Architecture

See [docs/designs/zeroerp_v1_architecture.md](docs/designs/zeroerp_v1_architecture.md) for the complete architecture, database invariants, Thai statutory tax specification, and milestone plan.

## Local Quickstart

```bash
cp .env.example .env
docker compose up -d postgres
bun install
bun run db:migrate
bun run db:seed
bun run test
bun run test:db
```

## License

Licensed under the [Apache License 2.0](LICENSE). See [TRADEMARK.md](TRADEMARK.md) for ZeroERP and HotCode brand guidelines.
