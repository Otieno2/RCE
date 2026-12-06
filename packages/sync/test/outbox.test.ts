import { readFile, rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryOutboxStore, nextBackoffMs, OutboxSyncEngine, type OutboxRecord } from '../src/outbox.js';
import { JsonFileOutboxStore } from '../src/nodeStore.js';
import type { SyncClient } from '../src/client.js';

function makeClock(startMs = Date.UTC(2026, 11, 1)) {
  let current = startMs;
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
    current: () => current,
  };
}

function clientFromHandler(
  handler: (mutations: unknown[]) => Promise<{ acks: unknown[] }>,
): SyncClient {
  return {
    pull: async () => ({ cursor: '', batches: 0 }),
    push: handler,
  };
}

describe('nextBackoffMs', () => {
  it('grows exponentially with jitter and caps at five minutes', () => {
    const random = () => 1;
    expect(nextBackoffMs(1, random)).toBe(1_000);
    expect(nextBackoffMs(2, random)).toBe(2_000);
    expect(nextBackoffMs(3, random)).toBe(4_000);
    expect(nextBackoffMs(10, random)).toBe(300_000);
    expect(nextBackoffMs(20, random)).toBe(300_000);
  });

  it('applies full jitter between zero and the delay', () => {
    for (const value of [0, 0.25, 0.5, 0.99]) {
      const delay = nextBackoffMs(4, () => value);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(8_000);
    }
  });
});

describe('OutboxSyncEngine', () => {
  let clock: ReturnType<typeof makeClock>;

  beforeEach(() => {
    clock = makeClock();
  });

  afterEach(async () => {
    await rm('/tmp/rce-sync-test', { recursive: true, force: true });
  });

  function engine(client: SyncClient, store = new MemoryOutboxStore()) {
    return new OutboxSyncEngine(client, store, {
      deviceId: 'device-1',
      now: clock.now,
      random: () => 0.5,
    });
  }

  it('drains saved mutations to synced in order', async () => {
    const pushed: string[] = [];
    const client = clientFromHandler(async (mutations) => {
      for (const m of mutations as { client_mutation_id: string }[]) pushed.push(m.client_mutation_id);
      return { acks: mutations.map(() => ({ result: 'accepted' })) };
    });
    const engineImpl = engine(client);
    const first = await engineImpl.enqueue('create_event', { event: { id: 'a' } });
    const second = await engineImpl.enqueue('create_event', { event: { id: 'b' } });

    const result = await engineImpl.drain();
    expect(result).toEqual({ pushed: 2, synced: 2, rejected: 0, deferred: 0 });
    expect(pushed).toEqual([first.client_mutation_id, second.client_mutation_id]);
    const snapshot = await engineImpl.snapshot();
    expect(snapshot.unsynced).toBe(0);
    expect(snapshot.oldestUnsyncedAgeMs).toBeNull();
  });

  it('treats duplicate delivery (accepted_noop) as synced', async () => {
    const client = clientFromHandler(async (mutations) => ({
      acks: mutations.map(() => ({ result: 'accepted_noop' })),
    }));
    const engineImpl = engine(client);
    await engineImpl.enqueue('create_appliance', { appliance: { id: 'x' } });
    const result = await engineImpl.drain();
    expect(result.synced).toBe(1);
    expect(result.rejected).toBe(0);
  });

  it('moves rejected mutations to needs_attention with a fix-and-resubmit path', async () => {
    let reject = true;
    const client = clientFromHandler(async (mutations) => ({
      acks: mutations.map(() =>
        reject
          ? { result: 'rejected', code: 'forbidden', message: 'no write access to this site' }
          : { result: 'accepted' },
      ),
    }));
    const engineImpl = engine(client);
    const record = await engineImpl.enqueue('create_event', { event: { id: 'r' } });

    await engineImpl.drain();
    let snapshot = await engineImpl.snapshot();
    expect(snapshot.needsAttention).toBe(1);
    const afterReject = (await engineImpl.snapshot()).unsynced;
    expect(afterReject).toBe(1);

    reject = false;
    await engineImpl.resubmit(record.client_mutation_id);
    await engineImpl.drain();
    snapshot = await engineImpl.snapshot();
    expect(snapshot.needsAttention).toBe(0);
    expect(snapshot.unsynced).toBe(0);
  });

  it('defers mutations with exponential backoff on transport failure and recovers', async () => {
    let fail = true;
    const client = clientFromHandler(async () => {
      if (fail) throw new Error('airplane mode');
      return { acks: [] };
    });
    const engineImpl = engine(client);
    await engineImpl.enqueue('register_file', { file: { id: 'f' } });

    const first = await engineImpl.drain();
    expect(first.deferred).toBe(1);
    const snapshot = await engineImpl.snapshot();
    expect(snapshot.unsynced).toBe(1);

    fail = false;
    clock.advance(60_000);
    const second = await engineImpl.drain();
    expect(second.pushed).toBe(1);
  });

  it('survives a process kill mid-sync by restarting from durable storage', async () => {
    const dir = '/tmp/rce-sync-test';
    const storePath = `${dir}/outbox.json`;
    const store = new JsonFileOutboxStore(storePath);
    const hanging: SyncClient = {
      pull: async () => ({ cursor: '', batches: 0 }),
      push: async () => {
        throw new Error('process killed mid-flight');
      },
    };
    const before = new OutboxSyncEngine(hanging, store, { now: clock.now, random: () => 0.5 });
    const record = await before.enqueue('create_event', { event: { id: 'killed' } });
    await before.drain();

    const reloaded = JSON.parse(await readFile(storePath, 'utf8')) as OutboxRecord[];
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]!.status).toBe('saved');
    expect(reloaded[0]!.attempts).toBe(1);

    const recoveredStore = new JsonFileOutboxStore(storePath);
    const okClient = clientFromHandler(async (mutations) => ({
      acks: mutations.map(() => ({ result: 'accepted' })),
    }));
    const after = new OutboxSyncEngine(okClient, recoveredStore, {
      now: () => new Date(clock.current() + 120_000),
      random: () => 0.5,
    });
    const result = await after.drain();
    expect(result.synced).toBe(1);
    const finalSnapshot = await after.snapshot();
    expect(finalSnapshot.unsynced).toBe(0);
    void record;
  });

  it('reports the age of the oldest unsynced item for the banner', async () => {
    const failing: SyncClient = {
      pull: async () => ({ cursor: '', batches: 0 }),
      push: async () => {
        throw new Error('offline');
      },
    };
    const engineImpl = engine(failing);
    await engineImpl.enqueue('create_event', { event: { id: 'old' } });
    clock.advance(90_000);
    await engineImpl.enqueue('create_event', { event: { id: 'new' } });
    await engineImpl.drain();
    const snapshot = await engineImpl.snapshot();
    expect(snapshot.unsynced).toBe(2);
    expect(snapshot.oldestUnsyncedAgeMs).toBeGreaterThanOrEqual(90_000);
  });
});
