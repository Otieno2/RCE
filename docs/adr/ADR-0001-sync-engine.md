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

## Progress (2026-12-06)
The custom-outbox fallback is now implemented in this package as the reference
against which PowerSync will be evaluated:

- `OutboxSyncEngine` + `OutboxStore` (in-memory and durable JSON-file stores)
- per-record states per spec 4.4: saved / syncing / synced / needs_attention
- duplicate delivery is a no-op (accepted_noop maps to synced)
- rejections land in the Needs attention queue with code + message and a
  `resubmit()` fix-and-resubmit action; they are never retried automatically
- transport failures defer with exponential backoff + full jitter (1 s base,
  5 min cap) and retry on the next trigger
- process-kill recovery is covered by a test that reloads the durable store
  mid-flight
- `snapshot()` provides the banner stats: unsynced count and age of the oldest

Still open before the decision: airplane-mode soak with 500 appliances /
5,000 events, duplicate-delivery soak at scale, initial-sync budget measurement,
and the PowerSync adapter comparison behind the same `SyncClient` interface.
