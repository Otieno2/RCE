import * as FileSystem from 'expo-file-system';
import {
  OutboxSyncEngine,
  type OutboxRecord,
  type OutboxStore,
  type SyncClient,
  type SyncStateSnapshot,
} from '@rce/sync';
import {
  pullAppliances,
  pullSites,
  pushMutations,
  type ApplianceSummary,
  type SiteSummary,
} from './api';
import type { SessionConfig } from './session';

const OUTBOX_FILE = `${FileSystem.documentDirectory}outbox.json`;
const CACHE_FILE = `${FileSystem.documentDirectory}cache.json`;

export type DownstreamCache = {
  pulledAt: string;
  sites: SiteSummary[];
  appliancesBySiteId: Record<string, ApplianceSummary[]>;
};

/**
 * Durable outbox store on the device (spec §4: every write hits storage first,
 * sync is best-effort afterwards). Survives app kills — same contract as the
 * JsonFileOutboxStore reference on Node.
 */
export class FileSystemOutboxStore implements OutboxStore {
  async all(): Promise<OutboxRecord[]> {
    try {
      const info = await FileSystem.getInfoAsync(OUTBOX_FILE);
      if (!info.exists) return [];
      const text = await FileSystem.readAsStringAsync(OUTBOX_FILE);
      const parsed = JSON.parse(text) as OutboxRecord[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async put(record: OutboxRecord): Promise<void> {
    const records = await this.all();
    const index = records.findIndex((r) => r.client_mutation_id === record.client_mutation_id);
    if (index >= 0 && records[index] !== undefined) records[index] = record;
    else records.push(record);
    await FileSystem.writeAsStringAsync(OUTBOX_FILE, JSON.stringify(records, null, 2));
  }
}

async function readCache(): Promise<DownstreamCache> {
  try {
    const info = await FileSystem.getInfoAsync(CACHE_FILE);
    if (info.exists) {
      return JSON.parse(await FileSystem.readAsStringAsync(CACHE_FILE)) as DownstreamCache;
    }
  } catch {
    // Fall through to an empty cache.
  }
  return { pulledAt: new Date(0).toISOString(), sites: [], appliancesBySiteId: {} };
}

export function loadDownstreamCache(): Promise<DownstreamCache> {
  return readCache();
}

async function writeCache(cache: DownstreamCache): Promise<void> {
  await FileSystem.writeAsStringAsync(CACHE_FILE, JSON.stringify(cache, null, 2));
}

export type FieldSync = {
  engine: OutboxSyncEngine;
  enqueue: (type: OutboxRecord['type'], payload: unknown) => Promise<OutboxRecord>;
  drain: () => Promise<void>;
  pull: () => Promise<DownstreamCache>;
  snapshot: () => Promise<SyncStateSnapshot>;
  resubmit: (clientMutationId: string) => Promise<void>;
  listQueue: () => Promise<OutboxRecord[]>;
};

/**
 * Builds the offline-first sync stack for one device session:
 * capture -> durable outbox -> engine drain (batch push with backoff) and
 * best-effort downstream pull into a local read cache.
 */
export function createFieldSync(config: SessionConfig): FieldSync {
  const store = new FileSystemOutboxStore();

  const client: SyncClient = {
    async push(mutations) {
      return pushMutations(config, mutations);
    },
    async pull(_cursor) {
      // Downstream pull over the read endpoints; the cursor is the pull
      // timestamp (full re-read is correct and bounded by org/site scoping).
      const sites = await pullSites(config);
      const appliancesBySiteId: Record<string, ApplianceSummary[]> = {};
      for (const site of sites) {
        appliancesBySiteId[site.id] = await pullAppliances(config, site.id);
      }
      return { cursor: new Date().toISOString(), batches: sites.length };
    },
  };

  const engine = new OutboxSyncEngine(client, store, { deviceId: config.deviceId });

  return {
    engine,
    enqueue: (type, payload) => engine.enqueue(type, payload, config.deviceId),
    drain: async () => {
      await engine.drain();
    },
    snapshot: () => engine.snapshot(),
    resubmit: (id) => engine.resubmit(id),
    async pull() {
      const { cursor } = await client.pull(null);
      const sites = await pullSites(config);
      const appliancesBySiteId: Record<string, ApplianceSummary[]> = {};
      for (const site of sites) {
        appliancesBySiteId[site.id] = await pullAppliances(config, site.id);
      }
      const cache: DownstreamCache = { pulledAt: cursor, sites, appliancesBySiteId };
      await writeCache(cache);
      return cache;
    },
    async listQueue() {
      const records = await store.all();
      return records.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    },
  };
}
