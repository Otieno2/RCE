import { createPublicKey, createVerify } from 'node:crypto';
import type { AuthContext, Role, TokenVerifier } from './auth.js';
import { UnauthorizedError } from './auth.js';

type Jwk = {
  kty: string;
  kid?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
};

type OidcDiscovery = { jwks_uri?: string };

type TokenClaims = {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  memberships?: { org_id?: string; orgId?: string; role?: string }[];
};

export type OidcConfig = {
  issuer: string;
  audience: string;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
};

const ROLE_VALUES: Role[] = ['owner_admin', 'owner_viewer', 'contractor_admin', 'technician'];

function roleFrom(value: string | undefined): Role | undefined {
  return ROLE_VALUES.find((r) => r === value);
}

function base64UrlDecode(segment: string): Buffer {
  return Buffer.from(segment, 'base64url');
}

export class OidcTokenVerifier {
  private readonly config: OidcConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;
  private jwks: { keys: Jwk[]; fetchedAtMs: number } | null = null;
  private jwksUri: string | null = null;

  constructor(config: OidcConfig) {
    this.config = config;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.nowMs = config.nowMs ?? (() => Date.now());
  }

  private async getJwksUri(): Promise<string> {
    if (this.jwksUri) return this.jwksUri;
    const discoveryUrl = `${this.config.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
    const response = await this.fetchImpl(discoveryUrl);
    if (!response.ok) {
      throw new UnauthorizedError('oidc discovery failed');
    }
    const discovery = (await response.json()) as OidcDiscovery;
    if (!discovery.jwks_uri) {
      throw new UnauthorizedError('oidc discovery has no jwks_uri');
    }
    this.jwksUri = discovery.jwks_uri;
    return this.jwksUri;
  }

  private async getKeys(forceRefresh = false): Promise<Jwk[]> {
    if (
      !forceRefresh &&
      this.jwks &&
      this.nowMs() - this.jwks.fetchedAtMs < 10 * 60_000
    ) {
      return this.jwks.keys;
    }
    const response = await this.fetchImpl(await this.getJwksUri());
    if (!response.ok) {
      throw new UnauthorizedError('jwks fetch failed');
    }
    const body = (await response.json()) as { keys?: Jwk[] };
    this.jwks = { keys: body.keys ?? [], fetchedAtMs: this.nowMs() };
    return this.jwks.keys;
  }

  private async verifySignature(token: string): Promise<TokenClaims> {
    const [headerB64, payloadB64, signatureB64] = token.split('.');
    if (!headerB64 || !payloadB64 || !signatureB64) {
      throw new UnauthorizedError('malformed bearer token');
    }
    const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256') {
      throw new UnauthorizedError('unsupported token algorithm');
    }
    let keys = await this.getKeys();
    let jwk = keys.find((k) => k.kty === 'RSA' && (!header.kid || k.kid === header.kid));
    if (!jwk && this.jwks) {
      keys = await this.getKeys(true);
      jwk = keys.find((k) => k.kty === 'RSA' && (!header.kid || k.kid === header.kid));
    }
    if (!jwk?.n || !jwk.e) {
      throw new UnauthorizedError('no matching signing key');
    }
    const key = createPublicKey({ key: jwk as { kty: 'RSA'; n: string; e: string }, format: 'jwk' });
    const verified = createVerify('RSA-SHA256')
      .update(`${headerB64}.${payloadB64}`)
      .verify(key, base64UrlDecode(signatureB64));
    if (!verified) {
      throw new UnauthorizedError('invalid token signature');
    }
    return JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as TokenClaims;
  }

  private claimsToContext(claims: TokenClaims, actingOrgHeader?: string): AuthContext {
    if (this.nowMs() >= (claims.exp ?? 0) * 1000) {
      throw new UnauthorizedError('token expired');
    }
    if (claims.iss?.replace(/\/$/, '') !== this.config.issuer.replace(/\/$/, '')) {
      throw new UnauthorizedError('unexpected token issuer');
    }
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!claims.aud || !aud.includes(this.config.audience)) {
      throw new UnauthorizedError('unexpected token audience');
    }
    if (!claims.sub) {
      throw new UnauthorizedError('token has no subject');
    }
    const memberships = (claims.memberships ?? []).flatMap((m) => {
      const orgId = m.org_id ?? m.orgId;
      const role = roleFrom(m.role);
      return orgId && role ? [{ orgId, role }] : [];
    });
    if (memberships.length === 0) {
      throw new UnauthorizedError('token carries no organization memberships');
    }
    const actingOrgId =
      actingOrgHeader && memberships.some((m) => m.orgId === actingOrgHeader)
        ? actingOrgHeader
        : memberships[0]!.orgId;
    return { userId: claims.sub, memberships, actingOrgId };
  }

  async verify(authorizationHeader: string | undefined, actingOrgHeader?: string): Promise<AuthContext> {
    if (!authorizationHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedError();
    }
    const token = authorizationHeader.slice('Bearer '.length).trim();
    if (token.startsWith('dev:')) {
      throw new UnauthorizedError('dev tokens are not accepted in this mode');
    }
    const claims = await this.verifySignature(token);
    return this.claimsToContext(claims, actingOrgHeader);
  }
}

export function oidcConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OidcConfig | null {
  if (!env.OIDC_ISSUER || !env.OIDC_AUDIENCE) return null;
  return { issuer: env.OIDC_ISSUER, audience: env.OIDC_AUDIENCE };
}

export function oidcTokenVerifier(config: OidcConfig): TokenVerifier {
  const verifier = new OidcTokenVerifier(config);
  return (authorizationHeader, actingOrgHeader) =>
    verifier.verify(authorizationHeader, actingOrgHeader);
}

export type { AuthContext, TokenVerifier, Role };
