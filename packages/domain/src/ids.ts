import { randomUUID } from 'node:crypto';

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV7(id: string): boolean {
  return UUID_V7_RE.test(id);
}

export function newId(): string {
  return randomUUID();
}
