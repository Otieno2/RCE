/**
 * Pure-JS UUIDv7 (RFC 9562). React Native has no node:crypto, so the sync
 * engine generates ids without any Node builtin — the same @rce/sync code runs
 * on device and server, and client-generated ids are UUIDv7 per spec §2.
 */

function randomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const globalCrypto = (globalThis as { crypto?: { getRandomValues?: (b: Uint8Array) => Uint8Array } }).crypto;
  if (globalCrypto && typeof globalCrypto.getRandomValues === 'function') {
    return globalCrypto.getRandomValues(bytes);
  }
  for (let i = 0; i < count; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

export function uuidv7(timeMs: number = Date.now()): string {
  const b = randomBytes(16);
  // 48-bit big-endian unix timestamp in the first six bytes.
  b[0] = Math.floor(timeMs / 2 ** 40) & 0xff;
  b[1] = Math.floor(timeMs / 2 ** 32) & 0xff;
  b[2] = Math.floor(timeMs / 2 ** 24) & 0xff;
  b[3] = Math.floor(timeMs / 2 ** 16) & 0xff;
  b[4] = Math.floor(timeMs / 2 ** 8) & 0xff;
  b[5] = timeMs & 0xff;
  // Version 7 nibble and RFC 4122 variant.
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
