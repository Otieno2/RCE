import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { OutboxRecord, OutboxStore } from './outbox.js';

export class JsonFileOutboxStore implements OutboxStore {
  private readonly filePath: string;
  private cache: OutboxRecord[] | null = null;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private async load(): Promise<OutboxRecord[]> {
    if (this.cache) return this.cache;
    try {
      this.cache = JSON.parse(await readFile(this.filePath, 'utf8')) as OutboxRecord[];
    } catch {
      this.cache = [];
    }
    return this.cache;
  }

  async all(): Promise<OutboxRecord[]> {
    return [...(await this.load())].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }

  async put(record: OutboxRecord): Promise<void> {
    const records = await this.load();
    const index = records.findIndex((r) => r.client_mutation_id === record.client_mutation_id);
    if (index >= 0) records[index] = { ...record };
    else records.push({ ...record });
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(records, null, 2));
  }
}
