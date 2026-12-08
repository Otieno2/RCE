import { bearerToken, type SessionConfig } from './session';

export class RceApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'RceApiError';
  }
}

async function request(
  config: SessionConfig,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<unknown> {
  const response = await fetch(`${config.baseUrl}${path}`, {
    method,
    headers: {
      authorization: bearerToken(config),
      'x-acting-org': config.orgId,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    let code: string | null = null;
    try {
      const parsed = JSON.parse(text) as { error?: string; code?: string };
      if (parsed.error) message = parsed.error;
      code = parsed.code ?? null;
    } catch {
      // Non-JSON error body: keep the status text.
    }
    throw new RceApiError(response.status, message, code);
  }
  return text ? JSON.parse(text) : null;
}

export type SiteSummary = { id: string; name: string; ownerOrgId: string };

export type ApplianceSummary = {
  id: string;
  unique_description?: string | null;
  appliance_type: string;
  refrigerant_code: string;
  full_charge_lbs: number;
  status: string;
};

export async function pushMutations(
  config: SessionConfig,
  mutations: unknown[],
): Promise<{ acks: unknown[] }> {
  return (await request(config, 'POST', '/v1/mutations', { mutations })) as { acks: unknown[] };
}

export async function pullSites(config: SessionConfig): Promise<SiteSummary[]> {
  const body = (await request(config, 'GET', '/v1/sites')) as { sites?: SiteSummary[] };
  return body.sites ?? [];
}

export async function pullAppliances(
  config: SessionConfig,
  siteId: string,
): Promise<ApplianceSummary[]> {
  const body = (await request(config, 'GET', `/v1/sites/${siteId}/appliances`)) as {
    appliances?: ApplianceSummary[];
  };
  return body.appliances ?? [];
}
