# Refrigerant Compliance Engine

Phase 0 scaffold built from the Master Technical Specification (v0.1): a
two-sided platform for tracking refrigerant use and leak-repair obligations
under EPA's ER&R rule (AIM Act subsection (h)).

- Field app (`apps/mobile`, Expo): technicians log additions, repairs,
  inspections, and verification tests offline-first.
- Owner portal (`apps/web`, Next.js): portfolio compliance status, records, and
  EPA-ready report files.
- API (`apps/api`, Fastify): validation, authoritative rule engine, report
  generation.

## Layout (spec 3.3)

```
apps/            mobile (Expo), web (Next.js), api (Fastify)
packages/        domain, rules, sync, ocr, devices, reports
db/              migrations (schema, triggers, RLS), seeds (refrigerants, ruleset)
rulesets/        reviewed ruleset files and golden test fixtures
docs/            ADRs and the VERIFY register
```

## Ground rules

- This spec is the source of truth; items marked **VERIFY** need compliance-SME
  sign-off against 40 CFR Part 84 Subpart C before production promotion. See
  [docs/VERIFY-REGISTER.md](docs/VERIFY-REGISTER.md).
- The product assists compliance, never certifies it: the owner or operator
  always certifies.
- Ledger tables are insert-only; corrections are new rows referencing the
  original. Derived records (leak events, deadlines) are server-owned; devices
  compute previews with the same `@rce/rules` code.

## Develop

```
pnpm install
pnpm turbo run typecheck
pnpm --filter @rce/rules run test        # unit tests + golden fixtures
pnpm --filter @rce/rules run fixtures    # fixture runner / parity check
pnpm --filter @rce/api run dev           # API shell on :3000
```

## Rulesets and fixtures

- `rulesets/AIM_ER_R_2026.1.0.json` — ruleset 2026.1.0 as data, validated by
  the zod schema in `@rce/domain`. Its non-empty `verify` list blocks promotion
  to active in production.
- `rulesets/fixtures/*.json` — golden fixtures reviewed by the compliance SME,
  including the spec 6.2 worked example (annualizing 91.25%, rolling 25%) and
  both V-2 boundary interpretations (20.00% under `exceeds` and
  `at_or_exceeds`). CI runs the fixtures and compares Determination output
  byte-for-byte (device/server parity).

## Open Phase 0 spikes

- [ADR-0001](docs/adr/ADR-0001-sync-engine.md) — PowerSync vs custom outbox.
- [ADR-0002](docs/adr/ADR-0002-excel-generation.md) — Excel library for EPA
  template fill.
