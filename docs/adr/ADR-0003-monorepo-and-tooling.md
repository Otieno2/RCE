# ADR-0003: Monorepo, language, and tooling

Status: accepted (spec 3.2, 3.3)

## Decision
- TypeScript strict everywhere; pnpm workspaces with Turborepo task graph.
- One shared domain package (`@rce/domain`: types, zod schemas, enums, units,
  ID helpers) used by every app.
- Pure rule engine in `@rce/rules`: no I/O, no system clock (time injected),
  exact rational arithmetic for pounds and percentages; the same compiled code
  runs on the device for previews and on the server for official
  determinations (spec 6.1).
- Golden fixtures live in `rulesets/fixtures` and run in CI; the CI step is the
  device/server parity check (byte-identical Determination output).
- Rulesets are data in `rulesets/`, validated by the zod schema in
  `@rce/domain`; a ruleset with a non-empty `verify` list cannot be promoted to
  active in production.
- PostgreSQL 16 with Drizzle for schema and hand-written SQL for triggers and
  RLS (`db/migrations`); seeds for refrigerants and the ruleset (`db/seeds`).

## Consequences
- Preview/official parity is enforced mechanically, not by convention.
- Regulatory changes are config changes exercised by fixtures before rollout
  (maker-checker per spec 6.6).
