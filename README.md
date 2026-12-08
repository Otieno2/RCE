# Refrigerant Compliance Engine

A two-sided platform for tracking refrigerant use and leak-repair obligations under
EPA's ER&R rule (AIM Act subsection (h), 40 CFR Part 84 Subpart C). Built from the
Master Technical Specification (v0.1).

- Field app (`apps/mobile`, Expo): technicians log additions, repairs, inspections,
  and verification tests offline-first. *Scaffold only.*
- Owner portal (`apps/web`, Next.js): portfolio compliance dashboard, appliance
  timelines, chronic-leak report review/approval, contractor relationships.
- API (`apps/api`, Fastify): validation, authoritative rule engine, EPA report
  generation, file intake, audit packets.

## Layout (spec 3.3)

```
apps/            mobile (Expo), web (Next.js), api (Fastify)
packages/        domain, rules, sync, ocr, devices, reports
db/              migrations (schema, triggers, RLS), seeds (refrigerants, ruleset)
rulesets/        reviewed ruleset files and golden test fixtures
docs/            ADRs and the VERIFY register
```

## Implementation status

| Area | Status |
| --- | --- |
| Rule engine (`@rce/rules`) | Done — annualized/rolling leak rates, lifecycle, chronic watch, golden fixtures with device/server parity |
| Domain schemas (`@rce/domain`) | Done — ledger events, appliance snapshots, mutations, rulesets as data |
| DB schema + migrations | Done — insert-only ledger tables, triggers, RLS policies, indexes |
| API (mutations, evaluation, reports, files, relationships, audit) | Done |
| Auth | Done — dev tokens plus OIDC/JWKS verification (`OIDC_ISSUER`/`OIDC_AUDIENCE`; when set, dev tokens are rejected) |
| Sync engine (`@rce/sync`) | Reference implementation (custom outbox; see ADR-0001) |
| Owner portal (`apps/web`) | Working MVP — dashboard, sites/appliances, appliance timeline, report lifecycle, contractor relationships |
| Report export (EPA workbook) | Done — official EPA form #3520-36 vendored and filled via ExcelJS (ADR-0002; see known limits there) |
| HAWK handoff pack (§8.4) | Done — ZIP at export: workbook, submission-checklist PDF, copy sheet (manual keying fallback), evidence index with hashes, CDX/help-desk links; submission outcome + confirmation download recorded on the report |
| Template governance (EX-5/EX-7) | Done — CI structural diff (cells/rows/tables/media preserved; only field-map cells change) and a weekly `template-watch` job comparing the vendored form against EPA upstream by hash |
| Field app (`apps/mobile`) | Working MVP — offline capture (events + OCR nameplate onboarding) over the durable outbox, sync banner, queue with needs-attention resubmit (Expo Router; camera/ML Kit integration pending) |
| OCR (`@rce/ocr`) | Field parsers done — labeled/positional nameplate parsing, unit conversion (kg→lb per EPA), per-circuit charges, confidence + cloud-fallback merge; quality gate (90% / 200 plates) still to run |
| EPA submission (HAWK) | Placeholder — submission records stored, no external integration |

## Develop

Requires Node >= 22 and pnpm 9.

```
pnpm install
pnpm turbo run typecheck
pnpm turbo run test
pnpm --filter @rce/rules run fixtures   # golden fixtures / device-server parity
```

### API

```
cp .env.example .env                    # DATABASE_URL is required; storage/OIDC optional
pnpm --filter @rce/api run dev          # Fastify on :3000
```

Development auth uses bearer tokens of the form:

```
Authorization: Bearer dev:<userId>:<orgId>:<role>
```

Roles: `owner_admin`, `owner_viewer`, `contractor_admin`, `technician`. With OIDC
configured (`OIDC_ISSUER` + `OIDC_AUDIENCE`), dev tokens are rejected and RS256
JWTs are verified against the issuer's JWKS (cached, kid-keyed).

### Owner portal

```
pnpm --filter @rce/web run dev          # Next.js on :3001
```

Set `NEXT_PUBLIC_API_URL` if the API is not on `http://localhost:3000`. The portal
asks for a bearer token on first load (dev token in development; OIDC token later)
and stores it in `localStorage`. The API reflects request origins via
`@fastify/cors` and allows the `authorization` and `x-acting-org` headers.

### Postgres integration tests

The repository integration suite boots a real PostgreSQL 17 via
`embedded-postgres` (no Docker needed):

```
RCE_PG_INTEGRATION=1 pnpm --filter @rce/api exec vitest run test/pg.integration.test.ts
```

## Rulesets and fixtures

- `rulesets/AIM_ER_R_2026.1.0.json` — ruleset 2026.1.0 as data, validated by the
  zod schema in `@rce/domain`. Its non-empty `verify` list blocks promotion to
  active in production.
- `rulesets/fixtures/*.json` — golden fixtures reviewed by the compliance SME,
  including the spec 6.2 worked example (annualizing 91.25%, rolling 25%) and both
  V-2 boundary interpretations (20.00% under `exceeds` and `at_or_exceeds`). CI
  runs the fixtures and compares Determination output byte-for-byte
  (device/server parity).

## Ground rules

- This spec is the source of truth; items marked **VERIFY** need compliance-SME
  sign-off against 40 CFR Part 84 Subpart C before production promotion. See
  [docs/VERIFY-REGISTER.md](docs/VERIFY-REGISTER.md).
- The product assists compliance, never certifies it: the owner or operator
  always certifies.
- Ledger tables are insert-only; corrections are new rows referencing the
  original. Derived records (leak events, deadlines) are server-owned; devices
  compute previews with the same `@rce/rules` code.

## Open spikes / ADRs

- [ADR-0001](docs/adr/ADR-0001-sync-engine.md) — PowerSync vs custom outbox.
- [ADR-0002](docs/adr/ADR-0002-excel-generation.md) — Excel generation for EPA
  templates (Accepted: ExcelJS; official form #3520-36 vendored).

## Remaining work

1. Field app polish: guided camera capture with real ML Kit text (the
   `@rce/ocr` parsers are wired and tested), photo/file uploads through
   presign + `register_file`, background sync scheduling.
2. OCR rollout: run the §4.5 quality gate (≥90% exact match on a 200-plate
   test set) before enabling OCR by default.
3. HAWK in practice: the handoff pack, checklist, and submission/confirmation
   records are built — remaining is the human process step (EX-6: a person
   uploads a generated workbook through HAWK once to confirm it validates) and
   optional handoff-pack attachments (plan documents) in the API.
4. Device harness (`@rce/devices`): productize the device preview path beyond the
   golden fixtures.
5. Infra: container images, environment promotion, Sentry wiring.
6. SME sign-off on the VERIFY register items in ruleset 2026.1.0.
