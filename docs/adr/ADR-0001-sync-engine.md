# ADR-0001: Sync engine — PowerSync vs custom outbox

Status: open (Phase 0 spike, spec 10.3 item 3)

## Context
Local-first clients need Postgres-to-SQLite replication scoped by per-user sync
rules, plus a durable upstream mutation queue drained through the API
(spec 4.2). PowerSync is the default; the ledger design (insert-only,
idempotent on client-generated UUIDv7, server-sequenced `seq`) keeps a custom
outbox plus change feed viable as a fallback. Both are hidden behind the
`SyncClient` interface in `packages/sync`.

## Spike plan
Test with 500 appliances and 5,000 events:
- airplane-mode soak (24h writes, then reconnect)
- process kill mid-sync
- duplicate delivery (must be a no-op)
- clock skew (client ahead/behind server)
- initial-sync budget: under 25 MB for 500 appliances

## Decision
Pending spike results. Output of the spike replaces this section.
