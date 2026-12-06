import { randomUUID } from 'node:crypto';
import { MUTATION_TYPES, type SyncClient } from './client.js';

export type OutboxStatus = 'saved' | 'syncing' | 'synced' | 'needs_attention';

export type OutboxRecord = {
  client_mutation_id: string;
  type: (typeof MUTATION_TYPES)[number];
  payload: unknown;
  device_id: string;
  client_created_at: string;
  schema_version: number;
  status: OutboxStatus;
  attempts: number;
  next_attempt_at: string | null;
  last_error: { code: string; message: string } | null;
  created_at: string;
  synced_at: string | null;
};

export interface OutboxStore {
  all(): Promise<OutboxRecord[]>;
  put(record: OutboxRecord): Promise<void>;
}

export class MemoryOutboxStore implements OutboxStore {
  private readonly records = new Map<string, OutboxRecord>();

  async all(): Promise<OutboxRecord[]> {
    return [...this.records.values()].sort((a, b) => a.created_at < b.created_at ? -1 : 1);
  }

  async put(record: OutboxRecord): Promise<void> {
    this.records.set(record.client_mutation_id, { ...record });
  }
}

export type AckResult =
  | { result: 'accepted'; warnings?: string[] }
  | { result: 'accepted_noop'; warnings?: string[] }
  | { result: 'rejected'; code: string; message: string };

export type Ack = AckResult | { result: 'accepted_with_warnings'; warnings: string[] };

export type DrainResult = {
  pushed: number;
  synced: number;
  rejected: number;
  deferred: number;
};

export type SyncStateSnapshot = {
  unsynced: number;
  oldestUnsyncedAgeMs: number | null;
  needsAttention: number;
};

export type OutboxEngineOptions = {
  deviceId?: string;
  batchSize?: number;
  now?: () => Date;
  random?: () => number;
  onStateChange?: (snapshot: SyncStateSnapshot) => void;
};

const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 5 * 60_000;

export function nextBackoffMs(attempts: number, random: () => number = Math.random): number {
  const capped = Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
  return Math.floor(random() * capped);
}

function ackFor(ack: unknown): AckResult {
  const a = ack as { result?: string; code?: string; message?: string };
  if (a?.result === 'rejected') {
    return { result: 'rejected', code: a.code ?? 'rejected', message: a.message ?? 'rejected' };
  }
  if (a?.result === 'accepted_noop') return { result: 'accepted_noop' };
  return { result: 'accepted' };
}

export class OutboxSyncEngine {
  private readonly store: OutboxStore;
  private readonly client: SyncClient;
  private readonly batchSize: number;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly onStateChange?: (snapshot: SyncStateSnapshot) => void;

  constructor(client: SyncClient, store: OutboxStore, options: OutboxEngineOptions = {}) {
    this.client = client;
    this.store = store;
    this.batchSize = options.batchSize ?? 50;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.onStateChange = options.onStateChange;
  }

  async enqueue(type: OutboxRecord['type'], payload: unknown, deviceId?: string): Promise<OutboxRecord> {
    const record: OutboxRecord = {
      client_mutation_id: randomUUID(),
      type,
      payload,
      device_id: deviceId ?? 'unknown-device',
      client_created_at: this.now().toISOString(),
      schema_version: 1,
      status: 'saved',
      attempts: 0,
      next_attempt_at: null,
      last_error: null,
      created_at: this.now().toISOString(),
      synced_at: null,
    };
    await this.store.put(record);
    this.notify();
    return record;
  }

  async resubmit(clientMutationId: string): Promise<void> {
    for (const record of await this.store.all()) {
      if (record.client_mutation_id === clientMutationId && record.status === 'needs_attention') {
        await this.store.put({
          ...record,
          status: 'saved',
          attempts: 0,
          next_attempt_at: null,
          last_error: null,
        });
        this.notify();
        return;
      }
    }
    throw new Error(`no needs_attention mutation ${clientMutationId}`);
  }

  async drain(): Promise<DrainResult> {
    const result: DrainResult = { pushed: 0, synced: 0, rejected: 0, deferred: 0 };
    const nowMs = this.now().getTime();
    const due = (await this.store.all()).filter(
      (r) =>
        (r.status === 'saved' || (r.status === 'needs_attention' && r.attempts === 0)) &&
        (r.next_attempt_at === null || Date.parse(r.next_attempt_at) <= nowMs),
    );
    for (let i = 0; i < due.length; i += this.batchSize) {
      const batch = due.slice(i, i + this.batchSize);
      for (const record of batch) {
        await this.store.put({ ...record, status: 'syncing' });
      }
      try {
        const response = await this.client.push(batch);
        const acks = (response.acks ?? []) as unknown[];
        for (let j = 0; j < batch.length; j++) {
          const record = batch[j]!;
          const ack = ackFor(acks[j] ?? { result: 'rejected', code: 'missing_ack', message: 'server returned no ack for this mutation' });
          if (ack.result === 'rejected') {
            result.rejected++;
            await this.store.put({
              ...record,
              status: 'needs_attention',
              attempts: record.attempts + 1,
              next_attempt_at: new Date(nowMs + nextBackoffMs(record.attempts + 1, this.random)).toISOString(),
              last_error: { code: ack.code, message: ack.message },
            });
          } else {
            result.synced++;
            await this.store.put({
              ...record,
              status: 'synced',
              synced_at: this.now().toISOString(),
              last_error: null,
            });
          }
        }
        result.pushed += batch.length;
      } catch (err) {
        result.deferred += batch.length;
        for (const record of batch) {
          await this.store.put({
            ...record,
            status: 'saved',
            attempts: record.attempts + 1,
            next_attempt_at: new Date(nowMs + nextBackoffMs(record.attempts + 1, this.random)).toISOString(),
            last_error: {
              code: 'transport_error',
              message: err instanceof Error ? err.message : 'network failure',
            },
          });
        }
      }
    }
    this.notify();
    return result;
  }

  async snapshot(): Promise<SyncStateSnapshot> {
    const records = await this.store.all();
    const unsynced = records.filter((r) => r.status !== 'synced');
    const oldest = unsynced.reduce<number | null>(
      (min, r) => {
        const t = Date.parse(r.created_at);
        return min === null || t < min ? t : min;
      },
      null,
    );
    return {
      unsynced: unsynced.length,
      oldestUnsyncedAgeMs: oldest === null ? null : this.now().getTime() - oldest,
      needsAttention: records.filter((r) => r.status === 'needs_attention').length,
    };
  }

  private notify(): void {
    if (!this.onStateChange) return;
    void this.snapshot().then(this.onStateChange);
  }
}
