import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FileRecord } from './repo.js';

export type PresignedUpload = {
  method: 'PUT';
  url: string;
  headers: Record<string, string>;
  expires_at: string;
};

export interface StorageAdapter {
  presignUpload(file: FileRecord): Promise<PresignedUpload>;
  store(file: FileRecord, bytes: Buffer): Promise<void>;
  read(file: FileRecord): Promise<Buffer | undefined>;
}

export class LocalDiskStorage implements StorageAdapter {
  private readonly root: string;
  private readonly baseUrl: string;

  constructor(root: string, baseUrl = '') {
    this.root = root;
    this.baseUrl = baseUrl;
  }

  async presignUpload(file: FileRecord): Promise<PresignedUpload> {
    return {
      method: 'PUT',
      url: `${this.baseUrl}/v1/files/${file.id}/content`,
      headers: { 'content-type': file.mimeType },
      expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    };
  }

  private keyPath(storageKey: string): string {
    if (!/^[A-Za-z0-9/._-]+$/.test(storageKey) || storageKey.includes('..')) {
      throw new Error(`unsafe storage key: ${storageKey}`);
    }
    return path.join(this.root, storageKey);
  }

  async store(file: FileRecord, bytes: Buffer): Promise<void> {
    const target = this.keyPath(file.storageKey);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }

  async read(file: FileRecord): Promise<Buffer | undefined> {
    try {
      return await readFile(this.keyPath(file.storageKey));
    } catch {
      return undefined;
    }
  }
}

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
