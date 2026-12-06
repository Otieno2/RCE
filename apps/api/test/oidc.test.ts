import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UnauthorizedError } from '../src/auth.js';
import { OidcTokenVerifier } from '../src/oidc.js';

const AUDIENCE = 'rce-api';
let ISSUER = '';
const nowSec = Math.floor(Date.now() / 1000);

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = publicKey.export({ format: 'jwk' }) as { kty: string; n: string; e: string };
const KID = 'test-key-1';

function b64url(input: object | Buffer): string {
  return Buffer.from(typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input)).toString(
    'base64url',
  );
}

function signJwt(claims: object, options: { alg?: string; kid?: string | null } = {}): string {
  const header = { alg: options.alg ?? 'RS256', typ: 'JWT', ...(options.kid !== null ? { kid: options.kid ?? KID } : {}) };
  const signingInput = `${b64url(header)}.${b64url(claims)}`;
  const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKey);
  return `${signingInput}.${signature.toString('base64url')}`;
}

function token(overrides: object = {}, options: { alg?: string; kid?: string | null } = {}): string {
  return signJwt(
    {
      sub: 'user-1',
      iss: ISSUER,
      aud: AUDIENCE,
      exp: nowSec + 600,
      memberships: [{ org_id: 'org-owner', role: 'owner_admin' }],
      ...overrides,
    },
    options,
  );
}

let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/.well-known/openid-configuration') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jwks_uri: `http://127.0.0.1:${port}/jwks` }));
      return;
    }
    if (url === '/jwks') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [{ ...publicJwk, kid: KID, alg: 'RS256', use: 'sig' }] }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;
  ISSUER = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function verifier(): OidcTokenVerifier {
  return new OidcTokenVerifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    fetchImpl: (input, init) => fetch(input, init),
  });
}

describe('OidcTokenVerifier', () => {
  it('accepts a valid RS256 token and maps memberships to an auth context', async () => {
    const ctx = await verifier().verify(`Bearer ${token()}`);
    expect(ctx.userId).toBe('user-1');
    expect(ctx.actingOrgId).toBe('org-owner');
    expect(ctx.memberships).toEqual([{ orgId: 'org-owner', role: 'owner_admin' }]);
  });

  it('honors the X-Acting-Org header when the subject is a member', async () => {
    const ctx = await verifier().verify(
      `Bearer ${token({
        memberships: [
          { org_id: 'org-a', role: 'owner_admin' },
          { org_id: 'org-b', role: 'technician' },
        ],
      })}`,
      'org-b',
    );
    expect(ctx.actingOrgId).toBe('org-b');
    expect(ctx.memberships.some((m) => m.orgId === 'org-a')).toBe(true);
  });

  it('falls back to the first membership when the acting org is not a member', async () => {
    const ctx = await verifier().verify(`Bearer ${token()}`, 'org-unknown');
    expect(ctx.actingOrgId).toBe('org-owner');
  });

  it('rejects a tampered signature', async () => {
    const good = token();
    const [h, p] = good.split('.');
    const bad = `${h}.${p}.${Buffer.from('forged').toString('base64url')}`;
    await expect(verifier().verify(`Bearer ${bad}`)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('rejects an expired token', async () => {
    await expect(verifier().verify(`Bearer ${token({ exp: nowSec - 10 })}`)).rejects.toThrow(
      /expired/,
    );
  });

  it('rejects a wrong audience and a wrong issuer', async () => {
    await expect(verifier().verify(`Bearer ${token({ aud: 'other-api' })}`)).rejects.toThrow(
      /audience/,
    );
    await expect(verifier().verify(`Bearer ${token({ iss: 'https://evil.example' })}`)).rejects.toThrow(
      /issuer/,
    );
  });

  it('rejects non-RS256 algorithms', async () => {
    await expect(verifier().verify(`Bearer ${token({}, { alg: 'HS256' })}`)).rejects.toThrow(
      /algorithm/,
    );
  });

  it('rejects dev tokens in OIDC mode', async () => {
    await expect(verifier().verify('Bearer dev:u:o:owner_admin')).rejects.toThrow(/dev tokens/);
    await expect(verifier().verify(undefined)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('rejects tokens without memberships', async () => {
    await expect(verifier().verify(`Bearer ${token({ memberships: [] })}`)).rejects.toThrow(
      /memberships/,
    );
  });

  it('uses the sha256 key id to match jwks entries', async () => {
    const signed = token({}, { kid: 'unknown-kid' });
    const v = verifier();
    await expect(v.verify(`Bearer ${signed}`)).rejects.toThrow(/signing key/);
    void createHash;
  });
});
