import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { rulesetSchema, type Ruleset } from '@rce/domain';
import { devTokenVerifier } from '../src/auth.js';
import { InMemoryRepo } from '../src/memory.js';
import { buildApp } from '../src/routes.js';

const ruleset: Ruleset = rulesetSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../rulesets/AIM_ER_R_2026.1.0.json', import.meta.url), 'utf8'),
  ),
);

const OWNER_ORG = '01940000-0000-7000-8000-00000000a001';
const USER = '01940000-0000-7000-8000-00000000a002';
const SITE = '01940000-0000-7000-8000-00000000a003';
const APPLIANCE = '01940000-0000-7000-8000-00000000a004';
const EV1 = '01940000-0000-7000-8000-00000000b001';
const EV2 = '01940000-0000-7000-8000-00000000b002';
const REPAIR = '01940000-0000-7000-8000-00000000b003';
const VERIFY1 = '01940000-0000-7000-8000-00000000b004';
const VERIFY2 = '01940000-0000-7000-8000-00000000b005';

const DAY = 86_400_000;

function token(role: string, orgId = OWNER_ORG): string {
  return `Bearer dev:${USER}:${orgId}:${role}`;
}

function nowIso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

const DEVICE_ID = '01940000-0000-7000-8000-00000000d001';

function envelopeExtra(clientMutationId?: string) {
  return {
    client_mutation_id: clientMutationId ?? randomUUID(),
    device_id: DEVICE_ID,
    client_created_at: nowIso(0),
    schema_version: 1,
  };
}

async function seed(): Promise<InMemoryRepo> {
  const repo = new InMemoryRepo();
  repo.ruleset = { rules: ruleset, sha256: 'test-sha256', version: '2026.1.0' };
  repo.refrigerants = [
    { code: 'R-448A', name: 'R-448A', components: null, gwpAr4: 1273 },
    { code: 'R-404A', name: 'R-404A', components: null, gwpAr4: 3922 },
  ];
  repo.organizations.set(OWNER_ORG, {
    id: OWNER_ORG,
    kind: 'owner',
    name: 'Acme Cold Storage',
    contactName: null,
    contactPhone: null,
    contactEmail: null,
  });
  repo.sites.set(SITE, {
    id: SITE,
    ownerOrgId: OWNER_ORG,
    name: 'Plant 2',
    street: '400 Industrial Way',
    city: 'Columbus',
    state: 'OH',
    zip: '43215',
    timezone: 'America/New_York',
  });
  return repo;
}

function app(repo: InMemoryRepo) {
  const fastify = Fastify({ logger: false });
  buildApp(fastify, repo, devTokenVerifier());
  return fastify;
}

function createApplianceMutation() {
  return {
    ...envelopeExtra(),
    type: 'create_appliance',
    payload: {
      appliance: {
        id: APPLIANCE,
        site_id: SITE,
        unique_description: 'Rack A',
        appliance_type: 'commercial_refrigeration',
        refrigerant_code: 'R-448A',
        full_charge_lbs: 200,
        full_charge_method: 'factory_nameplate',
        leak_calc_method: 'rolling_average',
        commissioned_on: nowIso(-400 * DAY),
      },
    },
  };
}

describe('Phase 1 MVP path', () => {
  it('rejects unauthenticated requests', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const res = await fastify.inject({ method: 'GET', url: '/v1/sites' });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it('creates an appliance and enforces duplicate descriptions', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const res = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: { mutations: [createApplianceMutation()] },
    });
    const ack = (res.json() as { acks: { result: string }[] }).acks[0]!;
    expect(ack.result).toBe('accepted');

    const dup = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: { mutations: [createApplianceMutation()] },
    });
    const dupAck = (dup.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(dupAck.result).toBe('rejected');
    expect(dupAck.code).toBe('duplicate');
    await fastify.close();
  });

  it('runs the full lifecycle: exceed, repair, verify, resolve with inspection deadline', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const post = (mutations: unknown[]) =>
      fastify.inject({
        method: 'POST',
        url: '/v1/mutations',
        headers: { authorization: token('owner_admin') },
        payload: { mutations },
      });
    const ackOf = (res: { json: () => unknown }) =>
      (res.json() as { acks: { result: string; code?: string; warnings?: string[] }[] }).acks[0]!;

    await post([createApplianceMutation()]);

    const add1 = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e001'),
        type: 'create_event',
        payload: {
          event: {
            id: EV1,
            appliance_id: APPLIANCE,
            event_type: 'refrigerant_add',
            occurred_at: nowIso(-300 * DAY),
            quantity_lbs: 20,
            payload: {},
          },
        },
      },
    ]);
    expect(ackOf(add1).result).toBe('accepted');

    const add2 = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e002'),
        type: 'create_event',
        payload: {
          event: {
            id: EV2,
            appliance_id: APPLIANCE,
            event_type: 'refrigerant_add',
            occurred_at: nowIso(-2 * DAY),
            quantity_lbs: 30,
            payload: {},
          },
        },
      },
    ]);
    const add2Ack = ackOf(add2);
    expect(add2Ack.result).toBe('accepted');

    const leakEvents = await repo.listLeakEventsForOrg(OWNER_ORG);
    expect(leakEvents).toHaveLength(1);
    expect(leakEvents[0]!.status).toBe('repair_due');
    expect(leakEvents[0]!.trigger_event_id).toBe(EV2);
    expect(leakEvents[0]!.leak_rate_pct).toBe('25.00');

    const repairDue = [...repo.deadlines.values()]
      .find((d) => d.kind === 'repair_due' && d.status === 'open');
    expect(repairDue).toBeDefined();
    expect(repairDue!.rule_ref).toBe('84.106(d)');

    const noop = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e003'),
        type: 'create_event',
        payload: {
          event: {
            id: EV2,
            appliance_id: APPLIANCE,
            event_type: 'refrigerant_add',
            occurred_at: nowIso(-2 * DAY),
            quantity_lbs: 30,
            payload: {},
          },
        },
      },
    ]);
    expect(ackOf(noop).result).toBe('accepted_noop');

    await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e004'),
        type: 'create_event',
        payload: {
          event: {
            id: REPAIR,
            appliance_id: APPLIANCE,
            event_type: 'leak_repair',
            occurred_at: nowIso(-1 * DAY),
            payload: { leak_locations: 'liquid line fitting' },
          },
        },
      },
    ]);
    await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e005'),
        type: 'create_event',
        payload: {
          event: {
            id: VERIFY1,
            appliance_id: APPLIANCE,
            event_type: 'verification_initial',
            occurred_at: nowIso(-1 * DAY + 3_600_000),
            payload: { passed: true },
          },
        },
      },
    ]);
    const followup = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e006'),
        type: 'create_event',
        payload: {
          event: {
            id: VERIFY2,
            appliance_id: APPLIANCE,
            event_type: 'verification_followup',
            occurred_at: nowIso(-1 * DAY + 7_200_000),
            payload: { passed: true },
          },
        },
      },
    ]);
    expect(ackOf(followup).result).toBe('accepted');

    const resolved = await repo.listLeakEventsForOrg(OWNER_ORG);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.status).toBe('resolved_repaired');
    expect(resolved[0]!.closed).toBe(true);

    const inspection = [...repo.deadlines.values()]
      .find((d) => d.kind === 'inspection_due' && d.status === 'open');
    expect(inspection).toBeDefined();
    expect(inspection!.rule_ref).toBe('84.106(g)');

    const transitions = repo.transitions;
    const statuses = transitions.filter((t) => t.leakEventId === resolved[0]!.id).map((t) => t.toStatus);
    expect(statuses).toContain('repair_due');
    expect(statuses).toContain('resolved_repaired');
    await fastify.close();
  });

  it('serves timeline, leak-events, deadlines, rulesets, and audit.csv', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const headers = { authorization: token('owner_admin') };
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: { mutations: [createApplianceMutation()] },
    });
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e001'),
        type: 'create_event',
            payload: {
              event: {
                id: EV1,
                appliance_id: APPLIANCE,
                event_type: 'refrigerant_add',
                occurred_at: nowIso(-300 * DAY),
                quantity_lbs: 20,
                payload: {},
              },
            },
          },
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e002'),
            type: 'create_event',
            payload: {
              event: {
                id: EV2,
                appliance_id: APPLIANCE,
                event_type: 'refrigerant_add',
                occurred_at: nowIso(-2 * DAY),
                quantity_lbs: 30,
                payload: {},
              },
            },
          },
        ],
      },
    });

    const sites = await fastify.inject({ method: 'GET', url: '/v1/sites', headers });
    expect(sites.statusCode).toBe(200);
    expect((sites.json() as { sites: { id: string }[] }).sites[0]!.id).toBe(SITE);

    const appliances = await fastify.inject({
      method: 'GET',
      url: `/v1/sites/${SITE}/appliances`,
      headers,
    });
    expect((appliances.json() as { appliances: unknown[] }).appliances).toHaveLength(1);

    const timeline = await fastify.inject({
      method: 'GET',
      url: `/v1/appliances/${APPLIANCE}/timeline`,
      headers,
    });
    const timelineBody = timeline.json() as {
      events: { id: string }[];
      leakEvents: { status: string }[];
      deadlines: { kind: string }[];
    };
    expect(timelineBody.events.some((e) => e.id === EV1)).toBe(true);
    expect(timelineBody.leakEvents[0]!.status).toBe('repair_due');
    expect(timelineBody.deadlines.some((d) => d.kind === 'repair_due')).toBe(true);

    const leakEvents = await fastify.inject({
      method: 'GET',
      url: '/v1/leak-events?status=repair_due',
      headers,
    });
    expect((leakEvents.json() as { leakEvents: unknown[] }).leakEvents).toHaveLength(1);

    const deadlines = await fastify.inject({
      method: 'GET',
      url: '/v1/deadlines?kind=repair_due',
      headers,
    });
    expect((deadlines.json() as { deadlines: unknown[] }).deadlines).toHaveLength(1);

    const active = await fastify.inject({ method: 'GET', url: '/v1/rulesets/active', headers });
    const activeBody = active.json() as { ruleset: { version: string; sha256: string } | null };
    expect(activeBody.ruleset?.version).toBe('2026.1.0');
    expect(activeBody.ruleset?.sha256).toBe('test-sha256');

    const csv = await fastify.inject({
      method: 'GET',
      url: `/v1/sites/${SITE}/audit.csv`,
      headers,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('event_id');
    expect(csv.body).toContain(EV1);
    await fastify.close();
  });

  it('enforces roles and site access', async () => {
    const repo = await seed();
    const fastify = app(repo);
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: { mutations: [createApplianceMutation()] },
    });

    const viewer = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_viewer') },
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e007'),
        type: 'create_event',
            payload: {
              event: {
                id: '01940000-0000-7000-8000-00000000b009',
                appliance_id: APPLIANCE,
                event_type: 'note',
                occurred_at: nowIso(0),
                payload: {},
              },
            },
          },
        ],
      },
    });
    const viewerAck = (viewer.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(viewerAck.result).toBe('rejected');
    expect(viewerAck.code).toBe('forbidden');

    const outsider = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin', '01940000-0000-7000-8000-00000000a099') },
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e008'),
        type: 'create_event',
            payload: {
              event: {
                id: '01940000-0000-7000-8000-00000000b010',
                appliance_id: APPLIANCE,
                event_type: 'note',
                occurred_at: nowIso(0),
                payload: {},
              },
            },
          },
        ],
      },
    });
    const outsiderAck = (outsider.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(outsiderAck.result).toBe('rejected');
    expect(outsiderAck.code).toBe('forbidden');

    const tech = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('technician') },
      payload: {
        mutations: [
          {
            ...envelopeExtra(),
            type: 'create_charge_revision',
            payload: {
              appliance_id: APPLIANCE,
              full_charge_lbs: 180,
              method: 'calculated',
              reason: 'nameplate missing',
              effective_at: nowIso(0),
            },
          },
        ],
      },
    });
    const techAck = (tech.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(techAck.result).toBe('rejected');
    expect(techAck.code).toBe('forbidden');

    const unsupported = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: {
        mutations: [{ ...envelopeExtra(), type: 'register_file', payload: {} }],
      },
    });
    const unsupportedAck = (unsupported.json() as { acks: { result: string; code?: string }[] })
      .acks[0]!;
    expect(unsupportedAck.result).toBe('rejected');
    expect(unsupportedAck.code).toBe('unsupported_mutation_type');
    await fastify.close();
  });

  it('flags charge revisions for review and recomputes determinations', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const headers = { authorization: token('owner_admin') };
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: { mutations: [createApplianceMutation()] },
    });
    const rev = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: {
        mutations: [
          {
            ...envelopeExtra(),
            type: 'create_charge_revision',
            payload: {
              appliance_id: APPLIANCE,
              full_charge_lbs: 100,
              method: 'calculated',
              reason: 'nameplate missing',
              effective_at: nowIso(-400 * DAY),
            },
          },
        ],
      },
    });
    const revAck = (rev.json() as { acks: { result: string; warnings?: string[] }[] }).acks[0]!;
    expect(revAck.result).toBe('accepted');
    expect(revAck.warnings).toContain('appliance_flagged_for_review');

    const timeline = await fastify.inject({
      method: 'GET',
      url: `/v1/appliances/${APPLIANCE}/timeline`,
      headers,
    });
    expect((timeline.json() as { appliance: { full_charge_lbs: number } }).appliance.full_charge_lbs).toBe(100);
    await fastify.close();
  });
});
