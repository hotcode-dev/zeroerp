## Summary

<!-- Describe what changed and why. Link related issues with `Fixes #123` or `Refs #123`. -->

## Verification

- [ ] `bun run lint`
- [ ] `bun run lint:deps`
- [ ] `bun run typecheck`
- [ ] `bun run build`
- [ ] `bun run test`
- [ ] `bun run test:app`
- [ ] `bun run test:db`

## Checklist

- [ ] No floating-point math used for monetary values, FX rates, or taxes
- [ ] Database migrations are forward-only and preserve RLS / role boundaries (if applicable)
- [ ] `db:codegen` and `openapi:generate` updated if schema or API routes changed
- [ ] Documentation / runbooks updated where relevant
